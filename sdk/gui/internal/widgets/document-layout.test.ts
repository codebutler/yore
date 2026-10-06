import { expect, test } from "bun:test";
import { signal } from "../../../std/signal.ts";
import { RecordingRenderer, type WidgetNode } from "../../widget-kernel.ts";
import type {
  Rect,
  RenderResult,
  WidgetEvent,
  WidgetId,
} from "../../../platform/renderer/types.ts";
import { Box } from "./box.ts";
import { DocumentGroupFrame, type DocumentGroupGrip } from "./document-group-frame.ts";
import type { DocumentTab } from "./document-tabs.ts";
import { DocumentLayout } from "./document-layout.ts";
import { type DocTree } from "../document-layout-model.ts";

const modifiers = { shift: false, alt: false, ctrl: false, meta: false };

function rect(left: number, top: number, width: number, height: number): RenderResult {
  const value: Rect = { left, top, width, height, right: left + width, bottom: top + height };
  return { type: "rect", rect: value };
}

function pointer(
  id: WidgetId,
  phase: "down" | "move" | "up" | "cancel",
  x: number,
  y: number,
  button = 0,
): Extract<WidgetEvent, { type: "pointer" }> {
  return {
    type: "pointer",
    id,
    phase,
    pointerId: 7,
    pointerType: "mouse",
    primary: true,
    button,
    buttons: phase === "up" ? 0 : button === 1 ? 4 : 1,
    clientX: x,
    clientY: y,
    movementX: 0,
    movementY: 0,
    pressure: 0.5,
    bounds: { left: 0, top: 0, right: 80, bottom: 24, width: 80, height: 24 },
    modifiers,
  } as Extract<WidgetEvent, { type: "pointer" }>;
}

function findAll(root: WidgetNode, match: (node: WidgetNode) => boolean): WidgetNode[] {
  const out: WidgetNode[] = [];
  const walk = (node: WidgetNode) => {
    if (match(node)) out.push(node);
    node.childNodes.forEach(walk);
  };
  walk(root);
  return out;
}

const tabRows = (root: WidgetNode) => findAll(root, (n) => n.state.semantics.role === "tab");

test("a group frame renders a tab row per tab and reports activation and close requests", () => {
  const tabs = signal<readonly DocumentTab[]>([
    { id: "a", title: "A" },
    { id: "b", title: "B" },
  ]);
  const active = signal<string | null>("a");
  const events: string[] = [];
  const frame = new DocumentGroupFrame("g1")
    .bindTabs(tabs)
    .bindActive(active)
    .onActivate((id) => events.push(`activate:${id}`))
    .onClose((id) => events.push(`close:${id}`));
  const renderer = new RecordingRenderer();
  frame.mount(renderer, "root");
  const rows = tabRows(frame);
  expect(rows.length).toBe(2);
  expect(rows[0]!.state.semantics.selected).toBe(true);
  renderer.emit(pointer(rows[1]!.id, "down", 100, 10, 1)); // middle-click closes
  expect(events).toEqual(["close:b"]);
});

test("a frame reports grip samples from a tab and none from its close button", () => {
  const tabs = signal<readonly DocumentTab[]>([{ id: "a", title: "A" }]);
  const grips: DocumentGroupGrip[] = [];
  const frame = new DocumentGroupFrame("g1")
    .bindTabs(tabs)
    .bindActive(signal("a"))
    .onGrip((sample) => grips.push(sample));
  const renderer = new RecordingRenderer();
  frame.mount(renderer, "root");
  const row = tabRows(frame)[0]!;
  renderer.emit(pointer(row.id, "down", 10, 10));
  renderer.emit(pointer(row.id, "move", 40, 12));
  renderer.emit(pointer(row.id, "up", 40, 12));
  expect(grips.map((g) => `${g.phase}:${g.tab}:${g.x}`)).toEqual([
    "down:a:10",
    "move:a:40",
    "up:a:40",
  ]);
  const close = findAll(row, (n) => n.state.semantics.label === "Close tab")[0]!;
  grips.length = 0;
  renderer.emit(pointer(close.id, "down", 70, 10));
  expect(grips).toEqual([]);
});

test("a frame measures its strip, pane and tabs", () => {
  const frame = new DocumentGroupFrame("g1")
    .bindTabs(signal<readonly DocumentTab[]>([{ id: "a", title: "A" }]))
    .bindActive(signal("a"));
  const renderer = new RecordingRenderer();
  frame.mount(renderer, "root");
  renderer.commandResults.push(rect(0, 0, 400, 24), rect(0, 24, 400, 276), rect(0, 0, 80, 24));
  expect(frame.stripRect()).toEqual({ left: 0, top: 0, width: 400, height: 24 });
  expect(frame.paneRect()).toEqual({ left: 0, top: 24, width: 400, height: 276 });
  expect(frame.tabRects()).toEqual([{ id: "a", rect: { left: 0, top: 0, width: 80, height: 24 } }]);
});

test("the trailing slot sits after the strip and can move to another frame", () => {
  const plus = new Box();
  const one = new DocumentGroupFrame("g1")
    .bindTabs(signal([]))
    .bindActive(signal(null))
    .trailing(plus);
  expect(one.contains(plus)).toBe(true);
  const two = new DocumentGroupFrame("g2").bindTabs(signal([])).bindActive(signal(null));
  one.trailing(null);
  two.trailing(plus);
  expect(one.contains(plus)).toBe(false);
  expect(two.contains(plus)).toBe(true);
});

interface Doc extends DocumentTab {
  readonly id: string;
  readonly title: string;
}
const doc = (id: string): Doc => ({ id, title: id.toUpperCase() });

function shapeOf(node: DocTree): unknown {
  if (node.kind === "split") return { [node.axis]: node.children.map(shapeOf) };
  return `${node.id}:${node.tabs.map((t) => (t === node.active ? `${t}*` : t)).join(",")}`;
}

function setup(ids: string[]) {
  const list = signal<readonly Doc[]>(ids.map(doc));
  const active = signal<string | null>(ids[0] ?? null);
  const built: string[] = [];
  const panes = new Map<string, Box>();
  const closes: string[] = [];
  const layout = new DocumentLayout<Doc>()
    .bindTabs(list)
    .bindActive(active)
    .pane((tab) => {
      built.push(tab.id);
      const pane = new Box();
      panes.set(tab.id, pane);
      return pane;
    })
    .onClose((id) => closes.push(id));
  const renderer = new RecordingRenderer();
  layout.mount(renderer, "root");
  return { list, active, built, panes, closes, layout, renderer };
}

test("an unsplit layout shows one frame and builds only the active pane", () => {
  const { layout, built } = setup(["a", "b"]);
  expect(shapeOf(layout.value().root)).toBe("g1:a*,b");
  expect(findAll(layout, (n) => n instanceof DocumentGroupFrame).length).toBe(1);
  expect(built).toEqual(["a"]);
});

test("splitting moves the live pane — the same widget — into the new group", () => {
  const { layout, active, panes, built } = setup(["a", "b"]);
  active.set("b");
  const paneB = panes.get("b")!;
  layout.splitTab("b", "right");
  expect(shapeOf(layout.value().root)).toEqual({ x: ["g1:a*", "g2:b*"] });
  expect(findAll(layout, (n) => n instanceof DocumentGroupFrame).length).toBe(2);
  expect(layout.paneFor("b")!.contains(paneB) || layout.paneFor("b") === paneB).toBe(true);
  expect(paneB.lifecycle).toBe("mounted");
  expect(built).toEqual(["a", "b"]);
  expect(active.get()).toBe("b");
});

test("activating writes the app signal; the app writing an id focuses its group", () => {
  const { layout, active } = setup(["a", "b", "c"]);
  layout.splitTab("c", "right");
  expect(active.get()).toBe("c");
  active.set("a");
  expect(layout.value().focusedGroup).toBe("g1");
  expect(active.get()).toBe("a");
});

test("closing the active tab of a split group activates its group neighbour", () => {
  const { layout, active, list } = setup(["a", "b", "c", "d"]);
  layout.splitTab("c", "right");
  layout.moveTabToGroup("d", "g2");
  // g1: a,b | g2: c,d* (focused)
  active.set(null); // the app forgot which tab it had
  expect(active.get()).toBe("d");
  list.set(list.get().filter((t) => t.id !== "d"));
  expect(shapeOf(layout.value().root)).toEqual({ x: ["g1:a*,b", "g2:c*"] });
  expect(active.get()).toBe("c");
});

test("a pane is disposed once, when its tab leaves the list", () => {
  const { list, panes, active } = setup(["a", "b"]);
  active.set("b");
  const paneB = panes.get("b")!;
  list.set([doc("a")]);
  expect(paneB.lifecycle).toBe("disposed");
});

test("the empty state shows when the last tab goes, and onEmpty fires once", () => {
  const empty = new Box();
  let emptied = 0;
  const { layout, list } = setup(["a"]);
  layout.emptyState(empty).onEmpty(() => emptied++);
  list.set([]);
  expect(shapeOf(layout.value().root)).toBe("g1:");
  expect(empty.state.layout?.hidden ?? false).toBe(false);
  expect(emptied).toBe(1);
  list.set([]);
  expect(emptied).toBe(1);
});

test("a new tab lands in the focused group and becomes active", () => {
  const { layout, list, active } = setup(["a", "b"]);
  layout.splitTab("b", "bottom");
  layout.focusGroup("up");
  list.set([...list.get(), doc("n")]);
  expect(shapeOf(layout.value().root)).toEqual({ y: ["g1:a,n*", "g2:b*"] });
  expect(active.get()).toBe("n");
});

test("a drag under the threshold is a click; past it, a drop on a region moves the tab", () => {
  const { layout, renderer, active } = setup(["a", "b"]);
  const rowB = tabRows(layout).find((n) => n.state.semantics.label === "B" || true)!;
  const rows = tabRows(layout);
  renderer.emit(pointer(rows[1]!.id, "down", 100, 10));
  renderer.emit(pointer(rows[1]!.id, "move", 102, 11));
  renderer.emit(pointer(rows[1]!.id, "up", 102, 11));
  expect(shapeOf(layout.value().root)).toBe("g1:a*,b");
  // Lift and drop on the right band of the only group's pane: split right.
  renderer.emit(pointer(rows[1]!.id, "down", 100, 10));
  renderer.commandResults.push(
    rect(0, 0, 800, 24), // strip
    rect(0, 24, 800, 576), // pane
    rect(0, 0, 80, 24), // tab a
    rect(80, 0, 80, 24), // tab b
  );
  renderer.emit(pointer(rows[1]!.id, "move", 400, 300));
  renderer.emit(pointer(rows[1]!.id, "move", 780, 300));
  renderer.emit(pointer(rows[1]!.id, "up", 780, 300));
  expect(shapeOf(layout.value().root)).toEqual({ x: ["g1:a*", "g2:b*"] });
  expect(active.get()).toBe("b");
  void rowB;
});

test("the empty state survives a group collapsing and still shows when the last tab goes", () => {
  const list = signal<readonly Doc[]>([doc("a"), doc("b")]);
  const active = signal<string | null>("a");
  const empty = new Box();
  const layout = new DocumentLayout<Doc>()
    .bindTabs(list)
    .bindActive(active)
    .pane(() => new Box())
    .emptyState(empty);
  const renderer = new RecordingRenderer();
  layout.mount(renderer, "root");
  layout.splitTab("b", "right");
  list.set([doc("a")]);
  expect(empty.lifecycle).not.toBe("disposed");
  expect(active.get()).toBe("a");
  list.set([]);
  expect(empty.lifecycle).not.toBe("disposed");
  expect(empty.state.layout?.hidden ?? false).toBe(false);
  expect(active.get()).toBeNull();
});

test("a tab removed mid-drag ends the drag, and its group can drag again", () => {
  const { layout, renderer, list } = setup(["a", "b", "c"]);
  const rows = tabRows(layout);
  renderer.emit(pointer(rows[1]!.id, "down", 100, 10));
  renderer.commandResults.push(
    rect(0, 0, 800, 24),
    rect(0, 24, 800, 576),
    rect(0, 0, 80, 24),
    rect(80, 0, 80, 24),
    rect(160, 0, 80, 24),
  );
  renderer.emit(pointer(rows[1]!.id, "move", 400, 300));
  list.set([doc("a"), doc("c")]);
  const rowC = tabRows(layout)[1]!;
  renderer.emit(pointer(rowC.id, "down", 120, 10));
  renderer.commandResults.push(
    rect(0, 0, 800, 24),
    rect(0, 24, 800, 576),
    rect(0, 0, 80, 24),
    rect(80, 0, 80, 24),
  );
  renderer.emit(pointer(rowC.id, "move", 400, 300));
  renderer.emit(pointer(rowC.id, "move", 780, 300));
  renderer.emit(pointer(rowC.id, "up", 780, 300));
  expect(shapeOf(layout.value().root)).toEqual({ x: ["g1:a*", "g2:c*"] });
});

test("each group is a labelled group named by its position", () => {
  const { layout } = setup(["a", "b"]);
  layout.splitTab("b", "right");
  const frames = findAll(layout, (n) => n instanceof DocumentGroupFrame);
  expect(frames.map((f) => [f.state.semantics.role, f.state.semantics.label])).toEqual([
    ["group", "Group 1"],
    ["group", "Group 2"],
  ]);
});

test("groups() is one live signal, not a new one per call", () => {
  const { layout } = setup(["a", "b"]);
  expect(layout.groups()).toBe(layout.groups());
});

test("a group's tabs never pan or select text under a drag", () => {
  const { layout } = setup(["a"]);
  const row = tabRows(layout)[0]!;
  expect(row.state.paint?.touchAction).toBe("none");
  expect(row.state.paint?.userSelect).toBe("none");
});
