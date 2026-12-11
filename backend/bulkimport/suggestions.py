"""
What the "type it like Excel" sheet can suggest while the Super Admin types.

Read-only, and only the lists that the chosen import actually has a column for (no names are sent for an
import that does not ask for a username).
"""
from academics.models import AcademicSession, Exam, SchoolClass, StudentProfile, Subject, TeacherProfile, TimetableEntry
from accounts.models import Role, User
from content.models import Event

# shortcut: sends whole lists to the browser, which is fine for one school; switch to ?q= search past this.
LIMIT = 5000


def _distinct(model, name):
    return list(model.objects.exclude(**{name: ""}).order_by(name).values_list(name, flat=True).distinct()[:300])


def suggestions_for(key, columns):
    cols = {c.key for c in columns}
    out = {
        "sessions": [{"label": s.label, "current": s.is_current} for s in AcademicSession.objects.all()],
        "classes": [
            {"name": n, "stream": st, "session": se}
            for n, st, se in SchoolClass.objects.values_list("name", "stream", "session__label")[:LIMIT]
        ],
        "subjects": [
            {"name": n, "class": c, "stream": st, "session": se}
            for n, c, st, se in Subject.objects.values_list(
                "name", "school_class__name", "school_class__stream", "school_class__session__label"
            )[:LIMIT]
        ],
    }
    if key in ("students", "results", "attendance"):
        rows = StudentProfile.objects.filter(user__is_active_account=True).order_by("user__username").values_list(
            "user__username", "user__full_name", "school_class__name", "school_class__stream",
            "school_class__session__label", "roll_number",
        )[:LIMIT]
        out["students"] = [
            {"u": u, "n": n, "class": c or "", "stream": st or "", "session": se or "", "roll": roll}
            for u, n, c, st, se, roll in rows
        ]
    if "teacher" in cols or key == "teacher_attendance":
        teachers = User.objects.filter(role=Role.TEACHER, is_active_account=True).order_by("username")
        out["teachers"] = [{"u": u, "n": n} for u, n in teachers.values_list("username", "full_name")[:LIMIT]]
    if "full_name" in cols:  # account imports: so a suggested username is really free
        out["usernames"] = list(User.objects.values_list("username", flat=True)[:LIMIT])
    if "department" in cols:
        out["departments"] = _distinct(TeacherProfile, "department")
    if "room" in cols:
        out["rooms"] = sorted(set(_distinct(Exam, "room")) | set(_distinct(TimetableEntry, "room")))
    if "label" in cols:
        out["labels"] = _distinct(TimetableEntry, "label")
    if "audience" in cols:
        out["audiences"] = _distinct(Event, "audience")
    if key == "events":
        out["event_titles"] = _distinct(Event, "title")
    if key == "exams":
        out["exam_names"] = _distinct(Exam, "name")
    return out
