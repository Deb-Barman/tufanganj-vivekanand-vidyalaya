/** Pure spreadsheet logic for the import sheet (no React, no DOM): selection, auto fill, sorting, text tools. */

export type Cell = { r: number; c: number };
export type Rect = { r1: number; c1: number; r2: number; c2: number };

export const rectOf = (a: Cell, b: Cell): Rect => ({ r1: Math.min(a.r, b.r), c1: Math.min(a.c, b.c), r2: Math.max(a.r, b.r), c2: Math.max(a.c, b.c) });
export const isMulti = (x: Rect) => x.r1 !== x.r2 || x.c1 !== x.c2;
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const blank = (row: string[]) => row.every((c) => !c.trim());

/** Index of the last row that has anything typed in it, or -1. */
export function lastFilled(grid: string[][]): number {
  let i = grid.length - 1;
  while (i >= 0 && blank(grid[i])) i--;
  return i;
}

/** Copy-on-write cell setter: only rows that really change get a new array (so React re-renders only those). */
export function writeCells(grid: string[][], cells: [number, number, string][]): string[][] {
  let next = grid;
  for (const [r, c, v] of cells) {
    if (!next[r] || next[r][c] === v) continue;
    if (next === grid) next = grid.slice();
    if (next[r] === grid[r]) next[r] = grid[r].slice();
    next[r][c] = v;
  }
  return next;
}

export const mapRect = (grid: string[][], x: Rect, fn: (v: string, r: number, c: number) => string) =>
  writeCells(grid, range(x.r1, x.r2).flatMap((r) => range(x.c1, x.c2).map((c): [number, number, string] => [r, c, fn(grid[r]?.[c] ?? "", r, c)])));

/** Tab-separated text, the format Excel and Google Sheets put on the clipboard. */
export function toTsv(grid: string[][], x: Rect): string {
  const special = x.c1 === x.c2 ? /[\t\n",;]/ : /[\t\n]|^"/; // a one-column block has no tab, so protect its commas
  return range(x.r1, x.r2)
    .map((r) => range(x.c1, x.c2).map((c) => {
      const v = grid[r]?.[c] ?? "";
      return special.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
    }).join("\t"))
    .join("\n");
}

/** Pasting into a selection bigger than the copied block repeats the block, like Excel. */
export function tile(block: string[][], x: Rect): string[][] {
  const h = block.length, w = Math.max(...block.map((l) => l.length));
  const rows = x.r2 - x.r1 + 1, cols = x.c2 - x.c1 + 1;
  if (rows % h || cols % w || (rows === h && cols === w)) return block;
  return Array.from({ length: rows }, (_, i) => Array.from({ length: cols }, (_, j) => block[i % h][j % w] ?? ""));
}

/* ───────────── auto fill ───────────── */

const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"];
const WEEK = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

type Series = { start: number; step: number; show: (n: number) => string };
export type FillMode = "auto" | "copy" | "series";

const sameStep = (n: number[]) => n.every((v, i) => i < 2 || v - n[i - 1] === n[1] - n[0]);
const pad = (n: number, w: number) => String(n).padStart(w, "0");

/** Reads the source cells as a series; `defaultStep` is used when there is only one cell. */
function detect(src: string[]): (Series & { single: number; autoSingle: boolean }) | null {
  const one = src.length === 1;
  const make = (nums: number[], single: number, autoSingle: boolean, show: (n: number) => string) =>
    sameStep(nums) ? { start: nums[nums.length - 1], step: one ? single : nums[1] - nums[0], single, autoSingle, show } : null;

  if (src.every((v) => /^-?\d{1,12}(\.\d+)?$/.test(v) && !/^-?0\d/.test(v))) {
    const places = Math.max(...src.map((v) => v.split(".")[1]?.length ?? 0));
    return make(src.map(Number), 1, false, (n) => n.toFixed(places));
  }
  const dates = src.map((v) => /^(\d{4})-(\d\d)-(\d\d)$/.exec(v) ?? /^(\d\d)([/.-])(\d\d)\2(\d{4})$/.exec(v));
  if (dates.every(Boolean)) {
    const iso = /^\d{4}/.test(src[0]);
    const sep = iso ? "-" : dates[0]![2];
    const days = dates.map((m) => (iso ? Date.UTC(+m![1], +m![2] - 1, +m![3]) : Date.UTC(+m![4], +m![3] - 1, +m![1])) / 864e5);
    return make(days, 1, true, (n) => {
      const d = new Date(n * 864e5), y = d.getUTCFullYear(), mo = pad(d.getUTCMonth() + 1, 2), day = pad(d.getUTCDate(), 2);
      return iso ? `${y}-${mo}-${day}` : [day, mo, y].join(sep);
    });
  }
  const times = src.map((v) => /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(v));
  if (times.every(Boolean)) {
    return make(times.map((m) => +m![1] * 60 + +m![2]), 60, false, (n) => {
      const t = ((n % 1440) + 1440) % 1440;
      return `${pad(Math.floor(t / 60), 2)}:${pad(t % 60, 2)}`;
    });
  }
  for (const [list, auto] of [[WEEK, true], [MONTHS, true]] as const) {
    const at = src.map((v) => list.findIndex((x) => x.toLowerCase() === v.toLowerCase()));
    if (at.every((i) => i >= 0)) {
      const nums = at.map((i, k) => (k && i < at[k - 1] ? i + list.length : i));
      return make(nums, 1, auto, (n) => list[((n % list.length) + list.length) % list.length]);
    }
  }
  const cls = src.map((v) => /^(class )([IVX]+)$/i.exec(v));
  if (cls.every(Boolean)) {
    const at = cls.map((m) => ROMAN.indexOf(m![2].toUpperCase()));
    if (at.every((i) => i >= 0)) return make(at, 1, false, (n) => cls[0]![1] + ROMAN[Math.max(0, Math.min(ROMAN.length - 1, n))]);
  }
  if (src.some((v) => /^\d{4}-\d{2,4}$/.test(v))) return null; // a session such as 2026-2027 is copied, not counted
  const tail = src.map((v) => /^(.*\D)(\d{1,9})$/.exec(v) ?? /^()(0\d{0,8})$/.exec(v));
  if (tail.every(Boolean) && tail.every((m) => m![1] === tail[0]![1])) {
    const width = tail[0]![2].startsWith("0") ? tail[0]![2].length : 0;
    return make(tail.map((m) => +m![2]), 1, true, (n) => tail[0]![1] + pad(Math.max(0, n), width));
  }
  return null;
}

/**
 * The `count` values that follow `src`. "auto" behaves like Excel (a lone number or class is copied,
 * a lone date / weekday / "Hall 1" counts up, two or more values continue their pattern).
 * For filling upwards or leftwards pass `src` reversed.
 */
export function fillValues(src: string[], count: number, mode: FillMode = "auto"): string[] {
  const repeat = () => Array.from({ length: count }, (_, i) => src[i % src.length]);
  if (mode === "copy" || src.some((v) => !v.trim())) return repeat();
  const s = detect(src);
  if (!s || (mode === "auto" && src.length === 1 && !s.autoSingle)) return repeat();
  return Array.from({ length: count }, (_, i) => s.show(s.start + s.step * (i + 1)));
}

/** Drag-fill: extend the selection `from` until it covers `to` (one direction only, the larger movement wins). */
export function fillTarget(from: Rect, to: Cell): Rect | null {
  const down = to.r - from.r2, up = from.r1 - to.r, right = to.c - from.c2, left = from.c1 - to.c;
  const best = Math.max(down, up, right, left);
  if (best <= 0) return null;
  if (best === down) return { ...from, r1: from.r2 + 1, r2: to.r };
  if (best === up) return { ...from, r1: to.r, r2: from.r1 - 1 };
  if (best === right) return { ...from, c1: from.c2 + 1, c2: to.c };
  return { ...from, c1: to.c, c2: from.c1 - 1 };
}

export function applyFill(grid: string[][], from: Rect, target: Rect, mode: FillMode): string[][] {
  const vertical = target.c1 === from.c1 && target.c2 === from.c2 && (target.r1 > from.r2 || target.r2 < from.r1);
  const back = vertical ? target.r2 < from.r1 : target.c2 < from.c1;
  const writes: [number, number, string][] = [];
  const lanes = vertical ? range(from.c1, from.c2) : range(from.r1, from.r2);
  for (const lane of lanes) {
    const along = vertical ? range(from.r1, from.r2) : range(from.c1, from.c2);
    const src = along.map((i) => (vertical ? grid[i][lane] : grid[lane][i]));
    const dest = vertical ? range(target.r1, target.r2) : range(target.c1, target.c2);
    if (back) { src.reverse(); dest.reverse(); }
    fillValues(src, dest.length, mode).forEach((v, k) => writes.push(vertical ? [dest[k], lane, v] : [lane, dest[k], v]));
  }
  return writeCells(grid, writes);
}

/* ───────────── whole-sheet tools ───────────── */

/** "Class IX" must sort after "Class V", and 12/01/2026 after 05/12/2025. */
function sortKey(v: string): string {
  const cls = /^class ([ivx]+)$/i.exec(v);
  if (cls) return `class ${pad(ROMAN.indexOf(cls[1].toUpperCase()) + 1, 2)}`;
  const d = /^(\d\d)[/.-](\d\d)[/.-](\d{4})$/.exec(v);
  return d ? `${d[3]}-${d[2]}-${d[1]}` : v;
}

/** Sorts the filled rows by one column; empty cells and empty rows stay at the bottom. */
export function sortRows(grid: string[][], c: number, dir: 1 | -1): string[][] {
  const rows = grid.filter((r) => !blank(r));
  rows.sort((a, b) => {
    const x = a[c].trim(), y = b[c].trim();
    if (!x || !y) return x ? -1 : y ? 1 : 0;
    return dir * sortKey(x).localeCompare(sortKey(y), undefined, { numeric: true, sensitivity: "base" });
  });
  return [...rows, ...grid.filter(blank)];
}

export function removeDuplicates(grid: string[][]): { grid: string[][]; removed: number } {
  const seen = new Set<string>();
  const next = grid.filter((r) => {
    if (blank(r)) return true;
    const k = JSON.stringify(r.map((c) => c.trim().toLowerCase()));
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { grid: next, removed: grid.length - next.length };
}

export type CaseKind = "upper" | "lower" | "title" | "trim";
export function changeCase(v: string, kind: CaseKind): string {
  const t = v.replace(/\s+/g, " ").trim();
  if (kind === "upper") return t.toUpperCase();
  if (kind === "lower") return t.toLowerCase();
  if (kind === "trim") return t;
  // Roman numerals stay capital: "class xi" -> "Class XI".
  return t.toLowerCase().replace(/[\p{L}\p{M}]+/gu, (w) => (/^(ii|iii|iv|vi|vii|viii|ix|xi|xii)$/.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)));
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function findCells(grid: string[][], q: string): Cell[] {
  const t = q.toLowerCase();
  return t ? grid.flatMap((row, r) => row.flatMap((v, c) => (v.toLowerCase().includes(t) ? [{ r, c }] : []))) : [];
}
export const replaceIn = (v: string, find: string, put: string) => v.replace(new RegExp(escapeRe(find), "gi"), () => put);

/** Count / sum / average of the selected cells, like Excel's status bar. */
export function stats(grid: string[][], x: Rect) {
  const values = range(x.r1, x.r2).flatMap((r) => range(x.c1, x.c2).map((c) => grid[r]?.[c]?.trim() ?? "")).filter(Boolean);
  const nums = values.filter((v) => /^-?\d+(\.\d+)?$/.test(v)).map(Number);
  const sum = nums.reduce((a, b) => a + b, 0);
  return { count: values.length, numbers: nums.length, sum: +sum.toFixed(2), avg: nums.length ? +(sum / nums.length).toFixed(2) : 0 };
}

/** "Aarav Kumar Sen" -> aarav.sen, aaravsen, aarav.sen2 … skipping names already taken. */
export function usernamesFor(fullName: string, taken: Set<string>): string[] {
  const parts = fullName.normalize("NFKD").toLowerCase().replace(/[^a-z0-9 ]/g, "").split(" ").filter(Boolean);
  if (!parts.length) return [];
  const first = parts[0], last = parts.length > 1 ? parts[parts.length - 1] : "";
  const bases = [last ? `${first}.${last}` : first, `${first}${last}`, last ? `${first[0]}.${last}` : `${first}.tvv`].filter((b) => b.length >= 3);
  if (!bases.length) bases.push(`${first}.tvv`);
  const out: string[] = [];
  for (const b of bases) {
    let u = b;
    for (let n = 2; taken.has(u); n++) u = `${b}${n}`;
    if (!out.includes(u)) out.push(u);
  }
  return out;
}
