import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/AuthContext";
import type { AcademicSession, RankHistoryRow, RankMe, RankStats, RankTopRow, RankingResponse, SchoolClass, StaffRankRow, StaffRanking, StudentRanking } from "../../types/api";
import { ClassYearPicker } from "../ui/ClassYear";
import { useClassYears, yearQuery } from "../ui/classYears";
import { PageLoading } from "../ui/PageLoading";
import { useRefData } from "../ui/useRefData";
import { EmptyState, Icon, PageHeader, Ring, Segmented, Select, Skeleton, StatCard, StatusPill, classLabel, errText, useDebounced, useUI } from "../ui/kitExports";
import "./ranking.css";

/* ───────────── small helpers ───────────── */

/** 1 -> "1st", 2 -> "2nd", 11 -> "11th", 23 -> "23rd" */
function ordinal(n: number): string {
  const v = n % 100;
  const suffix = ["th", "st", "nd", "rd"];
  return n + (suffix[(v - 20) % 10] || suffix[v] || suffix[0]);
}
const tier = (rank: number | null) => (rank === 1 ? "gold" : rank === 2 ? "silver" : rank === 3 ? "bronze" : "plain");
const pct = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)}%`;

function Medal({ rank, size = "md" }: { rank: number | null; size?: "sm" | "md" | "lg" }) {
  return (
    <span className={`rk-medal rk-${tier(rank)} rk-${size}`} aria-label={rank ? `Rank ${rank}` : "Not ranked"}>
      {rank !== null && rank <= 3 && size !== "sm" && <Icon name="trophy" size={size === "lg" ? 20 : 14} />}
      <b>{rank ?? "–"}</b>
    </span>
  );
}

function PercentBar({ value, tone }: { value: number; tone?: "me" }) {
  return <span className={`rk-bar${tone ? ` is-${tone}` : ""}`} aria-hidden="true"><i style={{ width: `${Math.max(2, Math.min(100, value))}%` }} /></span>;
}

function HowItWorks() {
  return (
    <details className="rk-how">
      <summary><Icon name="sparkle" size={16} /> How is the rank worked out?</summary>
      <ul>
        <li>Your rank comes from your <b>percentage</b> (marks you got ÷ full marks), highest first.</li>
        <li>Students with the same percentage share a rank — for example 1, 2, 2, 4.</li>
        <li>You are ranked once marks are in for <b>every subject</b> of that exam, so a half-filled marks sheet can never put anyone first.</li>
        <li><b>All exams together</b> adds up every exam that already has a ranking (SEM 1, SEM 2 … Annual).</li>
      </ul>
    </details>
  );
}

function TermTabs({ terms, value, onChange }: { terms: { term: string; label: string }[]; value: string; onChange: (t: string) => void }) {
  if (terms.length === 0) return null;
  return (
    <div className="toolbar">
      <Segmented value={value} onChange={onChange} options={terms.map((t) => ({ value: t.term, label: t.label }))} />
    </div>
  );
}

function ErrorBox({ text, onRetry }: { text: string; onRetry: () => void }) {
  return <EmptyState icon="alert" title="Could not load the ranking" text={text} action={<button type="button" className="btn btn-outline btn-sm" onClick={onRetry}><Icon name="refresh" size={15} /> Try again</button>} />;
}

/** Loads /academics/ranking/ for the given query; a failure is shown as "Try again", never as an empty list. */
function useRanking<T extends RankingResponse>(query: string, enabled: boolean) {
  const [state, setState] = useState<{ key: string; data: T | null; error: string | null }>({ key: "", data: null, error: null });
  const [tick, setTick] = useState(0);
  const key = `${query}#${tick}`;
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    api.get<T>(`/academics/ranking/?${query}`).then(
      (data) => alive && setState({ key, data, error: null }),
      (e) => alive && setState({ key, data: null, error: errText(e, "Please check your connection.") }),
    );
    return () => {
      alive = false;
    };
  }, [query, tick, enabled, key]);
  return { data: state.key === key ? state.data : null, error: state.key === key ? state.error : null, loading: enabled && state.key !== key, reload: () => setTick((t) => t + 1), stale: state.data };
}

export function RankingModule() {
  const { user } = useAuth();
  if (!user) return null;
  return user.role === "STUDENT" ? <StudentRankingView /> : <StaffRankingView isAdmin={user.role === "SUPER_ADMIN"} />;
}

/* ═════════════════════════════ STUDENT ═════════════════════════════ */

function StudentRankingView() {
  const years = useClassYears(true);
  const [pick, setPick] = useState("");
  const [term, setTerm] = useState("ALL");
  const query = `term=${term}${yearQuery(years, pick) ? `&${yearQuery(years, pick)}` : ""}`;
  const { data, error, loading, reload, stale } = useRanking<StudentRanking>(query, years !== null);

  const shown = data ?? stale; // keep the last answer on screen while a new exam tab loads — no flash of a skeleton
  const changeYear = (id: string) => {
    setPick(id);
    setTerm("ALL");
  };

  if (years === null || (shown === null && !error)) return <PageLoading icon="trophy" title="Ranking" sub="Where you stand in your class" toolbar={false} variant="cards" rows={3} />;
  const head = <PageHeader icon="trophy" title="Ranking" sub="Where you stand in your class — for every exam and for all exams together." actions={<ClassYearPicker years={years} value={pick} onChange={changeYear} />} />;
  if (error && !shown) return <>{head}<ErrorBox text={error} onRetry={reload} /></>;
  if (!shown) return null;

  if (!shown.school_class) return <>{head}<EmptyState icon="school" title="You are not in a class yet" text="Your rank appears here once the school puts you in a class and your teachers enter marks." /></>;
  if (!shown.visible) {
    return <>{head}<EmptyState icon="lock" title="Ranking is not open yet" text="The school opens the ranking after the marks are checked. Come back soon — your results are already available in the Results page." /></>;
  }
  const terms = shown.terms ?? [];
  if (terms.length === 0) {
    return <>{head}<EmptyState icon="trophy" title="No exam results yet" text={`Marks for ${shown.school_class.label} have not been entered. Your rank appears here as soon as they are.`} /></>;
  }

  return (
    <div className={loading ? "rk-busy" : undefined} aria-busy={loading}>
      {head}
      <TermTabs terms={terms} value={shown.term ?? term} onChange={setTerm} />
      {shown.provisional && (
        <p className="rk-banner" role="status"><Icon name="clock" size={16} /> <span><b>Provisional.</b> Marks of some students are still being entered, so ranks can still change.</span></p>
      )}
      {shown.me && <RankHero me={shown.me} stats={shown.stats ?? null} classLabel={shown.school_class.label} session={shown.school_class.session} />}
      <div className="rk-two">
        <HistoryPanel rows={shown.history ?? []} current={shown.term ?? term} onPick={setTerm} />
        <LeaderPanel top={shown.top ?? []} limit={shown.top_limit ?? 0} me={shown.me} />
      </div>
      <HowItWorks />
    </div>
  );
}

function RankHero({ me, stats, classLabel: cls, session }: { me: RankMe; stats: RankStats | null; classLabel: string; session: string }) {
  if (me.status === "ranked" && me.rank !== null) {
    const topPct = Math.max(1, Math.ceil((me.rank / Math.max(1, me.of)) * 100));
    const diff = me.percent !== undefined && stats ? Math.round((me.percent - stats.average) * 10) / 10 : null;
    return (
      <section className={`rk-hero rk-hero-${tier(me.rank)}`} aria-label="Your rank">
        <Medal rank={me.rank} size="lg" />
        <div className="rk-hero-text">
          <span className="rk-hero-kicker">{cls} · {session}</span>
          <h2>{me.rank === 1 ? "You are the class topper!" : <>You are <em>{ordinal(me.rank)}</em> in your class</>}</h2>
          <p>
            Out of <b>{me.of}</b> ranked {me.of === 1 ? "student" : "students"}
            {me.tied ? " · shared with a classmate on the same percentage" : ""}.
            {diff !== null && Math.abs(diff) >= 0.1 && <> You are <b>{Math.abs(diff)} points {diff > 0 ? "above" : "below"}</b> the class average.</>}
          </p>
          <div className="rk-chips">
            <span className="rk-chip"><Icon name="trend" size={14} /> {pct(me.percent ?? 0)} score</span>
            {me.got !== undefined && me.full !== undefined && <span className="rk-chip">{me.got} / {me.full} marks</span>}
            {me.subjects ? <span className="rk-chip">{me.subjects} subjects</span> : null}
            <span className="rk-chip rk-chip-top">Top {topPct}%</span>
          </div>
        </div>
        <Ring percent={me.percent ?? 0} label="Score" sub="your percentage" tone="accent" size={118} />
      </section>
    );
  }
  if (me.status === "not_ranked") {
    return (
      <section className="rk-hero rk-hero-wait" aria-label="Your rank">
        <span className="rk-wait-icon"><Icon name="clock" size={30} /></span>
        <div className="rk-hero-text">
          <span className="rk-hero-kicker">{cls} · {session}</span>
          <h2>Your rank is not ready yet</h2>
          <p>{me.missing && me.missing.length > 0 ? <>Marks for <b>{me.missing.join(", ")}</b> are not entered yet. </> : null}As soon as your teachers add them, your rank appears here.</p>
          {me.percent !== undefined && <div className="rk-chips"><span className="rk-chip"><Icon name="trend" size={14} /> {pct(me.percent)} so far</span></div>}
        </div>
      </section>
    );
  }
  return (
    <section className="rk-hero rk-hero-wait" aria-label="Your rank">
      <span className="rk-wait-icon"><Icon name="inbox" size={30} /></span>
      <div className="rk-hero-text">
        <span className="rk-hero-kicker">{cls} · {session}</span>
        <h2>No marks for this exam yet</h2>
        <p>Pick another exam above, or check back after your teachers enter the marks.</p>
      </div>
    </section>
  );
}

function HistoryPanel({ rows, current, onPick }: { rows: RankHistoryRow[]; current: string; onPick: (t: string) => void }) {
  if (rows.length === 0) return null;
  return (
    <section className="panel rk-panel">
      <div className="panel-title"><h2><Icon name="trend" size={18} /> Your rank in every exam</h2></div>
      <ul className="rk-list">
        {rows.map((r) => (
          <li key={r.term}>
            <button type="button" className={`rk-hist${r.term === current ? " on" : ""}`} onClick={() => onPick(r.term)} aria-label={`Show ${r.label}`}>
              <Medal rank={r.rank} size="sm" />
              <span className="rk-hist-main">
                <strong>{r.label}</strong>
                <span>{r.rank !== null ? `${ordinal(r.rank)} of ${r.of}` : "not ranked yet"} · {r.percent}%</span>
                <PercentBar value={r.percent} tone={r.term === current ? "me" : undefined} />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function LeaderPanel({ top, limit, me }: { top: RankTopRow[]; limit: number; me?: RankMe }) {
  const meInTop = top.some((t) => t.is_me);
  return (
    <section className="panel rk-panel">
      <div className="panel-title"><h2><Icon name="award" size={18} /> Top of the class</h2></div>
      {limit === 0 ? (
        <p className="rk-note"><Icon name="lock" size={15} /> The school keeps the leaderboard private. You can see your own rank only.</p>
      ) : top.length === 0 ? (
        <p className="rk-note">The leaderboard appears when marks for this exam are complete.</p>
      ) : (
        <ol className="rk-list rk-board">
          {top.map((t) => (
            <li key={`${t.rank}-${t.name}`} className={t.is_me ? "me" : ""}>
              <Medal rank={t.rank} size="sm" />
              <span className="rk-board-name"><strong>{t.name}{t.is_me && <em> · you</em>}</strong><PercentBar value={t.percent} tone={t.is_me ? "me" : undefined} /></span>
              <span className="rk-board-pct">{pct(t.percent)}</span>
            </li>
          ))}
          {!meInTop && me?.status === "ranked" && me.rank !== null && (
            <>
              <li className="rk-gap" aria-hidden="true">⋯</li>
              <li className="me">
                <Medal rank={me.rank} size="sm" />
                <span className="rk-board-name"><strong>You<em> · {ordinal(me.rank)} of {me.of}</em></strong><PercentBar value={me.percent ?? 0} tone="me" /></span>
                <span className="rk-board-pct">{pct(me.percent ?? 0)}</span>
              </li>
            </>
          )}
        </ol>
      )}
    </section>
  );
}

/* ═════════════════════════════ STAFF ═════════════════════════════ */

type Filter = "all" | "ranked" | "pending";

function StaffRankingView({ isAdmin }: { isAdmin: boolean }) {
  const ref = useRefData();
  const [sessionId, setSessionId] = useState("");
  const [classPick, setClassPick] = useState("");
  const [term, setTerm] = useState("ALL");
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const q = useDebounced(search);

  const sessions = ref?.sessions ?? [];
  const sid = sessionId || (sessions.find((s) => s.is_current) ?? sessions[0])?.id || "";
  const sessionClasses = useMemo(() => (ref?.classes ?? []).filter((c) => c.session === sid), [ref, sid]);
  const classId = sessionClasses.some((c) => c.id === classPick) ? classPick : sessionClasses[0]?.id ?? "";

  const { data, error, loading, reload, stale } = useRanking<StaffRanking>(`school_class=${classId}&term=${term}`, !!ref && !!classId);
  const shown = data ?? stale;

  if (!ref) return <PageLoading icon="trophy" title="Ranking" sub="Class rank for every exam" variant="list" rows={6} />;

  const head = <PageHeader icon="trophy" title="Ranking" sub="Class rank for every exam and for all exams together. Students see only their own rank and, if you allow it, the top few." />;
  if (sessions.length === 0 || (sessionClasses.length === 0 && !sid)) return <>{head}<EmptyState icon="school" title="No classes yet" text="Create a session and its classes in Classes & Subjects first." /></>;

  const rows = (shown?.rows ?? []).filter((r) => {
    const s = q.trim().toLowerCase();
    if (filter === "ranked" && r.status !== "ranked") return false;
    if (filter === "pending" && r.status === "ranked") return false;
    return !s || `${r.name} ${r.roll} ${r.username}`.toLowerCase().includes(s);
  });
  const pendingCount = (shown?.rows ?? []).filter((r) => r.status !== "ranked").length;

  return (
    <>
      {head}
      <div className="toolbar">
        <label className="field-inline"><span>Session</span>
          <Select aria-label="Session" value={sid} onChange={(e) => { setSessionId(e.target.value); setClassPick(""); setTerm("ALL"); }}>
            {sessions.map((s) => <option key={s.id} value={s.id}>{s.label}{s.is_current ? " (current)" : ""}</option>)}
          </Select>
        </label>
        <label className="field-inline"><span>Class</span>
          <Select aria-label="Class" value={classId} onChange={(e) => { setClassPick(e.target.value); setTerm("ALL"); }}>
            {sessionClasses.map((c: SchoolClass) => <option key={c.id} value={c.id}>{classLabel(c, sessions)}</option>)}
          </Select>
        </label>
        <div className="search-box grow"><Icon name="search" size={18} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search a student or roll number" aria-label="Search students" /></div>
      </div>

      {error && !shown ? <ErrorBox text={error} onRetry={reload} /> : !shown ? <Skeleton variant="list" rows={6} /> : (
        <div className={loading ? "rk-busy" : undefined} aria-busy={loading}>
          <TermTabs terms={shown.terms ?? []} value={shown.term ?? term} onChange={setTerm} />
          {(shown.terms ?? []).length === 0 ? (
            <EmptyState icon="trophy" title="No marks entered for this class yet" text="Enter marks in the Results page. Ranks appear here as soon as marks are in." />
          ) : (
            <>
              <div className="rk-stats">
                <StatCard icon="users" label="Students ranked" value={shown.ranked ?? 0} note={`of ${shown.examinees ?? 0} with marks · ${shown.class_size ?? 0} in class`} tone="accent" />
                <StatCard icon="trend" label="Class average" value={shown.stats?.average ?? 0} decimals={1} suffix="%" tone="good" note={shown.stats ? `lowest ${pct(shown.stats.lowest)}` : "no ranked students yet"} />
                <StatCard icon="trophy" label="Highest score" value={shown.stats?.highest ?? 0} decimals={1} suffix="%" tone="warn" note={shown.rows?.find((r) => r.rank === 1)?.name ?? "—"} />
                <StatCard icon="clock" label="Not ranked yet" value={pendingCount} tone={pendingCount ? "bad" : "good"} note={pendingCount ? "marks missing — see the list" : "everyone is ranked"} />
              </div>
              {shown.provisional && <p className="rk-banner" role="status"><Icon name="clock" size={16} /> <span><b>Provisional.</b> Some students are missing marks for one or more subjects, so they are not ranked yet.</span></p>}
              <div className="toolbar rk-tools">
                <Segmented<Filter> value={filter} onChange={setFilter} options={[{ value: "all", label: "Everyone", count: shown.rows?.length ?? 0 }, { value: "ranked", label: "Ranked", count: (shown.rows?.length ?? 0) - pendingCount }, { value: "pending", label: "Not ranked", count: pendingCount }]} />
                <button type="button" className="btn btn-outline btn-sm" onClick={() => downloadCsv(shown)} disabled={!shown.rows?.length}><Icon name="download" size={15} /> Download CSV</button>
              </div>
              {rows.length === 0 ? <EmptyState icon="search" title="No student matches" /> : <RankTable rows={rows} />}
            </>
          )}
          {isAdmin && shown.session && <RankSettings key={`${shown.session.id}:${shown.session.ranking_visible}:${shown.session.ranking_top}`} session={shown.session} onSaved={reload} />}
        </div>
      )}
      <HowItWorks />
    </>
  );
}

function RankTable({ rows }: { rows: StaffRankRow[] }) {
  return (
    <div className="rk-table" role="table" aria-label="Class ranking">
      <div className="rk-tr rk-th" role="row"><span role="columnheader">Rank</span><span role="columnheader">Student</span><span role="columnheader">Score</span><span role="columnheader" className="rk-hide-sm">Marks</span><span role="columnheader" className="rk-hide-sm">Status</span></div>
      {rows.map((r) => (
        <div className={`rk-tr rk-${r.status}`} role="row" key={r.student}>
          <span role="cell"><Medal rank={r.rank} size="sm" /></span>
          <span role="cell" className="rk-who"><strong>{r.name}</strong><small>{r.roll ? `Roll ${r.roll} · ` : ""}@{r.username}</small></span>
          <span role="cell" className="rk-score">{r.percent !== null ? <><b>{pct(r.percent)}</b><PercentBar value={r.percent} /></> : <small>—</small>}</span>
          <span role="cell" className="rk-hide-sm rk-marks">{r.got !== null ? `${r.got} / ${r.full}` : "—"}<small>{r.subjects ? `${r.subjects} subject${r.subjects === 1 ? "" : "s"}` : ""}</small></span>
          <span role="cell" className="rk-hide-sm">
            {r.status === "ranked" ? <StatusPill tone="good">Ranked</StatusPill> : r.status === "not_ranked" ? <span className="rk-miss"><StatusPill tone="warn">Missing</StatusPill><small>{r.missing.join(", ")}</small></span> : <StatusPill tone="muted">No marks</StatusPill>}
          </span>
          {r.status !== "ranked" && <span className="rk-show-sm rk-miss-line" role="cell">{r.status === "not_ranked" ? `Missing: ${r.missing.join(", ")}` : "No marks yet"}</span>}
        </div>
      ))}
    </div>
  );
}

function RankSettings({ session, onSaved }: { session: NonNullable<StaffRanking["session"]>; onSaved: () => void }) {
  const { toast } = useUI();
  const [visible, setVisible] = useState(session.ranking_visible);
  const [top, setTop] = useState(String(session.ranking_top));
  const [saving, setSaving] = useState(false);
  const n = Number(top);
  const valid = top.trim() !== "" && Number.isInteger(n) && n >= 0 && n <= 50;
  const dirty = visible !== session.ranking_visible || n !== session.ranking_top;

  const save = useCallback(async () => {
    setSaving(true);
    try {
      await api.patch<AcademicSession>(`/academics/sessions/${session.id}/`, { ranking_visible: visible, ranking_top: n });
      toast("success", "Ranking settings saved.");
      onSaved();
    } catch (e) {
      toast("error", errText(e, "Could not save the settings."));
    } finally {
      setSaving(false);
    }
  }, [session.id, visible, n, toast, onSaved]);

  return (
    <section className="panel rk-settings">
      <div className="panel-title"><h2><Icon name="settings" size={18} /> What students can see — session {session.label}</h2></div>
      <label className="rk-switch-row">
        <span><b>Students can open the Ranking page</b><small>Switch off while marks are still being entered or before results are declared. Teachers and you always see it.</small></span>
        <input type="checkbox" role="switch" className="rk-switch" checked={visible} onChange={(e) => setVisible(e.target.checked)} aria-label="Students can open the Ranking page" />
      </label>
      <div className="rk-switch-row">
        <span><b>Leaderboard size</b><small>How many top students every student can see (name and percentage). <b>0</b> = nobody — each student sees only their own rank.</small></span>
        <input type="number" className="rk-num" min={0} max={50} value={top} onChange={(e) => setTop(e.target.value)} aria-label="Leaderboard size" disabled={!visible} />
      </div>
      {!valid && <p className="rk-error" role="alert">Enter a whole number from 0 to 50.</p>}
      <div className="rk-settings-foot"><button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={!dirty || !valid || saving}>{saving ? "Saving…" : "Save settings"}</button></div>
    </section>
  );
}

/* ───────────── CSV (teachers can keep a copy of the merit list) ───────────── */

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  // a leading = + - @ makes a spreadsheet run the cell as a formula — prefix a quote so a name can never do that
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

function downloadCsv(d: StaffRanking) {
  const head = ["Rank", "Roll", "Name", "Username", "Percent", "Marks got", "Full marks", "Subjects", "Status", "Missing"];
  const lines = [head, ...(d.rows ?? []).map((r) => [r.rank ?? "", r.roll, r.name, r.username, r.percent ?? "", r.got ?? "", r.full ?? "", r.subjects, r.status === "ranked" ? "Ranked" : r.status === "not_ranked" ? "Missing marks" : "No marks", r.missing.join("; ")])];
  const blob = new Blob(["\ufeff" + lines.map((l) => l.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `ranking-${(d.school_class?.label ?? "class").replace(/[^\w]+/g, "-")}-${d.term ?? "ALL"}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
