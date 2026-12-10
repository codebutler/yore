// The protocol harness (#1973 § 11): native Calc's view on a RemoteRoot at
// one end of a real MessageChannel, its shadow under the RecordingRenderer at
// the other. Both ends run in this process so the test can read both trees;
// the app-worker runtime's test runs the same protocol across a Bun Worker.

import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { optionalTestKernel } from "./test-widget-node.ts";
import { TestWidgetNode } from "./test-widget-node.ts";
import { expect, jest, test } from "bun:test";
import { Engine } from "../../../apps/calc/engine.ts";
import { CALC_FRAME_OPTIONS, mountCalc } from "../../../apps/calc/view.ts";
import type { RenderSnapshot, WidgetEvent, WidgetId } from "../../platform/renderer/types.ts";
import { detachForDisposal, RecordingRenderer, WidgetNode } from "../widget-kernel.ts";
import type {
  MainMessage,
  WorkerMessage,
  WorkerPatch,
  WindowChromeMirror,
} from "./app-worker-protocol.ts";
import { RemoteRoot } from "./remote-root.ts";
import { memoryWidgetState, type UiHostServices } from "./host-services.ts";
import { createShadowNode, ShadowTree } from "./shadow-tree.ts";
import { createSyncRectRead, waitForSyncRectRead } from "./app-worker-sync-read.ts";
import { onWindowPresentationResumed, windowPresentationHeld } from "../../platform/window-work.ts";
import { APP_WORKER_PRESENTATION_HOLD_MS } from "./shadow-tree.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { Checkbox } from "./widgets/checkbox.ts";
import { Button } from "./widgets/button.ts";
import { Frame } from "./widgets/frame.ts";
import { Input } from "./widgets/input.ts";
import { Box } from "./widgets/box.ts";
import { SearchField } from "./widgets/search-field.ts";
import { SplitView } from "./widgets/split-view.ts";
import { Text } from "./widgets/text.ts";
import { Window, windowSystem, type WorkerChromeIntent } from "./widgets/window.ts";
import { windowFrameNode } from "./window-frame/frame-node.ts";
import { onWindowKeymap, windowKeymap } from "./window-keymap.ts";
import { Command } from "../commands.ts";
import { ToolbarItem } from "../toolbar-item.ts";
import { Menu, menuOpening } from "./menu-tree.ts";
import { PaletteSearch } from "./palette-search.ts";
import { itemAt } from "../../std/array.ts";

interface Harness {
  readonly renderer: RecordingRenderer;
  readonly real: Window;
  readonly shadow: ShadowTree;
  readonly remote: Window;
  readonly root: RemoteRoot;
  /** Wait until both directions are drained. */
  settle(): Promise<void>;
  /** The shadow node for the worker's widget. */
  shadowOf(workerId: WidgetId): WidgetNode;
  emit(event: WidgetEvent): void;
  lastMainSeq(): number;
  dispose(): void;
  readonly log: string[];
  readonly batches: WorkerPatch[][];
  readonly intents: WorkerChromeIntent[];
  readonly chrome: WindowChromeMirror[];
}

function find(node: WidgetNode, test: (node: WidgetNode) => boolean): WidgetNode | null {
  if (test(node)) return node;
  for (const child of node.childNodes) {
    const found = find(child, test);
    if (found) return found;
  }
  return null;
}

/** A snapshot with ids stripped, so two trees compare by shape and state. */
function shape(snapshot: RenderSnapshot): unknown {
  return {
    kind: snapshot.kind,
    state: snapshot.state,
    children: snapshot.children.map(shape),
  };
}

function harness(
  frame = CALC_FRAME_OPTIONS,
  ackEvents = true,
  hostServices?: UiHostServices,
  remote: Window = new Window({ frame }),
): Harness {
  const log: string[] = [];
  const batches: WorkerPatch[][] = [];
  const intents: WorkerChromeIntent[] = [];
  const chrome: WindowChromeMirror[] = [];
  const channel = new MessageChannel();
  const renderer = new RecordingRenderer();
  const real = new Window({ frame });
  widgetKernel(real).mount(renderer, "desktop");
  windowSystem(real).reveal(false);
  let mainSeq = 0;
  let workerSeq = 0;
  let inFlight = 0;
  const shadow = new ShadowTree({
    window: real,
    ref: 1,
    post: (message) => {
      const seq = ++mainSeq;
      inFlight++;
      channel.port1.postMessage({ ...message, seq });
      return seq;
    },
  });
  const root = new RemoteRoot(remote, {
    window: 1,
    ...(hostServices ? { hostServices } : {}),
    mirror: shadow.frameMirror(),
    measure: (command) => {
      const sync = createSyncRectRead();
      shadow.applyCommand(command, ++workerSeq, sync);
      return waitForSyncRectRead(sync);
    },
    post: (message) => {
      const seq = ++workerSeq;
      inFlight++;
      channel.port2.postMessage({ ...message, seq });
      return seq;
    },
  });
  root.attach();
  onWindowKeymap(remote, (chords) => {
    shadow.declareKeymap(chords);
  });
  // Main's end: what the worker posted on port2 arrives on port1.
  channel.port1.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
    inFlight--;
    log.push(`main<-${data.kind}`);
    switch (data.kind) {
      case "ack":
        shadow.workerAck(data.handled);
        break;
      case "patches":
        batches.push([...data.batch]);
        shadow.apply(data.batch, data.controlRevision, data.seq);
        break;
      case "command":
        shadow.applyCommand(data.command, data.seq, data.sync);
        break;
      case "frame":
        shadow.applyFrameCommand(data.command);
        break;
      case "keymap":
        shadow.declareKeymap(data.chords);
        break;
      case "window-chrome":
        chrome.push(data.mirror);
        shadow.applyChrome(data.mirror, data.controlRevision);
        break;
      case "window-intent":
        intents.push(data.intent);
        if (data.intent.type !== "open-palette") shadow.applyWindowIntent(data.intent);
        break;
    }
  };
  // The worker's end.
  channel.port2.onmessage = ({ data }: MessageEvent<MainMessage>) => {
    inFlight--;
    log.push(`worker<-${data.kind}`);
    switch (data.kind) {
      case "events":
        for (const { event, route } of data.events) root.deliverEvent(event, route);
        root.flush();
        if (ackEvents) {
          inFlight++;
          channel.port2.postMessage({
            kind: "ack",
            seq: ++workerSeq,
            handled: data.seq,
            ran: [0, 0],
          } satisfies WorkerMessage);
        }
        break;
      case "window-key":
        root.deliverWindowKey(data.sample);
        root.flush();
        if (ackEvents) {
          inFlight++;
          channel.port2.postMessage({
            kind: "ack",
            seq: ++workerSeq,
            handled: data.seq,
            ran: [0, 0],
          } satisfies WorkerMessage);
        }
        break;
      case "run-command":
        try {
          root.runCommand(data.path);
        } catch {
          log.push("worker-input-error");
        }
        root.flush();
        break;
      case "menu-open":
      case "menu-pick":
        try {
          root.menuEvent(data.kind, data.token);
        } catch {
          log.push("worker-input-error");
        }
        root.flush();
        break;
      case "control":
        root.applyControl(data.changes, data.revision);
        break;
      case "toolbar-state":
        root.applyToolbarState(data.state);
        break;
      case "frame-state":
        root.applyFrameMirror(data.mirror);
        break;
      case "ack":
        root.acked(data.handled);
        break;
    }
  };
  const pendingCount = (): number => inFlight;
  const settle = async () => {
    for (let round = 0; round < 50; round++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      root.flush();
      if (pendingCount() === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (pendingCount() === 0) return;
      }
    }
    throw new Error("the channel did not settle");
  };
  return {
    renderer,
    real,
    shadow,
    remote,
    root,
    log,
    batches,
    intents,
    chrome,
    settle,
    shadowOf: (workerId) => {
      const worker = find(remote, (node) => node.id === workerId);
      if (!worker) throw new Error(`no worker node ${String(workerId)}`);
      // Match by position: the shadow mirrors the worker tree's shape.
      const path: number[] = [];
      for (let node: WidgetNode | null = worker; node && node !== remote; node = node.parent)
        path.unshift(
          requiredFixtureValue(
            node.parent,
            "sdk/gui/internal/remote-root.test.ts requires node.parent",
          ).childNodes.indexOf(node),
        );
      let current: WidgetNode = real;
      for (const index of path)
        current = requiredFixtureValue(
          current.childNodes[index],
          "sdk/gui/internal/remote-root.test.ts requires current.childNodes[index]",
        );
      return current;
    },
    emit: (event) => void renderer.emit(event),
    lastMainSeq: () => mainSeq,
    dispose: () => {
      root.dispose();
      real.dispose();
      channel.port1.close();
      channel.port2.close();
    },
  };
}

const press = (id: WidgetId): WidgetEvent => ({
  type: "press",
  id,
  button: 0,
  clientX: 4,
  clientY: 4,
  clickCount: 1,
  bounds: { left: 0, top: 0, right: 18, bottom: 18, width: 18, height: 18 },
  modifiers: { shift: false, alt: false, ctrl: false, meta: false },
});

test("bulk removal sends retained ids and one typed disposal list", async () => {
  const h = harness();
  try {
    const container = new TestWidgetNode("column");
    const rows = Array.from({ length: 120 }, (_, index) =>
      new TestWidgetNode("row").append(new Text(String(index))),
    );
    container.replaceChildren(rows);
    h.remote.append(container);
    await h.settle();
    const kept = rows.slice(80);
    const shadows = kept.map((row) => h.shadowOf(row.id));
    const removedShadows = rows.slice(0, 80).map((row) => h.shadowOf(row.id));
    detachForDisposal(rows.slice(0, 80));
    for (const row of rows.slice(0, 80)) row.dispose();
    await h.settle();
    const batch = requiredFixtureValue(
      h.batches.at(-1),
      "bulk removal sends retained ids and one typed disposal list requires h.batches.at(-1)",
    );
    const children = batch.find((patch) => patch.type === "children" && patch.id === container.id);
    expect(children?.type).toBe("children");
    if (children?.type !== "children") throw new Error("missing children patch");
    expect(children.children).toEqual(kept.map((row) => ({ id: row.id })));
    const disposals = batch.filter((patch) => patch.type === "dispose-many");
    expect(disposals).toHaveLength(1);
    if (itemAt(disposals, 0)?.type !== "dispose-many")
      throw new Error("missing bulk disposal patch");
    expect(disposals[0].ids.length).toBe(160);
    expect(h.shadowOf(container.id).childNodes).toEqual(shadows);
    expect(
      h
        .shadowOf(container.id)
        .childNodes.map((row) => optionalTestKernel(row.childNodes[0])?.state.content.text),
    ).toEqual(kept.map((row) => row.childNodes[0]?.state.content.text));
    for (const row of removedShadows) expect(row.lifecycle).toBe("disposed");
  } finally {
    h.dispose();
  }
});

test("a moved child survives disposal of its former parent in the same batch", async () => {
  const h = harness();
  try {
    const oldRow = new TestWidgetNode("row");
    const newRow = new TestWidgetNode("row");
    const child = new Text("moved");
    oldRow.append(child);
    h.remote.append(oldRow).append(newRow);
    await h.settle();
    const shadowChild = h.shadowOf(child.id);
    newRow.append(child);
    detachForDisposal([oldRow]);
    oldRow.dispose();
    await h.settle();
    expect(h.shadowOf(newRow.id).childNodes).toEqual([shadowChild]);
    expect(shadowChild.lifecycle).toBe("mounted");
    expect(widgetKernel(shadowChild).state.content.text).toBe("moved");
  } finally {
    h.dispose();
  }
});

test("remove and reattach in one batch keeps identity and detached edits", async () => {
  const h = harness();
  try {
    const row = new TestWidgetNode("row");
    const label = new Text("before");
    row.append(label);
    h.remote.append(row);
    await h.settle();
    const shadowLabel = h.shadowOf(label.id);
    row.remove(label);
    label.text("after");
    row.append(label);
    await h.settle();
    expect(h.shadowOf(label.id)).toBe(shadowLabel);
    expect(widgetKernel(shadowLabel).state.content.text).toBe("after");
  } finally {
    h.dispose();
  }
});

test("an edit and revert after a snapshot flush is still applied in order", async () => {
  const h = harness();
  try {
    const label = new Text("start");
    h.remote.append(label);
    h.root.flush();
    label.text("other");
    h.root.flush();
    await h.settle();
    expect(widgetKernel(h.shadowOf(label.id)).state.content.text).toBe("other");
    h.remote.remove(label);
    label.text("detached");
    h.remote.append(label);
    h.root.flush();
    label.text("temporary");
    label.text("detached");
    h.root.flush();
    await h.settle();
    expect(widgetKernel(h.shadowOf(label.id)).state.content.text).toBe("detached");
    expect(
      h.batches
        .flat()
        .some(
          (patch) =>
            patch.type === "content" && patch.id === label.id && patch.changes.text === "detached",
        ),
    ).toBe(true);
  } finally {
    h.dispose();
  }
});

test("the shadow of Calc's view is the tree a direct mount builds, and a relayed press updates it", async () => {
  const h = harness();
  const engine = new Engine();
  mountCalc(h.remote, engine);
  await h.settle();

  const direct = new Window({ frame: CALC_FRAME_OPTIONS });
  widgetKernel(direct).mount(new RecordingRenderer(), "desktop");
  mountCalc(direct, new Engine());
  direct.flush();
  expect(shape(widgetKernel(h.real).snapshot())).toEqual(shape(widgetKernel(direct).snapshot()));
  expect(h.real.childNodes.length).toBe(2);

  const seven = requiredFixtureValue(
    find(h.remote, (n) => n.kind === "button" && widgetKernel(n).state.content.text === "7"),
    'the shadow of Calc\'s view is the tree a direct mount builds, and a relayed press updates it requires find(h.remote, (n) => n.kind === "button" && widgetKernel(n).state.content.text === "7")',
  );
  const shadowSeven = h.shadowOf(seven.id);
  expect(shadowSeven.kind).toBe("button");
  // The shadow holds no handlers; the relay at the root posts the press once.
  h.emit(press(shadowSeven.id));
  await h.settle();
  expect(engine.display.get()).toBe("7");
  const display = requiredFixtureValue(
    find(h.remote, (n) => n.kind === "text" && widgetKernel(n).state.content.text === "7"),
    'the shadow of Calc\'s view is the tree a direct mount builds, and a relayed press updates it requires find(h.remote, (n) => n.kind === "text" && widgetKernel(n).state.content.text === "7")',
  );
  expect(widgetKernel(h.shadowOf(display.id)).state.content.text).toBe("7");
  expect(h.log.filter((line) => line === "worker<-events")).toHaveLength(1);
  // The patch reached the renderer: the last recorded batch carries the text.
  const last = requiredFixtureValue(
    h.renderer.batches.at(-1),
    "the shadow of Calc's view is the tree a direct mount builds, and a relayed press updates it requires h.renderer.batches.at(-1)",
  );
  expect(last.some((p) => p.type === "content" && p.changes.text === "7")).toBe(true);
  direct.dispose();
  h.dispose();
});

test("a worker input holds only its window picture through the worker ack", async () => {
  const h = harness();
  const tile = new Box().onClick(() => {});
  h.remote.child(tile);
  await h.settle();
  h.emit(press(h.shadowOf(tile.id).id));
  expect(windowPresentationHeld(windowFrameNode(h.real).id)).toBe(true);
  expect(windowPresentationHeld(999_999 as WidgetId)).toBe(false);
  await h.settle();
  expect(h.log).toContain("main<-ack");
  expect(windowPresentationHeld(windowFrameNode(h.real).id)).toBe(false);
  h.dispose();
});

test("a complete frame-end patch releases only its own pending input round", async () => {
  const h = harness();
  const tile = new Box().onClick(() => {});
  h.remote.child(tile);
  await h.settle();
  h.emit(press(h.shadowOf(tile.id).id));
  h.shadow.flushPendingEvents();
  const round = h.lastMainSeq();
  const frame = windowFrameNode(h.real).id;
  expect(windowPresentationHeld(frame)).toBe(true);
  expect(h.shadow.workerPatchPresented(round - 1)).toBe(false);
  expect(windowPresentationHeld(frame)).toBe(true);
  expect(h.shadow.workerPatchPresented(round)).toBe(true);
  expect(windowPresentationHeld(frame)).toBe(false);
  await h.settle();
  expect(windowPresentationHeld(frame)).toBe(false);
  h.dispose();
});

test("main-owned typing, wheel and button state never acquire a picture hold", async () => {
  const h = harness();
  const field = new SearchField({ placeholder: "Find" });
  const scroller = new Box().onWheel(() => {});
  const button = new Button("Next").onClick(() => {});
  h.remote.child(field).child(scroller).child(button);
  await h.settle();
  const id = windowFrameNode(h.real).id;
  h.emit({
    type: "key",
    id: h.shadowOf(field.id).id,
    kind: "down",
    key: "a",
    code: "KeyA",
    repeat: false,
    composing: false,
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(windowPresentationHeld(id)).toBe(false);
  h.emit({
    type: "wheel",
    id: h.shadowOf(scroller.id).id,
    deltaX: 0,
    deltaY: 120,
    unit: "pixel",
    clientX: 4,
    clientY: 4,
    bounds: { left: 0, top: 0, right: 18, bottom: 18, width: 18, height: 18 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(windowPresentationHeld(id)).toBe(false);
  h.emit(press(h.shadowOf(button.id).id));
  expect(windowPresentationHeld(id)).toBe(false);
  h.dispose();
});

test("a worker text control receives one main-owned commit without relaying its keys", async () => {
  const h = harness();
  const commits: string[] = [];
  const field = new Input().onCommit((value) => commits.push(value));
  h.remote.child(field);
  await h.settle();
  const shadow = h.shadowOf(field.id);
  const frame = windowFrameNode(h.real).id;
  expect(widgetKernel(shadow).state.interactions.textCommit).toBe(true);
  expect(widgetKernel(shadow).state.interactions.keyboard).toBeUndefined();
  expect(widgetKernel(shadow).state.interactions.focus).toBeUndefined();
  const relayedBefore = h.shadow.stats.events;

  h.emit({ type: "focus", id: shadow.id, focused: true });
  h.emit({ type: "input", id: shadow.id, value: "Go" });
  h.emit({
    type: "key",
    id: shadow.id,
    kind: "down",
    key: "Enter",
    code: "Enter",
    repeat: false,
    composing: false,
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(windowPresentationHeld(frame)).toBe(false);
  await h.settle();
  expect(commits).toEqual(["Go"]);
  expect(h.shadow.stats.events - relayedBefore).toBe(2); // input, then one commit

  h.emit({ type: "focus", id: shadow.id, focused: false });
  await h.settle();
  expect(commits).toEqual(["Go"]);
  expect(h.shadow.stats.events - relayedBefore).toBe(2);
  h.emit({ type: "focus", id: shadow.id, focused: true });
  h.emit({ type: "input", id: shadow.id, value: "Gone" });
  h.emit({ type: "focus", id: shadow.id, focused: false });
  await h.settle();
  expect(commits).toEqual(["Go", "Gone"]);

  h.emit({ type: "focus", id: shadow.id, focused: true });
  field.editValue("Manual", 6);
  await h.settle();
  h.emit({
    type: "key",
    id: shadow.id,
    kind: "down",
    key: "Enter",
    code: "Enter",
    repeat: false,
    composing: false,
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  await h.settle();
  expect(commits).toEqual(["Go", "Gone", "Manual"]);
  h.dispose();
});

test("a worker text field restores its latest program value on Escape", async () => {
  const h = harness();
  const commits: string[] = [];
  const field = new Input().value("before").onCommit((value) => commits.push(value));
  h.remote.child(field);
  await h.settle();
  const shadow = h.shadowOf(field.id);
  h.emit({ type: "focus", id: shadow.id, focused: true });
  field.value("program");
  await h.settle();
  h.emit({ type: "input", id: shadow.id, value: "draft" });
  h.emit({
    type: "key",
    id: shadow.id,
    kind: "down",
    key: "Escape",
    code: "Escape",
    repeat: false,
    composing: false,
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(widgetKernel(shadow).state.control.value).toBe("program");
  h.emit({ type: "focus", id: shadow.id, focused: false });
  await h.settle();
  expect(commits).toEqual([]);
  h.dispose();
});

test("a worker that never acknowledges cannot hold a picture past its deadline", async () => {
  const h = harness(CALC_FRAME_OPTIONS, false);
  const tile = new Box().onClick(() => {});
  h.remote.child(tile);
  await h.settle();
  const id = windowFrameNode(h.real).id;
  // Acquisition and the first read must share a clock instant: the real
  // 12 ms budget can expire between them if this process is descheduled.
  const now = performance.now();
  const clock = jest.spyOn(performance, "now").mockReturnValue(now);
  try {
    h.emit(press(h.shadowOf(tile.id).id));
    expect(windowPresentationHeld(id)).toBe(true);
    expect(windowPresentationHeld(id, now + APP_WORKER_PRESENTATION_HOLD_MS)).toBe(false);
  } finally {
    clock.mockRestore();
    h.dispose();
  }
});

test("disposing a shadow mid-hold releases its picture exactly once", async () => {
  const h = harness();
  const tile = new Box().onClick(() => {});
  h.remote.child(tile);
  await h.settle();
  const id = windowFrameNode(h.real).id;
  let resumed = 0;
  const stop = onWindowPresentationResumed(id, () => resumed++);
  h.emit(press(h.shadowOf(tile.id).id));
  expect(windowPresentationHeld(id)).toBe(true);
  h.shadow.dispose();
  h.shadow.dispose();
  expect(windowPresentationHeld(id)).toBe(false);
  expect(resumed).toBe(1);
  stop();
  h.dispose();
});

test("two worker shadows hold their own window pictures independently", async () => {
  const first = harness();
  const second = harness();
  try {
    const tileA = new Box().onClick(() => {});
    const tileB = new Box().onClick(() => {});
    first.remote.child(tileA);
    second.remote.child(tileB);
    await Promise.all([first.settle(), second.settle()]);
    const firstId = windowFrameNode(first.real).id;
    const secondId = windowFrameNode(second.real).id;
    // The production lease is 12 ms. Freeze time only after both channel
    // round-trips have settled so a busy CI runner cannot expire the first
    // window's hold between the two synchronous presses.
    jest.useFakeTimers();
    first.emit(press(first.shadowOf(tileA.id).id));
    second.emit(press(second.shadowOf(tileB.id).id));
    expect(windowPresentationHeld(firstId)).toBe(true);
    expect(windowPresentationHeld(secondId)).toBe(true);
    first.shadow.dispose();
    expect(windowPresentationHeld(firstId)).toBe(false);
    expect(windowPresentationHeld(secondId)).toBe(true);
    jest.advanceTimersByTime(APP_WORKER_PRESENTATION_HOLD_MS);
    expect(windowPresentationHeld(firstId)).toBe(false);
    expect(windowPresentationHeld(secondId)).toBe(false);
  } finally {
    first.dispose();
    second.dispose();
    jest.useRealTimers();
  }
});

test("window-key presentation hold ends on its worker ack", async () => {
  const h = harness();
  await h.settle();
  const id = windowFrameNode(h.real).id;
  windowFrameNode(h.real)._windowKeyHandler()?.({
    key: "x",
    code: "KeyX",
    ctrl: false,
    meta: false,
    alt: false,
    shift: false,
    inText: false,
  });
  expect(windowPresentationHeld(id)).toBe(true);
  await h.settle();
  expect(windowPresentationHeld(id)).toBe(false);
  h.dispose();
});

test("a timeout latches until a later input ack covers the pending watermark", async () => {
  const h = harness(CALC_FRAME_OPTIONS, false);
  const tile = new Box().onClick(() => {});
  h.remote.child(tile);
  await h.settle();
  const id = windowFrameNode(h.real).id;
  const target = h.shadowOf(tile.id).id;
  jest.useFakeTimers();
  try {
    h.emit(press(target));
    h.shadow.flushPendingEvents();
    expect(windowPresentationHeld(id)).toBe(true);
    jest.advanceTimersByTime(APP_WORKER_PRESENTATION_HOLD_MS);
    expect(windowPresentationHeld(id)).toBe(false);
    expect(h.shadow.workerPatchPresented(h.lastMainSeq())).toBe(false);
    h.emit(press(target));
    h.shadow.flushPendingEvents();
    expect(windowPresentationHeld(id)).toBe(false);
    h.shadow.workerAck(h.lastMainSeq());
    h.emit(press(target));
    expect(windowPresentationHeld(id)).toBe(true);
  } finally {
    jest.useRealTimers();
    h.dispose();
  }
});

test("a declared chord is consumed on main and dispatched by the worker", async () => {
  const h = harness();
  const engine = new Engine();
  mountCalc(h.remote, engine);
  await h.settle();
  expect(windowKeymap(h.remote)).toContain("8");
  const result = h.renderer.mounts[0].inputs.key({
    kind: "down",
    key: "8",
    code: "Digit8",
    keyCode: 56,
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
  expect(result.handled).toBe(true);
  await h.settle();
  expect(engine.display.get()).toBe("8");
  h.dispose();
});

test("worker commands mirror their state, title list, toolbar and toolbar widget", async () => {
  const h = harness({ name: "chrome" });
  const command = new Command("app.find", "Find")
    .icon("search")
    .group("Edit")
    .tooltip("Find a glyph")
    .shortcut("mod+f");
  let runs = 0;
  command.onRun(() => void runs++);
  const search = new SearchField();
  h.remote.addCommand(command).titleCommands(["app.find"]);
  h.remote.addToolbarItem(new ToolbarItem("app.search", "Search").icon("search").content(search));
  h.remote.toolbar(["app.search", "app.find"], { id: "main", labels: "icons-and-text" });
  await h.settle();
  const mirrored = requiredFixtureValue(
    h.real.command("app.find"),
    'worker commands mirror their state, title list, toolbar and toolbar widget requires h.real.command("app.find")',
  );
  expect(mirrored.getLabel()).toBe("Find");
  expect(mirrored.getIcon()).toBe("search");
  expect(mirrored.getGroup()).toBe("Edit");
  expect(mirrored.getTooltip()).toBe("Find a glyph");
  expect(mirrored.getShortcuts()).toEqual(["mod+f"]);
  expect(h.real.getTitleCommands()).toEqual(["app.find"]);
  expect(h.real.toolbarEntries()).toEqual(["app.search", "app.find"]);
  expect(h.real.toolbarLabels()).toBe("icons-and-text");
  expect(h.real.toolbarItems()[0]?.getContent()?.kind).toBe(search.kind);
  command.label("Search Glyphs").enabled(false).checked(true).indicator("radio");
  await h.settle();
  expect(mirrored.getLabel()).toBe("Search Glyphs");
  expect(mirrored.isEnabled()).toBe(false);
  expect(mirrored.isChecked()).toBe(true);
  expect(mirrored.getIndicator()).toBe("radio");
  expect(mirrored.run()).toBe(false);
  command.enabled(true);
  await h.settle();
  expect(mirrored.run()).toBe(true);
  await h.settle();
  expect(runs).toBe(1);
  h.remote.toolbarVisible(false);
  await h.settle();
  expect(windowSystem(h.real).toolbarVisible()).toBe(false);
  h.shadow.dispose();
  expect(h.real.command("app.find")).toBeNull();
  expect(h.real.toolbarItems()).toEqual([]);
  h.dispose();
});

test("a worker command chord is consumed on main and runs only once", async () => {
  const h = harness({ name: "command key" });
  let runs = 0;
  h.remote.addCommand(new Command("app.find", "Find").shortcut("mod+f").onRun(() => void runs++));
  h.remote.addToolbarItem(new ToolbarItem("app.control", "Control").content(new Button("Control")));
  h.remote.toolbar(["app.control"], { id: "main" });
  await h.settle();
  const key = () =>
    h.renderer.mounts[0].inputs.key({
      kind: "down",
      key: "f",
      code: "KeyF",
      keyCode: 70,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: true,
      inText: false,
      composing: false,
      preventDefault() {},
      consume() {},
    });
  const result = key();
  expect(result.handled).toBe(true);
  await h.settle();
  expect(runs).toBe(1);
  h.real.toolbarItems()[0]?.getContent()?.focus();
  expect(key().handled).toBe(true);
  await h.settle();
  expect(runs).toBe(2);
  h.dispose();
});

test("a worker widget gets first refusal of a command chord", async () => {
  const h = harness({ name: "key order" });
  let runs = 0;
  h.remote.addCommand(new Command("app.find", "Find").shortcut("mod+f").onRun(() => void runs++));
  const consuming = new Box();
  widgetKernel(consuming).onKeyEvent(() => ({ type: "consume" }));
  const bubbling = new Box();
  h.remote.child(consuming).child(bubbling);
  await h.settle();
  const key = (id: WidgetId): WidgetEvent => ({
    type: "key",
    id,
    kind: "down",
    key: "f",
    code: "KeyF",
    repeat: false,
    composing: false,
    modifiers: { shift: false, alt: false, ctrl: false, meta: true },
  });
  h.emit(key(h.shadowOf(consuming.id).id));
  await h.settle();
  expect(runs).toBe(0);
  h.emit(key(h.shadowOf(bubbling.id).id));
  await h.settle();
  expect(runs).toBe(1);
  h.dispose();
});

test("a relayed command key releases its presentation hold on ack", async () => {
  const h = harness({ name: "command hold" });
  h.remote.addCommand(new Command("app.find", "Find").shortcut("mod+f").onRun(() => {}));
  const child = new Box();
  h.remote.child(child);
  await h.settle();
  const id = windowFrameNode(h.real).id;
  const key: WidgetEvent = {
    type: "key",
    id: h.shadowOf(child.id).id,
    kind: "down",
    key: "f",
    code: "KeyF",
    repeat: false,
    composing: false,
    modifiers: { shift: false, alt: false, ctrl: false, meta: true },
  };
  jest.useFakeTimers();
  try {
    h.emit(key);
    h.shadow.flushPendingEvents();
    expect(windowPresentationHeld(id)).toBe(true);
    h.shadow.workerAck(h.lastMainSeq());
    expect(windowPresentationHeld(id)).toBe(false);
    h.emit(key);
    expect(windowPresentationHeld(id)).toBe(true);
  } finally {
    jest.useRealTimers();
    h.dispose();
  }
});

test("a toolbar item's widget sends its press to the worker once", async () => {
  const h = harness({ name: "toolbar input" });
  let presses = 0;
  const button = new Button("Run").onClick(() => void presses++);
  h.remote.addCommand(new Command("app.run", "Run").onRun(() => {}));
  h.remote.addToolbarItem(new ToolbarItem("app.control", "Control").content(button));
  h.remote.toolbar(["app.control"], { id: "main" });
  await h.settle();
  const shadow = h.real.toolbarItems()[0]?.getContent();
  expect(shadow).not.toBeNull();
  h.emit(
    press(
      requiredFixtureValue(
        shadow,
        "a toolbar item's widget sends its press to the worker once requires shadow",
      ).id,
    ),
  );
  await h.settle();
  expect(presses).toBe(1);
  h.real.setToolbarEntries([]);
  await h.settle();
  expect(h.remote.toolbarEntries()).toEqual([]);
  expect(button.lifecycle).toBe("mounted");
  expect(
    requiredFixtureValue(
      shadow,
      "a toolbar item's widget sends its press to the worker once requires shadow",
    ).lifecycle,
  ).toBe("mounted");
  requiredFixtureValue(
    shadow,
    "a toolbar item's widget sends its press to the worker once requires shadow",
  ).focus();
  h.real.setToolbarEntries(["app.control"]);
  await h.settle();
  expect(h.remote.toolbarEntries()).toEqual(["app.control"]);
  expect(
    requiredFixtureValue(
      shadow,
      "a toolbar item's widget sends its press to the worker once requires shadow",
    ).lifecycle,
  ).toBe("mounted");
  requiredFixtureValue(
    shadow,
    "a toolbar item's widget sends its press to the worker once requires shadow",
  ).focus();
  h.emit(
    press(
      requiredFixtureValue(
        shadow,
        "a toolbar item's widget sends its press to the worker once requires shadow",
      ).id,
    ),
  );
  await h.settle();
  expect(presses).toBe(2);
  h.dispose();
});

test("a toolbar item excluded from the saved arrangement stays focusable", async () => {
  const h = harness({ name: "toolbar focus" });
  const field = new SearchField({ placeholder: "Find" });
  h.remote.addCommand(new Command("app.focus", "Search").onRun(() => field.focus()));
  h.remote.addToolbarItem(new ToolbarItem("app.field", "Field").content(field));
  h.remote.toolbar(["app.field"], { id: "main" });
  await h.settle();
  const shadow = h.real.toolbarItems()[0]?.getContent();
  expect(shadow?.lifecycle).toBe("mounted");
  h.real.setToolbarEntries(["app.focus"]);
  await h.settle();
  expect(shadow?.lifecycle).toBe("mounted");
  h.real.command("app.focus")?.run();
  await h.settle();
  expect(h.log).not.toContain("worker-input-error");
  h.dispose();
});

test("worker toolbar setters and reads follow the main window", async () => {
  const h = harness({ name: "toolbar settings" });
  h.remote.addCommand(new Command("app.run", "Run").onRun(() => {}));
  h.remote.toolbar(["app.run"], { id: "main" });
  await h.settle();
  h.remote.setToolbarLabels("icons-and-text").setToolbarHidden(true).setToolbarEntries([]);
  await h.settle();
  expect(h.real.toolbarLabels()).toBe("icons-and-text");
  expect(h.real.toolbarHidden()).toBe(true);
  expect(h.real.toolbarEntries()).toEqual([]);
  expect(h.remote.toolbarLabels()).toBe("icons-and-text");
  expect(h.remote.toolbarHidden()).toBe(true);
  expect(h.remote.toolbarEntries()).toEqual([]);
  h.remote.setToolbarEntries(null).setToolbarHidden(false);
  await h.settle();
  expect(h.real.toolbarEntries()).toEqual(["app.run"]);
  expect(h.remote.toolbarEntries()).toEqual(["app.run"]);
  expect(h.remote.toolbarHidden()).toBe(false);
  h.dispose();
});

test("worker palette opening reaches main and unsupported searches fail by name", async () => {
  const h = harness({ name: "palette intent" });
  h.remote.addCommand(new Command("app.find", "Find").onRun(() => {}));
  await h.settle();
  expect(() => h.remote.addPaletteSearch(new PaletteSearch("@", "Find a note"))).toThrow(
    "app worker addPaletteSearch bridge is unavailable",
  );
  h.remote.openCommandPalette({ query: "Find" });
  await h.settle();
  expect(h.intents).toContainEqual({ type: "open-palette", options: { query: "Find" } });
  h.dispose();
});

test("an older toolbar snapshot cannot overwrite main's accepted field value", async () => {
  const h = harness({ name: "toolbar control" });
  const command = new Command("app.find", "Find").onRun(() => {});
  const field = new Input();
  h.remote
    .addCommand(command)
    .addToolbarItem(new ToolbarItem("app.search", "Search").content(field));
  h.remote.toolbar(["app.search"], { id: "main" });
  await h.settle();
  const shadow = h.real.toolbarItems()[0]?.getContent();
  expect(shadow).not.toBeNull();
  widgetKernel(
    requiredFixtureValue(
      shadow,
      "an older toolbar snapshot cannot overwrite main's accepted field value requires shadow",
    ),
  ).updateControlFromRenderer({ value: "accepted" });
  h.emit({
    type: "input",
    id: requiredFixtureValue(
      shadow,
      "an older toolbar snapshot cannot overwrite main's accepted field value requires shadow",
    ).id,
    value: "accepted",
  });
  command.label("Find again");
  await h.settle();
  expect(
    widgetKernel(
      requiredFixtureValue(
        shadow,
        "an older toolbar snapshot cannot overwrite main's accepted field value requires shadow",
      ),
    ).state.control.value,
  ).toBe("accepted");
  h.dispose();
});

test("worker command children and a live Menu submenu run in the worker", async () => {
  const h = harness({ name: "command submenus" });
  const runs: string[] = [];
  const child = new Command("app.child", "Child").onRun(() => void runs.push("child"));
  h.remote.addCommand(new Command("app.parent", "Parent").submenu([child]));
  const menu = new Menu();
  menu.onOpen(() =>
    menu.replaceItems([new Menu("Recent file").onClick(() => void runs.push("recent"))]),
  );
  h.remote.addCommand(new Command("app.recent", "Recent").submenu(menu));
  await h.settle();
  const mirroredChild = h.real.command("app.parent")?.getChildren()[0];
  expect(mirroredChild?.getLabel()).toBe("Child");
  expect(mirroredChild?.run()).toBe(true);
  await h.settle();
  expect(runs).toEqual(["child"]);
  const mirroredMenu = h.real.command("app.recent")?.getSubmenu();
  expect(mirroredMenu).not.toBeNull();
  menuOpening(
    requiredFixtureValue(
      mirroredMenu,
      "worker command children and a live Menu submenu run in the worker requires mirroredMenu",
    ),
  );
  await h.settle();
  expect(mirroredMenu?.items().map((row) => row.getText())).toEqual(["Recent file"]);
  mirroredMenu?.items()[0]?.click();
  await h.settle();
  expect(runs).toEqual(["child", "recent"]);
  h.dispose();
});

test("stale command and menu picks are ignored; a throwing handler leaves the worker usable", async () => {
  const h = harness({ name: "stale actions" });
  let healthyRuns = 0;
  h.remote.addCommand(
    new Command("app.throw", "Throw").onRun(() => {
      throw new Error("handler failed");
    }),
  );
  h.remote.addCommand(new Command("app.healthy", "Healthy").onRun(() => void healthyRuns++));
  const menu = new Menu().add(new Menu("Old").onClick(() => void healthyRuns++));
  h.remote.addCommand(new Command("app.menu", "Menu").submenu(menu));
  await h.settle();
  const oldToken = h.chrome.at(-1)?.commands.find((c) => c.id === "app.menu")?.menu
    ?.children[0]?.token;
  expect(oldToken).toBeNumber();
  menu.replaceItems([new Menu("New").onClick(() => void healthyRuns++)]);
  await h.settle();
  expect(
    h.root.menuEvent(
      "menu-pick",
      requiredFixtureValue(
        oldToken,
        "stale command and menu picks are ignored; a throwing handler leaves the worker usable requires oldToken",
      ),
    ),
  ).toBe(false);
  const stale = requiredFixtureValue(
    h.real.command("app.healthy"),
    'stale command and menu picks are ignored; a throwing handler leaves the worker usable requires h.real.command("app.healthy")',
  );
  h.remote.removeCommand("app.healthy");
  stale.run();
  await h.settle();
  expect(healthyRuns).toBe(0);
  h.real.command("app.throw")?.run();
  await h.settle();
  expect(h.log).toContain("worker-input-error");
  expect(h.root.stopped).toBe(false);
  const newToken = h.chrome.at(-1)?.commands.find((c) => c.id === "app.menu")?.menu
    ?.children[0]?.token;
  expect(
    h.root.menuEvent(
      "menu-pick",
      requiredFixtureValue(
        newToken,
        "stale command and menu picks are ignored; a throwing handler leaves the worker usable requires newToken",
      ),
    ),
  ).toBe(true);
  expect(healthyRuns).toBe(1);
  h.dispose();
});

test("a press on a row inside a column reaches each handler once, capture before bubble", async () => {
  const h = harness({ name: "nested" });
  const order: string[] = [];
  const row = new Box();
  const column = new Box().child(row);
  widgetKernel(column).onPressEvent(() => void order.push("column:capture"), "capture");
  widgetKernel(column).onPressEvent(() => void order.push("column:bubble"));
  widgetKernel(row).onPressEvent(() => void order.push("row:capture"), "capture");
  widgetKernel(row).onPressEvent(() => void order.push("row:bubble"));
  h.remote.child(column);
  await h.settle();
  h.emit(press(h.shadowOf(row.id).id));
  await h.settle();
  expect(order).toEqual(["column:capture", "row:capture", "row:bubble", "column:bubble"]);
  order.length = 0;
  widgetKernel(column).onPressEvent(() => ({ type: "stop-propagation" }), "capture");
  h.emit(press(h.shadowOf(row.id).id));
  await h.settle();
  expect(order).toEqual(["column:capture"]);
  h.dispose();
});

test("a checkbox with no onChange toggled by main's controller reads checked in the worker", async () => {
  const h = harness({ name: "checks" });
  const box = new Checkbox("Show tips");
  h.remote.child(box);
  await h.settle();
  const shadowBox = h.shadowOf(box.id);
  const inputs = h.renderer.mounts[0].inputs;
  const operation = inputs.beginCheckOperation(shadowBox.id, "pointer");
  const sample = {
    pointerId: 1,
    pointerType: "mouse" as const,
    button: 0,
    buttons: 1,
    clientX: 2,
    clientY: 3,
    pressure: 0.5,
    width: 1,
    height: 1,
    tiltX: 0,
    tiltY: 0,
    twist: 0,
    primary: true,
    bounds: { left: 0, top: 0, right: 8, bottom: 8, width: 8, height: 8 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  };
  inputs.check({
    type: "check-pointer",
    id: shadowBox.id,
    operation,
    phase: "down",
    inside: true,
    sample,
  });
  inputs.check({
    type: "check-pointer",
    id: shadowBox.id,
    operation,
    phase: "up",
    inside: true,
    sample: { ...sample, buttons: 0, pressure: 0 },
  });
  expect(widgetKernel(shadowBox).state.control.checked).toBe(true);
  await h.settle();
  expect(box.isChecked()).toBe(true);
  expect(widgetKernel(box).state.semantics.checked).toBe(true);
  // A later children snapshot does not put the old value back on main.
  h.remote.child(new Button("later"));
  await h.settle();
  expect(widgetKernel(shadowBox).state.control.checked).toBe(true);
  // And the program's own write is a proposal main accepts.
  box.checked(false);
  await h.settle();
  expect(widgetKernel(shadowBox).state.control.checked).toBe(false);
  h.dispose();
});

test("an event posted before a dispose but read after it is rejected", async () => {
  const h = harness({ name: "fence" });
  let presses = 0;
  const button = new Button("go");
  widgetKernel(button).onPressEvent(() => void presses++);
  h.remote.child(button);
  await h.settle();
  const shadowButton = h.shadowOf(button.id);
  h.emit(press(shadowButton.id));
  // The press is in the channel; the worker disposes the target before it reads it.
  button.dispose();
  await h.settle();
  expect(presses).toBe(0);
  expect(h.real.childNodes.length).toBe(0);
  h.dispose();
});

test("the worker's window mirrors main's frame state", async () => {
  const h = harness({ name: "mirror" });
  await h.settle();
  expect(windowSystem(h.remote).frameState()).toEqual(windowSystem(h.real).frameState());
  windowSystem(h.real).applyFrameState({ minimized: true });
  await h.settle();
  expect(windowSystem(h.remote).frameState().minimized).toBe(true);
  expect(h.remote.isMinimized()).toBe(true);
  h.remote.title("Renamed");
  await h.settle();
  expect(h.real.getTitle()).toBe("Renamed");
  h.dispose();
});

test("a widget edited while detached paints its snapshot state when it comes back", async () => {
  const h = harness({ name: "detached" });
  const button = new Button("before");
  let presses = 0;
  widgetKernel(button).onPressEvent(() => void presses++);
  h.remote.child(button);
  await h.settle();
  const shadow = h.shadowOf(button.id);
  h.remote.remove(button);
  await h.settle();
  expect(h.real.childNodes.length).toBe(0);
  // The mounted root normally rejects detached ids before the shadow's
  // capture handler. Call that handler path directly to exercise its own
  // attachment check, including a stale event already in dispatch.
  const relayed = () => h.log.filter((entry) => entry === "worker<-events").length;
  const before = relayed();
  h.real._dispatch(press(shadow.id), "capture");
  await h.settle();
  expect(relayed()).toBe(before);
  expect(presses).toBe(0);
  h.real._dispatch(press(999_999 as WidgetId), "capture");
  await h.settle();
  expect(relayed()).toBe(before);
  expect(presses).toBe(0);
  // No root while detached: the write changes only the retained state.
  button.text("after");
  h.remote.child(button);
  await h.settle();
  expect(h.shadowOf(button.id)).toBe(shadow);
  expect(widgetKernel(shadow).state.content.text).toBe("after");
  h.emit(press(shadow.id));
  await h.settle();
  expect(relayed()).toBe(before + 1);
  expect(presses).toBe(1);
  h.dispose();
});

test("widget references inside state cross as main's ids, and back", async () => {
  const h = harness({ name: "refs" });
  const target = new Button("Go");
  const label = new Text("Press");
  widgetKernel(label).semantics({ accessTarget: target.id });
  h.remote.child(label).child(target);
  await h.settle();
  expect(widgetKernel(h.shadowOf(label.id)).state.semantics.accessTarget).toBe(
    h.shadowOf(target.id).id,
  );
  const other = new Button("Other");
  h.remote.child(other);
  await h.settle();
  widgetKernel(label).semantics({ accessTarget: other.id });
  await h.settle();
  expect(widgetKernel(h.shadowOf(label.id)).state.semantics.accessTarget).toBe(
    h.shadowOf(other.id).id,
  );
  // The reverse: an outside press names main's widgets; the worker hears its own.
  let seen: readonly WidgetId[] = [];
  widgetKernel(target).onOutsidePressEvent((e) => {
    seen = e.targetWidgets;
  });
  await h.settle();
  h.emit({
    type: "outside-press",
    id: h.shadowOf(target.id).id,
    clientX: 0,
    clientY: 0,
    targetWidgets: [h.shadowOf(other.id).id, 999_999 as WidgetId],
  });
  await h.settle();
  expect(seen).toEqual([other.id]);
  h.dispose();
});

test("readiness asked after the last batch was acknowledged settles at once", async () => {
  const h = harness({ name: "ready" });
  const button = new Button("x");
  h.remote.child(button);
  await h.settle();
  const outcome = await Promise.race([
    widgetKernel(button)
      .whenReady()
      .then(() => "ready"),
    new Promise((resolve) =>
      setTimeout(() => {
        resolve("timeout");
      }, 300),
    ),
  ]);
  expect(outcome).toBe("ready");
  h.dispose();
});

test("the first measure reads live geometry without declaring resize, and later reads track position", async () => {
  const h = harness({ name: "measure" });
  const grid = new Box();
  h.remote.child(grid);
  await h.settle();
  h.renderer.commandResults.push({
    type: "rect",
    rect: { left: 10, top: 20, right: 310, bottom: 220, width: 300, height: 200 },
  });
  expect(grid.measure()).toEqual({
    left: 10,
    top: 20,
    right: 310,
    bottom: 220,
    width: 300,
    height: 200,
  });
  const shadowGrid = h.shadowOf(grid.id);
  expect(widgetKernel(shadowGrid).state.interactions.resize).not.toBe(true);
  h.renderer.commandResults.push({
    type: "rect",
    rect: { left: 55, top: 68, right: 535, bottom: 268, width: 480, height: 200 },
  });
  expect(grid.measureLayout()).toEqual({
    left: 55,
    top: 68,
    right: 535,
    bottom: 268,
    width: 480,
    height: 200,
  });
  expect(widgetKernel(shadowGrid).state.interactions.resize).not.toBe(true);
  h.dispose();
});

test("a gone or disposed shadow answers a synchronous measure with none", () => {
  return fixturePromise(() => {
    const h = harness({ name: "gone-measure" });
    const gone = createSyncRectRead();
    h.shadow.applyCommand({ type: "measure", id: 999_999 as WidgetId }, 1, gone);
    expect(waitForSyncRectRead(gone)).toEqual({ type: "none" });
    h.shadow.dispose();
    const disposed = createSyncRectRead();
    h.shadow.applyCommand({ type: "measure-layout", id: h.remote.id }, 2, disposed);
    expect(waitForSyncRectRead(disposed)).toEqual({ type: "none" });
    h.dispose();
  });
});

test("a worker SplitView reads its fixed pane before the first drag and keyboard resize", async () => {
  const h = harness({ name: "split" });
  const split = new SplitView(new Box(), new Box(), { slotPx: 160, min: 120 });
  h.remote.child(split);
  await h.settle();
  const id = h.shadowOf(split.divider.id).id;
  const drag = (phase: "start" | "move", deltaX: number): WidgetEvent => ({
    type: "drag",
    id,
    phase,
    pointerId: 1,
    pointerType: "mouse",
    startX: 100,
    startY: 100,
    clientX: 100 + deltaX,
    clientY: 100,
    deltaX,
    deltaY: 0,
    stepX: deltaX,
    stepY: 0,
    bounds: { left: 0, top: 0, right: 9, bottom: 300, width: 9, height: 300 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  h.renderer.commandResults.push({
    type: "rect",
    rect: { left: 0, top: 0, right: 159, bottom: 300, width: 159, height: 300 },
  });
  h.emit(drag("start", 0));
  h.emit(drag("move", 10));
  await h.settle();
  expect(split.getPosition()).toBe(169);
  h.renderer.commandResults.push({
    type: "rect",
    rect: { left: 0, top: 0, right: 169, bottom: 300, width: 169, height: 300 },
  });
  h.emit({
    type: "key",
    id,
    kind: "down",
    key: "ArrowRight",
    code: "ArrowRight",
    repeat: false,
    composing: false,
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  await h.settle();
  expect(split.getPosition()).toBe(177);
  h.dispose();
});

test("a widget key reaches the worker before the same window's key hook", async () => {
  const h = harness({ name: "key-order" });
  const order: string[] = [];
  const child = new Box();
  widgetKernel(child).onKeyEvent((event) => void order.push(`widget:${event.key}`));
  h.remote.onKey((event) => void order.push(`window:${event.key}`));
  h.remote.child(child);
  await h.settle();
  h.emit({
    type: "key",
    id: h.shadowOf(child.id).id,
    kind: "down",
    key: "x",
    code: "KeyX",
    repeat: false,
    composing: false,
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  windowFrameNode(h.real)._windowKeyHandler()?.({
    key: "x",
    code: "KeyX",
    ctrl: false,
    meta: false,
    alt: false,
    shift: false,
    inText: false,
  });
  await h.settle();
  expect(order).toEqual(["widget:x", "window:x"]);
  h.dispose();
});

test("events dispatched in one task travel as one message and one flush", async () => {
  const h = harness();
  const engine = new Engine();
  mountCalc(h.remote, engine);
  await h.settle();
  const digit = (text: string) => {
    const node = requiredFixtureValue(
      find(h.remote, (n) => n.kind === "button" && widgetKernel(n).state.content.text === text),
      'events dispatched in one task travel as one message and one flush requires find(h.remote, (n) => n.kind === "button" && widgetKernel(n).state.content.text === text)',
    );
    return h.shadowOf(node.id);
  };
  const before = h.log.length;
  // Three presses in one task travel as one batch; visibility observers can
  // send hundreds of notifications in a task.
  h.emit(press(digit("1").id));
  h.emit(press(digit("2").id));
  h.emit(press(digit("3").id));
  await h.settle();
  expect(engine.display.get()).toBe("123");
  const since = h.log.slice(before);
  expect(since.filter((line) => line === "worker<-events")).toHaveLength(1);
  expect(since.filter((line) => line === "main<-patches")).toHaveLength(1);
  h.dispose();
});

test("visibility notifications still batch at the task boundary", async () => {
  const h = harness();
  const child = new Box();
  let visible = 0;
  child.observeVisibility(
    h.remote,
    0,
    () => visible++,
    () => {},
  );
  h.remote.child(child);
  await h.settle();
  const id = h.shadowOf(child.id).id;
  const before = h.log.length;
  for (let i = 0; i < 3; i++) h.emit({ type: "visibility", id, visible: true });
  await h.settle();
  expect(visible).toBe(3);
  expect(h.log.slice(before).filter((line) => line === "worker<-events")).toHaveLength(1);
  h.dispose();
});

test("a worker root runs its widgets' host-service hooks with its own services, before they cross", async () => {
  const services: UiHostServices = { widgetState: memoryWidgetState() };
  const remote = new Window({ frame: { name: "hooks" } });
  const early = new Text("early");
  widgetKernel(early).whenHostServices((given) => {
    expect(given).toBe(services);
    early.text("restored");
  });
  remote.child(early);
  const h = harness({ name: "hooks" }, true, services, remote);
  await h.settle();
  // Restored before the first flush: the shadow never saw "early".
  expect(widgetKernel(h.shadowOf(early.id)).state.content.text).toBe("restored");
  // And it crossed in order: the content's children patch introduces
  // "early" before any patch that targets it.
  const first = h.batches[0].map((patch) => `${patch.type}:${String(patch.id)}`);
  const introduced = first.indexOf(`children:${String(remote.id)}`);
  expect(introduced).toBeGreaterThanOrEqual(0);
  const targets = first.flatMap((entry, at) =>
    entry.endsWith(`:${String(early.id)}`) ? [at] : [],
  );
  expect(targets.every((at) => at > introduced)).toBe(true);
  expect(widgetKernel(early).hostServices).toBe(services);
  // A widget inserted later runs its hook on insert.
  const late = new Text("late");
  let seen: unknown = null;
  widgetKernel(late).whenHostServices((given) => (seen = given));
  h.remote.child(late);
  expect(seen).toBe(services);
  await h.settle();
  h.dispose();
});

test("a worker root with no host services never runs the hooks", async () => {
  const remote = new Window({ frame: { name: "bare" } });
  const text = new Text("x");
  let runs = 0;
  widgetKernel(text).whenHostServices(() => runs++);
  remote.child(text);
  const h = harness({ name: "bare" }, true, undefined, remote);
  await h.settle();
  expect(runs).toBe(0);
  expect(widgetKernel(text).hostServices).toBeNull();
  h.dispose();
});

test("ShadowTree translates PaintState.titledFrame.title widget ids across the wire", async () => {
  const remote = new Window({ frame: { name: "frame-test" } });
  const frame = new Frame("Options").child(new Text("body"));
  remote.child(frame);
  const h = harness({ name: "frame-test" }, true, undefined, remote);
  await h.settle();
  const face = requiredFixtureValue(frame.childNodes[0], "Missing frame face");
  const legend = requiredFixtureValue(face.childNodes[0], "Missing frame legend");
  const shadowFace = h.shadowOf(face.id);
  const shadowLegend = h.shadowOf(legend.id);
  expect(shadowLegend.id).not.toBe(legend.id);
  expect(widgetKernel(shadowFace).state.paint.titledFrame?.title).toBe(shadowLegend.id);
  h.dispose();
});

test("overlay RemoteRoot + ShadowTree bridge patches and cross-tree outside-press target ids", async () => {
  const h = harness({ name: "owner" });
  const trigger = new Button("Open");
  h.remote.child(trigger);
  await h.settle();
  const shadowTrigger = h.shadowOf(trigger.id);

  // Mount an overlay root alongside the owner window.
  const overlayRemote = new Box().child(new Text("Menu Item"));
  const overlayMain = createShadowNode("box");
  widgetKernel(overlayMain).mount(h.renderer, "desktop");
  const channel = new MessageChannel();
  let mainSeq = 0;
  let workerSeq = 0;
  let inFlight = 0;
  const overlayShadow = new ShadowTree({
    root: overlayMain,
    overlay: true,
    ref: -1,
    resolveMainId: (mainId) => h.shadow.workerIdForMain(mainId),
    post: (message) => {
      const seq = ++mainSeq;
      inFlight++;
      channel.port1.postMessage({ ...message, seq });
      return seq;
    },
  });
  const overlayRoot = new RemoteRoot(overlayRemote, {
    window: -1,
    overlay: true,
    post: (message) => {
      const seq = ++workerSeq;
      inFlight++;
      channel.port2.postMessage({ ...message, seq });
      return seq;
    },
  });
  let receivedTargets: readonly WidgetId[] | undefined;
  widgetKernel(overlayRemote).onOutsidePressEvent((event) => {
    receivedTargets = event.targetWidgets;
  });
  overlayRoot.attach();
  channel.port1.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
    inFlight--;
    if (data.kind === "patches") overlayShadow.apply(data.batch, data.controlRevision, data.seq);
    if (data.kind === "ack") overlayShadow.workerAck(data.handled);
  };
  channel.port2.onmessage = ({ data }: MessageEvent<MainMessage>) => {
    inFlight--;
    if (data.kind === "events") {
      for (const { event, route } of data.events) overlayRoot.deliverEvent(event, route);
      overlayRoot.flush();
    }
    if (data.kind === "ack") overlayRoot.acked(data.handled);
  };

  const settleOverlay = async () => {
    await new Promise((r) => setTimeout(r, 15));
    while (inFlight > 0) await new Promise((r) => setTimeout(r, 5));
  };
  await settleOverlay();
  expect(overlayMain.childNodes).toHaveLength(1);

  // Deliver an outside-press targeting the owner window's trigger button.
  h.emit({
    type: "outside-press",
    id: overlayMain.id,
    clientX: 10,
    clientY: 10,
    targetWidgets: [shadowTrigger.id],
  });
  await settleOverlay();
  expect(receivedTargets).toEqual([trigger.id]);

  overlayRoot.dispose();
  overlayShadow.dispose();
  channel.port1.close();
  channel.port2.close();
  h.dispose();
});

test("ShadowTree forwards write-clipboard, set-text-selection, and overlay root measure", async () => {
  const h = harness({ name: "commands" });
  const btn = new Button("Copy");
  const field = new Input().value("hello");
  h.remote.child(btn).child(field);
  await h.settle();

  btn.writeClipboard("10.0.2.1:80");
  field.selectAll();
  await h.settle();

  expect(
    h.renderer.commands.some((cmd) => cmd.type === "write-clipboard" && cmd.text === "10.0.2.1:80"),
  ).toBe(true);
  expect(
    h.renderer.commands.some(
      (cmd) =>
        cmd.type === "set-text-selection" &&
        cmd.id === h.shadowOf(field.id).id &&
        cmd.selection.start === 0,
    ),
  ).toBe(true);

  // Overlay root registered via contentId can be measured before any children patch.
  const overlayMain = createShadowNode("box");
  widgetKernel(overlayMain).mount(h.renderer, "desktop");
  const workerOverlayId = 7777 as WidgetId;
  const results: unknown[] = [];
  const overlayShadow = new ShadowTree({
    root: overlayMain,
    overlay: true,
    contentId: workerOverlayId,
    ref: -2,
    post: (msg) => {
      results.push(msg);
      return 1;
    },
  });
  h.renderer.commandResults.push({
    type: "rect",
    rect: { left: 10, top: 20, width: 200, height: 100, right: 210, bottom: 120 },
  });
  overlayShadow.applyCommand({ type: "measure", id: workerOverlayId }, 42);
  expect(results).toContainEqual({
    kind: "result",
    to: 42,
    result: {
      type: "rect",
      rect: { left: 10, top: 20, width: 200, height: 100, right: 210, bottom: 120 },
    },
  });
  overlayShadow.dispose();
  h.dispose();
});

test("kept child gaining a new descendant in the same flush as its parent sends the descendant snapshot", async () => {
  const h = harness({ name: "kept-child-new-descendant" });
  const list = new Box();
  const rowA = new Box().child(new Text("Alice"));
  list.child(rowA);
  h.remote.child(list);
  await h.settle();

  // In one flush: parent `list` adds a sibling rowB (so list queues a children
  // patch referencing kept `rowA`), AND `rowA` adds a brand-new child `badge`
  // (so rowA also queues a children patch). `rowA` being referenced by id in
  // `list`'s patch must NOT mark `badge` as known before `rowA`'s patch runs.
  const rowB = new Box().child(new Text("Bob"));
  const badge = new Text("online");
  list.replaceChildren([rowA, rowB]);
  rowA.replaceChildren([badge, ...rowA.childNodes]);
  await h.settle();

  const shadowRowA = h.shadowOf(rowA.id);
  expect(shadowRowA.childNodes).toHaveLength(2);
  expect(h.shadowOf(badge.id)).toBe(shadowRowA.childNodes[0]);
  h.dispose();
});

test("ShadowTree forwards capture-pointer, release-pointer, and RemoteRoot answers canvas/code-editor reads", async () => {
  const h = harness({ name: "pointer-capture-and-canvas" });
  const target = new Box();
  h.remote.child(target);
  await h.settle();

  target.capturePointer(5);
  target.releasePointer(5);
  await h.settle();

  expect(
    h.renderer.commands.some(
      (cmd) =>
        cmd.type === "capture-pointer" &&
        cmd.id === h.shadowOf(target.id).id &&
        cmd.pointerId === 5,
    ),
  ).toBe(true);
  expect(
    h.renderer.commands.some(
      (cmd) =>
        cmd.type === "release-pointer" &&
        cmd.id === h.shadowOf(target.id).id &&
        cmd.pointerId === 5,
    ),
  ).toBe(true);
  expect(h.shadow.nodeForWorker(target.id)).toBe(h.shadowOf(target.id));

  const begin = h.root.command({
    type: "canvas-surface",
    id: target.id,
    action: { type: "begin-drawing", width: 200, height: 100 },
  });
  expect(begin.type).toBe("canvas-drawing");
  const transfer = h.root.command({
    type: "canvas-surface",
    id: target.id,
    action: { type: "transfer-to-worker", width: 200, height: 100, context: "webgl" },
  });
  expect(transfer.type).toBe("canvas-transfer");
  const codeDoc = h.root.command({
    type: "code-editor",
    id: target.id,
    action: { type: "read-document" },
  });
  expect(codeDoc).toEqual({ type: "code-editor", result: { type: "string", value: "" } });
  h.dispose();
});

test("MirroredMenu preserves trailingIcon and RemoteRoot mirrors CodeEditor history", async () => {
  const h = harness({ name: "menu-trailing-and-history" });
  const submenu = new Menu().replaceItems([
    new Menu("Default Voice").indicator("radio").trailingIcon("star-solid").checked(true),
    new Menu("Other Voice").indicator("radio").trailingIcon(null).checked(false),
  ]);
  h.remote.addCommand(new Command("app.voice", "Voice").submenu(submenu));
  const editor = new Box();
  h.remote.child(editor);
  await h.settle();

  const mirroredCmd = h.real.command("app.voice");
  const items = mirroredCmd?.getSubmenu()?.items() ?? [];
  expect(items).toHaveLength(2);
  expect(items[0]?.getTrailingIcon()).toBe("star-solid");
  expect(items[1]?.getTrailingIcon()).toBeNull();

  h.root.applyCodeEditorHistory(editor.id, {
    canUndo: true,
    canRedo: true,
    history: {
      undo: [{ id: 1, label: "Typing" }],
      redo: [{ id: 2, label: "Paste" }],
    },
  });
  expect(
    h.root.command({ type: "code-editor", id: editor.id, action: { type: "can-undo" } }),
  ).toEqual({ type: "code-editor", result: { type: "boolean", value: true } });
  expect(
    h.root.command({ type: "code-editor", id: editor.id, action: { type: "can-redo" } }),
  ).toEqual({ type: "code-editor", result: { type: "boolean", value: true } });
  expect(
    h.root.command({ type: "code-editor", id: editor.id, action: { type: "read-history" } }),
  ).toEqual({
    type: "code-editor",
    result: {
      type: "history",
      value: {
        undo: [{ id: 1, label: "Typing" }],
        redo: [{ id: 2, label: "Paste" }],
      },
    },
  });
  h.dispose();
});
