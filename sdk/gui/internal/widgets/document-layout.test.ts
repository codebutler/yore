import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { computed, signal } from "../../../std/signal.ts";
import { RecordingRenderer, type WidgetNode } from "../../widget-kernel.ts";
import type {
  Rect,
  RenderResult,
  WidgetEvent,
  WidgetId,
} from "../../../platform/renderer/types.ts";
import { Box } from "./box.ts";
import { DocumentGroupFrame, type DocumentGroupGrip } from "./document-group-frame.ts";
import type { DocumentLayoutTab } from "./document-tab-row.ts";
import { DocumentLayout } from "./document-layout.ts";
import { Icon } from "./icon.ts";
import { Menu } from "../menu-tree.ts";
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

const tabRows = (root: WidgetNode) =>
  findAll(root, (n) => widgetKernel(n).state.semantics.role === "tab");

test("a group frame renders a tab row per tab and reports activation and close requests", () => {
  const tabs = signal<readonly DocumentLayoutTab[]>([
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
  widgetKernel(frame).mount(renderer, "root");
  const rows = tabRows(frame);
  expect(rows.length).toBe(2);
  expect(widgetKernel(rows[0]).state.semantics.selected).toBe(true);
  renderer.emit(pointer(rows[1].id, "down", 100, 10, 1)); // middle-click closes
  expect(events).toEqual(["close:b"]);
});

test("a frame reports grip samples from a tab and none from its close button", () => {
  const tabs = signal<readonly DocumentLayoutTab[]>([{ id: "a", title: "A" }]);
  const grips: DocumentGroupGrip[] = [];
  const frame = new DocumentGroupFrame("g1")
    .bindTabs(tabs)
    .bindActive(signal("a"))
    .onGrip((sample) => grips.push(sample));
  const renderer = new RecordingRenderer();
  widgetKernel(frame).mount(renderer, "root");
  const row = tabRows(frame)[0];
  renderer.emit(pointer(row.id, "down", 10, 10));
  renderer.emit(pointer(row.id, "move", 40, 12));
  renderer.emit(pointer(row.id, "up", 40, 12));
  expect(grips.map((g) => `${g.phase}:${g.tab}:${String(g.x)}`)).toEqual([
    "down:a:10",
    "move:a:40",
    "up:a:40",
  ]);
  const close = findAll(row, (n) => widgetKernel(n).state.semantics.label === "Close tab")[0];
  grips.length = 0;
  renderer.emit(pointer(close.id, "down", 70, 10));
  expect(grips).toEqual([]);
});

test("a frame measures its strip, pane and tabs", () => {
  const frame = new DocumentGroupFrame("g1")
    .bindTabs(signal<readonly DocumentLayoutTab[]>([{ id: "a", title: "A" }]))
    .bindActive(signal("a"));
  const renderer = new RecordingRenderer();
  widgetKernel(frame).mount(renderer, "root");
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

interface Doc extends DocumentLayoutTab {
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
    .bindActiveTab(active)
    .onClose((id) => closes.push(id));
  layout.onPaneNeeded((id) => {
    built.push(id);
    const pane = new Box();
    panes.set(id, pane);
    layout.paneContent(id, pane);
  });
  const renderer = new RecordingRenderer();
  widgetKernel(layout).mount(renderer, "root");
  return { list, active, built, panes, closes, layout, renderer };
}

test("onPaneNeeded asks once per shown tab, and paneContent answers it", () => {
  const asked: string[] = [];
  const layout = new DocumentLayout();
  layout.onPaneNeeded((id) => asked.push(id)).tabs([doc("a"), doc("b")]);
  widgetKernel(layout).mount(new RecordingRenderer(), "root");
  // A new tab joins the focused group in front: "b" shows first.
  expect(asked).toEqual(["b"]);
  const pane = new Box();
  layout.paneContent("b", pane);
  expect(layout.paneFor("b")).toBe(pane);
  layout.activeTab("a");
  layout.activeTab("b");
  expect(asked).toEqual(["b", "a"]);
  // A tab that leaves and comes back is asked about again.
  layout.tabs([doc("b")]);
  layout.tabs([doc("b"), doc("a")]);
  layout.activeTab("a");
  expect(asked).toEqual(["b", "a", "a"]);
});

test("a late paneContent for a tab that has gone is dropped", () => {
  const layout = new DocumentLayout().onPaneNeeded(() => {});
  layout.tabs([doc("a")]);
  widgetKernel(layout).mount(new RecordingRenderer(), "root");
  const late = new Box();
  layout.paneContent("gone", late);
  expect(layout.paneFor("gone")).toBeNull();
  expect(late.lifecycle).toBe("disposed");
});

test("a tab whose icon follows a signal repaints its row's icon", () => {
  const icon = signal("globe");
  const list = signal<readonly DocumentLayoutTab[]>([{ id: "a", title: "A", icon }]);
  const layout: DocumentLayout = new DocumentLayout().bindTabs(list);
  layout.onPaneNeeded((id) => layout.paneContent(id, new Box()));
  widgetKernel(layout).mount(new RecordingRenderer(), "root");
  // The row's own icon is its first (the close button and strip chevron follow).
  const icon0 = () =>
    String(widgetKernel(findAll(layout, (n) => n instanceof Icon)[0]).state.content.icon);
  expect(icon0()).toBe(String(widgetKernel(new Icon("globe")).state.content.icon));
  icon.set("loader");
  expect(icon0()).toBe(String(widgetKernel(new Icon("loader")).state.content.icon));
});

test("groups report their active tab and follow activation", () => {
  const { layout, active } = setup(["a", "b", "c"]);
  layout.splitTab("c", "right");
  expect(layout.groups().map((g) => g.active)).toEqual(["a", "c"]);
  active.set("b");
  expect(layout.groups().map((g) => g.active)).toEqual(["b", "c"]);
});

test("placeNext puts a new tab right after another, in its group, and activates it", () => {
  const { layout, list, active } = setup(["a", "b", "c"]);
  layout.splitTab("c", "right");
  active.set("a"); // g1 focused: a*, b | g2: c
  layout.placeNext("n", { after: "c" });
  list.set([...list.get(), doc("n")]);
  expect(shapeOf(layout.value().root)).toEqual({ x: ["g1:a*,b", "g2:c,n*"] });
  expect(active.get()).toBe("n");
});

test("placeNext in the background keeps the group's active tab", () => {
  const { layout, list, active } = setup(["a", "b"]);
  layout.placeNext("n", { after: "a", background: true });
  list.set([...list.get(), doc("n")]);
  expect(shapeOf(layout.value().root)).toBe("g1:a*,n,b");
  expect(active.get()).toBe("a");
});

test("a placeNext hint for a tab that never arrives changes nothing", () => {
  const { layout, list } = setup(["a", "b"]);
  layout.placeNext("ghost", { after: "a" });
  list.set([...list.get(), doc("c")]);
  expect(shapeOf(layout.value().root)).toBe("g1:a,b,c*");
});

test("an unsplit layout shows one frame and builds only the active pane", () => {
  const { layout, built } = setup(["a", "b"]);
  expect(shapeOf(layout.value().root)).toBe("g1:a*,b");
  expect(findAll(layout, (n) => n instanceof DocumentGroupFrame).length).toBe(1);
  expect(built).toEqual(["a"]);
});

test("splitting moves the live pane — the same widget — into the new group", () => {
  const { layout, active, panes, built } = setup(["a", "b"]);
  active.set("b");
  const paneB = requiredFixtureValue(
    panes.get("b"),
    'splitting moves the live pane — the same widget — into the new group requires panes.get("b")',
  );
  layout.splitTab("b", "right");
  expect(shapeOf(layout.value().root)).toEqual({ x: ["g1:a*", "g2:b*"] });
  expect(findAll(layout, (n) => n instanceof DocumentGroupFrame).length).toBe(2);
  expect(
    requiredFixtureValue(
      layout.paneFor("b"),
      'splitting moves the live pane — the same widget — into the new group requires layout.paneFor("b")',
    ).contains(paneB) || layout.paneFor("b") === paneB,
  ).toBe(true);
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
  const paneB = requiredFixtureValue(
    panes.get("b"),
    'a pane is disposed once, when its tab leaves the list requires panes.get("b")',
  );
  list.set([doc("a")]);
  expect(paneB.lifecycle).toBe("disposed");
});

test("the empty state shows when the last tab goes, and onEmpty fires once", async () => {
  const empty = new Box();
  let emptied = 0;
  const { layout, list } = setup(["a"]);
  layout.emptyState(empty).onEmpty(() => emptied++);
  list.set([]);
  expect(shapeOf(layout.value().root)).toBe("g1:");
  expect(widgetKernel(empty).state.layout.hidden ?? false).toBe(false);
  // onEmpty waits one microtask (a last tab may be moving to another window).
  expect(emptied).toBe(0);
  await Promise.resolve();
  expect(emptied).toBe(1);
  list.set([]);
  await Promise.resolve();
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
  const rowB = requiredFixtureValue(
    tabRows(layout).at(0),
    "a drag under the threshold is a click; past it, a drop on a region moves the tab requires tabRows(layout).at(0)",
  );
  const rows = tabRows(layout);
  renderer.emit(pointer(rows[1].id, "down", 100, 10));
  renderer.emit(pointer(rows[1].id, "move", 102, 11));
  renderer.emit(pointer(rows[1].id, "up", 102, 11));
  expect(shapeOf(layout.value().root)).toBe("g1:a*,b");
  // Lift and drop on the right band of the only group's pane: split right.
  renderer.emit(pointer(rows[1].id, "down", 100, 10));
  renderer.commandResults.push(
    rect(0, 0, 800, 24), // strip
    rect(0, 24, 800, 576), // pane
    rect(0, 0, 80, 24), // tab a
    rect(80, 0, 80, 24), // tab b
  );
  renderer.emit(pointer(rows[1].id, "move", 400, 300));
  renderer.emit(pointer(rows[1].id, "move", 780, 300));
  renderer.emit(pointer(rows[1].id, "up", 780, 300));
  expect(shapeOf(layout.value().root)).toEqual({ x: ["g1:a*", "g2:b*"] });
  expect(active.get()).toBe("b");
  void rowB;
});

test("the empty state survives a group collapsing and still shows when the last tab goes", () => {
  const list = signal<readonly Doc[]>([doc("a"), doc("b")]);
  const active = signal<string | null>("a");
  const empty = new Box();
  const layout = new DocumentLayout<Doc>().bindTabs(list).bindActiveTab(active).emptyState(empty);
  layout.onPaneNeeded((id) => layout.paneContent(id, new Box()));
  const renderer = new RecordingRenderer();
  widgetKernel(layout).mount(renderer, "root");
  layout.splitTab("b", "right");
  list.set([doc("a")]);
  expect(empty.lifecycle).not.toBe("disposed");
  expect(active.get()).toBe("a");
  list.set([]);
  expect(empty.lifecycle).not.toBe("disposed");
  expect(widgetKernel(empty).state.layout.hidden ?? false).toBe(false);
  expect(active.get()).toBeNull();
});

test("a tab removed mid-drag ends the drag, and its group can drag again", () => {
  const { layout, renderer, list } = setup(["a", "b", "c"]);
  const rows = tabRows(layout);
  renderer.emit(pointer(rows[1].id, "down", 100, 10));
  renderer.commandResults.push(
    rect(0, 0, 800, 24),
    rect(0, 24, 800, 576),
    rect(0, 0, 80, 24),
    rect(80, 0, 80, 24),
    rect(160, 0, 80, 24),
  );
  renderer.emit(pointer(rows[1].id, "move", 400, 300));
  list.set([doc("a"), doc("c")]);
  const rowC = tabRows(layout)[1];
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
  expect(
    frames.map((f) => [
      widgetKernel(f).state.semantics.role,
      widgetKernel(f).state.semantics.label,
    ]),
  ).toEqual([
    ["group", "Group 1"],
    ["group", "Group 2"],
  ]);
});

test("groups() read in a computed follows the arrangement", () => {
  const { layout } = setup(["a", "b"]);
  const count = computed(() => layout.groups().length);
  expect(count.get()).toBe(1);
  layout.splitTab("b", "right");
  expect(count.get()).toBe(2);
});

test("a group's tabs never pan or select text under a drag", () => {
  const { layout } = setup(["a"]);
  const row = tabRows(layout)[0];
  expect(widgetKernel(row).state.paint.ownsTouch).toBe(true);
  expect(widgetKernel(row).state.paint.selectableText).toBe(false);
});

// ── Across windows ──────────────────────────────────────────────────────────

import { recordingEnvironment } from "../../test-environment.ts";
import { installWindowStack } from "../../../platform/window-stack.ts";
import { Window } from "./window.ts";
import { createSandboxEnvironment } from "../sandbox-environment.ts";
import { attachHostServices } from "../host-services.ts";
import { windowsOpeningIn } from "../window-presenter.ts";
import type { DocumentAdoptRequest, DocumentTearOffRequest } from "./document-layout.ts";

interface Side {
  readonly win: Window;
  readonly layout: DocumentLayout<Doc>;
  readonly list: ReturnType<typeof signal<readonly Doc[]>>;
  readonly active: ReturnType<typeof signal<string | null>>;
  readonly built: string[];
  readonly panes: Map<string, Box>;
  readonly adopts: DocumentAdoptRequest[];
}

function twoWindows(options: { host?: boolean; refuse?: boolean } = {}) {
  const env = recordingEnvironment(1600);
  const rects = new Map<number, Rect>();
  const original = env.renderer.command.bind(env.renderer);
  env.renderer.command = (tree, command) => {
    if (command.type === "measure") {
      const rect = rects.get(command.id as number);
      if (rect) return { type: "rect", rect };
      return { type: "rect", rect: { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 } };
    }
    return original(tree, command);
  };
  const opened: DocumentTearOffRequest[] = [];
  const make = (name: string, ids: string[]): Side => {
    const list = signal<readonly Doc[]>(ids.map(doc));
    const active = signal<string | null>(ids[0] ?? null);
    const built: string[] = [];
    const panes = new Map<string, Box>();
    const adopts: DocumentAdoptRequest[] = [];
    const layout: DocumentLayout<Doc> = new DocumentLayout<Doc>({ key: "k" })
      .bindTabs(list)
      .bindActiveTab(active)
      .onAdopt((request) => adopts.push(request));
    layout.onPaneNeeded((id) => {
      built.push(id);
      const pane = new Box();
      panes.set(id, pane);
      layout.paneContent(id, pane);
    });
    if (options.host) layout.onTearOff((request) => opened.push(request));
    const win = new Window({ frame: { name } }).child(layout);
    env.environment.mount(win);
    return { win, layout, list, active, built, panes, adopts };
  };
  const a = make("A", ["x", "y"]);
  const b = make("B", ["z"]);
  const rect = (left: number, top: number, width: number, height: number): Rect => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  });
  /** Lay one side's single group out at `left`: an 800×600 layout, 24px strip. */
  const place = (side: Side, left: number) => {
    rects.set(side.layout.id as number, rect(left, 0, 800, 600));
    const frame = findAll(
      side.layout,
      (n) => n instanceof DocumentGroupFrame,
    )[0] as DocumentGroupFrame;
    rects.set(frame.childNodes[0].id as number, rect(left, 0, 800, 24));
    rects.set(frame.body.id as number, rect(left, 24, 800, 576));
    tabRows(frame).forEach((row, index) =>
      rects.set(row.id as number, rect(left + index * 80, 0, 80, 24)),
    );
  };
  // Peers register once mounted, on the environment's (manual) scheduler.
  env.scheduler.flush();
  place(a, 0);
  place(b, 800);
  let front: (x: number) => string | null = (x) =>
    x < 800 ? String(a.win.frameId()) : x < 1600 ? String(b.win.frameId()) : null;
  const uninstall = installWindowStack((x) => front(x));
  return {
    env,
    a,
    b,
    opened,
    place,
    setFront: (fn: (x: number) => string | null) => (front = fn),
    dispose: uninstall,
  };
}

test("a record moved remove-then-add hands the same live pane to the other window", async () => {
  const t = twoWindows();
  const paneX = requiredFixtureValue(
    t.a.panes.get("x"),
    'a record moved remove-then-add hands the same live pane to the other window requires t.a.panes.get("x")',
  );
  t.a.list.set([doc("y")]);
  t.b.list.set([doc("z"), doc("x")]);
  await Promise.resolve();
  await Promise.resolve();
  expect(t.b.layout.paneFor("x")).toBe(paneX);
  expect(paneX.lifecycle).not.toBe("disposed");
  expect(t.b.built).toEqual(["z"]);
  t.dispose();
});

test("a record moved add-then-remove hands the pane over too", async () => {
  const t = twoWindows();
  const paneX = requiredFixtureValue(
    t.a.panes.get("x"),
    'a record moved add-then-remove hands the pane over too requires t.a.panes.get("x")',
  );
  t.b.list.set([doc("z"), doc("x")]);
  t.a.list.set([doc("y")]);
  await Promise.resolve();
  await Promise.resolve();
  expect(t.b.layout.paneFor("x")).toBe(paneX);
  expect(paneX.lifecycle).not.toBe("disposed");
  expect(t.a.built).toEqual(["x", "y"]);
  t.dispose();
});

function drag(t: ReturnType<typeof twoWindows>, from: Side, row: number, to: [number, number]) {
  const rows = tabRows(from.layout);
  const id = rows[row].id;
  // The recording renderer emits into the LAST mounted tree by default; each
  // window is its own tree, so aim at the source window's (mounted A, then B).
  const tree = t.env.renderer.mounts[from === t.a ? 0 : 1];
  t.env.renderer.emit(pointer(id, "down", 40 + row * 80, 10), tree);
  t.env.renderer.emit(pointer(id, "move", 300, 300), tree);
  t.env.renderer.emit(pointer(id, "move", to[0], to[1]), tree);
  t.env.renderer.emit(pointer(id, "up", to[0], to[1]), tree);
}

test("dropping on another window's layout asks that app to adopt, then places the tab there", async () => {
  const t = twoWindows();
  t.b.layout.onAdopt((request) => {
    t.b.adopts.push(request);
    // The app moves the record: out of A, into B.
    t.a.list.set(t.a.list.get().filter((tab) => tab.id !== request.tab));
    t.b.list.set([...t.b.list.get(), doc(request.tab)]);
  });
  const paneX = requiredFixtureValue(
    t.a.panes.get("x"),
    'dropping on another window\'s layout asks that app to adopt, then places the tab there requires t.a.panes.get("x")',
  );
  drag(t, t.a, 0, [1580, 300]); // B's right band: split right
  await Promise.resolve();
  await Promise.resolve();
  expect(t.b.adopts.map((r) => [r.tab, r.from === t.a.win])).toEqual([["x", true]]);
  expect(shapeOf(t.b.layout.value().root)).toEqual({ x: ["g1:z*", "g2:x*"] });
  expect(t.b.layout.paneFor("x")).toBe(paneX);
  expect(shapeOf(t.a.layout.value().root)).toBe("g1:y*");
  t.dispose();
});

test("a refused adoption leaves the tab and its pane where they were", async () => {
  const t = twoWindows();
  const paneX = requiredFixtureValue(
    t.a.panes.get("x"),
    'a refused adoption leaves the tab and its pane where they were requires t.a.panes.get("x")',
  );
  drag(t, t.a, 0, [1200, 300]); // B's middle: join — but B's app does nothing
  await Promise.resolve();
  await Promise.resolve();
  expect(t.b.adopts.length).toBe(1);
  expect(shapeOf(t.a.layout.value().root)).toBe("g1:x*,y");
  expect(t.a.layout.paneFor("x")).toBe(paneX);
  expect(paneX.lifecycle).not.toBe("disposed");
  t.dispose();
});

test("over its own window but outside the layout, a drop is no target, never a tear-off", () => {
  const t = twoWindows({ host: true });
  t.setFront(() => String(t.a.win.frameId()));
  drag(t, t.a, 0, [1580, 300]); // window A everywhere, but outside A's layout
  expect(t.opened).toEqual([]);
  expect(t.b.adopts).toEqual([]);
  expect(shapeOf(t.a.layout.value().root)).toBe("g1:x*,y");
  t.dispose();
});

test("over the bare desktop, a drop tears the tab off through the window host", () => {
  const t = twoWindows({ host: true });
  drag(t, t.a, 0, [1700, 300]);
  expect(t.opened.map((r) => [r.tab, r.owner === t.a.win])).toEqual([["x", true]]);
  t.dispose();
});

test("without a window host, a drop on the bare desktop does nothing", () => {
  const t = twoWindows();
  drag(t, t.a, 0, [1700, 300]);
  expect(t.opened).toEqual([]);
  expect(shapeOf(t.a.layout.value().root)).toBe("g1:x*,y");
  t.dispose();
});

test("the only tab of a split group moves to another window alive (remove-then-add)", async () => {
  const t = twoWindows();
  t.a.layout.splitTab("x", "right");
  const paneX = requiredFixtureValue(
    t.a.panes.get("x"),
    'the only tab of a split group moves to another window alive (remove-then-add) requires t.a.panes.get("x")',
  );
  t.a.list.set([doc("y")]);
  expect(paneX.lifecycle).not.toBe("disposed");
  t.b.list.set([doc("z"), doc("x")]);
  await Promise.resolve();
  await Promise.resolve();
  expect(t.b.layout.paneFor("x")).toBe(paneX);
  expect(paneX.lifecycle).not.toBe("disposed");
  t.dispose();
});

test("the only tab of a split group moves alive (add-then-remove)", async () => {
  const t = twoWindows();
  t.a.layout.splitTab("x", "right");
  const paneX = requiredFixtureValue(
    t.a.panes.get("x"),
    'the only tab of a split group moves alive (add-then-remove) requires t.a.panes.get("x")',
  );
  t.b.list.set([doc("z"), doc("x")]);
  t.a.list.set([doc("y")]);
  await Promise.resolve();
  await Promise.resolve();
  expect(t.b.layout.paneFor("x")).toBe(paneX);
  expect(paneX.lifecycle).not.toBe("disposed");
  t.dispose();
});

test("a source window closed from onEmpty does not kill the pane moving out of it", async () => {
  const t = twoWindows();
  t.a.list.set([doc("x")]);
  const paneX = requiredFixtureValue(
    t.a.panes.get("x"),
    'a source window closed from onEmpty does not kill the pane moving out of it requires t.a.panes.get("x")',
  );
  t.a.layout.onEmpty(() => {
    t.a.win.dispose();
  });
  t.a.list.set([]);
  t.b.list.set([doc("z"), doc("x")]);
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(t.a.win.lifecycle).toBe("disposed");
  expect(t.b.layout.paneFor("x")).toBe(paneX);
  expect(paneX.lifecycle).not.toBe("disposed");
  t.dispose();
});

test("a parked pane waits at the size it had, not the layout's", async () => {
  const t = twoWindows();
  const paneX = requiredFixtureValue(
    t.a.panes.get("x"),
    'a parked pane waits at the size it had, not the layout\'s requires t.a.panes.get("x")',
  );
  const host = requiredFixtureValue(
    paneX.parent,
    "a parked pane waits at the size it had, not the layout's requires paneX.parent",
  );
  // The pane's host measures 400×300 when its tab leaves.
  const original = t.env.renderer.command.bind(t.env.renderer);
  t.env.renderer.command = (tree, command) => {
    if (command.type === "measure" && command.id === host.id)
      return {
        type: "rect",
        rect: { left: 0, top: 24, width: 400, height: 300, right: 400, bottom: 324 },
      };
    return original(tree, command);
  };
  t.a.list.set([doc("y")]);
  const holder = host.parent as Box;
  expect(widgetKernel(holder).state.layout.width).toEqual(
    widgetKernel(new Box().w(400)).state.layout.width,
  );
  expect(widgetKernel(holder).state.layout.height).toEqual(
    widgetKernel(new Box().h(300)).state.layout.height,
  );
  t.b.list.set([doc("z"), doc("x")]);
  await Promise.resolve();
  await Promise.resolve();
  expect(holder.lifecycle).toBe("disposed");
  expect(paneX.lifecycle).not.toBe("disposed");
  t.dispose();
});

test("Move to New Window asks onTearOff; the window it opens takes the live pane", async () => {
  const t = twoWindows({ host: true });
  const paneX = requiredFixtureValue(
    t.a.panes.get("x"),
    'Move to New Window asks onTearOff; the window it opens takes the live pane requires t.a.panes.get("x")',
  );
  expect(
    t.a.layout
      .tabMenu("x")
      .items()
      .map((m) => m.getText()),
  ).toContain("Move to New Window");
  t.a.layout.moveTabToNewWindow("x");
  expect(t.opened.map((r) => [r.tab, r.owner === t.a.win])).toEqual([["x", true]]);
  // The program answers as a Wren one would: its new window's layout (here
  // B's, the same key) lists the tab, then the old one drops it.
  t.b.list.set([doc("z"), doc("x")]);
  t.a.list.set([doc("y")]);
  await Promise.resolve();
  await Promise.resolve();
  expect(t.b.layout.paneFor("x")).toBe(paneX);
  expect(paneX.lifecycle).not.toBe("disposed");
  t.dispose();
});

test("without onTearOff the tab menu has no Move to New Window", () => {
  const t = twoWindows();
  expect(
    t.a.layout
      .tabMenu("x")
      .items()
      .map((m) => m.getText()),
  ).not.toContain("Move to New Window");
  t.dispose();
});

test("onTabMenu adds the program's rows after the layout's own, on the live menu", () => {
  const t = twoWindows();
  const asked: string[] = [];
  t.a.layout.onTabMenu(({ tab, menu }) => {
    asked.push(tab);
    menu.add(new Menu("Rename…"));
  });
  const menu = t.a.layout.tabMenu("y");
  const rows = menu.items();
  expect(asked).toEqual(["y"]);
  expect(
    requiredFixtureValue(
      rows.at(-1),
      "onTabMenu adds the program's rows after the layout's own, on the live menu requires rows.at(-1)",
    ).getText(),
  ).toBe("Rename…");
  expect(
    requiredFixtureValue(
      rows.at(-2),
      "onTabMenu adds the program's rows after the layout's own, on the live menu requires rows.at(-2)",
    ).isSeparator(),
  ).toBe(true);
  // Rows added later (a worker VM's answer) land on the same menu.
  menu.add(new Menu("Later"));
  expect(
    requiredFixtureValue(
      menu.items().at(-1),
      "onTabMenu adds the program's rows after the layout's own, on the live menu requires menu.items().at(-1)",
    ).getText(),
  ).toBe("Later");
  t.dispose();
});

test("a layout not mounted yet (a window still opening) takes the live pane when the holder lets go", async () => {
  const pendingOperations: Promise<unknown>[] = [];
  const t = twoWindows();
  const paneX = requiredFixtureValue(
    t.a.panes.get("x"),
    'a layout not mounted yet (a window still opening) takes the live pane when the holder lets go requires t.a.panes.get("x")',
  );
  // A program's new window: its layout lists the tab before the window shows.
  const built: string[] = [];
  const list = signal<readonly Doc[]>([doc("x")]);
  const fresh: DocumentLayout<Doc> = new DocumentLayout<Doc>({ key: "k" }).bindTabs(list);
  fresh.onPaneNeeded((id) => {
    built.push(id);
    fresh.paneContent(id, new Box());
  });
  expect(built).toEqual([]); // not mounted: it builds nothing yet
  // Shown in the same environment, whose host mounts it later (the
  // recording host keeps the request; the desktop's mounts asynchronously).
  const win = new Window({ frame: { name: "C" } }).child(fresh);
  pendingOperations.push(
    Promise.resolve(win.show(null, undefined, undefined, undefined, t.env.environment)),
  );
  t.a.list.set([doc("y")]);
  expect(fresh.paneFor("x")).toBe(paneX);
  t.env.environment.mount(win);
  t.env.scheduler.flush();
  await Promise.resolve();
  expect(fresh.paneFor("x")).toBe(paneX);
  expect(paneX.lifecycle).not.toBe("disposed");
  expect(built).toEqual([]);
  t.dispose();

  await Promise.all(pendingOperations);
});

test("a layout listing a tab another holds claims its live pane when it mounts", () => {
  return fixturePromise(() => {
    const t = twoWindows();
    const paneX = requiredFixtureValue(
      t.a.panes.get("x"),
      'a layout listing a tab another holds claims its live pane when it mounts requires t.a.panes.get("x")',
    );
    const fresh = new DocumentLayout<Doc>({ key: "k" }).bindTabs(signal([doc("x")]));
    t.env.environment.mount(new Window({ frame: { name: "C" } }).child(fresh));
    t.env.scheduler.flush();
    // The holder released it to the claim.
    expect(fresh.paneFor("x")).toBe(paneX);
    t.dispose();
  });
});

// The hand-over never crosses UI environments (the Tests-panel sandbox
// review): a layout in another environment, or one not shown anywhere, never
// receives a pane, and a pane is never handed into another environment.
function sandboxLayout(ids: string[]) {
  const list = signal<readonly Doc[]>(ids.map(doc));
  const built: string[] = [];
  const layout: DocumentLayout<Doc> = new DocumentLayout<Doc>({ key: "k" }).bindTabs(list);
  layout.onPaneNeeded((id) => {
    built.push(id);
    layout.paneContent(id, new Box());
  });
  return { layout, list, built };
}

test("a layout not shown anywhere never takes a pane another layout lets go", async () => {
  const t = twoWindows();
  const paneX = requiredFixtureValue(
    t.a.panes.get("x"),
    'a layout not shown anywhere never takes a pane another layout lets go requires t.a.panes.get("x")',
  );
  const trap = sandboxLayout(["x"]);
  t.a.list.set([doc("y")]);
  await Promise.resolve();
  await Promise.resolve();
  expect(trap.layout.paneFor("x")).not.toBe(paneX);
  // Nobody took it: the holder disposed it.
  expect(paneX.lifecycle).toBe("disposed");
  expect(paneX.parent).toBeNull();
  trap.layout.dispose();
  t.dispose();
});

test("a layout in another environment never takes this one's pane", async () => {
  const pendingOperations: Promise<unknown>[] = [];
  const t = twoWindows();
  const paneX = requiredFixtureValue(
    t.a.panes.get("x"),
    'a layout in another environment never takes this one\'s pane requires t.a.panes.get("x")',
  );
  const sandbox = createSandboxEnvironment();
  const other = sandboxLayout(["x"]);
  pendingOperations.push(
    Promise.resolve(
      new Window()
        .child(other.layout)
        .show(null, undefined, undefined, undefined, sandbox.environment),
    ),
  );
  sandbox.scheduler.flush();
  t.a.list.set([doc("y")]);
  await Promise.resolve();
  await Promise.resolve();
  expect(other.layout.paneFor("x")).not.toBe(paneX);
  expect(paneX.lifecycle).toBe("disposed");
  expect(paneX.parent).toBeNull();
  sandbox.environment.dispose();
  t.dispose();

  await Promise.all(pendingOperations);
});

test("a pane is never handed into another environment's opening window", async () => {
  const pendingOperations: Promise<unknown>[] = [];
  const t = twoWindows();
  // A sandbox layout holds x.
  const sandbox = createSandboxEnvironment();
  const holder = sandboxLayout(["x"]);
  pendingOperations.push(
    Promise.resolve(
      new Window()
        .child(holder.layout)
        .show(null, undefined, undefined, undefined, sandbox.environment),
    ),
  );
  sandbox.scheduler.flush();
  const paneX = requiredFixtureValue(
    holder.layout.paneFor("x"),
    'a pane is never handed into another environment\'s opening window requires holder.layout.paneFor("x")',
  );
  // The desktop opens a window (not mounted yet) whose layout lists x.
  const fresh = sandboxLayout(["x"]);
  pendingOperations.push(
    Promise.resolve(
      new Window()
        .child(fresh.layout)
        .show(null, undefined, undefined, undefined, t.env.environment),
    ),
  );
  holder.list.set([]);
  await Promise.resolve();
  await Promise.resolve();
  expect(fresh.layout.paneFor("x")).not.toBe(paneX);
  expect(paneX.lifecycle).toBe("disposed");
  sandbox.environment.dispose();
  t.dispose();

  await Promise.all(pendingOperations);
});

test("a released pane is never given to a layout whose window failed to mount", async () => {
  const pendingOperations: Promise<unknown>[] = [];
  // An environment whose window host never mounts what it is shown: its
  // answer settles (the desktop logs the failure) with nothing mounted.
  const host = recordingEnvironment(320, true, { host: null });
  let settle!: () => void;
  attachHostServices(host.environment, {
    windows: { present: () => new Promise<void>((resolve) => (settle = resolve)) },
  });
  const holder = sandboxLayout(["x"]);
  host.environment.mount(new Window().child(holder.layout));
  host.scheduler.flush();
  const paneX = requiredFixtureValue(
    holder.layout.paneFor("x"),
    'a released pane is never given to a layout whose window failed to mount requires holder.layout.paneFor("x")',
  );
  const fresh = sandboxLayout(["x"]);
  pendingOperations.push(
    Promise.resolve(
      new Window()
        .child(fresh.layout)
        .show(null, undefined, undefined, undefined, host.environment),
    ),
  );
  expect(windowsOpeningIn(host.environment)).toHaveLength(1);
  settle();
  await Promise.resolve();
  await Promise.resolve();
  expect(windowsOpeningIn(host.environment)).toEqual([]);
  holder.list.set([]);
  await Promise.resolve();
  await Promise.resolve();
  expect(fresh.layout.paneFor("x")).not.toBe(paneX);
  expect(paneX.lifecycle).toBe("disposed");
  host.environment.dispose();

  await Promise.all(pendingOperations);
});

test("an unmounted layout builds a tab no other layout holds once it is mounted", () => {
  const t = twoWindows();
  const built: string[] = [];
  const fresh: DocumentLayout<Doc> = new DocumentLayout<Doc>({ key: "k" }).bindTabs(
    signal<readonly Doc[]>([doc("new")]),
  );
  fresh.onPaneNeeded((id) => {
    built.push(id);
    fresh.paneContent(id, new Box());
  });
  expect(built).toEqual([]);
  t.env.environment.mount(new Window({ frame: { name: "C" } }).child(fresh));
  t.env.scheduler.flush();
  expect(built).toEqual(["new"]);
  t.dispose();
});

test("tabPosition('left') lays each group out as a row with a vertical scrolling strip and supports vertical reorder", () => {
  const { layout, renderer } = setup(["a", "b", "c"]);
  expect(layout.getTabPosition()).toBe("top");
  const frame = requiredFixtureValue(
    findAll(layout, (n) => n instanceof DocumentGroupFrame)[0],
    "expected a DocumentGroupFrame",
  );
  expect(widgetKernel(frame).state.layout.mode).toBe("column");

  layout.tabPosition("left");
  expect(layout.getTabPosition()).toBe("left");
  expect(widgetKernel(frame).state.layout.mode).toBe("row");
  const strip = requiredFixtureValue(
    findAll(frame, (n) => widgetKernel(n).state.semantics.role === "tablist")[0],
    "expected a tablist",
  );
  expect(widgetKernel(strip).state.layout.mode).toBe("column");
  expect(widgetKernel(strip).state.layout.overflowY).toBe("auto");

  // Drag tab "a" below tab "b" in the vertical strip to reorder.
  const rows = tabRows(frame);
  renderer.emit(pointer(rows[0].id, "down", 80, 10));
  renderer.commandResults.push(
    rect(0, 0, 180, 300), // strip
    rect(180, 0, 420, 300), // pane
    rect(0, 0, 180, 28), // a
    rect(0, 28, 180, 28), // b
    rect(0, 56, 180, 28), // c
  );
  renderer.emit(pointer(rows[0].id, "move", 80, 50));
  renderer.emit(pointer(rows[0].id, "up", 80, 50));
  expect(shapeOf(layout.value().root)).toBe("g1:b,a*,c");

  // Switching back to "top" restores horizontal layout cleanly.
  layout.tabPosition("top");
  expect(widgetKernel(frame).state.layout.mode).toBe("column");
  expect(widgetKernel(strip).state.layout.mode).toBe("row");
  expect(widgetKernel(strip).state.layout.overflowY).toBe("hidden");
});
