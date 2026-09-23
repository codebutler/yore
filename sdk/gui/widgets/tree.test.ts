import { expect, test } from "bun:test";
import type { KeyInput } from "../../platform/keyboard.ts";
import type { RenderCommand } from "../../platform/renderer/types.ts";
import { RecordingRenderer, WidgetNode } from "../widget-kernel.ts";
import { effect, signal } from "../reactive.ts";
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
