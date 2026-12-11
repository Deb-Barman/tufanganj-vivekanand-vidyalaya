// Self-check for the import sheet logic:  node --experimental-strip-types scripts/sheet-check.mjs
import assert from "node:assert/strict";
import { applyFill, changeCase, fillTarget, fillValues, removeDuplicates, replaceIn, sortRows, tile, toTsv, usernamesFor, writeCells } from "../src/portal/ui/sheetEngine.ts";
import { canonical, looksUnknown, optionsFor, rank } from "../src/portal/ui/sheetSuggest.ts";

const eq = assert.deepStrictEqual;
// auto fill
eq(fillValues(["5"], 2), ["5", "5"]);
eq(fillValues(["5"], 2, "series"), ["6", "7"]);
eq(fillValues(["2", "4"], 3), ["6", "8", "10"]);
eq(fillValues(["P", "A"], 3), ["P", "A", "P"]);
eq(fillValues(["2026-12-30"], 3), ["2026-12-31", "2027-01-01", "2027-01-02"]);
eq(fillValues(["28/02/2026"], 1), ["01/03/2026"]);
eq(fillValues(["Friday"], 3), ["Saturday", "Sunday", "Monday"]);
eq(fillValues(["Hall 1"], 2), ["Hall 2", "Hall 3"]);
eq(fillValues(["Class XI"], 2), ["Class XI", "Class XI"]);
eq(fillValues(["Class V", "Class VI"], 2), ["Class VII", "Class VIII"]);
eq(fillValues(["2026-2027"], 2), ["2026-2027", "2026-2027"]);
eq(fillValues(["10:00", "10:45"], 2), ["11:30", "12:15"]);
eq(fillValues(["+919000000001"], 1), ["+919000000001"]);
// fill on the grid, down and up
const g = [["1", "a"], ["2", "b"], ["", ""], ["", ""]];
const from = { r1: 0, c1: 0, r2: 1, c2: 1 };
eq(fillTarget(from, { r: 3, c: 1 }), { r1: 2, c1: 0, r2: 3, c2: 1 });
eq(applyFill(g, from, { r1: 2, c1: 0, r2: 3, c2: 1 }, "auto"), [["1", "a"], ["2", "b"], ["3", "a"], ["4", "b"]]);
eq(applyFill([[""], [""], ["3"], ["4"]], { r1: 2, c1: 0, r2: 3, c2: 0 }, { r1: 0, c1: 0, r2: 1, c2: 0 }, "auto"), [["1"], ["2"], ["3"], ["4"]]);
// untouched rows keep their identity (React skips them)
const w = writeCells(g, [[1, 0, "9"]]);
assert.ok(w !== g && w[0] === g[0] && w[1] !== g[1]);
assert.ok(writeCells(g, [[1, 0, "2"]]) === g);
// clipboard, sort, tidy-up
eq(toTsv([["Sen, A"], ["B"]], { r1: 0, c1: 0, r2: 1, c2: 0 }), '"Sen, A"\nB');
eq(tile([["x"]], { r1: 0, c1: 0, r2: 1, c2: 1 }), [["x", "x"], ["x", "x"]]);
eq(sortRows([[""], ["Class IX"], ["Class V"]], 0, 1), [["Class V"], ["Class IX"], [""]]);
eq(removeDuplicates([["a"], ["A "], [""], [""]]).removed, 1);
eq(changeCase("  class   xi ", "title"), "Class XI");
eq(replaceIn("a.b A.B", "a.b", "$1"), "$1 $1");
eq(usernamesFor("Aarav Kumar Sen", new Set(["aarav.sen"]))[0], "aarav.sen2");
eq(usernamesFor("অরুণ", new Set()), []);

// suggestions
const keys = ["name", "class", "stream", "session"];
const data = {
  sessions: [{ label: "2026-2027", current: true }],
  classes: [{ name: "Class XI", stream: "Science", session: "2026-2027" }],
  subjects: [{ name: "Physics", class: "Class XI", stream: "Science", session: "2026-2027" }],
};
const ctx = (c, row, kind = "subjects") => ({ kind, keys, grid: [row], r: 0, c, data });
eq(rank("11", optionsFor(ctx(1, ["", "11", "", ""])))[0].v, "Class XI");
eq(rank("sci", optionsFor(ctx(2, ["", "Class XI", "sci", ""])))[0].v, "Science");
eq(rank("phy", optionsFor(ctx(0, ["phy", "", "", ""])))[0].v, "Physics");
eq(canonical("class 11", optionsFor(ctx(1, ["", "class 11", "", ""]))), "Class XI");
eq(looksUnknown(ctx(1, ["", "Class 99", "", ""])), true);
eq(looksUnknown(ctx(1, ["", "class xi", "", ""])), false);
eq(optionsFor({ kind: "students", keys: ["password"], grid: [["x"]], r: 0, c: 0, data }), []);
console.log("sheet checks passed");
