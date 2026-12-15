import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api";
import type { HomeworkCompletionRow, WorkStatus } from "../../types/api";
import { stateOf } from "./workState";
import type { Noun, Tickable } from "./workState";
import { Icon, Modal, Skeleton, StatusPill, errText, fmtDate, useUI } from "./kitExports";
import "./work-progress.css";

/** The circle a student taps: empty (0 %), half (50 %, waiting for the teacher) or full green (100 %). */
export function ProgressTick({ work, onTap }: { work: Tickable; onTap: () => void }) {
  const s = stateOf(work);
  const locked = s === "approved" || !work.can_tick;
  const label = s === "approved" ? "100 % done, approved by your teacher" : s === "submitted" ? (locked ? "50 % done, waiting for your teacher" : "50 % done, waiting for your teacher. Tap to undo") : locked ? (work.phase === "closed" ? "Locked: the end date has passed" : "Locked: not started yet") : "Mark as done";
  return (
    <button type="button" className={`icon-btn wp-tick${s === "approved" ? " full" : s === "submitted" ? " half" : ""}${locked ? " locked" : ""}`} onClick={onTap} aria-pressed={s !== "none"} aria-disabled={locked} aria-label={label} title={label}>
      <Icon name={locked && s === "none" ? "lock" : "check"} size={18} />
    </button>
  );
}

/** Small "Ticked → Approved" hint under a title. */
export function Steps({ s }: { s: WorkStatus }) {
  return (
    <span className="wp-steps" aria-hidden="true">
      <span className={s !== "none" ? "ok" : ""}><b>{s !== "none" ? "✓" : "○"}</b> You ticked it (50%)</span>
      <span className={s === "approved" ? "ok" : s === "submitted" ? "on" : ""}><b>{s === "approved" ? "✓" : "○"}</b> Teacher approves (100%)</span>
    </span>
  );
}

/* ───────── the teacher's checking list ───────── */

type Filter = "all" | "waiting" | "approved" | "none";
interface Payload { title: string; class_name: string; students: HomeworkCompletionRow[] }
type Action = "approve" | "unapprove" | "send_back";

/**
 * "Check & approve": the teacher matches the ticks with what was really handed in at school.
 * Approve → 100 %. Undo → back to 50 %. Send back → the tick is removed and the student must tick again.
 */
export function ReviewModal({ target, noun, onClose, onChanged }: { target: { id: string; title: string } | null; noun: Noun; onClose: () => void; onChanged: () => void }) {
  const { toast, confirm } = useUI();
  const base = `/academics/${noun === "homework" ? "homework" : "projects"}/${target?.id}`;
  const [data, setData] = useState<Payload | null>(null);
  const [filter, setFilter] = useState<Filter>("waiting");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!target) return;
    let alive = true;
    // oxlint-disable-next-line react/set-state-in-effect
    setData(null);
    api.get<Payload>(`${base}/completions/`).then((d) => alive && setData(d)).catch((e) => { if (alive) { toast("error", errText(e, "Could not load the list.")); onClose(); } });
    return () => { alive = false; };
  }, [target, base, toast, onClose]);

  const act = useCallback(async (action: Action, ids: string[], doneText: string) => {
    setBusy(true);
    try {
      const res = await api.post<{ changed: number; students: HomeworkCompletionRow[] }>(`${base}/review/`, { action, students: ids });
      setData((d) => (d ? { ...d, students: res.students } : d));
      toast("success", res.changed ? doneText : "Nothing changed.");
      onChanged();
    } catch (e) { toast("error", errText(e, "Could not save.")); } finally { setBusy(false); }
  }, [base, toast, onChanged]);

  const rows = useMemo(() => {
    const order = { submitted: 0, none: 1, approved: 2 } as const;
    return [...(data?.students ?? [])]
      .filter((r) => filter === "all" || (filter === "waiting" ? r.status === "submitted" : r.status === filter))
      .sort((a, b) => order[a.status] - order[b.status] || a.full_name.localeCompare(b.full_name));
  }, [data, filter]);
  const count = (s: WorkStatus) => data?.students.filter((r) => r.status === s).length ?? 0;
  const pending = data?.students.filter((r) => r.status === "submitted").map((r) => r.student) ?? [];

  async function approveAll() {
    if (!(await confirm({ title: `Approve ${pending.length} student${pending.length === 1 ? "" : "s"}?`, message: `Only do this if you checked that all of them really handed in the ${noun} at school. They will each get 100 %.`, confirmLabel: "Approve all" }))) return;
    void act("approve", pending, `Approved ${pending.length}.`);
  }
  async function sendBack(r: HomeworkCompletionRow) {
    if (!(await confirm({ title: `Send back ${r.full_name}?`, message: `Their tick is removed (0 %) and they have to tick it again after handing it in.`, confirmLabel: "Send back", danger: true }))) return;
    void act("send_back", [r.student], "Sent back.");
  }

  const pill = (r: HomeworkCompletionRow) => r.status === "approved" ? <StatusPill tone="good">100% ✅</StatusPill> : r.status === "submitted" ? <StatusPill tone="warn">50% · ticked</StatusPill> : <StatusPill tone="muted">0% · not ticked</StatusPill>;
  const tabs: [Filter, string, number][] = [["waiting", "Waiting", count("submitted")], ["none", "Not ticked", count("none")], ["approved", "Approved", count("approved")], ["all", "All", data?.students.length ?? 0]];

  return (
    <Modal open={target !== null} title={target ? `Check & approve — ${target.title}` : "Check & approve"} onClose={onClose} footer={<button type="button" className="btn btn-primary btn-sm" onClick={onClose}>Close</button>}>
      {data === null ? <Skeleton rows={4} /> : data.students.length === 0 ? <p className="modal-text">No students are assigned to this class yet.</p> : (
        <>
          <p className="modal-text" style={{ fontSize: 13 }}>A student's tick is only <b>50%</b>. Check that the {noun} was really handed in at school, then tap <b>Approve</b> to make it <b>100%</b>.</p>
          <div className="wp-review-top">
            <button type="button" className="btn btn-primary btn-sm" disabled={busy || pending.length === 0} onClick={() => void approveAll()}><Icon name="checkCircle" size={16} /> Approve all waiting ({pending.length})</button>
          </div>
          <div className="wp-filter" role="group" aria-label="Show">
            {tabs.map(([key, label, n]) => <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>{label} · {n}</button>)}
          </div>
          {rows.length === 0 ? <p className="modal-text">{filter === "waiting" ? "Nobody is waiting for approval." : "Nobody here."}</p> : (
            <div className="list">
              {rows.map((r) => (
                <div key={r.student} className="row-link wp-row">
                  <span className="row-main"><strong>{r.full_name}</strong><span>{r.roll_number ? `Roll ${r.roll_number}` : "No roll number"}{r.completed_at ? ` · ticked ${fmtDate(r.completed_at)}` : ""}{r.approved_at ? ` · approved ${fmtDate(r.approved_at)}${r.approved_by_name ? ` by ${r.approved_by_name}` : ""}` : ""}</span></span>
                  {pill(r)}
                  <span className="wp-actions">
                    {r.status !== "approved" && <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => void act("approve", [r.student], `${r.full_name} approved (100%).`)}>Approve</button>}
                    {r.status === "approved" && <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void act("unapprove", [r.student], "Back to 50%.")}>Undo</button>}
                    {r.status === "submitted" && <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void sendBack(r)}>Send back</button>}
                  </span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
