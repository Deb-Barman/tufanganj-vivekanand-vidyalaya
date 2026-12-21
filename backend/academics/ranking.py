"""
Class ranking, worked out from the marks the teachers entered (academics.Result).

THE RULES (kept simple on purpose, so a teacher can explain them to a parent):
  * A student is ranked by PERCENTAGE (marks obtained / full marks of the subjects counted), highest first.
  * Equal percentages (to 2 decimals) share a rank: 1, 2, 2, 4 — the next rank skips, like a school merit list.
  * A student is ranked in an exam only when marks are in for every subject the class was examined in. "The class was
    examined in" = a subject that at least half of the examinees have marks for. This keeps a half-filled marks sheet
    from putting someone first because only their best subject has been entered yet. Anyone left out is shown as
    "not ranked yet" with the missing subjects, so the teacher knows what to complete.
  * "All exams" adds every exam of the class that already has a ranking (SEM1, SEM2 … ANNUAL) and ranks the students
    who are complete in ALL of those exams.

Only this module decides ranks; views.py decides who may see what. Nothing here reads attendance or anything private.
"""
from __future__ import annotations

from collections import defaultdict
from decimal import ROUND_HALF_UP, Decimal
from math import ceil

from .models import Result

TERM_ORDER = [t for t, _ in Result.Term.choices]
TERM_LABEL = dict(Result.Term.choices)
ALL = "ALL"
ZERO = Decimal(0)
TWO = Decimal("0.01")


def _pct(got: Decimal, full: Decimal) -> Decimal:
    return (got / full * 100).quantize(TWO, rounding=ROUND_HALF_UP) if full else ZERO


def _rank(scores: list[tuple[str, Decimal]]) -> dict[str, int]:
    """[(student, percent)] -> {student: rank}, competition ranking (1, 2, 2, 4)."""
    ranks: dict[str, int] = {}
    prev, rank = None, 0
    for i, (sid, pct) in enumerate(sorted(scores, key=lambda x: (-x[1], x[0])), 1):
        if pct != prev:
            rank, prev = i, pct
        ranks[sid] = rank
    return ranks


def _percent_int(p: Decimal) -> int:
    return int(p.quantize(Decimal(1), rounding=ROUND_HALF_UP))


class ClassRanking:
    """All the numbers for ONE class: per-exam rankings and the combined ranking."""

    def __init__(self, school_class):
        self.school_class = school_class
        rows = Result.objects.filter(subject__school_class=school_class).values_list(
            "student_id", "term", "subject_id", "subject__name", "marks_obtained", "full_marks"
        )
        # term -> student -> subject -> (got, full)
        self._data: dict[str, dict[str, dict[str, tuple[Decimal, Decimal]]]] = defaultdict(lambda: defaultdict(dict))
        self.subject_names: dict[str, str] = {}
        for student_id, term, subject_id, subject_name, got, full in rows:
            sid, sub = str(student_id), str(subject_id)
            self._data[term][sid][sub] = (got, full)
            self.subject_names[sub] = subject_name
        self.terms = sorted(self._data, key=lambda t: TERM_ORDER.index(t) if t in TERM_ORDER else 99)
        self._per_term = {t: self._rank_term(t) for t in self.terms}
        self.ranked_terms = [t for t in self.terms if self._per_term[t]["ranked"]]
        self._combined = self._rank_combined()

    # ── one exam ──
    def _rank_term(self, term: str) -> dict:
        students = self._data[term]
        n = len(students)
        coverage: dict[str, int] = defaultdict(int)
        for subjects in students.values():
            for sub in subjects:
                coverage[sub] += 1
        need = max(1, ceil(n / 2))
        expected = {s for s, c in coverage.items() if c >= need}
        if not expected and coverage:
            top = max(coverage.values())
            expected = {s for s, c in coverage.items() if c == top}
        rows: dict[str, dict] = {}
        scores: list[tuple[str, Decimal]] = []
        for sid, subjects in students.items():
            got = sum((g for g, _ in subjects.values()), ZERO)
            full = sum((f for _, f in subjects.values()), ZERO)
            missing = sorted(expected - set(subjects))
            row = {"got": got, "full": full, "percent": _pct(got, full), "subjects": len(subjects), "missing": missing, "complete": not missing}
            rows[sid] = row
            if row["complete"]:
                scores.append((sid, row["percent"]))
        ranks = _rank(scores)
        for sid, r in ranks.items():
            rows[sid]["rank"] = r
        return {"rows": rows, "ranked": len(scores), "examinees": n, "expected": expected}

    # ── all exams together ──
    def _rank_combined(self) -> dict:
        terms = self.ranked_terms
        students = set()
        for t in terms:
            students.update(self._data[t])
        rows: dict[str, dict] = {}
        scores: list[tuple[str, Decimal]] = []
        for sid in students:
            got = full = ZERO
            subjects = 0
            missing_terms = []
            for t in terms:
                r = self._per_term[t]["rows"].get(sid)
                if r is None or not r["complete"]:
                    missing_terms.append(t)
                if r is not None:
                    got, full, subjects = got + r["got"], full + r["full"], subjects + r["subjects"]
            row = {"got": got, "full": full, "percent": _pct(got, full), "subjects": subjects, "missing_terms": missing_terms, "complete": not missing_terms}
            rows[sid] = row
            if row["complete"]:
                scores.append((sid, row["percent"]))
        for sid, r in _rank(scores).items():
            rows[sid]["rank"] = r
        return {"rows": rows, "ranked": len(scores), "examinees": len(students), "terms": terms}

    # ── what the API needs ──
    def block(self, term: str) -> dict:
        """The ranking of one exam (or ALL) as {rows, ranked, examinees}; an exam nobody has marks for is empty."""
        if term == ALL:
            return self._combined
        return self._per_term.get(term) or {"rows": {}, "ranked": 0, "examinees": 0, "expected": set()}

    def term_options(self) -> list[dict]:
        out = [{"term": ALL, "label": "All exams together", "ranked": self._combined["ranked"], "examinees": self._combined["examinees"]}] if self.ranked_terms else []
        for t in self.terms:
            b = self._per_term[t]
            out.append({"term": t, "label": TERM_LABEL.get(t, t), "ranked": b["ranked"], "examinees": b["examinees"]})
        return out

    def missing_names(self, term: str, sid: str) -> list[str]:
        """What a not-yet-ranked student still lacks: subject names (one exam) or exam names (all exams)."""
        row = self.block(term)["rows"].get(sid)
        if not row:
            return []
        if term == ALL:
            return [TERM_LABEL.get(t, t) for t in row["missing_terms"]]
        return [self.subject_names.get(s, "?") for s in row["missing"]]

    def stats(self, term: str) -> dict | None:
        """Class average / highest / lowest percentage among ranked students (no names)."""
        b = self.block(term)
        ranked = [r["percent"] for r in b["rows"].values() if r["complete"]]
        if not ranked:
            return None
        return {"average": float((sum(ranked, ZERO) / len(ranked)).quantize(TWO)), "highest": float(max(ranked)), "lowest": float(min(ranked))}

    def history(self, sid: str) -> list[dict]:
        """One student's rank in every exam of this class, then the combined rank."""
        out = []
        for t in [ALL] + self.terms:
            if t == ALL and not self.ranked_terms:
                continue
            b = self.block(t)
            r = b["rows"].get(sid)
            if r is None:
                continue
            out.append({
                "term": t,
                "label": "All exams together" if t == ALL else TERM_LABEL.get(t, t),
                "rank": r.get("rank") if r["complete"] else None,
                "of": b["ranked"],
                "percent": _percent_int(r["percent"]),
            })
        return out

    def me(self, term: str, sid: str) -> dict:
        b = self.block(term)
        r = b["rows"].get(sid)
        if r is None:
            return {"status": "no_results", "rank": None, "of": b["ranked"]}
        if not r["complete"]:
            return {"status": "not_ranked", "rank": None, "of": b["ranked"], "percent": _percent_int(r["percent"]), "missing": self.missing_names(term, sid)}
        tied = sum(1 for x in b["rows"].values() if x["complete"] and x["rank"] == r["rank"]) > 1
        return {
            "status": "ranked", "rank": r["rank"], "of": b["ranked"], "tied": tied,
            "percent": float(r["percent"]), "got": float(r["got"]), "full": float(r["full"]), "subjects": r["subjects"],
        }
