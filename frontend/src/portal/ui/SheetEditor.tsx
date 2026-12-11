import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, ClipboardEvent, Dispatch, FocusEvent, KeyboardEvent, MouseEvent, PointerEvent as ReactPointerEvent, ReactNode, SetStateAction } from "react";
import { api } from "../../lib/api";
import type { ImportColumn } from "../../types/api";
import { Icon } from "./icons";
import { useUI } from "./kitHelpers";
import { SuggestBox } from "./SuggestBox";
import { applyFill, changeCase, fillTarget, findCells, isMulti, lastFilled, mapRect, rectOf, removeDuplicates, replaceIn, sortRows, stats, tile, toTsv, usernamesFor, writeCells } from "./sheetEngine";
import type { CaseKind, Cell, FillMode, Rect } from "./sheetEngine";
import { blankRow, csvCell, dropHeaderLine, isBlankRow, parsePasted, pasteInto, saveBlob } from "./sheetHelpers";
import type { Grid } from "./sheetHelpers";
import { canonical, looksUnknown, optionsFor, rank } from "./sheetSuggest";
import type { SuggestData } from "./sheetSuggest";
import "./bulk-sheet.css";

export type SheetProblems = Map<number, { errors: string[]; warnings: string[] }>;

const letter = (c: number) => String.fromCharCode(65 + c);
const NUMERIC = new Set(["roll_number", "period", "full_marks"]);
const NO_DATA: SuggestData = {};

interface RowProps {
  idx: number;
  cells: string[];
  columns: ImportColumn[];
  keys: string[];
  kind: string;
  data: SuggestData;
  placeholders: string[] | null;
  problem: { errors: string[]; warnings: string[] } | undefined;
  /* Column numbers; -1 = not in this row. Plain numbers, so an untouched row is not re-rendered. */
  from: number;
  to: number;
  active: number;
  fillFrom: number;
  fillTo: number;
  handle: number;
  picking: boolean;
}

/** One sheet line. Events are handled once on the table, so the row takes data only and stays fast on a phone. */
const SheetRow = memo(function SheetRow({ idx, cells, columns, keys, kind, data, placeholders, problem, from, to, active, fillFrom, fillTo, handle, picking }: RowProps) {
  const bad = !!problem?.errors.length;
  return (
    <>
      <tr className={bad ? "bad" : problem?.warnings.length ? "warn" : ""}>
        <th scope="row" className={`sh-n${from >= 0 ? " on" : ""}`} data-row={idx} title="Select row">{idx + 1}</th>
        {columns.map((col, c) => {
          const unknown = looksUnknown({ kind, keys, grid: [cells], r: 0, c, data });
          const cls = [c >= from && c <= to ? "sel" : "", c === active ? "act" : "", c >= fillFrom && c <= fillTo ? "fill" : "", unknown ? "unknown" : ""].join(" ").trim();
          return (
            <td key={col.key} className={cls || undefined} data-r={idx} data-c={c}>
              <input
                value={cells[c] ?? ""}
                data-r={idx}
                data-c={c}
                placeholder={placeholders?.[c] ?? ""}
                aria-label={`${col.label}, row ${idx + 1}`}
                aria-invalid={bad || undefined}
                title={unknown ? "No match in the school records. Check the spelling." : undefined}
                readOnly={picking}
                inputMode={picking ? "none" : undefined}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="next"
                onChange={noop /* handled by the table */}
              />
              {c === handle && <span className="sh-handle" data-fill aria-hidden="true" title="Drag to auto fill. Double-click to fill down." />}
            </td>
          );
        })}
        <td className="sh-x"><button type="button" className="icon-btn" tabIndex={-1} data-remove={idx} aria-label={`Remove row ${idx + 1}`}><Icon name="x" size={15} /></button></td>
      </tr>
      {problem && (
        <tr className="sh-msg">
          <td colSpan={columns.length + 2}>
            {problem.errors.map((m) => <span key={m} className="e">{m}</span>)}
            {problem.warnings.map((m) => <span key={m} className="w">{m}</span>)}
          </td>
        </tr>
      )}
    </>
  );
});
function noop() {}

function Tool({ label, onClick, disabled, on, title }: { label: ReactNode; onClick: () => void; disabled?: boolean; on?: boolean; title?: string }) {
  return <button type="button" className={`sh-tool${on ? " on" : ""}`} onClick={onClick} disabled={disabled} aria-pressed={on} title={title}>{label}</button>;
}

export interface SheetEditorProps {
  kind: string;
  columns: ImportColumn[];
  example?: Record<string, string>;
  grid: Grid;
  setGrid: Dispatch<SetStateAction<Grid>>;
  problems: SheetProblems;
  setProblems: Dispatch<SetStateAction<SheetProblems>>;
  maxRows: number;
  disabled?: boolean;
  onCheck: () => void;
}

/** A spreadsheet inside the page: suggestions, auto fill, selection, copy/paste, undo and more, then "Check data". */
export function SheetEditor({ kind, columns, example, grid, setGrid, problems, setProblems, maxRows, disabled, onCheck }: SheetEditorProps) {
  const { confirm } = useUI();
  const box = useRef<HTMLDivElement>(null);
  const [note, setNote] = useState("");
  const [pasteBox, setPasteBox] = useState("");
  const [sel, setSel] = useState<{ a: Cell; f: Cell } | null>(null);
  const [sug, setSug] = useState<{ open: boolean; typed: boolean; pick: number | null }>({ open: false, typed: false, pick: null });
  const [picking, setPicking] = useState(false);
  const [full, setFull] = useState(false);
  const [preview, setPreview] = useState<Rect | null>(null);
  const [lastFill, setLastFill] = useState<{ from: Rect; to: Rect } | null>(null);
  const [find, setFind] = useState<{ q: string; put: string; at: number } | null>(null);
  const [depth, setDepth] = useState({ undo: 0, redo: 0 });
  const [loaded, setLoaded] = useState<SuggestData | null>(null);
  const [offline, setOffline] = useState(false);
  const data = loaded ?? NO_DATA;

  const cols = columns.length;
  const keys = useMemo(() => columns.map((c) => c.key), [columns]);
  const labels = useMemo(() => columns.map((c) => c.label), [columns]);
  const placeholders = useMemo(() => (example ? columns.map((c) => example[c.key] ?? "") : null), [example, columns]);
  const filled = useMemo(() => grid.filter((r) => !isBlankRow(r)).length, [grid]);
  const accounts = kind === "students" || kind === "teachers";

  /* The latest grid, readable from event handlers; plus the undo / redo stacks. */
  const gridRef = useRef(grid);
  useLayoutEffect(() => { gridRef.current = grid; }, [grid]);
  const past = useRef<Grid[]>([]);
  const future = useRef<Grid[]>([]);
  const lastTag = useRef("");
  const clip = useRef("");
  const keepSel = useRef(false);

  useEffect(() => {
    let alive = true;
    api.get<SuggestData>(`/imports/${kind}/suggest/`).then((d) => alive && setLoaded(d), () => alive && setOffline(true));
    return () => { alive = false; };
  }, [kind]);

  /* Rows can disappear (delete, undo, import), so the selection is clamped every time it is used. */
  const clamp = (p: Cell): Cell => ({ r: Math.min(p.r, grid.length - 1), c: Math.min(p.c, cols - 1) });
  const a = sel && grid.length ? clamp(sel.a) : null;
  const rect = sel && a ? rectOf(a, clamp(sel.f)) : null;
  const multi = !!rect && isMulti(rect);
  const value = a ? grid[a.r][a.c] : "";

  /* ───────── changing the grid ───────── */
  function show(prev: Grid, next: Grid) {
    gridRef.current = next;
    setGrid(next);
    // A message stays only while its row is untouched.
    setProblems((p) => {
      if (!p.size) return p;
      if (next.length !== prev.length) return new Map();
      const left = new Map([...p].filter(([i]) => next[i] === prev[i]));
      return left.size === p.size ? p : left;
    });
    setDepth({ undo: past.current.length, redo: future.current.length });
  }
  /** Every change goes through here. Changes with the same tag (typing in one cell) undo in one step. */
  function apply(next: Grid, tag = "") {
    const prev = gridRef.current;
    if (next === prev) return;
    if (!tag || tag !== lastTag.current) {
      past.current.push(prev);
      if (past.current.length > 100) past.current.shift();
    }
    future.current = [];
    lastTag.current = tag;
    if (tag !== "fill") setLastFill(null);
    show(prev, next);
  }
  function step(back: boolean) {
    const [source, target] = back ? [past.current, future.current] : [future.current, past.current];
    const next = source.pop();
    if (!next) return;
    target.push(gridRef.current);
    lastTag.current = "";
    setLastFill(null);
    setSug((s) => ({ ...s, open: false }));
    show(gridRef.current, next);
  }

  const closeSug = () => setSug((s) => (s.open ? { ...s, open: false } : s));
  const input = (r: number, c: number) => box.current?.querySelector<HTMLInputElement>(`input[data-r="${r}"][data-c="${c}"]`) ?? null;
  const focusCell = (r: number, c: number) => requestAnimationFrame(() => {
    const el = input(r, c);
    el?.focus();
    el?.select();
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  const select = (from: Cell, to: Cell) => { setSel({ a: from, f: to }); closeSug(); };
  const selectAll = () => select({ r: 0, c: 0 }, { r: Math.max(0, lastFilled(grid)), c: cols - 1 });

  /* ───────── clipboard ───────── */
  const clearCells = () => rect && apply(mapRect(gridRef.current, rect, () => ""));

  function copy(cut: boolean) {
    if (!rect) return;
    clip.current = toTsv(grid, rect);
    navigator.clipboard?.writeText(clip.current).catch(() => { /* our own clipboard still works */ });
    if (cut) clearCells();
    setNote(`${cut ? "Cut" : "Copied"} ${(rect.r2 - rect.r1 + 1) * (rect.c2 - rect.c1 + 1)} cell(s).`);
  }

  function pasteText(text: string, at: Rect) {
    let block = parsePasted(text);
    if (at.r1 === 0 && at.c1 === 0) block = dropHeaderLine(block, labels);
    if (!block.length) return;
    block = tile(block, at);
    const res = pasteInto(gridRef.current, at.r1, at.c1, block, cols, maxRows);
    apply(res.grid);
    select({ r: at.r1, c: at.c1 }, { r: Math.min(res.grid.length, at.r1 + block.length) - 1, c: Math.min(cols, at.c1 + Math.max(...block.map((l) => l.length))) - 1 });
    setNote(res.cut ? `Pasted ${block.length} rows. Only the first ${maxRows} fit in one import.` : `Pasted ${block.length} row${block.length === 1 ? "" : "s"}.`);
  }

  async function pasteButton() {
    if (!rect) return;
    let text = clip.current;
    try { text = (await navigator.clipboard.readText()) || text; } catch { /* permission refused */ }
    if (text) pasteText(text, rect);
    else setNote("The browser did not allow reading the clipboard. Long-press a cell and choose Paste instead.");
  }

  /* ───────── auto fill ───────── */
  function fill(from: Rect, to: Rect, mode: FillMode, again = false) {
    if (!again) lastTag.current = "";
    apply(applyFill(gridRef.current, from, to, mode), "fill");
    setLastFill({ from, to });
    setSel({ a: { r: Math.min(from.r1, to.r1), c: Math.min(from.c1, to.c1) }, f: { r: Math.max(from.r2, to.r2), c: Math.max(from.c2, to.c2) } });
    closeSug();
  }

  /** Ctrl+D / "Fill down": continue the filled top of the selection into its empty part, or copy the top row down. */
  function fillDown(mode?: FillMode) {
    if (!rect) return;
    let from = rect, end = rect.r2;
    if (rect.r2 > rect.r1) {
      let r = rect.r1;
      while (r < rect.r2 && grid[r + 1].slice(rect.c1, rect.c2 + 1).some((v) => v.trim())) r++;
      const gap = r < rect.r2;
      from = { ...rect, r2: gap ? r : rect.r1 };
      mode ??= gap ? "auto" : "copy";
    } else {
      const last = lastFilled(grid);
      end = last > rect.r1 ? last : grid.length - 1;
    }
    if (end > from.r2) fill(from, { ...from, r1: from.r2 + 1, r2: end }, mode ?? "auto");
  }
  const fillRight = () => rect && rect.c2 > rect.c1 && fill({ ...rect, c2: rect.c1 }, { ...rect, c1: rect.c1 + 1 }, "copy");

  /* ───────── rows ───────── */
  function addRows(n: number) {
    apply([...gridRef.current, ...Array.from({ length: Math.min(n, Math.max(0, maxRows - gridRef.current.length)) }, () => blankRow(cols))]);
  }
  function insertRows(copyThem: boolean) {
    if (!rect) return;
    const count = copyThem ? rect.r2 - rect.r1 + 1 : 1;
    if (grid.length + count > maxRows) return setNote(`One import can have ${maxRows} rows.`);
    const add = copyThem ? grid.slice(rect.r1, rect.r2 + 1).map((r) => r.slice()) : [blankRow(cols)];
    const at = copyThem ? rect.r2 + 1 : rect.r1;
    apply([...grid.slice(0, at), ...add, ...grid.slice(at)]);
  }
  function deleteRows(r1: number, r2: number) {
    const left = gridRef.current.filter((_, i) => i < r1 || i > r2);
    apply(left.length ? left : [blankRow(cols)]);
    closeSug();
  }

  /* ───────── smart tools ───────── */
  const sort = (dir: 1 | -1) => a && apply(sortRows(grid, a.c, dir));
  const recase = (how: CaseKind) => rect && apply(mapRect(grid, rect, (v) => changeCase(v, how)));

  function tidy() {
    const work = grid.map((r) => r.slice());
    let fixed = 0;
    work.forEach((row, r) => row.forEach((v, c) => {
      if (!v.trim() || keys[c] === "password" || (accounts && keys[c] === "username")) return;
      const next = canonical(v.replace(/\s+/g, " "), optionsFor({ kind, keys, grid: work, r, c, data }));
      if (next !== v) { row[c] = next; fixed++; }
    }));
    if (fixed) apply(writeCells(grid, work.flatMap((row, r) => row.map((v, c): [number, number, string] => [r, c, v]))));
    setNote(fixed ? `Fixed spelling or spacing in ${fixed} cell${fixed === 1 ? "" : "s"}.` : "Nothing to fix.");
  }

  function makeUsernames() {
    const u = keys.indexOf("username"), n = keys.indexOf("full_name");
    const taken = new Set([...(data.usernames ?? []), ...grid.map((r) => r[u])].map((x) => x.trim().toLowerCase()));
    const writes: [number, number, string][] = [];
    grid.forEach((row, r) => {
      const name = !row[u].trim() ? usernamesFor(row[n], taken)[0] : undefined;
      if (name) { taken.add(name); writes.push([r, u, name]); }
    });
    apply(writeCells(grid, writes));
    setNote(writes.length ? `Made ${writes.length} username${writes.length === 1 ? "" : "s"} from the names.` : "Type full names first. Rows that already have a username are left as they are.");
  }

  function dedupe() {
    const res = removeDuplicates(grid);
    if (res.removed) apply(res.grid);
    setNote(res.removed ? `Removed ${res.removed} repeated row${res.removed === 1 ? "" : "s"}.` : "No repeated rows.");
  }

  function download() {
    const lines = [labels, ...grid.filter((r) => !isBlankRow(r))].map((r) => r.map(csvCell).join(","));
    saveBlob(new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" }), `tvv-${kind}-sheet.csv`);
  }

  /* ───────── find & replace ───────── */
  const matches = useMemo(() => (find ? findCells(grid, find.q) : []), [grid, find]);
  function findNext() {
    if (!find || !matches.length) return;
    const at = (find.at + 1) % matches.length;
    setFind({ ...find, at });
    select(matches[at], matches[at]);
    input(matches[at].r, matches[at].c)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  function replaceAll() {
    if (!find || !matches.length) return;
    apply(writeCells(grid, matches.map(({ r, c }) => [r, c, replaceIn(grid[r][c], find.q, find.put)])));
    setNote(`Replaced in ${matches.length} cell${matches.length === 1 ? "" : "s"}.`);
  }

  /* ───────── suggestions ───────── */
  const options = useMemo(() => {
    if (!sug.open || !a || multi || picking) return [];
    return rank(sug.typed ? value : "", optionsFor({ kind, keys, grid, r: a.r, c: a.c, data }));
  }, [sug.open, sug.typed, a?.r, a?.c, multi, picking, value, grid, kind, keys, data]); // eslint-disable-line react-hooks/exhaustive-deps

  // Enter / Tab accept the first suggestion only when it clearly continues what was typed (never for numbers).
  const first = options[0];
  const prefix = !!first && sug.typed && !!value.trim() && !!a && [first.v, ...(first.also ?? [])].some((v) => v.toLowerCase().startsWith(value.trim().toLowerCase()));
  const hi = sug.pick ?? (prefix && !NUMERIC.has(keys[a!.c]) ? 0 : -1);

  function accept(v: string) {
    if (!a) return;
    apply(writeCells(gridRef.current, [[a.r, a.c, v]]));
    closeSug();
  }
  const anchorAt = a ? `${a.r}:${a.c}` : "";
  const anchor = useCallback(() => {
    const [r, c] = anchorAt.split(":");
    return box.current?.querySelector<HTMLElement>(`td[data-r="${r}"][data-c="${c}"]`) ?? null;
  }, [anchorAt]);

  /* ───────── events (one set for the whole table) ───────── */
  const cellOf = (el: Element | null): Cell | null => {
    const td = el?.closest<HTMLElement>("td[data-r]");
    return td ? { r: Number(td.dataset.r), c: Number(td.dataset.c) } : null;
  };

  function onChange(e: ChangeEvent) {
    const el = e.target as HTMLInputElement;
    const at = cellOf(el);
    if (!at) return;
    apply(writeCells(gridRef.current, [[at.r, at.c, el.value]]), `type:${at.r}:${at.c}`);
    setSel({ a: at, f: at });
    setSug({ open: true, typed: true, pick: null });
  }

  function onFocus(e: FocusEvent) {
    const at = cellOf(e.target);
    if (!at || keepSel.current || (picking && sel)) return;
    lastTag.current = "";
    setSel({ a: at, f: at });
    setSug({ open: !(e.target as HTMLInputElement).value, typed: false, pick: null });
  }

  function onClick(e: MouseEvent) {
    const el = e.target as HTMLElement;
    const remove = el.closest<HTMLElement>("[data-remove]");
    if (remove) return deleteRows(Number(remove.dataset.remove), Number(remove.dataset.remove));
    const row = el.closest<HTMLElement>("th[data-row]");
    const col = el.closest<HTMLElement>("th[data-col]");
    if (row) {
      const r = Number(row.dataset.row);
      select({ r: e.shiftKey && a ? a.r : r, c: 0 }, { r, c: cols - 1 });
    } else if (col) {
      const c = Number(col.dataset.col);
      select({ r: 0, c: e.shiftKey && a ? a.c : c }, { r: Math.max(0, lastFilled(grid)), c });
    } else if (el.closest("th[data-all]")) selectAll();
    else {
      const at = cellOf(el);
      if (at && picking) select(sel?.a ?? at, at);
      else if (at && !grid[at.r][at.c]) setSug((s) => ({ ...s, open: true }));
      return;
    }
    // With a mouse / keyboard, keep a cell focused so Ctrl+C, Delete etc. work. On touch this would open the keyboard.
    if (window.matchMedia("(pointer: fine)").matches) {
      const cell = el.closest<HTMLElement>("th[data-col]") ? input(0, Number(col!.dataset.col)) : input(row ? Number(row.dataset.row) : 0, 0);
      keepSel.current = true;
      cell?.focus({ preventScroll: true });
      keepSel.current = false;
    }
  }

  function onPointerDown(e: ReactPointerEvent) {
    const el = e.target as HTMLElement;
    const handle = el.hasAttribute("data-fill");
    const at = cellOf(el);
    if (!at) return;
    if (!handle && e.shiftKey && a) { e.preventDefault(); return select(a, at); }
    if (!handle && (e.pointerType !== "mouse" || e.button !== 0 || picking)) return; // touch scrolls; use "Select"
    if (handle) { e.preventDefault(); closeSug(); }
    const from = rect;
    let target: Rect | null = null;
    const move = (ev: PointerEvent) => {
      const frame = box.current;
      if (!frame) return;
      const f = frame.getBoundingClientRect();
      frame.scrollBy(ev.clientX > f.right - 30 ? 14 : ev.clientX < f.left + 60 ? -14 : 0, ev.clientY > f.bottom - 30 ? 14 : ev.clientY < f.top + 50 ? -14 : 0);
      const over = cellOf(document.elementFromPoint(ev.clientX, ev.clientY));
      if (!over) return;
      if (handle) { target = from && fillTarget(from, over); setPreview(target); }
      else if (over.r !== at.r || over.c !== at.c || target) {
        target = rectOf(at, over);
        select(at, over);
      }
    };
    const end = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      setPreview(null);
      if (handle && ev.type === "pointerup" && from && target) fill(from, target, "auto");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  function onDoubleClick(e: MouseEvent) {
    if ((e.target as HTMLElement).hasAttribute("data-fill")) fillDown();
  }

  function onCopy(e: ClipboardEvent, cut: boolean) {
    const el = e.target as HTMLInputElement;
    if (!rect || (!multi && el.selectionStart !== el.selectionEnd)) return; // copying part of a text: normal copy
    e.preventDefault();
    clip.current = toTsv(grid, rect);
    e.clipboardData.setData("text/plain", clip.current);
    if (cut) clearCells();
  }

  function onPaste(e: ClipboardEvent) {
    const text = e.clipboardData.getData("text");
    if (!rect || (!multi && !/[\t\n]/.test(text.trim()))) return; // a single value: let the browser paste it
    e.preventDefault();
    closeSug();
    pasteText(text, rect);
  }

  function onKey(e: KeyboardEvent) {
    if (!rect || !a || !sel || e.nativeEvent.isComposing) return;
    const el = e.target as HTMLInputElement;
    const inCell = el.tagName === "INPUT";
    const key = e.key, low = key.toLowerCase();
    const stop = () => { e.preventDefault(); e.stopPropagation(); };
    const allText = inCell && el.selectionStart === 0 && el.selectionEnd === el.value.length;

    if (e.ctrlKey || e.metaKey) {
      if (low === "z") { stop(); step(!e.shiftKey); }
      else if (low === "y") { stop(); step(false); }
      else if (low === "d") { stop(); fillDown(); }
      else if (low === "r" && rect.c2 > rect.c1) { stop(); fillRight(); }
      else if (low === "f" || low === "h") { stop(); setFind((f) => f ?? { q: "", put: "", at: -1 }); }
      else if (low === "a" && (!inCell || allText)) { stop(); selectAll(); }
      return;
    }
    if (options.length) {
      if (key === "Escape") { stop(); return closeSug(); }
      if ((key === "ArrowDown" || key === "ArrowUp") && sug.typed && !e.shiftKey) {
        stop();
        const next = key === "ArrowDown" ? (hi + 1) % options.length : (hi <= 0 ? options.length : hi) - 1;
        return setSug((s) => ({ ...s, pick: next }));
      }
      if ((key === "Enter" || key === "Tab") && hi >= 0) {
        accept(options[hi].v);
        if (key === "Tab") return;
      }
    }
    if (e.altKey && key === "ArrowDown") { stop(); return setSug({ open: true, typed: false, pick: 0 }); }
    if (key === "Escape") {
      if (multi) { stop(); select(a, a); }
      else if (full) { stop(); setFull(false); }
      return;
    }
    if ((key === "Delete" || key === "Backspace") && (multi || !inCell)) { stop(); clearCells(); return; }

    const dir: [number, number] | null = key === "Enter" ? [e.shiftKey ? -1 : 1, 0] : key === "ArrowDown" ? [1, 0] : key === "ArrowUp" ? [-1, 0] : key === "ArrowLeft" ? [0, -1] : key === "ArrowRight" ? [0, 1] : null;
    if (!dir) {
      if (!inCell && key.length === 1) focusCell(a.r, a.c);
      return;
    }
    // Left / right move the text cursor first; they change cell only at the edge of the text.
    if (dir[1] && inCell && !multi && !allText && !(el.selectionStart === el.selectionEnd && el.selectionStart === (dir[1] < 0 ? 0 : el.value.length))) return;
    e.preventDefault();
    const extend = e.shiftKey && key !== "Enter";
    const base = extend ? clamp(sel.f) : a;
    const to = { r: Math.max(0, base.r + dir[0]), c: Math.max(0, Math.min(cols - 1, base.c + dir[1])) };
    if (to.r >= grid.length) {
      if (grid.length >= maxRows || extend) return;
      addRows(1);
    }
    if (extend) {
      select(a, to);
      input(to.r, to.c)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    } else focusCell(to.r, to.c);
  }

  /* ───────── misc ───────── */
  function addFromBox() {
    const rows = dropHeaderLine(parsePasted(pasteBox), labels);
    if (!rows.length) return setNote("Nothing to add. Paste the copied cells first.");
    const res = pasteInto(grid, lastFilled(grid) + 1, 0, rows, cols, maxRows);
    apply(res.grid);
    setNote(res.cut ? `Added ${rows.length} rows. Only the first ${maxRows} fit in one import.` : `Added ${rows.length} row${rows.length === 1 ? "" : "s"}.`);
    setPasteBox("");
  }

  async function clearAll() {
    if (filled > 0 && !(await confirm({ title: "Clear the whole sheet?", message: `${filled} typed row${filled === 1 ? "" : "s"} will be removed.`, confirmLabel: "Clear", danger: true }))) return;
    apply(Array.from({ length: 8 }, () => blankRow(cols)));
    setSel(null);
    setNote("");
  }

  const fillExample = () => {
    if (!example) return;
    const next = grid.slice();
    let at = next.findIndex(isBlankRow);
    if (at < 0) { if (next.length >= maxRows) return; next.push(blankRow(cols)); at = next.length - 1; }
    next[at] = columns.map((c) => example[c.key] ?? "");
    apply(next);
  };

  const info = rect && multi ? stats(grid, rect) : null;
  const none = !rect;
  const column = a ? columns[a.c] : null;

  return (
    <div className={`sh${full ? " full" : ""}`}>
      <p className="bi-lead">Type like in Excel, one record per line. Suggestions appear as you type. <b>Columns marked ✱ are required.</b> Nothing is saved until you check the data and confirm.</p>
      <div className="sh-bar">
        <button type="button" className="btn btn-outline btn-sm" onClick={() => addRows(5)} disabled={grid.length >= maxRows}><Icon name="plus" size={15} /> Add 5 rows</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => addRows(50)} disabled={grid.length >= maxRows}>Add 50</button>
        {example && <button type="button" className="btn btn-ghost btn-sm" onClick={fillExample}>Insert an example row</button>}
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void clearAll()} disabled={filled === 0}>Clear sheet</button>
        <span className="sh-count" aria-live="polite">{filled} row{filled === 1 ? "" : "s"} filled{problems.size ? ` · ${problems.size} need fixing` : ""}</span>
      </div>

      {/* preventDefault keeps the cell focused (and the phone keyboard as it is) while a tool is tapped. */}
      <div className="sh-tools" role="toolbar" aria-label="Sheet tools" onMouseDown={(e) => e.preventDefault()}>
        <span>
          <Tool label="↶ Undo" onClick={() => step(true)} disabled={!depth.undo} title="Ctrl+Z" />
          <Tool label="↷ Redo" onClick={() => step(false)} disabled={!depth.redo} title="Ctrl+Y" />
        </span>
        <span>
          <Tool label="Select" on={picking} onClick={() => { setPicking((p) => !p); closeSug(); (document.activeElement as HTMLElement | null)?.blur(); }} title="Tap a first cell, then the last cell" />
          <Tool label="Copy" onClick={() => copy(false)} disabled={none} title="Ctrl+C" />
          <Tool label="Cut" onClick={() => copy(true)} disabled={none} title="Ctrl+X" />
          <Tool label="Paste" onClick={() => void pasteButton()} disabled={none} title="Ctrl+V" />
          <Tool label="Clear cells" onClick={clearCells} disabled={none} title="Delete" />
        </span>
        <span>
          <Tool label="Fill down" onClick={() => fillDown()} disabled={none} title="Ctrl+D" />
          <Tool label="Fill series" onClick={() => fillDown("series")} disabled={none} title="1, 2, 3…" />
          <Tool label="Fill right" onClick={fillRight} disabled={!rect || rect.c1 === rect.c2} title="Ctrl+R" />
        </span>
        <span>
          <Tool label="Insert row" onClick={() => insertRows(false)} disabled={none} />
          <Tool label="Duplicate" onClick={() => insertRows(true)} disabled={none} />
          <Tool label="Delete row" onClick={() => rect && deleteRows(rect.r1, rect.r2)} disabled={none} />
        </span>
        <span>
          <Tool label="Sort A→Z" onClick={() => sort(1)} disabled={none} />
          <Tool label="Sort Z→A" onClick={() => sort(-1)} disabled={none} />
          <Tool label="Find & replace" on={!!find} onClick={() => setFind((f) => (f ? null : { q: "", put: "", at: -1 }))} title="Ctrl+F" />
        </span>
        <span>
          <Tool label="Fix spelling" onClick={tidy} disabled={!filled} title="class 11 → Class XI, physics → Physics" />
          {accounts && <Tool label="Make usernames" onClick={makeUsernames} disabled={!filled} />}
          <Tool label="Remove repeats" onClick={dedupe} disabled={!filled} />
          <Tool label="UPPER" onClick={() => recase("upper")} disabled={none} />
          <Tool label="lower" onClick={() => recase("lower")} disabled={none} />
          <Tool label="Title Case" onClick={() => recase("title")} disabled={none} />
        </span>
        <span>
          <Tool label="Download CSV" onClick={download} disabled={!filled} />
          <Tool label={full ? "Exit full screen" : "Full screen"} onClick={() => setFull((f) => !f)} />
        </span>
      </div>

      {find && (
        <div className="sh-find" role="search">
          <input autoFocus value={find.q} placeholder="Find" aria-label="Find" onChange={(e) => setFind({ ...find, q: e.target.value, at: -1 })} onKeyDown={(e) => { if (e.key === "Enter") findNext(); if (e.key === "Escape") { e.stopPropagation(); setFind(null); } }} />
          <input value={find.put} placeholder="Replace with" aria-label="Replace with" onChange={(e) => setFind({ ...find, put: e.target.value })} />
          <span aria-live="polite">{find.q ? `${matches.length} found` : ""}</span>
          <Tool label="Next" onClick={findNext} disabled={!matches.length} />
          <Tool label="Replace all" onClick={replaceAll} disabled={!matches.length} />
          <Tool label="Close" onClick={() => setFind(null)} />
        </div>
      )}

      <div className="sh-fx">
        <b>{a ? `${letter(a.c)}${a.r + 1}` : "–"}</b>
        <input value={value} disabled={!a} aria-label="Selected cell text" placeholder={column ? column.help || column.label : "Tap a cell"} autoComplete="off" spellCheck={false}
          onChange={(e) => a && apply(writeCells(gridRef.current, [[a.r, a.c, e.target.value]]), `type:${a.r}:${a.c}`)} onFocus={closeSug} />
      </div>
      {picking && <p className="sh-hint" role="status">Select mode: tap the first cell, then the last cell. Tap “Select” again to type.</p>}

      <div className="sh-scroll" ref={box} tabIndex={-1} onKeyDown={onKey} onFocus={onFocus} onBlur={closeSug} onClick={onClick} onDoubleClick={onDoubleClick} onPointerDown={onPointerDown} onCopy={(e) => onCopy(e, false)} onCut={(e) => onCopy(e, true)} onPaste={onPaste} onDragStart={(e) => e.preventDefault()}>
        <table className="sh-table">
          <thead>
            <tr>
              <th className="sh-n" scope="col" data-all title="Select everything">#</th>
              {columns.map((c, i) => <th key={c.key} scope="col" data-col={i} title={c.help || c.label} className={rect && i >= rect.c1 && i <= rect.c2 ? "on" : undefined}>{c.label}{c.required && <b className="sh-req" aria-label="required"> ✱</b>}</th>)}
              <th className="sh-x" scope="col"><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody onChange={onChange}>
            {grid.map((cells, i) => {
              const inSel = !!rect && i >= rect.r1 && i <= rect.r2;
              const inFill = !!preview && i >= preview.r1 && i <= preview.r2;
              return (
                <SheetRow key={i} idx={i} cells={cells} columns={columns} keys={keys} kind={kind} data={data} placeholders={i === 0 ? placeholders : null} problem={problems.get(i)}
                  from={inSel ? rect.c1 : -1} to={inSel ? rect.c2 : -1} active={a && a.r === i ? a.c : -1}
                  fillFrom={inFill ? preview.c1 : -1} fillTo={inFill ? preview.c2 : -1} handle={rect && rect.r2 === i && !picking ? rect.c2 : -1} picking={picking} />
              );
            })}
          </tbody>
        </table>
      </div>
      {options.length > 0 && <SuggestBox options={options} active={hi} typed={sug.typed ? value : ""} anchor={anchor} onPick={accept} />}

      <div className="sh-status" aria-live="polite">
        {info && <span>Count {info.count}{info.numbers > 0 && ` · Sum ${info.sum} · Average ${info.avg}`}</span>}
        {lastFill && (
          <span>Auto filled. <button type="button" className="link-btn" onClick={() => fill(lastFill.from, lastFill.to, "copy", true)}>Copy cells</button> <button type="button" className="link-btn" onClick={() => fill(lastFill.from, lastFill.to, "series", true)}>Fill series</button></span>
        )}
        {note && <span role="status">{note}</span>}
        {offline && <span>School-record suggestions could not load. Built-in suggestions still work.</span>}
      </div>

      <details className="sh-paste">
        <summary>Paste a whole table (best on a phone)</summary>
        <p>Copy the cells in Excel or Google Sheets, in the same column order as above, paste them here and tap “Add to sheet”. A first line with the column names is skipped automatically.</p>
        <textarea rows={4} value={pasteBox} onChange={(e) => setPasteBox(e.target.value)} placeholder="Paste copied cells here…" aria-label="Paste copied cells" />
        <button type="button" className="btn btn-outline btn-sm" onClick={addFromBox} disabled={!pasteBox.trim()}>Add to sheet</button>
      </details>

      <div className="bi-actions">
        <button type="button" className="btn btn-primary" disabled={disabled || filled === 0} onClick={onCheck}><Icon name="checkCircle" size={16} /> Check {filled || ""} row{filled === 1 ? "" : "s"}</button>
      </div>
    </div>
  );
}
