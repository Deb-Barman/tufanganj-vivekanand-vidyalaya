import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/AuthContext";
import type { Homework, WorkStatus } from "../../types/api";
import { ClassYearPicker } from "../ui/ClassYear";
import { useClassYears, yearQuery } from "../ui/classYears";
import { EmptyState, Icon, Modal, PageHeader, Skeleton, StatusPill, classLabel, errText, listAll, todayISO, useUI, Select, DateField } from "../ui/kitExports";
import { PageLoading } from "../ui/PageLoading";
import { useRefData } from "../ui/useRefData";
import { ProgressTick, ReviewModal, Steps } from "../ui/workProgress";
import { averageProgress, classPercent, nextTick, stateNote, stateOf, waiting } from "../ui/workState";

const short = (iso: string) => new Date(iso + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short" });
const daysFromToday = (iso: string) => Math.round((new Date(iso + "T00:00:00").getTime() - new Date(todayISO() + "T00:00:00").getTime()) / 86400000);

/** One pill that says where a homework item stands in its start–end window. */
const dueLabel = (h: Pick<Homework, "start_date" | "due_date" | "phase">, done?: boolean | null) => {
  if (h.phase === "upcoming") return { text: `Opens ${short(h.start_date ?? h.due_date)}`, tone: "info" as const };
  if (h.phase === "closed") return done ? { text: "Finished", tone: "good" as const } : { text: `Missed · ended ${short(h.due_date)}`, tone: "bad" as const };
  const diff = daysFromToday(h.due_date);
  if (diff === 0) return { text: "Last day today", tone: "warn" as const };
  if (diff === 1) return { text: "Ends tomorrow", tone: "warn" as const };
  return { text: `Ends ${short(h.due_date)}`, tone: "muted" as const };
};
const windowText = (h: Pick<Homework, "start_date" | "due_date">) => (h.start_date ? `${short(h.start_date)} → ${short(h.due_date)}` : `until ${short(h.due_date)}`);

export function HomeworkModule() {
  const { user } = useAuth();
  if (!user) return null;
  return user.role === "STUDENT" ? <StudentHomework /> : <StaffHomework />;
}

/* ───── Student: tick things off ───── */

function StudentHomework() {
  const { toast } = useUI();
  const [items, setItems] = useState<Homework[] | null>(null);
  const years = useClassYears(true);
  const [year, setYear] = useState("");
  const yq = yearQuery(years, year);
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    setItems(null);
    listAll<Homework>(`/academics/homework/${yq ? "?" + yq : ""}`).then(setItems).catch((e) => { toast("error", errText(e, "Could not load homework.")); setItems([]); });
  }, [toast, yq]);

  async function toggle(h: Homework) {
    const next = nextTick(h, "homework", short(h.due_date));
    if ("say" in next) { toast("info", next.say); return; }
    const before = stateOf(h);
    const set = (s: WorkStatus) => setItems((p) => p?.map((x) => (x.id === h.id ? { ...x, status: s, done: s !== "none", progress: s === "approved" ? 100 : s === "submitted" ? 50 : 0 } : x)) ?? p);
    set(next.to); // optimistic
    try {
      const res = await api.post<{ status: WorkStatus }>(`/academics/homework/${h.id}/done/`, { done: next.to !== "none" });
      set(res.status);
      if (res.status === "submitted") toast("success", "Ticked: 50%. It becomes 100% when your teacher checks your work at school.");
    } catch (e) {
      set(before);
      toast("error", errText(e, "Could not update."));
    }
  }

  const state = (h: Homework) => stateOf(h);
  const todo = (items ?? []).filter((h) => state(h) === "none" && h.phase !== "closed");
  const missed = (items ?? []).filter((h) => state(h) === "none" && h.phase === "closed");
  const waitingList = (items ?? []).filter((h) => state(h) === "submitted");
  const done = (items ?? []).filter((h) => state(h) === "approved");
  const pct = averageProgress(items ?? []);

  const row = (h: Homework) => {
    const s = state(h);
    const due = dueLabel(h, s !== "none");
    const note = stateNote(s);
    return (
      <div key={h.id} className="row-link" style={{ alignItems: "flex-start" }}>
        <ProgressTick work={{ status: s, phase: h.phase, can_tick: h.can_tick }} onTap={() => toggle(h)} />
        <span className="row-main" style={{ whiteSpace: "normal" }}>
          <strong style={{ whiteSpace: "normal", textDecoration: s === "approved" ? "line-through" : "none", opacity: s === "approved" ? 0.6 : 1 }}>{h.title}</strong>
          <span style={{ whiteSpace: "normal" }}>{h.subject_name}{h.created_by_name ? ` · ${h.created_by_name}` : ""} · {windowText(h)}</span>
          {h.details && <span style={{ whiteSpace: "pre-wrap", color: "var(--fg-soft)", marginTop: 4 }}>{h.details}</span>}
          {s !== "approved" && <Steps s={s} />}
        </span>
        {note ? <StatusPill tone={note.tone}>{note.text}</StatusPill> : <StatusPill tone={due.tone}>{due.text}</StatusPill>}
      </div>
    );
  };

  return (
    <>
      <PageHeader icon="clipboard" title="Homework" sub="Tap the circle when you finish a task: that is 50%. Hand it in at school, and when your teacher approves it, it becomes 100%." />
      {years && years.length > 1 && <div className="toolbar"><ClassYearPicker years={years} value={year} onChange={setYear} /></div>}
      {items === null ? <Skeleton rows={4} /> : items.length === 0 ? (
        <EmptyState icon="clipboard" title="No homework" text="Nothing has been set for your class yet." />
      ) : (
        <>
          <section className="panel" style={{ marginBottom: 18 }}>
            <div className="split" style={{ gap: 16 }}>
              <div className="split-text"><span><b>{pct}%</b> complete · {done.length} approved, {waitingList.length} waiting for the teacher, of {items.length}</span><div className="pct-bar tone-good" aria-hidden="true"><i style={{ width: `${pct}%` }} /></div></div>
            </div>
          </section>
          {todo.length > 0 && <div className="list" style={{ marginBottom: 22 }}>{todo.map(row)}</div>}
          {waitingList.length > 0 && (<><p className="tabs-note" style={{ margin: "6px 0 10px" }}>50% — waiting for your teacher to approve</p><div className="list" style={{ marginBottom: 22 }}>{waitingList.map(row)}</div></>)}
          {missed.length > 0 && (<><p className="tabs-note" style={{ margin: "6px 0 10px" }}>Missed — the end date has passed</p><div className="list" style={{ marginBottom: 22 }}>{missed.map(row)}</div></>)}
          {done.length > 0 && (<><p className="tabs-note" style={{ margin: "6px 0 10px" }}>100% — approved by your teacher</p><div className="list">{done.map(row)}</div></>)}
        </>
      )}
    </>
  );
}

/* ───── Staff: set and manage homework ───── */

function StaffHomework() {
  const { user } = useAuth();
  const { toast, confirm } = useUI();
  const isAdmin = user?.role === "SUPER_ADMIN";
  const ref = useRefData();
  const [classId, setClassId] = useState("");
  const [items, setItems] = useState<Homework[] | null>(null);
  const [edit, setEdit] = useState<Partial<Homework> | null>(null);
  const [saving, setSaving] = useState(false);
  const [who, setWho] = useState<{ id: string; title: string } | null>(null);

  const cid = classId || ref?.classes[0]?.id || "";
  const subjects = ref?.subjects.filter((s) => s.school_class === cid) ?? [];
  const load = useCallback(async () => {
    if (!cid) return setItems([]);
    try { setItems(await listAll<Homework>(`/academics/homework/?school_class=${cid}`)); } catch (e) { toast("error", errText(e, "Could not load homework.")); setItems([]); }
  }, [cid, toast]);
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    load();
  }, [load]);

  const sorted = useMemo(() => [...(items ?? [])].sort((a, b) => b.due_date.localeCompare(a.due_date)), [items]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!edit) return;
    setSaving(true);
    try {
      const body = { school_class: cid, subject: edit.subject, title: edit.title, details: edit.details ?? "", start_date: edit.start_date || todayISO(), due_date: edit.due_date };
      if (edit.id) await api.patch(`/academics/homework/${edit.id}/`, body);
      else await api.post("/academics/homework/", body);
      toast("success", "Homework saved.");
      setEdit(null);
      load();
    } catch (err) { toast("error", errText(err, "Could not save.")); } finally { setSaving(false); }
  }
  async function remove(h: Homework) {
    if (!(await confirm({ title: "Delete this homework?", message: h.title, confirmLabel: "Delete", danger: true }))) return;
    try { await api.del(`/academics/homework/${h.id}/`); load(); toast("success", "Deleted."); } catch (err) { toast("error", errText(err, "Could not delete (you can only delete homework you set).")); }
  }

  if (!ref) return <PageLoading icon="clipboard" title="Homework" sub="Set homework for a class. Students tick it (50%); you check it at school and approve it (100%)." rows={4} />;
  if (ref.classes.length === 0) return (<><PageHeader icon="clipboard" title="Homework" /><EmptyState icon="layers" title="No classes yet" text={isAdmin ? "Create classes and subjects first." : "Ask the Super Admin to set up classes and subjects."} /></>);

  return (
    <>
      <PageHeader icon="clipboard" title="Homework" sub="Set homework for a class. Students tick it (50%); you check it at school and approve it (100%)." actions={<button type="button" className="btn btn-primary btn-sm" disabled={subjects.length === 0} onClick={() => setEdit({ subject: subjects[0]?.id, start_date: todayISO(), due_date: todayISO(), title: "", details: "" })}><Icon name="plus" size={16} /> Set homework</button>} />
      <div className="toolbar">
        <div className="field-inline" style={{ flex: "1 1 260px" }}><label htmlFor="hwClass">Class</label>
          <Select id="hwClass" value={cid} onChange={(e) => setClassId(e.target.value)}>{ref.classes.map((c) => <option key={c.id} value={c.id}>{classLabel(c, ref.sessions)}</option>)}</Select></div>
      </div>
      {items === null ? <Skeleton rows={4} /> : sorted.length === 0 ? (
        <EmptyState icon="clipboard" title="No homework for this class" text={subjects.length === 0 ? "This class has no subjects yet." : "Use “Set homework” to add the first task."} />
      ) : (
        <div className="list">
          {sorted.map((h) => {
            const due = dueLabel(h);
            const pct = classPercent(h);
            const wait = waiting(h);
            return (
              <div key={h.id} className="row-link" style={{ alignItems: "flex-start" }}>
                <span className="row-main" style={{ whiteSpace: "normal" }}>
                  <strong style={{ whiteSpace: "normal" }}>{h.title}</strong>
                  <span style={{ whiteSpace: "normal" }}>{h.subject_name} · {windowText(h)} · {due.text}{h.created_by_name ? ` · ${h.created_by_name}` : ""}</span>
                  <span style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, marginTop: 6 }}><span className="pct-bar tone-good" style={{ flex: 1, maxWidth: 220 }}><i style={{ width: `${pct}%` }} /></span>{h.approved ?? 0} approved · {h.submitted ?? 0} ticked of {h.class_size ?? 0}{(isAdmin || h.created_by === user?.id) && <button type="button" className={wait ? "btn btn-outline btn-sm" : "link-btn"} onClick={() => setWho({ id: h.id, title: h.title })}>{wait ? `Check & approve (${wait} waiting)` : "Check & approve"}</button>}</span>
                </span>
                <button type="button" className="icon-btn" onClick={() => setEdit(h)} aria-label="Edit"><Icon name="edit" size={17} /></button>
                <button type="button" className="icon-btn danger" onClick={() => remove(h)} aria-label="Delete"><Icon name="trash" size={17} /></button>
              </div>
            );
          })}
        </div>
      )}
      <Modal open={edit !== null} title={edit?.id ? "Edit homework" : "Set homework"} onClose={() => setEdit(null)} footer={<><button type="button" className="btn btn-ghost btn-sm" onClick={() => setEdit(null)}>Cancel</button><button type="submit" form="hw-form" className="btn btn-primary btn-sm" disabled={saving || !edit?.title?.trim()}>{saving ? "Saving…" : "Save"}</button></>}>
        {edit && (
          <form id="hw-form" onSubmit={save} className="stack" style={{ gap: 14 }}>
            <div className="form-field"><label htmlFor="hwSub">Subject</label><Select id="hwSub" value={edit.subject} onChange={(e) => setEdit({ ...edit, subject: e.target.value })}>{subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></div>
            <div className="form-grid">
              <div className="form-field"><label htmlFor="hwStart">Start date</label><DateField id="hwStart" value={edit.start_date ?? ""} required onChange={(v) => setEdit({ ...edit, start_date: v, due_date: edit.due_date && edit.due_date < v ? v : edit.due_date })} /></div>
              <div className="form-field"><label htmlFor="hwDue">End date</label><DateField id="hwDue" value={edit.due_date ?? ""} min={edit.start_date ?? undefined} required onChange={(v) => setEdit({ ...edit, due_date: v })} /></div>
            </div>
            <p className="modal-text" style={{ fontSize: 13 }}>Students can tick this homework as done only from the start date to the end date. After the end date it is locked: unfinished work shows as “Missed”.</p>
            <div className="form-field"><label htmlFor="hwTitle">Title</label><input id="hwTitle" value={edit.title ?? ""} maxLength={200} onChange={(e) => setEdit({ ...edit, title: e.target.value })} required /></div>
            <div className="form-field"><label htmlFor="hwDetails">Details (optional)</label><textarea id="hwDetails" rows={4} value={edit.details ?? ""} maxLength={2000} onChange={(e) => setEdit({ ...edit, details: e.target.value })} /></div>
          </form>
        )}
      </Modal>
      <ReviewModal target={who} noun="homework" onClose={() => setWho(null)} onChanged={load} />
    </>
  );
}
