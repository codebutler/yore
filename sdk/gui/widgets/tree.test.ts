import { expect, test } from "bun:test";
import type { KeyInput } from "../../platform/keyboard.ts";
import type { RenderCommand } from "../../platform/renderer/types.ts";
import { RecordingRenderer, WidgetNode } from "../widget-kernel.ts";
import { Tree, type TreeNode } from "./tree.ts";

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
