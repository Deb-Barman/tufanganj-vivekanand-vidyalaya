import type { WorkStatus } from "../../types/api";

/** The shared rules for "homework" and "projects": a student's tick is 50 %, the teacher's approval makes it 100 %. */
export interface Tickable {
  status: WorkStatus | null;
  phase: "upcoming" | "open" | "closed";
  can_tick: boolean;
}
export type Noun = "homework" | "project";

export const stateOf = (w: { status: WorkStatus | null; done?: boolean | null }): WorkStatus => w.status ?? (w.done ? "submitted" : "none");
export const progressOf = (s: WorkStatus) => (s === "approved" ? 100 : s === "submitted" ? 50 : 0);
export const averageProgress = (items: { status: WorkStatus | null; done?: boolean | null }[]) =>
  items.length ? Math.round(items.reduce((sum, w) => sum + progressOf(stateOf(w)), 0) / items.length) : 0;

/** What a tap on the circle does, or why it cannot do anything. */
export function nextTick(w: Tickable, noun: Noun, ends: string): { to: WorkStatus } | { say: string } {
  const s = stateOf(w);
  if (s === "approved") return { say: `Your teacher approved this ${noun}: 100 % done. It is final.` };
  if (!w.can_tick) {
    if (w.phase === "closed") return { say: s === "submitted" ? `The ${noun} is closed. You ticked it, now it waits for your teacher to check it.` : `The ${noun} ended on ${ends}, so it is locked.` };
    return { say: `This ${noun} has not started yet.` };
  }
  return { to: s === "none" ? "submitted" : "none" };
}

/** The pill next to a finished-or-ticked item, so the percentage is never a guess. */
export function stateNote(s: WorkStatus) {
  if (s === "approved") return { text: "100% ✅ Approved", tone: "good" as const };
  if (s === "submitted") return { text: "50% · waiting for teacher", tone: "warn" as const };
  return null;
}

/** Staff list line: how far the class is. Ticked students are worth 50 %, approved ones 100 %. */
export const classPercent = (w: { submitted: number | null; approved: number | null; class_size: number | null }) => {
  const size = w.class_size ?? 0, ticked = w.submitted ?? 0, ok = w.approved ?? 0;
  return size ? Math.round(((ticked - ok) * 50 + ok * 100) / size) : 0;
};
export const waiting = (w: { submitted: number | null; approved: number | null }) => Math.max(0, (w.submitted ?? 0) - (w.approved ?? 0));

