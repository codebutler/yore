import { expect, test } from "bun:test";
import {
  findWidgetNames,
  isScanned,
  memberNames,
  runtimeNames,
} from "./check-wren-runtime-widget-names.mjs";

const names = await runtimeNames();
const members = await memberNames();
const lines = (source: string) => findWidgetNames(source, names).map((hit) => hit.line);

test("the names come from the generated catalogs", () => {
  for (const name of ["Repeater", "Canvas", "DataTable", "Timer", "Store", "Share", "Query"])
    expect(names.has(name)).toBe(true);
});

test("a branch, a table or a bridge naming a widget or tray kind is a hit", () => {
  const source = [
    'if (control.type === "Repeater") build();', // 1
    "if (w instanceof Canvas) paint(w);", // 2
    "class WrenchTable_ {}", // 3
    'if (item.kind === "Store") save(item);', // 4
    'switch (kind) { case "Share": leave(); }', // 5
    'const PAGED = new Set(["ListView", "Tree"]);', // 6
    'const CAPS = { Repeater: rows, "Canvas": paint };', // 7
    'if (TABLE.has("DataTable")) {}', // 8
    'const k: "Signal" | "Computed" = pick();', // 9
    'if ("Repeater" == t) {}', // 10
    "const wren = `if (w is Canvas) w.paint()`;", // 11
    "const wren2 = 'if (t == \"Store\") Fiber.abort()';", // 12
    "const bridge = `class WrenchRepeaterRows_ {`;", // 13
    'const k = caps["Timer"];', // 14
  ].join("\n");
  expect(lines(source)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
  for (const hit of findWidgetNames(source, names))
    expect(hit.message).toContain(".claude/rules/wren.md");
});

test("one widget's own member read off a control by name is a hit", () => {
  // Rows only some widgets have; the base Widget's rows (font, gap) are everyone's.
  for (const key of ["direction", "rowsSelectable", "flow", "gridColumns", "iconName"])
    expect(members.has(key)).toBe(true);
  for (const key of ["font", "gap", "padding", "enabled", "anchor", "name"])
    expect(members.has(key)).toBe(false);
  const hits = (source: string) =>
    findWidgetNames(source, names, "x.ts", members).map((h) => h.line);
  const source = [
    'const across = repeater.props.direction === "row";', // 1
    "const picks = spec.binds?.rowsSelectable !== undefined;", // 2
    'const flow = props["flow"] ?? null;', // 3
    'if (key === "gridRowSizes") check();', // 4
    'if (spec.key !== "iconName") return;', // 5
    "const gap = props.gap ?? 0;", // 6: a Widget row
    "const value = props[template.picks];", // 7: the declaration's key
    'const min = tag.get("min");', // 8: not a control's rows
    "const d = flow.direction;", // 9: FlowProps's own field
    'const look = { direction: "row" };', // 10: data
  ].join("\n");
  expect(hits(source)).toEqual([1, 2, 3, 4, 5]);
  // Without the member names, only widget names are looked for.
  expect(findWidgetNames(source, names)).toEqual([]);
});

test("a name held in a constant, an enum, a default or a prefix test is a hit", () => {
  const source = [
    'const T = "DataTable";', // 1
    'let R = "Repeater";', // 2
    'const C = "Canvas";', // 3
    'enum K { Repeater = "Repeater" }', // 4
    'function f(t = "Canvas") {}', // 5
    'if (t.startsWith("Repeater")) {}', // 6
    'if (t.endsWith("Store")) {}', // 7
    'if (t.localeCompare("Timer") === 0) {}', // 8
  ].join("\n");
  expect(lines(source)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
});

test("comments, data, labels and other libraries' classes pass", () => {
  const source = [
    '// a Repeater\'s rows; if (x === "Repeater") used to live here', // a comment
    "/* instanceof Canvas",
    ' * kind === "Store" was the old branch */',
    'const row = { label: "Text", value: "text" };', // a display label
    'const seed = { type: "TextArea", name: "editor" };', // a template's seed data
    'returns(cls("Signal", [t]));', // a call argument
    'const text = "A Store keeps the records";', // prose
    'import { Y } from "../../vendor/yjs/yjs.mjs";',
    "if (code instanceof Y.Text) {}", // Yjs's Text, not the widget
    'if (x === "Repeat") {}', // not a name
    "class WrenchTray_ {}", // not a name after Wrench
  ].join("\n");
  expect(findWidgetNames(source, names)).toEqual([]);
});

test("a reasoned marker on the line or the line above excuses a hit", () => {
  const source = [
    "// wren-name-ok: std/signal's cell class, the reactive core",
    'if (t.name === "Signal") {}',
    'if (t.name === "Computed") {} // wren-name-ok: std/signal formula class, the reactive core',
    "const wren = `if (v is Signal) return v // wren-name-ok: std/signal's cells, read by a binding`;",
  ].join("\n");
  expect(findWidgetNames(source, names)).toEqual([]);
});

test("a marker needs a reason and must cover a hit", () => {
  const unreasoned = ['if (t.kind === "Store") {} // wren-name-ok:'].join("\n");
  expect(findWidgetNames(unreasoned, names).map((h) => h.message)).toEqual([
    "a wren-name-ok marker needs its reason",
  ]);
  const stale = ["// wren-name-ok: this used to excuse a Store branch", "save();"].join("\n");
  expect(findWidgetNames(stale, names).map((h) => h.message)).toEqual([
    "a wren-name-ok marker that covers no widget name",
  ]);
});

test("tests and non-source files are not scanned", () => {
  expect(isScanned("prelude.ts")).toBe(true);
  expect(isScanned("check.mjs")).toBe(true);
  expect(isScanned("prelude.test.ts")).toBe(false);
  expect(isScanned("gate.test.mjs")).toBe(false);
  expect(isScanned("todo.wrench")).toBe(false);
});
