import { expect, test } from "bun:test";
import type { KeyInput } from "../../../platform/keyboard.ts";
import type { RenderCommand, RenderSnapshot } from "../../../platform/renderer/types.ts";
import { RecordingRenderer, WidgetNode } from "../../widget-kernel.ts";
import { effect, signal } from "../../../std/signal.ts";
import { Tree, type TreeNode } from "./tree.ts";
import type { Input } from "./input.ts";

const key = (value: string, kind: "down" | "up" = "down"): KeyInput => ({
  kind,
  key: value,
  code: value,
  keyCode: value === "Tab" ? 9 : 0,
  location: 0,
  repeat: false,
  shift: false,
  alt: false,
  ctrl: false,
  meta: false,
  inText: false,
  composing: false,
  preventDefault() {},
  consume() {},
});

const nodes: TreeNode[] = [
  {
    id: "a",
    label: "A",
    children: [
      { id: "a1", label: "A1" },
      { id: "a2", label: "A2" },
    ],
  },
  { id: "b", label: "B" },
  { id: "c", label: "C", children: [{ id: "c1", label: "C1" }] },
];

function fixture() {
  const renderer = new RecordingRenderer();
  const before = new WidgetNode("button");
  const tree = new Tree().nodes(nodes);
  const after = new WidgetNode("button");
  const mounted = new WidgetNode("column")
    .append(before)
    .append(tree)
    .append(after)
    .mount(renderer, "window");
  mounted.selectInputLead(true);
  const selects: string[] = [];
  const toggles: string[] = [];
  tree.onSelect((id, kind) => selects.push(`${id}:${kind}`));
  tree.onToggle((id, open) => toggles.push(`${id}:${open ? "open" : "shut"}`));
  const inputs = renderer.mounts[0].inputs;
  const press = (value: string, shift = false) => inputs.key({ ...key(value), shift });
  const rowId = (id: string) =>
    tree.childNodes.find(
      (row) =>
        row.state.semantics.label ===
        nodes.flatMap((n) => [n, ...(n.children ?? [])]).find((n) => n.id === id)?.label,
    )?.id;
  const focusIds = () =>
    renderer.commands
      .filter((c): c is Extract<RenderCommand, { type: "focus" }> => c.type === "focus")
      .map((c) => c.id);
  return {
    renderer,
    before,
    tree,
    after,
    mounted,
    inputs,
    press,
    selects,
    toggles,
    rowId,
    focusIds,
  };
}

test("the tree is one Tab stop entered and left exactly once each way", () => {
  const { before, tree, after, mounted, inputs, press, focusIds } = fixture();
  inputs.observeFocus({ id: before.id, focused: true });
  press("Tab");
  expect(focusIds().at(-1)).toBe(tree.id);
  inputs.observeFocus({ id: tree.id, focused: true });
  press("Tab");
  expect(focusIds().at(-1)).toBe(after.id);
  inputs.observeFocus({ id: after.id, focused: true });
  press("Tab", true);
  expect(focusIds().at(-1)).toBe(tree.id);
  inputs.observeFocus({ id: tree.id, focused: true });
  press("Tab", true);
  expect(focusIds()).toEqual([tree.id, after.id, tree.id, before.id]);
  mounted.dispose();
});

test("arrows walk the visible rows, expand, collapse, and climb", () => {
  const { tree, mounted, inputs, press, selects, toggles, renderer, rowId } = fixture();
  inputs.observeFocus({ id: tree.id, focused: true });
  expect(press("ArrowDown")).toMatchObject({ handled: true, nativeDefault: "suppress" });
  press("ArrowDown");
  press("ArrowUp");
  // Walking past a collapsed branch does not open it.
  expect(selects).toEqual(["a:branch", "b:leaf", "a:branch"]);
  expect(toggles).toEqual([]);
  press("ArrowRight");
  expect(toggles).toEqual(["a:open"]);
  const a2Row = rowId("a2");
  expect(a2Row).toBeDefined();
  press("ArrowRight");
  press("ArrowDown");
  press("ArrowLeft");
  press("ArrowLeft");
  expect(selects.slice(3)).toEqual(["a1:leaf", "a2:leaf", "a:branch"]);
  expect(toggles).toEqual(["a:open", "a:shut"]);
  press("End");
  press("Home");
  press("ArrowUp");
  press("Home");
  // The clamped presses at the top report no second selection.
  expect(selects.slice(6)).toEqual(["c:branch", "a:branch"]);
  const scrolled = renderer.commands.filter((c) => c.type === "scroll-into-view").map((c) => c.id);
  expect(scrolled.at(-1)).toBe(rowId("a"));
  expect(scrolled).toContain(a2Row!);
  mounted.dispose();
});

test("Enter does what a click does; an app key callback still wins", () => {
  const { tree, mounted, inputs, press, selects, toggles } = fixture();
  inputs.observeFocus({ id: tree.id, focused: true });
  press("End");
  press("Enter");
  expect(selects).toEqual(["c:branch", "c:branch"]);
  expect(toggles).toEqual(["c:open"]);
  tree.onKeys((value, preventDefault) => {
    if (value === "Enter" || value === "ArrowDown") preventDefault();
  });
  press("ArrowDown");
  press("Enter");
  expect(selects).toHaveLength(2);
  mounted.dispose();
});

test("PageDown moves by the rows that fit in the tree", () => {
  const { tree, mounted, inputs, press, selects, renderer } = fixture();
  tree.expanded(["a", "c"]);
  inputs.observeFocus({ id: tree.id, focused: true });
  press("Home");
  const rect = (height: number) => ({
    type: "rect" as const,
    rect: { left: 0, top: 0, right: 100, bottom: height, width: 100, height },
  });
  renderer.commandResults.push(rect(60), rect(20));
  press("PageDown");
  expect(selects).toEqual(["a:branch", "b:leaf"]);
  mounted.dispose();
});

test("collapsing an ancestor keeps the selection on a visible row", () => {
  const { tree, mounted, inputs, press, selects } = fixture();
  inputs.observeFocus({ id: tree.id, focused: true });
  press("ArrowDown");
  press("ArrowRight");
  press("ArrowRight");
  expect(selects).toEqual(["a:branch", "a1:leaf"]);
  // The setter and a refresh that restores the now-hidden id must not report
  // a selection. Filer navigates on onSelect, and its refresh is
  // expanded() then value(currentPath).
  tree.expanded([]);
  tree.value("a1");
  expect(selects).toEqual(["a:branch", "a1:leaf"]);
  const selected = tree.childNodes.find((row) => row.state.semantics.selected === true);
  expect(selected?.state.semantics.label).toBe("A");
  // Enter on the clamped branch is consumed (it would fall through to the
  // window if the hidden row were still the selection). It also expands A,
  // so the next arrow steps into A1 rather than jumping from "nothing".
  expect(press("Enter").response).toEqual({ type: "consume" });
  press("ArrowDown");
  expect(selects).toEqual(["a:branch", "a1:leaf", "a:branch", "a1:leaf"]);
  mounted.dispose();
});

test("keys the tree does not own fall through to the window", () => {
  const { tree, mounted, inputs, press } = fixture();
  inputs.observeFocus({ id: tree.id, focused: true });
  // `handled` also counts the renderer's own default; the widget's answer is
  // the routed response.
  expect(press("x").response).toEqual({ type: "ignored" });
  expect(inputs.key({ ...key("ArrowDown"), meta: true }).response).toEqual({ type: "ignored" });
  mounted.dispose();
});

// ── Rename, row toggles and sibling reorder (Wrench's Outline) ────────────

const rect = (top: number, height: number, width = 200) => ({
  type: "rect" as const,
  rect: { left: 0, top, right: width, bottom: top + height, width, height },
});
const noMods = { ctrl: false, meta: false, alt: false, shift: false };

function outline(list: TreeNode[]) {
  const renderer = new RecordingRenderer();
  const tree = new Tree().nodes(list);
  const mounted = new WidgetNode("column").append(tree).mount(renderer, "window");
  const inputs = renderer.mounts[0].inputs;
  const renames: string[] = [];
  const toggled: string[] = [];
  const selects: string[] = [];
  tree.onRename((id, name) => renames.push(`${id}=${name}`));
  tree.onRowToggle((id, toggle, on) => toggled.push(`${id}:${toggle}:${on}`));
  tree.onSelect((id) => selects.push(id));
  const row = (label: string) => tree.childNodes.find((r) => r.state.semantics.label === label)!;
  const press = (id: number, clickCount = 1) =>
    renderer.emit({
      type: "press",
      id,
      button: 0,
      clientX: 5,
      clientY: 5,
      clickCount,
      bounds: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
      modifiers: noMods,
    });
  const field = (label: string) =>
    row(label).childNodes.find((child) => child.state.semantics.label === "Name");
  return { renderer, tree, mounted, inputs, renames, toggled, selects, row, press, field };
}

const flat: TreeNode[] = [
  { id: "x", label: "X" },
  { id: "y", label: "Y" },
  { id: "z", label: "Z", renamable: false },
];

test("F2 renames the selected row; Enter reports a changed name and refocuses the tree", () => {
  const { tree, mounted, inputs, renames, field, renderer } = outline(flat);
  inputs.observeFocus({ id: tree.id, focused: true });
  inputs.key(key("ArrowDown"));
  inputs.key(key("ArrowDown"));
  expect(inputs.key(key("F2")).response).toEqual({ type: "consume" });
  const input = field("Y");
  expect(input).toBeDefined();
  // The tree stands down while the field has the keys.
  inputs.observeFocus({ id: input!.id, focused: true });
  inputs.key(key("ArrowUp"));
  expect(tree.childNodes.find((r) => r.state.semantics.selected)?.state.semantics.label).toBe("Y");
  (input as unknown as Input).value("  Yak ");
  inputs.key(key("Enter"));
  expect(renames).toEqual(["y=Yak"]);
  expect(field("Y")).toBeUndefined();
  const focused = renderer.commands.filter((c) => c.type === "focus").map((c) => c.id);
  expect(focused.at(-1)).toBe(tree.id);
  mounted.dispose();
});

test("Escape, an unchanged name and an opted-out row report nothing", () => {
  const { tree, mounted, inputs, renames, field, renderer } = outline(flat);
  expect(tree.beginRename("x")).toBe(true);
  expect(tree.beginRename("y")).toBe(false); // one at a time
  inputs.observeFocus({ id: field("X")!.id, focused: true });
  inputs.key(key("Escape"));
  expect(field("X")).toBeUndefined();
  const focused = renderer.commands.filter((c) => c.type === "focus").map((c) => c.id);
  expect(focused.at(-1)).toBe(tree.id);
  tree.beginRename("x");
  inputs.observeFocus({ id: field("X")!.id, focused: true });
  inputs.key(key("Enter"));
  expect(tree.beginRename("z")).toBe(false);
  expect(renames).toEqual([]);
  mounted.dispose();
});

test("a click-away blur commits the name without stealing focus", () => {
  const { tree, mounted, inputs, renames, field, renderer } = outline(flat);
  tree.beginRename("x");
  const input = field("X")!;
  inputs.observeFocus({ id: input.id, focused: true });
  (input as unknown as Input).value("  Xen ");
  const before = renderer.commands.filter((c) => c.type === "focus").length;
  inputs.observeFocus({ id: input.id, focused: false });
  expect(renames).toEqual(["x=Xen"]);
  expect(field("X")).toBeUndefined();
  const after = renderer.commands.filter((c) => c.type === "focus").slice(before);
  expect(after).toEqual([]);
  mounted.dispose();
});

test("a double-click renames; a single click only selects", () => {
  const { tree, renderer, mounted, row, press, field, selects } = outline(flat);
  press(row("X").id);
  expect(field("X")).toBeUndefined();
  expect(selects).toEqual(["x"]);
  // The click takes the keys, so the arrows that follow walk the tree.
  const focused = renderer.commands.filter((c) => c.type === "focus").map((c) => c.id);
  expect(focused.at(-1)).toBe(tree.id);
  press(row("X").id, 2);
  expect(field("X")).toBeDefined();
  // A double-click on a row that cannot be renamed just selects it.
  press(row("Z").id, 2);
  expect(selects).toEqual(["x", "z"]);
  mounted.dispose();
});

test("onActivate takes the double-click (and Enter); F2 still renames", () => {
  const { tree, mounted, row, press, field, inputs } = outline(flat);
  const opened: string[] = [];
  tree.onActivate((id) => opened.push(id));
  press(row("X").id);
  press(row("X").id, 2);
  expect(opened).toEqual(["x"]);
  expect(field("X")).toBeUndefined();
  inputs.observeFocus({ id: tree.id, focused: true });
  inputs.key(key("Enter"));
  expect(opened).toEqual(["x", "x"]);
  inputs.key(key("F2"));
  expect(field("X")).toBeDefined();
  mounted.dispose();
});

const layer = (): TreeNode => ({
  id: "x",
  label: "X",
  muted: true,
  toggles: [
    { id: "lock", icon: "lock", offIcon: "unlock", label: "Lock", on: false },
    { id: "hide", icon: "eye-off", offIcon: "eye", label: "Hide", on: true },
  ],
});

test("row toggles report the state they ask for without selecting the row", () => {
  const { tree, mounted, press, row, toggled, selects } = outline([layer()]);
  const tools = row("X").childNodes.at(-1)!;
  expect(tools.childNodes.map((t) => t.state.semantics.pressed)).toEqual([false, true]);
  press(tools.childNodes[0]!.id);
  press(tools.childNodes[1]!.id);
  expect(toggled).toEqual(["x:lock:true", "x:hide:false"]);
  expect(selects).toEqual([]);
  // Same toggles → the same buttons; a flip rebuilds only this row's set.
  const first = tools.childNodes[0];
  tree.nodes([layer()]);
  expect(tools.childNodes[0]).toBe(first);
  mounted.dispose();
});

test("sortable drags land between siblings, inside open branches, and honour the veto", () => {
  const list: TreeNode[] = [
    {
      id: "f",
      label: "F",
      children: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
        { id: "c", label: "C" },
      ],
    },
  ];
  const { renderer, tree, mounted, row } = outline(list);
  tree.expanded(["f"]);
  const moves: string[] = [];
  let veto = false;
  tree
    .sortable((move) => !veto && move.parent !== null)
    .onReorder((m) => moves.push(`${m.id}>${m.parent}@${m.index}`));
  // Rows F, A, B, C are 20px tall from y=0.
  const drag = (label: string, phase: "start" | "move" | "end", y: number, hitRows: number) => {
    if (phase !== "start") {
      renderer.commandResults.push(rect(0, 200));
      for (let i = 0; i < hitRows; i++) renderer.commandResults.push(rect(i * 20, 20));
    }
    renderer.emit({
      type: "drag",
      id: row(label).id,
      phase,
      pointerId: 1,
      pointerType: "mouse",
      startX: 5,
      startY: 30,
      clientX: 5,
      clientY: y,
      deltaX: 0,
      deltaY: y - 30,
      stepX: 0,
      stepY: 0,
      bounds: { left: 0, top: 0, right: 200, bottom: 20, width: 200, height: 20 },
      modifiers: noMods,
    });
  };
  // A (y 20–40) to the lower half of C (y 60–80) → last.
  drag("A", "start", 30, 0);
  drag("A", "move", 75, 4);
  expect(row("C").state.paint.shadow).toMatchObject({ inset: true, offsetY: -2 });
  drag("A", "end", 75, 4);
  expect(moves).toEqual(["a>f@2"]);
  expect(row("C").state.paint.shadow).toBeUndefined();
  // C to the lower half of the open branch F → first child.
  drag("C", "start", 70, 0);
  drag("C", "end", 15, 1);
  // B onto its own upper half is a no-op; the root level is vetoed.
  drag("B", "start", 50, 0);
  drag("B", "end", 45, 3);
  drag("B", "start", 50, 0);
  drag("B", "end", 5, 1);
  veto = true;
  drag("A", "start", 30, 0);
  drag("A", "end", 75, 4);
  expect(moves).toEqual(["a>f@2", "c>f@0"]);
  mounted.dispose();
});

test("a tree driven from an app effect keeps its highlight live across re-runs", () => {
  const renderer = new RecordingRenderer();
  const tree = new Tree();
  const mounted = new WidgetNode("column").append(tree).mount(renderer, "window");
  const row = (label: string) => tree.childNodes.find((r) => r.state.semantics.label === label)!;
  // The rows are first built inside the effect, under its owner.
  const current = signal("x");
  const stop = effect(() => void tree.nodes(flat).value(current.get()));
  current.set("y");
  current.set("z");
  expect(row("Z").state.semantics.selected).toBe(true);
  expect(row("X").state.semantics.selected).toBe(false);
  stop();
  mounted.dispose();
});

// ── Multi-select ──────────────────────────────────────────────────────────

type Mods = Partial<typeof noMods>;

function multi(list: TreeNode[] = nodes, expanded: string[] = ["a", "c"]) {
  const renderer = new RecordingRenderer();
  const values = signal<readonly string[]>([]);
  const proposals: string[] = [];
  const tree = new Tree().nodes(list).expanded(expanded).multiSelect().bindValues(values);
  // The app accepts every proposal (Wrench rewrites some; see its store).
  tree.onSelectionChange((selection) => {
    proposals.push(`${selection.values.join(",")}|${selection.focus}|${selection.anchor}`);
    values.set(selection.values);
  });
  const selects: string[] = [];
  tree.onSelect((id) => selects.push(id));
  const mounted = new WidgetNode("column").append(tree).mount(renderer, "window");
  const inputs = renderer.mounts[0].inputs;
  const row = (label: string) => tree.childNodes.find((r) => r.state.semantics.label === label)!;
  const click = (label: string, mods: Mods = {}, clickCount = 1) =>
    renderer.emit({
      type: "press",
      id: row(label).id,
      button: 0,
      clientX: 5,
      clientY: 5,
      clickCount,
      bounds: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
      modifiers: { ...noMods, ...mods },
    });
  const press = (value: string, mods: Mods = {}) => inputs.key({ ...key(value), ...mods });
  const shown = () =>
    tree.childNodes
      .filter((r) => r.state.semantics.selected === true)
      .map((r) => r.state.semantics.label);
  const ringed = () =>
    tree.childNodes
      .filter((r) => r.state.paint.outline !== undefined)
      .map((r) => r.state.semantics.label);
  return {
    renderer,
    tree,
    mounted,
    inputs,
    values,
    proposals,
    selects,
    row,
    click,
    press,
    shown,
    ringed,
  };
}

test("single-select trees stay single: no multiselectable, a modified click is a plain click", () => {
  const { tree, renderer, mounted, row, selects } = outline(flat);
  expect(tree.state.semantics.multiselectable).toBeUndefined();
  const clickWith = (label: string, mods: Mods) =>
    renderer.emit({
      type: "press",
      id: row(label).id,
      button: 0,
      clientX: 5,
      clientY: 5,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
      modifiers: { ...noMods, ...mods },
    });
  clickWith("X", { meta: true });
  clickWith("Y", { shift: true });
  expect(selects).toEqual(["x", "y"]);
  expect(
    tree.childNodes.filter((r) => r.state.semantics.selected).map((r) => r.state.semantics.label),
  ).toEqual(["Y"]);
  // No row carries a ring; the tree's own focus style is the indicator.
  expect(tree.childNodes.some((r) => r.state.paint.outline !== undefined)).toBe(false);
  mounted.dispose();
});

test("multiSelect marks the tree multiselectable and each row's selected state", () => {
  const { tree, mounted, values, shown, row } = multi();
  expect(tree.state.semantics.multiselectable).toBe(true);
  values.set(["a1", "b"]);
  expect(shown()).toEqual(["A1", "B"]);
  expect(row("A").state.semantics.selected).toBe(false);
  mounted.dispose();
});

test("click selects one, Ctrl/Cmd-click toggles, Shift-click takes the visible range", () => {
  const { mounted, click, proposals, shown, selects } = multi();
  // Visible order: A, A1, A2, B, C, C1.
  click("A1");
  expect(shown()).toEqual(["A1"]);
  click("B", { meta: true });
  click("C1", { ctrl: true });
  expect(shown()).toEqual(["A1", "B", "C1"]);
  click("B", { meta: true });
  expect(shown()).toEqual(["A1", "C1"]);
  // The anchor is the last toggled row (B); the range runs from it to A.
  click("A", { shift: true });
  expect(shown()).toEqual(["A", "A1", "A2", "B"]);
  // A second Shift-click re-ranges from the same anchor.
  click("C", { shift: true });
  expect(shown()).toEqual(["B", "C"]);
  // Ctrl/Cmd+Shift adds the range to what is selected.
  click("A2", { ctrl: true });
  click("C1", { shift: true, meta: true });
  expect(shown()).toEqual(["A2", "B", "C", "C1"]);
  // Picking order: kept rows first, new ones appended, ranges from the anchor.
  expect(proposals.at(-1)).toBe("b,c,a2,c1|c1|a2");
  expect(proposals[4]).toBe("b,a2,a1,a|a|b");
  // onSelect is the single-select report; multi-select reports proposals.
  expect(selects).toEqual([]);
  mounted.dispose();
});

test("the tree shows only what the app answers", () => {
  const renderer = new RecordingRenderer();
  const tree = new Tree().nodes(flat).multiSelect();
  const mounted = new WidgetNode("column").append(tree).mount(renderer, "window");
  const got: string[][] = [];
  tree.onSelectionChange((s) => got.push([...s.values]));
  const row = (label: string) => tree.childNodes.find((r) => r.state.semantics.label === label)!;
  renderer.emit({
    type: "press",
    id: row("Y").id,
    button: 0,
    clientX: 5,
    clientY: 5,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
    modifiers: noMods,
  });
  expect(got).toEqual([["y"]]);
  expect(tree.childNodes.some((r) => r.state.semantics.selected)).toBe(false);
  tree.values(["z"]);
  expect(row("Z").state.semantics.selected).toBe(true);
  mounted.dispose();
});

test("Shift+keys extend, Ctrl/Cmd+keys move the focus row alone, Space toggles", () => {
  const { tree, mounted, inputs, press, shown, ringed, proposals } = multi();
  inputs.observeFocus({ id: tree.id, focused: true });
  press("ArrowDown");
  expect(shown()).toEqual(["A"]);
  // The focus row wears the ring while the tree has focus.
  expect(ringed()).toEqual(["A"]);
  press("ArrowDown", { shift: true });
  press("ArrowDown", { shift: true });
  expect(shown()).toEqual(["A", "A1", "A2"]);
  press("ArrowUp", { shift: true });
  expect(shown()).toEqual(["A", "A1"]);
  press("End", { shift: true });
  expect(shown()).toEqual(["A", "A1", "A2", "B", "C", "C1"]);
  press("Home", { shift: true });
  expect(shown()).toEqual(["A"]);
  const reported = proposals.length;
  // Ctrl/Cmd+arrows move the ring and report nothing.
  expect(press("ArrowDown", { meta: true }).response).toEqual({ type: "consume" });
  press("ArrowDown", { ctrl: true });
  press("ArrowDown", { meta: true });
  expect(proposals.length).toBe(reported);
  expect(ringed()).toEqual(["B"]);
  expect(shown()).toEqual(["A"]);
  expect(press(" ").response).toEqual({ type: "consume" });
  expect(shown()).toEqual(["A", "B"]);
  press("ArrowDown", { meta: true });
  press(" ", { ctrl: true });
  expect(shown()).toEqual(["A", "B", "C"]);
  press(" ");
  expect(shown()).toEqual(["A", "B"]);
  // Toggling the focus row off keeps the ring on it (the answer matched).
  expect(ringed()).toEqual(["C"]);
  // A plain arrow collapses to one row again.
  press("ArrowUp");
  expect(shown()).toEqual(["B"]);
  // Losing focus drops the ring; Enter stays the app's in multi-select.
  inputs.observeFocus({ id: tree.id, focused: false });
  expect(ringed()).toEqual([]);
  inputs.observeFocus({ id: tree.id, focused: true });
  expect(press("Enter").response).toEqual({ type: "ignored" });
  expect(press("ArrowDown", { alt: true }).response).toEqual({ type: "ignored" });
  mounted.dispose();
});

test("an outside selection moves the focus and anchor to its last row", () => {
  const { tree, mounted, inputs, press, values, shown, ringed } = multi();
  inputs.observeFocus({ id: tree.id, focused: true });
  press("ArrowDown");
  values.set(["b", "c"]);
  expect(ringed()).toEqual(["C"]);
  press("ArrowUp", { shift: true });
  expect(shown()).toEqual(["B", "C"]);
  press("ArrowUp", { shift: true });
  expect(shown()).toEqual(["A2", "B", "C"]);
  mounted.dispose();
});

test("a selected row hidden by a collapse stays selected; the focus climbs", () => {
  const { tree, mounted, inputs, press, values, ringed, row } = multi();
  inputs.observeFocus({ id: tree.id, focused: true });
  press("ArrowDown");
  press("ArrowDown");
  values.set(["a1", "b"]);
  press("ArrowUp", { meta: true });
  press("ArrowDown", { meta: true });
  expect(ringed()).toEqual(["A1"]);
  tree.expanded(["c"]);
  expect(ringed()).toEqual(["A"]);
  tree.expanded(["a", "c"]);
  expect(row("A1").state.semantics.selected).toBe(true);
  mounted.dispose();
});

test("a sortable drag of a selected row moves its selected siblings as one block", () => {
  const list: TreeNode[] = [
    {
      id: "f",
      label: "F",
      children: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
        { id: "c", label: "C" },
        { id: "d", label: "D" },
      ],
    },
    { id: "g", label: "G", children: [{ id: "g1", label: "G1" }] },
  ];
  const { renderer, tree, mounted, values, row } = multi(list, ["f", "g"]);
  const moves: string[] = [];
  const vetted: string[] = [];
  tree
    .sortable((move) => {
      vetted.push(move.ids.join(","));
      return move.parent === "f";
    })
    .onReorder((m) => moves.push(`${m.id}[${m.ids.join(",")}]>${m.parent}@${m.index}`));
  // Rows F, A, B, C, D, G, G1 are 20px tall from y=0.
  const drag = (label: string, phase: "start" | "move" | "end", y: number, hitRows: number) => {
    if (phase !== "start") {
      renderer.commandResults.push(rect(0, 200));
      for (let i = 0; i < hitRows; i++) renderer.commandResults.push(rect(i * 20, 20));
    }
    renderer.emit({
      type: "drag",
      id: row(label).id,
      phase,
      pointerId: 1,
      pointerType: "mouse",
      startX: 5,
      startY: 30,
      clientX: 5,
      clientY: y,
      deltaX: 0,
      deltaY: y - 30,
      stepX: 0,
      stepY: 0,
      bounds: { left: 0, top: 0, right: 200, bottom: 20, width: 200, height: 20 },
      modifiers: noMods,
    });
  };
  // A and C selected (plus G1 under another parent, which stays put). Drag
  // A below D: index 2 among [B, D] once the block is out.
  values.set(["c", "a", "g1"]);
  drag("A", "start", 30, 0);
  drag("A", "move", 95, 5);
  expect(row("D").state.paint.shadow).toMatchObject({ inset: true, offsetY: -2 });
  drag("A", "end", 95, 5);
  // The block comes in tree order, whichever row was grabbed.
  expect(moves).toEqual(["a[a,c]>f@2"]);
  // Hovering any row of the block lands nowhere.
  drag("C", "start", 70, 0);
  drag("C", "end", 25, 2);
  // Gathering A and C just above B is a real move: [A, C, B, D], index 0 among [B, D].
  drag("C", "start", 70, 0);
  drag("C", "end", 45, 3);
  expect(moves).toEqual(["a[a,c]>f@2", "c[a,c]>f@0"]);
  // A row that is not selected drags alone — and is selected as it goes.
  drag("D", "start", 90, 0);
  drag("D", "end", 25, 2);
  expect(moves.at(-1)).toBe("d[d]>f@0");
  expect(values.get()).toEqual(["d"]);
  expect(vetted).toContain("a,c");
  mounted.dispose();
});

test("a modified double-click selects instead of renaming", () => {
  const { tree, mounted, click, shown } = multi(flat, []);
  const renames: string[] = [];
  tree.onRename((id, name) => renames.push(`${id}=${name}`));
  click("X");
  click("Y", { meta: true }, 2);
  expect(
    tree.childNodes.some((r) => r.childNodes.some((c) => c.state.semantics.label === "Name")),
  ).toBe(false);
  expect(shown()).toEqual(["X", "Y"]);
  click("Y", {}, 2);
  expect(
    tree.childNodes.some((r) => r.childNodes.some((c) => c.state.semantics.label === "Name")),
  ).toBe(true);
  mounted.dispose();
});

test("rows written from an app effect realize the current selection, not the previous one", () => {
  // Wrench's Outline shape: one effect pushes nodes + selection. The rows'
  // own `selected` effects run after the tree re-parents them, so the
  // renderer must not re-apply a child snapshot taken before that.
  for (const multiMode of [false, true]) {
    const renderer = new RecordingRenderer();
    const tree = new Tree().expanded(["a", "c"]);
    if (multiMode) tree.multiSelect();
    const mounted = new WidgetNode("column").append(tree).mount(renderer, "window");
    const current = signal<readonly string[]>(["a1"]);
    const stop = effect(() => {
      const ids = current.get();
      if (multiMode) tree.nodes(nodes).values(ids);
      else tree.nodes(nodes).value(ids[0] ?? null);
    });
    const realized = new Map<RenderSnapshot["id"], boolean | undefined>();
    const realize = (snapshot: RenderSnapshot): void => {
      realized.set(snapshot.id, snapshot.state.semantics.selected);
      for (const next of snapshot.children) realize(next);
    };
    const shown = () => {
      mounted.flush();
      for (const batch of renderer.batches.splice(0))
        for (const patch of batch) {
          if (patch.type === "semantics" && "selected" in patch.changes)
            realized.set(patch.id, patch.changes.selected);
          if (patch.type === "children") for (const next of patch.children) realize(next);
        }
      return tree.childNodes
        .filter((row) => realized.get(row.id) === true)
        .map((row) => row.state.semantics.label);
    };
    expect(shown()).toEqual(["A1"]);
    current.set(multiMode ? ["b", "c1"] : ["b"]);
    expect(shown()).toEqual(multiMode ? ["B", "C1"] : ["B"]);
    current.set(["a2"]);
    expect(shown()).toEqual(["A2"]);
    stop();
    mounted.dispose();
  }
});

test("a multi-select dnd drop onto a branch moves every selected row in one call", () => {
  const list: TreeNode[] = [
    {
      id: "f",
      label: "F",
      children: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ],
    },
    { id: "g", label: "G", children: [{ id: "g1", label: "G1", children: [] }] },
    { id: "h", label: "H", children: [] },
    { id: "x", label: "X" },
  ];
  const { renderer, tree, mounted, values, proposals, row, click } = multi(list, ["f", "g"]);
  const moves: string[] = [];
  tree.dnd().onMove((source, target, ids) => moves.push(`${source}[${ids.join(",")}]>${target}`));
  // Rows F, A, B, G, G1, H, X are 20px tall from y=0.
  const drag = (label: string, phase: "start" | "move" | "end", y: number, hitRows: number) => {
    // Under the 4px threshold nothing is measured.
    if (phase !== "start" && Math.abs(y - 30) >= 4) {
      renderer.commandResults.push(rect(0, 200));
      for (let i = 0; i < hitRows; i++) renderer.commandResults.push(rect(i * 20, 20));
    }
    renderer.emit({
      type: "drag",
      id: row(label).id,
      phase,
      pointerId: 1,
      pointerType: "mouse",
      startX: 5,
      startY: 30,
      clientX: 5,
      clientY: y,
      deltaX: 0,
      deltaY: y - 30,
      stepX: 0,
      stepY: 0,
      bounds: { left: 0, top: 0, right: 200, bottom: 20, width: 200, height: 20 },
      modifiers: noMods,
    });
  };
  // Picked X, then A, then G1: the drop reports them in TREE order.
  values.set(["x", "a", "g1"]);
  drag("A", "start", 30, 0);
  drag("A", "move", 105, 6);
  expect(row("H").state.paint.outline).toBeDefined();
  drag("A", "end", 105, 6);
  expect(moves).toEqual(["a[a,g1,x]>h"]);
  expect(row("H").state.paint.outline).toBeUndefined();
  // A selected branch carries its selected children; dropping into a dragged
  // subtree lands nowhere.
  values.set(["g", "g1"]);
  drag("G", "start", 70, 0);
  drag("G", "end", 90, 5);
  expect(moves).toHaveLength(1);
  drag("G", "start", 70, 0);
  drag("G", "end", 105, 6);
  expect(moves.at(-1)).toBe("g[g]>h");
  // An unselected row is selected when the drag gets going, then moves alone.
  const before = proposals.length;
  drag("B", "start", 50, 0);
  drag("B", "move", 32, 0);
  expect(proposals.length).toBe(before);
  drag("B", "move", 105, 6);
  expect(values.get()).toEqual(["b"]);
  drag("B", "end", 105, 6);
  expect(moves.at(-1)).toBe("b[b]>h");
  // A Ctrl-click on an unselected row still toggles (no press-time select).
  click("X", { ctrl: true });
  expect(values.get()).toEqual(["b", "x"]);
  mounted.dispose();
});

test("single-select dnd reports the dragged row alone and never selects on drag", () => {
  const { renderer, tree, mounted, row } = outline(nodes);
  tree.expanded(["a", "c"]);
  const moves: string[] = [];
  const selected: string[] = [];
  tree.onSelect((id) => selected.push(id));
  tree.dnd().onMove((source, target, ids) => moves.push(`${source}[${ids.join(",")}]>${target}`));
  // Rows A, A1, A2, B, C, C1 are 20px tall from y=0.
  const emit = (label: string, phase: "start" | "move" | "end", y: number, hitRows: number) => {
    if (phase !== "start") {
      renderer.commandResults.push(rect(0, 200));
      for (let i = 0; i < hitRows; i++) renderer.commandResults.push(rect(i * 20, 20));
    }
    renderer.emit({
      type: "drag",
      id: row(label).id,
      phase,
      pointerId: 1,
      pointerType: "mouse",
      startX: 5,
      startY: 30,
      clientX: 5,
      clientY: y,
      deltaX: 0,
      deltaY: y - 30,
      stepX: 0,
      stepY: 0,
      bounds: { left: 0, top: 0, right: 200, bottom: 20, width: 200, height: 20 },
      modifiers: noMods,
    });
  };
  emit("B", "start", 70, 0);
  emit("B", "move", 90, 5);
  emit("B", "end", 90, 5);
  expect(moves).toEqual(["b[b]>c"]);
  expect(selected).toEqual([]);
  mounted.dispose();
});
