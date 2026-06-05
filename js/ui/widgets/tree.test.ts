import { test, expect } from "bun:test";
import { Tree } from "./tree.tsx";
import type { TreeNode } from "./tree.tsx";
import type { ElementSpec, EventHandler, StyleObject } from "../types.ts";

// Spec-output tests: Tree is an emotion-styled <div role=tree> carrying a
// [data-tree] hook, whose children are a RECURSIVE flat sequence of row <div>s
// ([data-tree-node] + [data-node-id]). A branch row = twist (Icon chevron) +
// Label + optional count; a leaf row = spacer + Label + optional count.
// Selection is a [data-selected] data-attr + accent-tint emotion — NOT v1's
// `.is-selected` class. onSelect/onToggle project through the row/twist click
// handlers. Assert the API, data-attr hooks, emotion values, token-only colors,
// event projection, recursive expand gating, and the absence of class hooks +
// invented hover/cursor (v1 cb-tree.js HAS row hover + pointer cursor — those
// are faithfully replicated, NOT invented; nothing beyond v1 is added).

// ── Narrowing helpers ─────────────────────────────────────────────────────────

// Type guard: returns true when v is an ElementSpec (discriminated by _pcui).
// Used in elChildren to filter out leaf strings/numbers/nulls without an unsafe
// "as" cast inside the predicate body.
function isElementSpec(v: unknown): v is ElementSpec {
  // oxlint-disable-next-line typescript/consistent-type-assertions
  return typeof v === "object" && v !== null && !Array.isArray(v) && (v as { _pcui?: unknown })._pcui === "el";
}

// Element-spec children only (filter leaf strings / nulls). children may be a
// single spec (the twist's lone Icon) or an array (a row's lead+label+count).
function elChildren(t: ElementSpec): ElementSpec[] {
  const raw = t.children;
  const arr = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
  return arr.filter(isElementSpec);
}

// Narrowed style: Tree always emits a StyleObject on every spec it builds, but
// ElementSpec.style is typed optional. Guard once here so tests get a narrowed
// reference without non-null-assertion abuse.
function requireStyle(spec: ElementSpec, ctx = "spec"): StyleObject {
  const { style } = spec;
  if (style === undefined) throw new Error(`${ctx}: expected style to be defined`);
  return style;
}

// Narrowed nested style: index a StyleObject by key and assert the value is
// itself a StyleObject (e.g. "&:hover", "&[data-selected]"). StyleValue is the
// union string | number | undefined | StyleObject | thunk; eliminating the
// non-object / null cases leaves exactly StyleObject — no cast needed.
function requireNestedStyle(style: StyleObject, key: string, ctx = key): StyleObject {
  const v = style[key];
  if (typeof v !== "object" || v === null) {
    throw new Error(`${ctx}: expected a nested StyleObject at key "${key}", got ${String(v)}`);
  }
  return v;
}

// Narrowed attrs: attrs is optional on ElementSpec. Throw on missing so tests
// get a defined Record without "!" abuse.
function requireAttrs(spec: ElementSpec, ctx = "spec"): Record<string, unknown> {
  const { attrs } = spec;
  if (attrs === undefined) throw new Error(`${ctx}: expected attrs to be defined`);
  return attrs;
}

// Find-with-throw: Array.prototype.find returns T | undefined. When the test
// logic guarantees the element exists, throw a descriptive error instead of
// using a non-null "!" assertion (which silently passes undefined to expect()).
function requireRow(rows: ElementSpec[], key: string, value: string): ElementSpec {
  const found = rows.find((r) => r.attrs?.["data-node-id"] === value);
  if (found === undefined) throw new Error(`requireRow: no row with [${key}]="${value}"`);
  return found;
}

// Narrowed click handler: `on` is Record<string, EventHandler> | undefined; the
// "click" key lookup yields EventHandler | undefined. EventHandler is
// `(...args: unknown[]) => void`, so calling it with zero args is valid — no
// cast to `() => void` needed once both `on` and the key are narrowed.
function requireClick(spec: ElementSpec, ctx = "spec"): EventHandler {
  const { on } = spec;
  if (on === undefined) throw new Error(`${ctx}: expected an "on" record`);
  const handler = on["click"];
  if (handler === undefined) throw new Error(`${ctx}: expected a "click" handler`);
  return handler;
}

// ── Fixtures ──────────────────────────────────────────────────────────────────

const SAMPLE: TreeNode[] = [
  {
    id: "a",
    label: "Alpha",
    count: 3,
    children: [
      { id: "a/x", label: "X" },
      { id: "a/y", label: "Y", count: 2 },
    ],
  },
  { id: "b", label: "Bravo" },
];

// ── Tests ─────────────────────────────────────────────────────────────────────

test("Tree → div with [data-tree] + role=tree, focusable, root style from v1 :host", () => {
  const t = Tree({ nodes: SAMPLE });
  expect(t.kind).toBe("div");
  expect(t.attrs).toMatchObject({ "data-tree": "", role: "tree", tabIndex: 0 });
  expect(t.style).toMatchObject({
    display: "block",
    overflow: "auto",
    fontFamily: '"VT323", monospace',
    fontSize: "14px",
    userSelect: "none",
  });
});

test("collapsed tree renders only top-level rows (children gated on expanded)", () => {
  const rows = elChildren(Tree({ nodes: SAMPLE }));
  // 'a' (collapsed branch) + 'b' (leaf) — NOT a/x, a/y.
  expect(rows).toHaveLength(2);
  expect(requireAttrs(rows[0], "row[0]")["data-node-id"]).toBe("a");
  expect(requireAttrs(rows[1], "row[1]")["data-node-id"]).toBe("b");
});

test("expanding a branch renders its children recursively, indented by depth", () => {
  const rows = elChildren(Tree({ nodes: SAMPLE, expanded: new Set(["a"]) }));
  // a, a/x, a/y, b
  expect(rows.map((r) => requireAttrs(r)["data-node-id"])).toEqual(["a", "a/x", "a/y", "b"]);
  // depth-0 rows: 4px base left pad; depth-1 children: 4 + 12 = 16px.
  expect(requireStyle(rows[0], "row[a]")["paddingLeft"]).toBe("4px");
  expect(requireStyle(rows[1], "row[a/x]")["paddingLeft"]).toBe("16px");
  expect(requireStyle(rows[2], "row[a/y]")["paddingLeft"]).toBe("16px");
  expect(requireStyle(rows[3], "row[b]")["paddingLeft"]).toBe("4px");
});

test("nested branches indent additively (depth 2 = 28px)", () => {
  const deep: TreeNode[] = [
    { id: "a", label: "A", children: [{ id: "a/b", label: "B", children: [{ id: "a/b/c", label: "C" }] }] },
  ];
  const rows = elChildren(Tree({ nodes: deep, expanded: new Set(["a", "a/b"]) }));
  expect(rows.map((r) => requireAttrs(r)["data-node-id"])).toEqual(["a", "a/b", "a/b/c"]);
  expect(requireStyle(rows[2], "row[a/b/c]")["paddingLeft"]).toBe("28px"); // 4 + 2*12
});

test("each row carries [data-tree-node] + [data-node-id], role=treeitem, focusable", () => {
  const row = elChildren(Tree({ nodes: SAMPLE }))[1]; // leaf 'b'
  expect(row.kind).toBe("div");
  expect(row.attrs).toMatchObject({
    "data-tree-node": "",
    "data-node-id": "b",
    role: "treeitem",
    tabIndex: 0,
  });
});

test("branch row = twist (Icon chevron) + Label + count; aria-expanded reflects state", () => {
  const collapsed = elChildren(Tree({ nodes: SAMPLE }))[0];
  expect(requireAttrs(collapsed, "branch[a]")["aria-expanded"]).toBe("false");
  const kids = elChildren(collapsed);
  // [twist-Box(→Icon), Label, count-Box]
  expect(kids).toHaveLength(3);
  // twist is a Box wrapping an Icon span; the Icon mask resolves chevron-right.
  const twistIcon = elChildren(kids[0])[0];
  expect(twistIcon.kind).toBe("span");
  expect(String(requireStyle(twistIcon, "twistIcon").mask)).toContain("chevron-right.svg");
  // label text + count text.
  expect(kids[1].children).toBe("Alpha");
  expect(kids[2].children).toBe("(3)");
});

test("expanded branch twist swaps to chevron-down + aria-expanded=true", () => {
  const branch = elChildren(Tree({ nodes: SAMPLE, expanded: new Set(["a"]) }))[0];
  expect(requireAttrs(branch, "branch[a]")["aria-expanded"]).toBe("true");
  const twistIcon = elChildren(elChildren(branch)[0])[0];
  expect(String(requireStyle(twistIcon, "twistIcon").mask)).toContain("chevron-down.svg");
});

test("leaf row = spacer + Label (no twist, no aria-expanded); count optional", () => {
  const rows = elChildren(Tree({ nodes: SAMPLE, expanded: new Set(["a"]) }));
  const leafNoCount = rows[1]; // a/x — no count
  expect(requireAttrs(leafNoCount, "leaf[a/x]")["aria-expanded"]).toBeUndefined();
  const kids = elChildren(leafNoCount);
  // [spacer-Box, Label] — spacer carries no onClick (it's a plain Box), no Icon.
  expect(kids).toHaveLength(2);
  expect(elChildren(kids[0])).toHaveLength(0); // spacer has no Icon child
  expect(kids[1].children).toBe("X");
  // a/y has a count → 3 children.
  const leafWithCount = rows[2];
  expect(elChildren(leafWithCount)).toHaveLength(3);
  expect(elChildren(leafWithCount)[2].children).toBe("(2)");
});

test("branch label is emphasized (--cb-tree-branch-weight, default 600); leaf is not", () => {
  const rows = elChildren(Tree({ nodes: SAMPLE, expanded: new Set(["a"]) }));
  const branchLabel = elChildren(rows[0])[1];
  const leafLabel = elChildren(rows[1])[1];
  // v1's `--cb-tree-branch-weight` hook (default 600); a host can flatten it.
  expect(requireStyle(branchLabel, "branchLabel").fontWeight).toBe("var(--cb-tree-branch-weight, 600)");
  expect(requireStyle(leafLabel, "leafLabel").fontWeight).toBeUndefined();
});

test("row base style mirrors v1 .cb-tree-row (flex, padding, gap, pointer, no-wrap)", () => {
  const row = elChildren(Tree({ nodes: SAMPLE }))[0];
  expect(row.style).toMatchObject({
    display: "flex",
    alignItems: "center",
    gap: "4px",
    cursor: "var(--cursor-pointer)",
    whiteSpace: "nowrap",
  });
});

test("row hover + selected tint are inline emotion nested selectors (v1 parity)", () => {
  const row = elChildren(Tree({ nodes: SAMPLE }))[0];
  const s = requireStyle(row, "row[a]");
  // v1 HAS a row hover wash + a pointer cursor — replicated, not invented.
  expect(requireNestedStyle(s, "&:hover")).toMatchObject({ background: "rgb(var(--c-accent) / 0.08)" });
  // Selected tint keyed off the SAME [data-selected] attr we stamp.
  expect(requireNestedStyle(s, "&[data-selected]")).toMatchObject({ background: "rgb(var(--c-accent) / 0.22)" });
});

test("active node (id === value) stamps [data-selected] (NOT .is-selected); others don't", () => {
  const rows = elChildren(Tree({ nodes: SAMPLE, expanded: new Set(["a"]), value: "a/y" }));
  const selected = requireRow(rows, "data-node-id", "a/y");
  const other = requireRow(rows, "data-node-id", "a/x");
  expect(requireAttrs(selected, "selected")["data-selected"]).toBe("");
  expect(selected.class).toBeUndefined();
  expect(requireAttrs(other, "other")["data-selected"]).toBeUndefined();
});

test("no value → no row carries [data-selected]", () => {
  const rows = elChildren(Tree({ nodes: SAMPLE, expanded: new Set(["a"]) }));
  for (const r of rows) expect(r.attrs?.["data-selected"]).toBeUndefined();
});

test("clicking a leaf fires onSelect with kind 'leaf' (no onToggle)", () => {
  const selects: unknown[] = [];
  const toggles: unknown[] = [];
  const rows = elChildren(
    Tree({ nodes: SAMPLE, onSelect: (d) => selects.push(d), onToggle: (d) => toggles.push(d) }),
  );
  const leaf = requireRow(rows, "data-node-id", "b");
  requireClick(leaf, "leaf[b]")();
  expect(selects).toEqual([{ id: "b", node: SAMPLE[1], kind: "leaf" }]);
  expect(toggles).toEqual([]);
});

test("clicking a branch's twist toggles (onToggle expanded:!was) and does NOT select", () => {
  const selects: unknown[] = [];
  const toggles: unknown[] = [];
  const tree = Tree({ nodes: SAMPLE, onSelect: (d) => selects.push(d), onToggle: (d) => toggles.push(d) });
  const branch = elChildren(tree)[0]; // 'a' collapsed
  const twist = elChildren(branch)[0];
  requireClick(twist, "twist[a]")();
  // collapsed → toggle requests expand:true; no select fired from the twist.
  expect(toggles).toEqual([{ id: "a", node: SAMPLE[0], expanded: true }]);
  expect(selects).toEqual([]);
});

test("twist toggle on an EXPANDED branch requests collapse (expanded:false)", () => {
  const toggles: unknown[] = [];
  const tree = Tree({ nodes: SAMPLE, expanded: new Set(["a"]), onToggle: (d) => toggles.push(d) });
  const twist = elChildren(elChildren(tree)[0])[0];
  requireClick(twist, "twist[a]")();
  expect(toggles).toEqual([{ id: "a", node: SAMPLE[0], expanded: false }]);
});

test("clicking a COLLAPSED branch ROW selects (kind 'branch') AND auto-expands (v1 parity)", () => {
  const selects: unknown[] = [];
  const toggles: unknown[] = [];
  const tree = Tree({ nodes: SAMPLE, onSelect: (d) => selects.push(d), onToggle: (d) => toggles.push(d) });
  const branch = elChildren(tree)[0]; // 'a' collapsed
  requireClick(branch, "branch[a]")();
  expect(selects).toEqual([{ id: "a", node: SAMPLE[0], kind: "branch" }]);
  // auto-expand: a not-yet-expanded branch row click also opens it.
  expect(toggles).toEqual([{ id: "a", node: SAMPLE[0], expanded: true }]);
});

test("clicking an ALREADY-expanded branch ROW selects only (no auto-expand re-fire)", () => {
  const selects: unknown[] = [];
  const toggles: unknown[] = [];
  const tree = Tree({
    nodes: SAMPLE,
    expanded: new Set(["a"]),
    onSelect: (d) => selects.push(d),
    onToggle: (d) => toggles.push(d),
  });
  const branch = elChildren(tree)[0];
  requireClick(branch, "branch[a]")();
  expect(selects).toEqual([{ id: "a", node: SAMPLE[0], kind: "branch" }]);
  expect(toggles).toEqual([]); // already open → no toggle
});

test("twist is a separate clickable child (replaces v1's e.target.dataset.role hit-test)", () => {
  // The twist owns its own onClick; the row owns its own onClick. They're
  // distinct element specs, so the renderer wires them independently — there's
  // no live target to inspect in the inert-spec model.
  const tree = Tree({ nodes: SAMPLE, onToggle: () => {}, onSelect: () => {} });
  const branch = elChildren(tree)[0];
  const twist = elChildren(branch)[0];
  const branchClick = branch.on?.["click"];
  const twistClick = twist.on?.["click"];
  expect(typeof branchClick).toBe("function");
  expect(typeof twistClick).toBe("function");
  expect(branchClick).not.toBe(twistClick);
});

test("no handlers → rows/twists carry no click wiring", () => {
  const tree = Tree({ nodes: SAMPLE, expanded: new Set(["a"]) });
  for (const row of elChildren(tree)) {
    expect(row.on).toBeUndefined();
    // spacer / twist boxes also have no `on` (twist had no onToggle).
    for (const kid of elChildren(row)) expect(kid.on).toBeUndefined();
  }
});

test("count badge style mirrors v1 .cb-tree-count (dim, 12px, tabular, no shrink)", () => {
  const branch = elChildren(Tree({ nodes: SAMPLE }))[0];
  const count = elChildren(branch)[2];
  expect(count.style).toMatchObject({
    opacity: 0.55,
    fontSize: "12px",
    fontVariantNumeric: "tabular-nums",
    flex: "0 0 auto",
  });
});

test("twist style mirrors v1 .cb-tree-twist (14px box, 0.7 opacity, 1 on hover)", () => {
  const twist = elChildren(elChildren(Tree({ nodes: SAMPLE }))[0])[0];
  const s = requireStyle(twist, "twist");
  expect(s).toMatchObject({
    flex: "0 0 14px",
    width: "14px",
    height: "14px",
    opacity: 0.7,
    cursor: "var(--cursor-pointer)",
  });
  expect(requireNestedStyle(s, "&:hover")).toMatchObject({ opacity: 1 });
});

test("call-site style merges onto the root (overrides win)", () => {
  const t = Tree({ nodes: SAMPLE, style: { fontSize: "16px", padding: "8px" } });
  const s = requireStyle(t, "Tree root");
  expect(s["fontSize"]).toBe("16px");
  expect(s["padding"]).toBe("8px");
  expect(s["userSelect"]).toBe("none"); // base still present
});

test("empty / missing nodes → an empty tree (no rows, no throw)", () => {
  expect(elChildren(Tree({ nodes: [] }))).toHaveLength(0);
  // @ts-expect-error — nodes omitted; the builder defaults to [].
  expect(elChildren(Tree({}))).toHaveLength(0);
});

test("no class anywhere (emotion-only); colors token-only (no hex)", () => {
  const collect: ElementSpec[] = [];
  const walk = (t: ElementSpec) => {
    collect.push(t);
    for (const c of elChildren(t)) walk(c);
  };
  walk(Tree({ nodes: SAMPLE, expanded: new Set(["a"]), value: "a/y" }));
  for (const t of collect) {
    expect(t.class).toBeUndefined();
    expect(JSON.stringify(t.style)).not.toMatch(/#[0-9a-f]{3,}/i);
  }
});
