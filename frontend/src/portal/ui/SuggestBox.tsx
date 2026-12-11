import { useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { Option } from "./sheetSuggest";

interface Props {
  options: Option[];
  active: number;
  typed: string;
  anchor: () => HTMLElement | null;
  onPick: (value: string) => void;
}

/** The part of the value that matches what was typed is shown bold. */
function Marked({ text, typed }: { text: string; typed: string }) {
  const at = typed.trim() ? text.toLowerCase().indexOf(typed.trim().toLowerCase()) : -1;
  if (at < 0) return <>{text}</>;
  const end = at + typed.trim().length;
  return <>{text.slice(0, at)}<mark>{text.slice(at, end)}</mark>{text.slice(end)}</>;
}

/** Dropdown under (or above) the active cell. Lives in <body> so the scrolling sheet and popups cannot clip it. */
export function SuggestBox({ options, active, typed, anchor, onPick }: Props) {
  const list = useRef<HTMLUListElement>(null);
  const [style, setStyle] = useState<CSSProperties>({ visibility: "hidden" });

  useLayoutEffect(() => {
    const place = () => {
      const el = anchor();
      const frame = el?.closest(".sh-scroll")?.getBoundingClientRect();
      if (!el || !frame) return;
      const a = el.getBoundingClientRect();
      const view = window.visualViewport;
      const top = view?.offsetTop ?? 0, bottom = top + (view?.height ?? window.innerHeight);
      const below = bottom - a.bottom - 8, above = a.top - top - 8;
      const up = below < 190 && above > below;
      const width = Math.min(Math.max(a.width, 230), window.innerWidth - 16);
      setStyle({
        left: Math.max(8, Math.min(a.left, window.innerWidth - width - 8)),
        width,
        maxHeight: Math.max(96, Math.min(260, up ? above : below)),
        ...(up ? { bottom: window.innerHeight - a.top + 4 } : { top: a.bottom + 4 }),
        // Hide while the cell is scrolled out of sight.
        visibility: a.bottom < frame.top + 20 || a.top > frame.bottom - 4 ? "hidden" : "visible",
      });
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("resize", place);
    };
  }, [anchor, options.length]);

  useLayoutEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active]);

  return createPortal(
    // preventDefault on mouse down keeps the cell focused (and the phone keyboard open).
    <ul ref={list} className="sh-sug" style={style} role="listbox" id="sh-suggest" aria-label="Suggestions" onMouseDown={(e) => e.preventDefault()}>
      {options.map((o, i) => (
        <li key={o.v} id={`sh-sug-${i}`} role="option" aria-selected={i === active} className={i === active ? "on" : ""} onClick={() => onPick(o.v)}>
          <span><Marked text={o.v} typed={typed} /></span>
          {o.hint && <small>{o.hint}</small>}
        </li>
      ))}
    </ul>,
    document.body,
  );
}
