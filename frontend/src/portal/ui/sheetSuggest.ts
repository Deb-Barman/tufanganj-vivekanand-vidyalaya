/** What to suggest in each column of the import sheet. Pure functions: easy to test, no React. */
import { usernamesFor } from "./sheetEngine.ts";

/** GET /imports/<kind>/suggest/ — only the lists this kind of import needs are filled. */
export interface SuggestData {
  sessions?: { label: string; current: boolean }[];
  classes?: { name: string; stream: string; session: string }[];
  subjects?: { name: string; class: string; stream: string; session: string }[];
  students?: { u: string; n: string; class: string; stream: string; session: string; roll: string }[];
  teachers?: { u: string; n: string }[];
  usernames?: string[];
  departments?: string[];
  rooms?: string[];
  labels?: string[];
  audiences?: string[];
  event_titles?: string[];
  exam_names?: string[];
}

export interface Option {
  v: string;
  /** Small grey text next to the value; also searched, so typing a pupil's name finds the username. */
  hint?: string;
  /** Other spellings that should find (and be corrected to) this value, e.g. "class 11". */
  also?: string[];
}

/* Typing helpers only (nothing here is saved by itself): the usual names, so a new subject need not be typed in full. */
const SUBJECT_WORDS = ["Bengali", "English", "Mathematics", "Physics", "Chemistry", "Biology", "Computer Science", "Computer Application", "Statistics", "History", "Geography", "Political Science", "Philosophy", "Education", "Sanskrit", "Economics", "Sociology", "Physical Science", "Life Science", "Environmental Studies", "Physical Education", "Work Education"];
const STREAMS = ["Science", "Arts"];
const ROMAN = ["V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"];
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const TERMS = ["First Semester", "Second Semester", "Third Semester", "Fourth Semester", "Annual"];

/** Columns where a value outside the list is most likely a typing mistake (shown amber before checking). */
const MUST_EXIST = new Set(["students.class", "students.stream", "students.session", "classes.session", "subjects.class", "subjects.stream", "subjects.session", "results.username", "results.subject", "results.session", "attendance.username", "teacher_attendance.username", "exams.class", "exams.stream", "exams.subject", "exams.session", "timetable.class", "timetable.stream", "timetable.subject", "timetable.teacher", "timetable.session"]);

/** Never suggested: private details, and values that must be typed fresh. */
const PRIVATE = new Set(["password", "full_name", "phone", "email", "guardian_name", "guardian_contact", "marks", "years_experience"]);

const lower = (s: string) => s.trim().toLowerCase();
const uniq = (list: Option[]) => {
  const seen = new Map<string, Option>();
  for (const o of list) if (o.v && !seen.has(lower(o.v))) seen.set(lower(o.v), o);
  return [...seen.values()];
};
const opts = (list: string[] | undefined): Option[] => (list ?? []).map((v) => ({ v }));
const classOption = (v: string): Option => {
  const m = /^class ([ivx]+)$/i.exec(v);
  const i = m ? ROMAN.indexOf(m[1].toUpperCase()) : -1;
  return i < 0 ? { v } : { v, also: [`class ${i + 5}`, `${i + 5}`, ROMAN[i]] };
};
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (from: Date, n: number) => new Date(from.getFullYear(), from.getMonth(), from.getDate() + n);
const clock = (mins: number) => `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;

export interface SuggestContext {
  kind: string;
  keys: string[];
  grid: string[][];
  r: number;
  c: number;
  data: SuggestData;
  today?: Date;
}

/** Every sensible value for one cell, best first. Filtering by what is typed happens in `rank`. */
export function optionsFor({ kind, keys, grid, r, c, data, today = new Date() }: SuggestContext): Option[] {
  const key = keys[c];
  if (!key || PRIVATE.has(key)) return [];
  const at = (row: string[], k: string) => row[keys.indexOf(k)]?.trim() ?? "";
  const mine = (k: string) => at(grid[r] ?? [], k);
  const accounts = kind === "students" || kind === "teachers";
  const same = (a: string, b: string) => !a || lower(a) === lower(b);

  /* Subjects that belong to the class typed on this row (or all of them when no class is typed). */
  const dbSubjects = (klass: string, stream: string, session: string) => {
    const wanted = session || data.sessions?.find((s) => s.current)?.label || "";
    return (data.subjects ?? [])
      .filter((s) => same(klass, s.class) && (!klass || lower(stream) === lower(s.stream)) && same(wanted, s.session))
      .map((s): Option => ({ v: s.name, hint: `${s.class} ${s.stream}`.trim() }));
  };
  let list: Option[] = [];

  if (key === "class" || (kind === "classes" && key === "name")) {
    list = [...opts(data.classes?.map((x) => x.name)), ...opts(ROMAN.map((n) => `Class ${n}`))].map((o) => classOption(o.v));
  } else if (key === "stream") {
    const klass = mine("class") || (kind === "classes" ? mine("name") : "");
    const known = data.classes?.filter((x) => klass && lower(x.name) === lower(klass) && x.stream).map((x) => x.stream);
    list = opts(known?.length ? known : STREAMS);
  } else if (key === "session") {
    list = (data.sessions ?? []).map((s) => ({ v: s.label, hint: s.current ? "current" : undefined }));
  } else if (kind === "subjects" && key === "name") {
    list = [...opts(data.subjects?.map((s) => s.name)), ...opts(SUBJECT_WORDS)];
  } else if (key === "subject") {
    if (kind === "results") {
      const pupil = data.students?.find((s) => s.u === mine("username"));
      list = dbSubjects(pupil?.class ?? "", pupil?.stream ?? "", mine("session"));
    } else list = dbSubjects(mine("class"), mine("stream"), mine("session"));
  } else if (key === "username" && accounts) {
    const taken = new Set([...(data.usernames ?? []), ...grid.filter((_, i) => i !== r).map((row) => at(row, "username"))].map(lower));
    return usernamesFor(mine("full_name"), taken).map((v) => ({ v, hint: "from the name" }));
  } else if (key === "username" && kind !== "teacher_attendance") {
    list = (data.students ?? []).map((s) => ({ v: s.u, hint: `${s.n}${s.class ? `, ${s.class} ${s.stream}`.trimEnd() : ""}` }));
  } else if ((key === "username" && kind === "teacher_attendance") || key === "teacher") {
    list = (data.teachers ?? []).map((t) => ({ v: t.u, hint: t.n }));
  } else if (key === "department") {
    list = [...opts(data.departments), ...opts(SUBJECT_WORDS)];
  } else if (key === "roll_number") {
    const klass = mine("class"), stream = mine("stream");
    if (!klass) return [];
    const used = [
      ...(data.students ?? []).filter((s) => lower(s.class) === lower(klass) && lower(s.stream) === lower(stream)).map((s) => s.roll),
      ...grid.filter((row, i) => i !== r && lower(at(row, "class")) === lower(klass) && lower(at(row, "stream")) === lower(stream)).map((row) => at(row, "roll_number")),
    ].map(Number).filter(Number.isInteger);
    return [{ v: String(Math.max(0, ...used) + 1), hint: "next roll number" }];
  } else if (key === "term") {
    list = TERMS.map((v, i) => ({ v, also: i < 4 ? [`sem ${i + 1}`, `sem${i + 1}`, `${i + 1}`] : ["final", "yearly"] }));
  } else if (key === "status") {
    list = [{ v: "P", hint: "Present", also: ["present", "yes"] }, { v: "A", hint: "Absent", also: ["absent", "no"] }];
  } else if (key === "full_marks") {
    list = opts(["100", "90", "80", "70", "50", "40", "30", "25", "20"]);
  } else if (key === "date") {
    const past = kind === "attendance" || kind === "teacher_attendance";
    const days = past ? [0, -1, -2] : [0, 1, (8 - today.getDay()) % 7 || 7];
    const names = past ? ["Today", "Yesterday", "2 days ago"] : ["Today", "Tomorrow", "Next Monday"];
    list = days.map((n, i) => ({ v: isoDay(addDays(today, n)), hint: names[i], also: [names[i].toLowerCase()] }));
  } else if (key === "day") {
    list = DAYS.map((v, i) => ({ v, also: [`${i + 1}`] }));
  } else if (key === "period") {
    const used = grid.filter((row, i) => i !== r && same(mine("class"), at(row, "class")) && same(mine("stream"), at(row, "stream")) && lower(at(row, "day")) === lower(mine("day"))).map((row) => Number(at(row, "period"))).filter(Number.isInteger);
    const next = String(Math.max(0, ...used) + 1);
    list = [{ v: next, hint: "next period" }, ...opts(["1", "2", "3", "4", "5", "6", "7", "8"])];
  } else if (key === "start_time" || key === "end_time") {
    const [h, m] = mine("start_time").split(":").map(Number);
    const first: Option[] = [];
    if (key === "end_time" && Number.isFinite(h) && Number.isFinite(m)) first.push({ v: clock(h * 60 + m + 45), hint: "45 minutes" }, { v: clock(h * 60 + m + 40), hint: "40 minutes" });
    const before = r > 0 ? at(grid[r - 1], "end_time") : "";
    if (key === "start_time" && before) first.push({ v: before, hint: "after the row above" });
    list = [...first, ...Array.from({ length: 29 }, (_, i) => ({ v: clock(600 + i * 15) }))];
  } else if (key === "room") list = opts(data.rooms);
  else if (key === "label") list = [...opts(data.labels), ...opts(["Break", "Tiffin", "Assembly", "Prayer"])];
  else if (key === "audience") list = [...opts(data.audiences), ...opts(["All classes", "Everyone", "Class V–VIII", "Class IX–XII", "Teachers"])];
  else if (kind === "exams" && key === "name") list = [...opts(data.exam_names), ...opts(["Unit Test 1", "Unit Test 2", "Half-yearly Examination", "Annual Examination"])];
  else if (key === "title") list = opts(data.event_titles);

  // Like Excel, also offer what has already been typed elsewhere in this column.
  const typed = grid.filter((_, i) => i !== r).map((row) => row[c]?.trim() ?? "").filter(Boolean);
  return uniq([...list, ...opts(typed)]);
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
const subsequence = (q: string, t: string) => {
  let i = 0;
  for (const ch of t) if (ch === q[i]) i++;
  return i === q.length;
};

function score(q: string, o: Option): number {
  const names = [o.v, ...(o.also ?? [])].map(norm);
  if (names.includes(q)) return 100;
  if (names.some((n) => n.startsWith(q))) return 80;
  const words = names.flatMap((n) => n.split(/[ .\-_]/));
  if (words.some((w) => w.startsWith(q))) return 60;
  if (names.some((n) => n.includes(q))) return 45;
  if (o.hint && norm(o.hint).includes(q)) return 35;
  // Initials ("cs" -> Computer Science), then letters in order ("phy sc" typos).
  if (norm(o.v).split(" ").map((w) => w[0]).join("") === q) return 30;
  return q.length > 2 && subsequence(q.replace(/ /g, ""), norm(o.v)) ? 15 : 0;
}

/** Filter + order by how well each option matches. Nothing typed = the list in its natural order. */
export function rank(typed: string, list: Option[], limit = 8): Option[] {
  const q = norm(typed);
  if (!q) return list.slice(0, limit);
  const hits = list.map((o, i) => ({ o, i, s: score(q, o) })).filter((x) => x.s > 0);
  hits.sort((a, b) => b.s - a.s || a.i - b.i);
  // Nothing left to suggest once the cell already holds exactly the only match.
  if (hits.length === 1 && hits[0].o.v === typed) return [];
  return hits.slice(0, limit).map((x) => x.o);
}

/** The proper spelling of a typed value ("class 11" -> "Class XI", "physics" -> "Physics"), or the value unchanged. */
export function canonical(value: string, list: Option[]): string {
  const q = norm(value);
  if (!q) return value;
  const hit = list.find((o) => norm(o.v) === q) ?? list.find((o) => o.also?.some((a) => norm(a) === q));
  return hit ? hit.v : value.trim();
}

/** True when a column that must match existing records holds something that matches none of them. */
export function looksUnknown(ctx: SuggestContext): boolean {
  const key = ctx.keys[ctx.c];
  const value = ctx.grid[ctx.r][ctx.c].trim();
  if (!value || !MUST_EXIST.has(`${ctx.kind}.${key}`)) return false;
  const lists: Record<string, unknown[] | undefined> = { class: ctx.data.classes, stream: ctx.data.classes, session: ctx.data.sessions, subject: ctx.data.subjects, username: ctx.kind === "teacher_attendance" ? ctx.data.teachers : ctx.data.students, teacher: ctx.data.teachers };
  if (!lists[key]?.length) return false; // nothing loaded to compare with
  const list = optionsFor({ ...ctx, grid: [ctx.grid[ctx.r]], r: 0 });
  // The server matches usernames exactly, everything else ignoring capitals.
  if (key === "username" || key === "teacher") return !list.some((o) => o.v === value);
  // Class and stream suggestions include built-in names, so compare with what the school really has.
  if (key === "class") return !ctx.data.classes!.some((x) => lower(x.name) === lower(value));
  if (key === "stream") return !ctx.data.classes!.some((x) => lower(x.stream) === lower(value));
  return !list.some((o) => lower(o.v) === lower(value));
}
