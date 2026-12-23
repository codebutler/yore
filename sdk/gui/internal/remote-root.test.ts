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
import type { EditingSessionId } from "./editing-session-contract.ts";
import { RemoteRoot } from "./remote-root.ts";
import { memoryWidgetState, type UiHostServices } from "./host-services.ts";
import { createShadowNode, ShadowTree } from "./shadow-tree.ts";
import { screenlessEnvironment } from "./sandbox-environment.ts";
import { UiEnvironment } from "../../platform/ui-environment.ts";
import { run } from "../styled-text.ts";
import {
  answerSyncValueRead,
  createSyncRectRead,
  createSyncValueRead,
  decodeSyncRenderResult,
  waitForSyncRectRead,
  waitForSyncValueRead,
} from "./app-worker-sync-read.ts";
import { onWindowPresentationResumed, windowPresentationHeld } from "../../platform/window-work.ts";
import { APP_WORKER_PRESENTATION_HOLD_MS } from "./shadow-tree.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { Checkbox } from "./widgets/checkbox.ts";
import { CodeEditor } from "./widgets/code-editor.ts";
import { Button } from "./widgets/button.ts";
import { Frame } from "./widgets/frame.ts";
import { Input } from "./widgets/input.ts";
import { beginKeyHold, deferKeyDefault, withKeyHold } from "./key-hold.ts";
import type { KeyInput } from "../../platform/keyboard.ts";
import { RichTextEditor } from "./widgets/rich-text-editor.ts";
import { claimsEditingKeys } from "./edit-operations.ts";
import { bindClipboardHost } from "../../platform/clipboard.ts";
import { Box } from "./widgets/box.ts";
import { SearchField } from "./widgets/search-field.ts";
import { SplitView } from "./widgets/split-view.ts";
import { Text } from "./widgets/text.ts";
import type { Widget } from "./widgets/widget.ts";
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
  /** Links main's environment opened by default (`inEnvironment` only). */
  readonly links: string[];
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
  /** Mount main's window in a UI environment (whose link opener records
   *  into `links`) rather than straight on a renderer. */
  inEnvironment = false,
): Harness {
  const log: string[] = [];
  const batches: WorkerPatch[][] = [];
  const intents: WorkerChromeIntent[] = [];
  const chrome: WindowChromeMirror[] = [];
  const channel = new MessageChannel();
  const screenless = inEnvironment ? screenlessEnvironment() : null;
  const renderer = screenless?.renderer ?? new RecordingRenderer();
  const links = screenless?.links ?? [];
  const real = new Window({ frame });
  if (screenless) screenless.environment.mount(real);
  else widgetKernel(real).mount(renderer, "desktop");
  windowSystem(real).reveal(false);
  let mainSeq = 0;
  let workerSeq = 0;
  let inFlight = 0;
  let nextRetryId = 0;
  const retries = new Map<
    number,
    {
      readonly kind: number;
      readonly bytes: Uint8Array;
      readonly meta0: number;
      readonly meta1: number;
    }
  >();
  const shadow = new ShadowTree({
    window: real,
    ref: 1,
    storeSyncRetry: (payload) => {
      const id = ++nextRetryId;
      retries.set(id, payload);
      return id;
    },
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
    syncCommand: (command, initialBytes = 64 * 1024) => {
      let sync = createSyncValueRead(initialBytes);
      shadow.applyCommand(command, ++workerSeq, sync);
      let outcome = waitForSyncValueRead(sync);
      if (outcome.status === "retry") {
        const cached = retries.get(outcome.retryId);
        retries.delete(outcome.retryId);
        sync = createSyncValueRead(outcome.requiredBytes);
        if (cached)
          answerSyncValueRead(sync, cached.kind, cached.bytes, cached.meta0, cached.meta1);
        outcome = waitForSyncValueRead(sync);
      }
      return decodeSyncRenderResult(outcome);
    },
    syncFrameRead: () => {
      const sync = createSyncRectRead();
      shadow.applyFrameCommand({ type: "read-frame" }, sync);
      const res = waitForSyncRectRead(sync);
      return res.type === "rect" ? res.rect : null;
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
      case "rich-text-policy":
        shadow.applyRichTextPolicy(data.id, data.policy);
        break;
      case "edit-takers":
        shadow.applyEditTakers(data.focusedId, data.operations, data.claimsEditingKeys);
        break;
      case "key-hold-answer":
        shadow.answerKeyHold(data.holdId, data.verdict);
        break;
    }
  };
  // The worker's end.
  channel.port2.onmessage = ({ data }: MessageEvent<MainMessage>) => {
    inFlight--;
    log.push(`worker<-${data.kind}`);
    switch (data.kind) {
      case "events":
        for (const { event, route, keyHoldId } of data.events)
          root.deliverEvent(event, route, keyHoldId);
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
      case "palette-search-needed":
        root.paletteSearchNeeded(data.searchId);
        root.flush();
        break;
      case "palette-search-pick":
        root.paletteSearchPick(data.searchId, data.itemId);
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
      case "result":
        root.deliverResult(data.to, data.result);
        break;
      case "rich-text-task-result":
        root.deliverRichTextTaskResult(
          data.to,
          data.ok ? { ok: true, value: data.value } : { ok: false, error: data.error },
        );
        break;
      case "focus-owner":
        root.applyFocusOwner(data.id);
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
    links,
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
      screenless?.environment.dispose();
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

test("moving a nested descendant out of a retiring ancestor updates the destination before detaching the ancestor", async () => {
  const h = harness();
  try {
    const shellHost = new TestWidgetNode("box");
    const oldRoot = new TestWidgetNode("box");
    const oldInner = new TestWidgetNode("box");
    const pane = new TestWidgetNode("box");
    const content = new Text("canvas-host");
    pane.append(content);
    oldInner.append(pane);
    oldRoot.append(oldInner);
    shellHost.append(oldRoot);
    h.remote.append(shellHost);
    await h.settle();

    // Phase 1 (DockLayout pattern): attach new empty shell alongside oldRoot.
    const newRoot = new TestWidgetNode("box");
    const newInner = new TestWidgetNode("box");
    newRoot.append(newInner);
    shellHost.append(newRoot);
    await h.settle();

    const shadowShellHost = h.shadowOf(shellHost.id);
    const shadowNewInner = h.shadowOf(newInner.id);
    const shadowPane = h.shadowOf(pane.id);
    const shadowContent = h.shadowOf(content.id);

    // Phase 2: move surviving pane into newInner, then dispose oldRoot in one batch.
    newInner.append(pane);
    oldRoot.dispose();
    await h.settle();

    expect(shadowNewInner.childNodes).toEqual([shadowPane]);
    expect(shadowPane.childNodes).toEqual([shadowContent]);
    expect(shadowContent.lifecycle).toBe("mounted");

    const applied = h.renderer.batches.at(-1);
    if (!applied)
      throw new Error("expected final renderer batch for dock-layout move-then-dispose");
    const destIdx = applied.findIndex(
      (patch) => patch.type === "children" && patch.id === shadowNewInner.id,
    );
    const hostIdx = applied.findIndex(
      (patch) => patch.type === "children" && patch.id === shadowShellHost.id,
    );
    expect(destIdx).toBeGreaterThanOrEqual(0);
    expect(hostIdx).toBeGreaterThan(destIdx);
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

// A link the worker program handles (Help's MarkdownView.onLink) is the
// worker's alone: main's default opener must not also dispatch it (#2906:
// Help navigated AND main opened help:… through the URL registry). A link
// nothing in the worker handles still opens through main's default, once.
test("a worker-handled link never reaches main's default opener; an unhandled one opens once", async () => {
  const handled: string[] = [];
  const inside = new Text(run("index").link("help://index"));
  const outside = new Text(run("site").link("https://example.com/"));
  const h = harness(
    CALC_FRAME_OPTIONS,
    true,
    undefined,
    new Window({ frame: CALC_FRAME_OPTIONS }),
    true,
  );
  h.remote.children([
    new Box().onLink((href) => handled.push(href)).children([inside]),
    new Box().children([outside]),
  ]);
  await h.settle();

  h.emit({ type: "link", id: h.shadowOf(inside.id).id, href: "help://index" });
  await h.settle();
  expect(handled).toEqual(["help://index"]);
  expect(h.links).toEqual([]);

  h.emit({ type: "link", id: h.shadowOf(outside.id).id, href: "https://example.com/" });
  await h.settle();
  expect(handled).toEqual(["help://index"]);
  expect(h.links).toEqual(["https://example.com/"]);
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

test("worker palette opening and PaletteSearch bridge reach main cleanly", async () => {
  const h = harness({ name: "palette intent" });
  h.remote.addCommand(new Command("app.find", "Find").onRun(() => {}));
  const picked: string[] = [];
  const search = new PaletteSearch("@", "Find a note")
    .onItemsNeeded(() => {
      search.items([{ id: "n1", label: "First Note" }]);
    })
    .onPick(({ id }) => {
      picked.push(id);
    });
  h.remote.addPaletteSearch(search);
  await h.settle();

  const mirrored = windowSystem(h.real).paletteSearches();
  expect(mirrored).toHaveLength(1);
  const firstSearch = mirrored[0];
  if (!firstSearch) throw new Error("expected mirrored PaletteSearch");
  expect(firstSearch.getPrefix()).toBe("@");
  expect(firstSearch.getPlaceholder()).toBe("Find a note");
  const { paletteSearchNeeded, paletteSearchPicked } = await import("./palette-search.ts");
  paletteSearchNeeded(firstSearch);
  await h.settle();
  expect(firstSearch.getItems()).toEqual([{ id: "n1", label: "First Note" }]);
  paletteSearchPicked(firstSearch, "n1");
  await h.settle();
  expect(picked).toEqual(["n1"]);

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

test("a worker's canvases are paced as main's renderer paces them", () => {
  // Without the DOM compositor no frame callback follows a commit: a canvas
  // told it was display-paced drew two frames and stopped.
  for (const selfPaced of [true, false]) {
    const screen = screenlessEnvironment();
    const environment = new UiEnvironment(
      { ...screen.environment.services, selfPacedCanvases: () => selfPaced },
      () => {
        throw new Error("nothing mounts here");
      },
      () => {},
    );
    const canvas = new Box();
    let seq = 0;
    const root = new RemoteRoot(new Box().child(canvas), {
      window: -1,
      overlay: true,
      environment,
      post: () => ++seq,
    });
    root.attach();
    const drawing = root.command({
      type: "canvas-surface",
      id: canvas.id,
      action: { type: "begin-drawing", width: 200, height: 100 },
    });
    const transfer = root.command({
      type: "canvas-surface",
      id: canvas.id,
      action: { type: "transfer-to-worker", width: 200, height: 100, context: "webgl" },
    });
    if (drawing.type !== "canvas-drawing" || transfer.type !== "canvas-transfer")
      throw new Error("no canvas targets");
    expect(drawing.target.displayPaced).toBe(!selfPaced);
    expect(transfer.transfer.displayPaced).toBe(!selfPaced);
    root.dispose();
    environment.dispose();
    screen.environment.dispose();
  }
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

test("Stage 6b-1: CanvasDrawing sync pixel bridge supports readPixels/decodeImage/encodePng + overflow retry", async () => {
  const h = harness({ name: "canvas-drawing-sync" });
  const surface = new Box();
  h.remote.child(surface);
  await h.settle();

  // Large pixel payload (> 64KB default initial SAB) forces retry-on-overflow path.
  const largeRgba = new Uint8ClampedArray(200 * 200 * 4);
  largeRgba[0] = 0xde;
  largeRgba[1] = 0xad;
  largeRgba[2] = 0xbe;
  largeRgba[3] = 0xef;
  largeRgba[largeRgba.length - 4] = 0x12;
  largeRgba[largeRgba.length - 1] = 0xff;
  h.renderer.commandResults.push({
    type: "canvas-pixels",
    pixels: { width: 200, height: 200, data: largeRgba },
  });
  const readRes = h.root.command({
    type: "canvas-surface",
    id: surface.id,
    action: { type: "read-pixels", x: 0, y: 0, width: 200, height: 200 },
  });
  expect(readRes.type).toBe("canvas-pixels");
  if (readRes.type === "canvas-pixels") {
    expect(readRes.pixels.width).toBe(200);
    expect(readRes.pixels.height).toBe(200);
    expect(readRes.pixels.data.byteLength).toBe(200 * 200 * 4);
    expect(readRes.pixels.data[0]).toBe(0xde);
    expect(readRes.pixels.data[3]).toBe(0xef);
    expect(readRes.pixels.data[readRes.pixels.data.length - 4]).toBe(0x12);
  }

  // decode-image returns canvas-size
  h.renderer.commandResults.push({ type: "canvas-size", width: 64, height: 48 });
  const decRes = h.root.command({
    type: "canvas-surface",
    id: surface.id,
    action: { type: "decode-image", src: "data:image/png;base64,AA==" },
  });
  expect(decRes).toEqual({ type: "canvas-size", width: 64, height: 48 });

  // encode-png returns canvas-bytes
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  h.renderer.commandResults.push({ type: "canvas-bytes", bytes: pngBytes });
  const encRes = h.root.command({
    type: "canvas-surface",
    id: surface.id,
    action: { type: "encode-png" },
  });
  expect(encRes.type).toBe("canvas-bytes");
  if (encRes.type === "canvas-bytes") {
    expect(Array.from(encRes.bytes)).toEqual([0x89, 0x50, 0x4e, 0x47]);
  }

  // Fire-and-forget write commands forward cleanly to main's shadow widget.
  h.root.command({
    type: "canvas-surface",
    id: surface.id,
    action: { type: "set-backing", width: 64, height: 48 },
  });
  h.root.command({
    type: "canvas-surface",
    id: surface.id,
    action: { type: "draw", operations: [] },
  });
  await h.settle();
  expect(
    h.renderer.commands.some(
      (cmd) =>
        cmd.type === "canvas-surface" &&
        cmd.id === h.shadowOf(surface.id).id &&
        cmd.action.type === "set-backing",
    ),
  ).toBe(true);
  h.dispose();
});

test("Stage 6b-1: VectorCanvas measure + async rasterize and PrintHost print-task settle across threads", async () => {
  const h = harness({ name: "vector-and-print" });
  const vec = new Box();
  h.remote.child(vec);
  await h.settle();

  h.renderer.commandResults.push({
    type: "vector-canvas-measure",
    bounds: { x: 4, y: 8, width: 120, height: 60 },
  });
  const measured = h.root.command({
    type: "vector-canvas",
    id: vec.id,
    action: { type: "measure", nodeId: "shape-1" },
  });
  expect(measured).toEqual({
    type: "vector-canvas-measure",
    bounds: { x: 4, y: 8, width: 120, height: 60 },
  });

  // Async rasterize settles via MainMessage `result`.
  const pngOut = new Uint8Array([1, 2, 3, 4]);
  h.renderer.commandResults.push({
    type: "vector-canvas-png",
    bytes: Promise.resolve(pngOut),
  });
  const raster = h.root.command({
    type: "vector-canvas",
    id: vec.id,
    action: { type: "rasterize", width: 100, height: 80, scale: 2 },
  });
  expect(raster.type).toBe("vector-canvas-png");
  await h.settle();
  if (raster.type === "vector-canvas-png") {
    expect(Array.from(await raster.bytes)).toEqual([1, 2, 3, 4]);
  }

  // PrintHost async print-task settles via MainMessage `result`.
  let printResolved = false;
  h.renderer.commandResults.push({
    type: "print-task",
    value: Promise.resolve().then(() => {
      printResolved = true;
    }),
  });
  const printRes = h.root.command({
    type: "print",
    id: vec.id,
    job: { title: "Test", pages: [] } as never,
  });
  expect(printRes.type).toBe("print-task");
  await h.settle();
  if (printRes.type === "print-task") {
    await printRes.value;
    expect(printResolved).toBe(true);
  }
  h.dispose();
});

test("Stage 6b-1: CodeEditor live sync reads & RemoteRoot.editing preserve EditingSessionId identity", async () => {
  const h = harness({ name: "code-editor-editing" });
  const editor = new Box();
  const receivedChrome: unknown[] = [];
  widgetKernel(editor).onEvent("code-editor-chrome", (event) => {
    receivedChrome.push(event);
  });
  h.remote.child(editor);
  await h.settle();

  // Live sync reads: read-selection-range, read-expression, read-caret-bounds, count-bookmarks.
  h.renderer.commandResults.push({
    type: "code-editor",
    result: { type: "selection-range", value: { from: 2, to: 9, line: 1, column: 3 } },
  });
  expect(
    h.root.command({
      type: "code-editor",
      id: editor.id,
      action: { type: "read-selection-range" },
    }),
  ).toEqual({
    type: "code-editor",
    result: { type: "selection-range", value: { from: 2, to: 9, line: 1, column: 3 } },
  });

  h.renderer.commandResults.push({
    type: "code-editor",
    result: { type: "number", value: 3 },
  });
  expect(
    h.root.command({ type: "code-editor", id: editor.id, action: { type: "count-bookmarks" } }),
  ).toEqual({
    type: "code-editor",
    result: { type: "number", value: 3 },
  });

  // Main relays a code-editor-chrome event with an opaque EditingSessionId object.
  const mainSession = {
    id: "main-session-1",
  } as unknown as EditingSessionId;
  const shadowEditor = h.shadowOf(editor.id);
  h.emit({
    type: "code-editor-chrome",
    id: shadowEditor.id,
    chrome: {
      session: mainSession,
      search: {
        open: true,
        query: {
          text: "foo",
          replacement: "",
          caseSensitive: false,
          wholeWord: false,
          regexp: false,
        },
        matches: [],
        pending: false,
        error: null,
        focusRevision: 1,
      },
      goToLine: null,
      completion: null,
      signatureHelp: null,
    },
  });
  await h.settle();
  expect(receivedChrome).toHaveLength(1);
  const workerSession = (receivedChrome[0] as { chrome: { session: unknown } }).chrome.session;
  expect(workerSession).toBeTruthy();

  // RemoteRoot.editing("read") returns the cached session object with identical reference.
  const readPres = h.root.editing(editor.id, {
    session: workerSession as never,
    input: { type: "read" },
  });
  expect(readPres.session).toBe(workerSession);

  // RemoteRoot.editing mutation forwards through ShadowTree and restores main's exact session object.
  const seenEditing: Array<{ id: WidgetId; session: unknown; inputType: string }> = [];
  const mainRoot = shadowEditor._root;
  if (!mainRoot) throw new Error("expected shadowEditor root");
  const origEditing = mainRoot.editing.bind(mainRoot);
  mainRoot.editing = (id, req) => {
    seenEditing.push({ id, session: req.session, inputType: req.input.type });
    return readPres;
  };
  try {
    h.root.editing(editor.id, {
      session: workerSession as never,
      input: { type: "search", input: { action: "next" } },
    });
    await h.settle();
    expect(seenEditing).toHaveLength(1);
    expect(seenEditing[0]?.id).toBe(shadowEditor.id);
    expect(seenEditing[0]?.session).toBe(mainSession);
    expect(seenEditing[0]?.inputType).toBe("search");
  } finally {
    mainRoot.editing = origEditing;
  }
  h.dispose();
});

test("Stage 6b-1: Window.sizeToContent reads live frame geometry after setGeometry", async () => {
  const h = harness({ name: "size-to-content" });
  const content = new Box();
  h.remote.child(content);
  await h.settle();

  // Pass 0: measureLayout=280x160, frame=300x200 -> setGeometry(420, 320), settled frame=420x320
  // Pass 1: measureLayout=390x270, frame=420x320 -> setGeometry(430, 330), settled frame=430x330
  // Pass 2: measureLayout=400x280 -> converged!
  const initialFrame = { left: 10, top: 20, width: 300, height: 200 };
  const secondFrame = { left: 10, top: 20, width: 420, height: 320 };
  const finalFrame = { left: 10, top: 20, width: 430, height: 330 };
  // Mark dirty via setGeometry, flush to main without popping commandResults yet.
  h.remote.setGeometry(initialFrame);
  await h.settle();
  h.renderer.commandResults.push(
    { type: "rect", rect: { left: 0, top: 0, width: 280, height: 160, right: 280, bottom: 160 } },
    { type: "window-frame", result: { type: "frame", frame: initialFrame } },
    { type: "window-frame", result: { type: "frame", frame: secondFrame } },
    { type: "rect", rect: { left: 0, top: 0, width: 390, height: 270, right: 390, bottom: 270 } },
    { type: "window-frame", result: { type: "frame", frame: finalFrame } },
    { type: "rect", rect: { left: 0, top: 0, width: 400, height: 280, right: 400, bottom: 280 } },
  );
  h.remote.sizeToContent(content, 400, 280);
  // Cached mirror was updated by Pass 1's settled read-frame to finalFrame!
  expect(h.remote.frame()).toEqual({
    ...finalFrame,
    right: finalFrame.left + finalFrame.width,
    bottom: finalFrame.top + finalFrame.height,
  });
  await h.settle();
  h.dispose();
});

test("Stage 6b-1: RemoteRoot.whenReady awaits main renderer readiness, not only patch ack", async () => {
  const h = harness({ name: "when-ready-async" });
  const box = new Box();
  h.remote.child(box);
  await h.settle();

  let resolveMainReady!: () => void;
  const mainReady = new Promise<void>((resolve) => {
    resolveMainReady = resolve;
  });
  h.renderer.whenReady = () => mainReady;

  let settled = false;
  const waiting = widgetKernel(box)
    .whenReady()
    .then(() => {
      settled = true;
    });
  await h.settle();
  expect(settled).toBe(false);

  resolveMainReady();
  await waiting;
  expect(settled).toBe(true);
  h.dispose();
});

test("Stage 6b-2: RichTextEditor async tasks, growable SAB sync reads, and writes bridge across RemoteRoot/ShadowTree", async () => {
  const h = harness({ name: "rich-text-commands" });
  try {
    const editor = new RichTextEditor("word-processor");
    h.remote.child(editor);
    await h.settle();

    // 1. Fire-and-forget writes forward to main's renderer with translated shadow ID.
    const shadowEditor = h.shadowOf(editor.id);
    editor.format("bold");
    editor.setHighlights([{ from: 0, to: 5 }], 0);
    editor.setEditable(false);
    editor.setEditable(true);
    await h.settle();
    const richCommands = h.renderer.commands.filter((c) => c.type === "rich-text");
    expect(richCommands.some((c) => c.id === shadowEditor.id && c.action.type === "format")).toBe(
      true,
    );
    expect(
      richCommands.some((c) => c.id === shadowEditor.id && c.action.type === "set-highlights"),
    ).toBe(true);

    // 2. Sync reads via growable SAB (including overflow retry on >64KB HTML payload!).
    const hugeHtml = `<p>${"A".repeat(80_000)}</p>`;
    h.renderer.commandResults.push({
      type: "rich-text",
      result: { type: "string", value: hugeHtml },
    });
    expect(editor.getHtml()).toBe(hugeHtml);

    h.renderer.commandResults.push({
      type: "rich-text",
      result: { type: "selection", value: { from: 2, to: 7, direction: "forward" } },
    });
    expect(editor.selection()).toEqual({ from: 2, to: 7, direction: "forward" });

    h.renderer.commandResults.push({
      type: "rich-text",
      result: { type: "format-state", value: { active: ["bold", "italic"], block: "H1" } },
    });
    expect(editor.formatState(["bold", "italic"])).toEqual({
      active: ["bold", "italic"],
      block: "H1",
    });

    h.renderer.commandResults.push({
      type: "rich-text",
      result: {
        type: "embed",
        value: {
          id: "emb-1",
          kind: "clipart",
          from: 3,
          rect: { left: 10, top: 20, right: 50, bottom: 60, width: 40, height: 40 },
        },
      },
    });
    expect(editor.selectedEmbed()?.id).toBe("emb-1");

    // 3. Async task actions resolve across MessageChannel (string, nullable-string, tree, document, bytes) and propagate rejections.
    h.renderer.commandResults.push({
      type: "rich-text",
      result: { type: "string-task", value: Promise.resolve("<p>Admitted</p>") },
    });
    expect(await editor.loadHtml("<p>Admitted</p>")).toBe("<p>Admitted</p>");

    h.renderer.commandResults.push({
      type: "rich-text",
      result: { type: "nullable-string-task", value: Promise.resolve("emb-2") },
    });
    expect(await editor.replaceEmbed("emb-1", "<svg></svg>")).toBe("emb-2");

    const sampleTree = {
      type: "document" as const,
      namespace: null,
      attributes: {},
      childNodes: [],
    };
    h.renderer.commandResults.push({
      type: "rich-text",
      result: { type: "tree-task", value: Promise.resolve(sampleTree) },
    });
    expect(await editor.checkpointTree()).toEqual(sampleTree);

    h.renderer.commandResults.push({
      type: "rich-text",
      result: {
        type: "document-snapshot-task",
        value: Promise.resolve({ html: "<p>Snap</p>", tree: sampleTree }),
      },
    });
    expect(await editor.checkpointDocument()).toEqual({ html: "<p>Snap</p>", tree: sampleTree });

    h.renderer.commandResults.push({
      type: "rich-text",
      result: { type: "bytes-task", value: Promise.resolve(new Uint8Array([37, 80, 68, 70])) },
    });
    expect(Array.from(await editor.exportPdf())).toEqual([37, 80, 68, 70]);

    let rejectTask!: (error: Error) => void;
    const failingTask = new Promise<string>((_resolve, reject) => {
      rejectTask = reject;
    });
    void failingTask.catch(() => {});
    h.renderer.commandResults.push({
      type: "rich-text",
      result: { type: "string-task", value: failingTask },
    });
    const pendingCheckpoint = editor.checkpointHtml();
    rejectTask(new Error("admission refused"));
    let rejectedMessage = "";
    try {
      await pendingCheckpoint;
    } catch (error) {
      rejectedMessage = error instanceof Error ? error.message : String(error);
    }
    expect(rejectedMessage).toBe("admission refused");
  } finally {
    h.dispose();
  }
});

test("Stage 6b-2: RichTextEditor declared policies answer synchronously on main without blocking on worker IPC", async () => {
  const h = harness({ name: "rich-text-policies" });
  try {
    const editor = new RichTextEditor("word-processor")
      .allowedLinkSchemes(["page", "mail"])
      .handledLinkSchemes(["page", "mail"])
      .pastePolicy({
        mode: "html",
        plainTextOnShift: true,
        unwrapLinkSchemes: ["page", "mail"],
        requireEditable: true,
      })
      .keyPolicy([
        { key: "Backspace", when: "embed-selected", response: "prevent-default" },
        { key: "Delete", when: "embed-selected", response: "prevent-default" },
      ]);

    const pastedInWorker: string[] = [];
    const clickedLinks: string[] = [];
    const contextMenus: Array<{ x: number; y: number; selectedText: string }> = [];
    const workerKeys: string[] = [];
    editor.onPaste((sample) => {
      pastedInWorker.push(sample.html || sample.text);
      return "default";
    });
    editor.onLinkClick((href) => {
      clickedLinks.push(href);
      return true;
    });
    editor.onContextMenu((req) => {
      contextMenus.push({ x: req.x, y: req.y, selectedText: req.selectedText });
    });
    editor.onKeys((k) => {
      workerKeys.push(k.key);
    });

    h.remote.child(editor);
    await h.settle();
    const shadowEditor = h.shadowOf(editor.id);

    // 1. Custom link URL policy answered synchronously on main.
    expect(
      h.renderer.emit({ type: "rich-text-url-policy", id: shadowEditor.id, href: "page:doc-1" }),
    ).toEqual({ type: "rich-text-url-policy", allowed: true });
    expect(
      h.renderer.emit({
        type: "rich-text-url-policy",
        id: shadowEditor.id,
        href: "javascript:alert(1)",
      }),
    ).toEqual({ type: "rich-text-url-policy", allowed: false });

    // 2. Paste policy answered synchronously on main (HTML, Shift plain, portable #link= unwrap, read-only) AND relayed.
    expect(
      h.renderer.emit({
        type: "rich-text-paste",
        id: shadowEditor.id,
        sample: { text: "hi", html: "<b>hi</b>", shift: false },
      }),
    ).toEqual({ type: "rich-text-paste", verdict: { insertHtml: "<b>hi</b>" } });
    expect(
      h.renderer.emit({
        type: "rich-text-paste",
        id: shadowEditor.id,
        sample: { text: "hi", html: "<b>hi</b>", shift: true },
      }),
    ).toEqual({ type: "rich-text-paste", verdict: { insertText: "hi" } });
    expect(
      h.renderer.emit({
        type: "rich-text-paste",
        id: shadowEditor.id,
        sample: {
          text: "https://example.test/yore/#link=mail%3Aalice%40example",
          html: "",
          shift: false,
        },
      }),
    ).toEqual({ type: "rich-text-paste", verdict: { insertText: "mail:alice@example" } });
    await h.settle();
    expect(pastedInWorker).toEqual([
      "<b>hi</b>",
      "<b>hi</b>",
      "https://example.test/yore/#link=mail%3Aalice%40example",
    ]);

    // 3. Link click: internal scheme consumed synchronously & relayed; external scheme ignored.
    expect(
      h.renderer.emit({ type: "rich-text-link", id: shadowEditor.id, href: "page:123" }),
    ).toEqual({
      type: "consume",
    });
    expect(
      h.renderer.emit({ type: "rich-text-link", id: shadowEditor.id, href: "https://example.com" }),
    ).toEqual({
      type: "ignored",
    });
    await h.settle();
    expect(clickedLinks).toEqual(["page:123"]);

    // 4. Context menu: consumed synchronously on main & relayed to worker.
    h.renderer.commandResults.push({
      type: "rect",
      rect: { left: 0, top: 0, right: 500, bottom: 400, width: 500, height: 400 },
    });
    expect(
      h.renderer.emit({
        type: "rich-text-context-menu",
        id: shadowEditor.id,
        sample: {
          clientX: 120,
          clientY: 80,
          modifiers: { shift: false, alt: false, ctrl: false, meta: false },
          selection: { from: 0, to: 5, direction: "forward" },
          selectedText: "Hello",
          link: null,
          embed: null,
          editable: true,
        },
      }),
    ).toEqual({ type: "consume" });
    await h.settle();
    expect(contextMenus).toEqual([{ x: 120, y: 80, selectedText: "Hello" }]);

    // 5. Key policy: Backspace with selected embed returns prevent-default synchronously; without embed returns ignored.
    h.renderer.commandResults.push({
      type: "rich-text",
      result: {
        type: "embed",
        value: {
          id: "emb-1",
          kind: "clipart",
          from: 0,
          rect: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
        },
      },
    });
    expect(
      h.renderer.emit({
        type: "key",
        id: shadowEditor.id,
        kind: "down",
        key: "Backspace",
        code: "Backspace",
        repeat: false,
        composing: false,
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      }),
    ).toEqual({ type: "prevent-default" });

    h.renderer.commandResults.push({
      type: "rich-text",
      result: { type: "embed", value: null },
    });
    expect(
      h.renderer.emit({
        type: "key",
        id: shadowEditor.id,
        kind: "down",
        key: "Backspace",
        code: "Backspace",
        repeat: false,
        composing: false,
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      }),
    ).toEqual({ type: "ignored" });

    // 6. Built-in Tab runs synchronously once on main (not duplicated in worker).
    const tabCommandsBefore = h.renderer.commands.filter(
      (c) => c.type === "rich-text" && c.action.type === "tab",
    ).length;
    h.renderer.commandResults.push({
      type: "rich-text",
      result: { type: "boolean", value: true },
    });
    expect(
      h.renderer.emit({
        type: "key",
        id: shadowEditor.id,
        kind: "down",
        key: "Tab",
        code: "Tab",
        repeat: false,
        composing: false,
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      }),
    ).toEqual({ type: "consume" });
    await h.settle();
    const tabCommandsAfter = h.renderer.commands.filter(
      (c) => c.type === "rich-text" && c.action.type === "tab",
    ).length;
    expect(tabCommandsAfter - tabCommandsBefore).toBe(1);
    expect(workerKeys).toEqual(["Backspace", "Backspace", "Tab"]);
  } finally {
    h.dispose();
  }
});

test("Stage 6b-2: worker edit.* commands track focused RichTextEditor and mirror onto main ShadowNode", async () => {
  const unbindClip = bindClipboardHost({
    readText: () => Promise.resolve(null),
    readRich: () => Promise.resolve(null),
    writeText: () => Promise.resolve(true),
    writeImage: () => Promise.resolve(true),
    readImage: () => Promise.resolve(null),
  });
  const h = harness({ name: "rich-text-edit-cmds" });
  try {
    const editor = new RichTextEditor("word-processor");
    h.remote.child(editor);
    await h.settle();
    const shadowEditor = h.shadowOf(editor.id);

    // ShadowNode for RichTextEditor claims editing keys on main.
    expect(claimsEditingKeys(shadowEditor)).toBe(true);

    // Worker window exposes edit.* commands without colliding on window-chrome.
    expect(h.remote.command("edit.copy")).not.toBeNull();
    expect(h.remote.command("edit.select-all")).not.toBeNull();
    expect(h.chrome.every((m) => m.commands.every((c) => !c.id.startsWith("edit.")))).toBe(true);

    // Focus editor + report non-empty selection -> edit.copy becomes enabled in worker and mirrored to main shadow node.
    h.renderer.commandResults.push({
      type: "rich-text",
      result: { type: "history", value: { undo: [{ id: 1, label: "Typing" }], redo: [] } },
    });
    editor.focus();
    h.emit({
      type: "rich-text-selection",
      id: shadowEditor.id,
      selection: { from: 0, to: 4, direction: "forward" },
    });
    await h.settle();

    expect(h.remote.command("edit.copy")?.isEnabled()).toBe(true);
    expect(h.remote.command("edit.select-all")?.isEnabled()).toBe(true);
    expect(
      (shadowEditor as unknown as { getEditOperations(): readonly string[] }).getEditOperations(),
    ).toContain("copy");
  } finally {
    h.dispose();
    unbindClip();
  }
});
test("ShadowTree drops stale capture-pointer after pointer end and absorbs inactive-pointer errors", async () => {
  const h = harness({ name: "stale-pointer-capture" });
  try {
    const first = new Box();
    const second = new Box();
    first.onPointer((sample) => {
      if (sample.phase === "down") first.capturePointer(sample.pointerId);
    });
    second.onPointer((sample) => {
      if (sample.phase === "down") second.capturePointer(sample.pointerId);
    });
    h.remote.replaceChildren([first, second]);
    await h.settle();

    const shadowFirst = h.shadowOf(first.id);
    const shadowSecond = h.shadowOf(second.id);
    const basePointer = {
      type: "pointer" as const,
      pointerId: 1,
      pointerType: "mouse" as const,
      primary: true,
      button: 0,
      detail: 1,
      clientX: 10,
      clientY: 10,
      movementX: 0,
      movementY: 0,
      pressure: 0.5,
      bounds: { left: 0, top: 0, right: 50, bottom: 50, width: 50, height: 50 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    };

    // Quick click on `first` (down + up) followed immediately by a new press on
    // `second` reusing pointerId 1: `first`'s stale capture-pointer must be
    // dropped before it can fail or steal capture from `second`, while
    // `second`'s own capture-pointer succeeds once the ended gesture is acked.
    h.emit({ ...basePointer, id: shadowFirst.id, phase: "down", buttons: 1 });
    h.emit({ ...basePointer, id: shadowFirst.id, phase: "up", buttons: 0, pressure: 0 });
    h.emit({ ...basePointer, id: shadowSecond.id, phase: "down", buttons: 1 });
    await h.settle();

    const captures = h.renderer.commands.filter((cmd) => cmd.type === "capture-pointer");
    expect(captures).toEqual([{ type: "capture-pointer", id: shadowSecond.id, pointerId: 1 }]);

    // Even when main did not see a relayed `up` (e.g. pointer ended externally
    // or retired on the renderer), an inactive-pointer throw from the renderer
    // must not escape ShadowTree.applyCommand.
    const originalCommand = h.renderer.command.bind(h.renderer);
    h.renderer.command = (tree, command) => {
      if (command.type === "capture-pointer") {
        throw new Error(`Pointer ${String(command.pointerId)} is not active`);
      }
      if (command.type === "release-pointer") {
        throw new Error(`Pointer ${String(command.pointerId)} is not captured`);
      }
      return originalCommand(tree, command);
    };
    expect(() => {
      h.shadow.applyCommand({ type: "capture-pointer", id: first.id, pointerId: 1 }, 9001);
      h.shadow.applyCommand({ type: "release-pointer", id: first.id, pointerId: 1 }, 9002);
    }).not.toThrow();

    // Commands addressing a retained-but-detached shadow node degrade cleanly.
    h.remote.replaceChildren([second]);
    await h.settle();
    expect(() => {
      h.shadow.applyCommand({ type: "capture-pointer", id: first.id, pointerId: 1 }, 9003);
      h.shadow.applyCommand({ type: "focus", id: first.id }, 9004);
    }).not.toThrow();
  } finally {
    h.dispose();
  }
});

test("KeyHold bridges deferKeyDefault across ShadowTree and RemoteRoot (prevent and replay)", async () => {
  const h = harness({ name: "key-hold-bridge" });
  try {
    const field = new Input().value("ab");
    let verdict: "prevent" | "default" = "prevent";
    const changes: string[] = [];
    field.onInput((next) => changes.push(next));
    field.onKeyDown(() => {
      const deferral = deferKeyDefault();
      queueMicrotask(() => deferral?.answer(verdict));
    });
    h.remote.child(field);
    await h.settle();

    const shadowField = h.shadowOf(field.id) as WidgetNode & {
      _keyDefault(sample: KeyInput): "none" | "replay" | "native";
      _replayKey(sample: KeyInput): void;
    };

    // RecordingRenderer answers get-text-selection when _replayKey reads caret position.
    const dispatchKey = (key: string) => {
      const sample: KeyInput = {
        kind: "down",
        key,
        code: `Key${key.toUpperCase()}`,
        keyCode: key.charCodeAt(0),
        location: 0,
        repeat: false,
        shift: false,
        ctrl: false,
        alt: false,
        meta: false,
        inText: true,
        composing: false,
        preventDefault() {},
        consume() {},
      };
      expect(shadowField._keyDefault(sample)).toBe("replay");
      const hold = beginKeyHold({
        scope: h.real,
        sample,
        control: () => shadowField._keyDefault(sample),
        replay: () => {
          shadowField._replayKey(sample);
        },
      });
      withKeyHold(hold, () => {
        h.renderer.emit({
          type: "key",
          id: shadowField.id,
          kind: "down",
          key,
          code: sample.code,
          repeat: false,
          composing: false,
          modifiers: { shift: false, alt: false, ctrl: false, meta: false },
        });
      });
      return hold.commit();
    };

    // When the worker listener prevents default, ShadowNode holds then drops the key.
    verdict = "prevent";
    expect(dispatchKey("x")).toEqual({ held: true, prevented: false });
    await h.settle();
    await new Promise((r) => setTimeout(r, 10));
    await h.settle();
    expect(field.getValue()).toBe("ab");
    expect(changes).toEqual([]);

    // When the worker listener allows default, ShadowNode replays the key into the field.
    h.renderer.commandResults.push({
      type: "text-selection",
      selection: { start: 2, end: 2 },
    });
    verdict = "default";
    expect(dispatchKey("c")).toEqual({ held: true, prevented: false });
    await h.settle();
    await new Promise((r) => setTimeout(r, 10));
    await h.settle();
    expect(field.getValue()).toBe("abc");
    expect(changes).toEqual(["abc"]);
  } finally {
    h.dispose();
  }
});

/** An editor of a worker program, and typing into it on main. */
async function typedEditor(name: string) {
  const h = harness({ name });
  const editor = new CodeEditor();
  h.remote.child(editor);
  await h.settle();
  const shadow = h.shadowOf(editor.id);
  const type = (text: string): void => {
    shadow._root?.editing(shadow.id, { input: { type: "text", text } });
  };
  const live = () => widgetKernel(shadow).state.content.codeEditor;
  return { h, editor, type, live };
}

test("editor state a worker sends with older text keeps what the user typed since", async () => {
  const { h, editor, type, live } = await typedEditor("editor-older-text");
  type("c");
  await h.settle();
  // The program answers "c" while "o" is on its way to it.
  type("o");
  editor.separators([1]);
  await h.settle();
  type("u");
  await h.settle();
  expect(live()?.document).toBe("cou");
  expect(live()?.separators).toEqual([1]);
  expect(editor.getValue()).toBe("cou");
  h.dispose();
});

test("an editor moved in a worker's tree keeps what the user typed since", async () => {
  const { h, editor, type, live } = await typedEditor("editor-older-snapshot");
  const pane = new Box();
  h.remote.child(pane);
  type("c");
  await h.settle();
  const heard: string[] = [];
  editor.onChange((document) => void heard.push(document));
  type("o");
  pane.child(editor.separators([1]));
  await h.settle();
  expect(live()?.document).toBe("co");
  expect(live()?.separators).toEqual([1]);
  // The program has what the user sees, and was told, so that it saves it.
  expect(editor.getValue()).toBe("co");
  expect(heard).toEqual(["co"]);
  h.dispose();
});

test("editor state a worker sends with older breakpoints keeps the lines an edit moved", async () => {
  const { h, editor, type, live } = await typedEditor("editor-older-breakpoints");
  const shadow = h.shadowOf(editor.id);
  const marked = (): number[] => {
    const now = shadow._root?.editing(shadow.id, { input: { type: "read" } });
    return (now?.lineMarkers ?? [])
      .filter((mark) => mark.kind === "breakpoint")
      .map((mark) => now?.document.slice(0, mark.from).split("\n").length ?? 0);
  };
  editor.setValue("one\ntwo\nthree").breakpoints([2]);
  // A program stores the list and sets it, as Scribe does.
  editor.onBreakpointsMoved((lines) => void editor.breakpoints([...lines]));
  await h.settle();
  shadow._root?.editing(shadow.id, { input: { type: "select", anchor: 0, focus: 0 } });
  type("x\n");
  editor.separators([1]);
  await h.settle();
  expect(live()?.breakpoints).toEqual([3]);
  expect(marked()).toEqual([3]);
  expect(editor.getBreakpoints()).toEqual([3]);
  // Lines the program sets while an edit moves the old ones are its own.
  type("y\n");
  editor.breakpoints([1, 3]);
  await h.settle();
  expect(live()?.breakpoints).toEqual([1, 3]);
  expect(marked()).toEqual([1, 3]);
  expect(editor.getBreakpoints()).toEqual([1, 3]);
  h.dispose();
});

test("a document the program writes replaces text typed before main heard of it", async () => {
  const { h, editor, type, live } = await typedEditor("editor-program-write");
  const heard: string[] = [];
  type("old");
  await h.settle();
  editor.onChange((document) => {
    heard.push(document);
  });
  type("er");
  editor.setValue("new");
  await h.settle();
  expect(live()?.document).toBe("new");
  expect(editor.getValue()).toBe("new");
  expect(heard).toEqual([]);
  type("er");
  await h.settle();
  expect(live()?.document).toBe("newer");
  expect(heard).toEqual(["newer"]);
  h.dispose();
});

/** A key pressed in main's text. */
function pressedKey(key: string, over: Partial<KeyInput> = {}): KeyInput {
  return {
    kind: "down",
    key,
    code: `Key${key.toUpperCase()}`,
    keyCode: 0,
    location: 0,
    repeat: false,
    shift: false,
    ctrl: false,
    alt: false,
    meta: false,
    inText: true,
    composing: false,
    preventDefault() {},
    consume() {},
    ...over,
  };
}

test("an Edit chord in a worker's page acts once: by its command, not the page as well", async () => {
  const unbindClip = bindClipboardHost({
    readText: () => Promise.resolve("text"),
    readRich: () => Promise.resolve(null),
    writeText: () => Promise.resolve(true),
    writeImage: () => Promise.resolve(true),
    readImage: () => Promise.resolve(null),
  });
  const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    // A real page has the focus with no widget owning it on main; either way.
    for (const owned of [false, true])
      for (const [key, operation] of [
        ["a", "select-all"],
        ["c", "copy"],
        ["x", "cut"],
        ["v", "paste"],
      ] as const) {
        const h = harness({ name: "page-chords" }, true, undefined, undefined, true);
        h.renderer.focusOutcome = "confirmed";
        h.remote.addCommand(new Command("app.find", "Find").shortcut("mod+f").onRun(() => {}));
        const editor = new RichTextEditor("word-processor");
        // The recording renderer has no page to read.
        const selection = { from: 0, to: 4, direction: "forward" } as const;
        jest.spyOn(editor, "selection").mockReturnValue(selection);
        jest.spyOn(editor, "plainText").mockReturnValue("text");
        jest.spyOn(editor, "length").mockReturnValue(4);
        h.remote.child(editor);
        await h.settle();
        const shadow = h.shadowOf(editor.id);
        if (owned) {
          shadow.focus();
          requiredFixtureValue(h.renderer.mounts[0], "main mount").inputs.observeFocus({
            id: shadow.id,
            focused: true,
          });
          await h.settle();
        }
        editor.focus();
        h.emit({
          type: "rich-text-selection",
          id: shadow.id,
          selection,
        });
        await h.settle();
        const ran: string[] = [];
        const command = requiredFixtureValue(h.remote.command(`edit.${operation}`), operation);
        expect(command.isEnabled()).toBe(true);
        command.onRun(() => void ran.push(operation));
        const pressed = requiredFixtureValue(h.renderer.mounts[0], "main mount").inputs.key(
          pressedKey(key, { ctrl: true, inMultilineText: true }),
        );
        await h.settle();
        expect({ owned, key, ran, native: pressed.nativeDefault }).toEqual({
          owned,
          key,
          ran: [operation],
          native: "suppress",
        });
        h.dispose();
      }
  } finally {
    warn.mockRestore();
    unbindClip();
  }
});

test("a character a code editor's key handler let through is typed on main", async () => {
  const { h, editor, live } = await typedEditor("editor-replayed-key");
  const shadow = h.shadowOf(editor.id);
  // AltGr's "{" waits for the program's handlers, then is typed as text.
  const sample = pressedKey("{", { code: "KeyB", ctrl: true, alt: true });
  expect(shadow._keyDefault(sample)).toBe("replay");
  shadow._replayKey(sample);
  await h.settle();
  expect(h.renderer.commands.at(-1)).toEqual({
    type: "code-editor",
    id: shadow.id,
    action: { type: "type-text", text: "{" },
  });
  expect(live()).toBeDefined();
  h.dispose();
});

test("an editor's own keys are not held for the worker: nothing can apply them later", async () => {
  const h = harness({ name: "editor-native-keys" });
  const code = new CodeEditor().onKeyStroke(() => undefined);
  const page = new RichTextEditor("word-processor").onKeyStroke(() => undefined);
  h.remote.children([code, page]);
  await h.settle();
  const held = (editor: Widget, key: string, ctrl = false): boolean => {
    const shadow = h.shadowOf(editor.id);
    const sample: KeyInput = {
      kind: "down",
      key,
      code: key,
      keyCode: 0,
      location: 0,
      repeat: false,
      shift: false,
      ctrl,
      alt: false,
      meta: false,
      inText: true,
      composing: false,
      preventDefault() {},
      consume() {},
    };
    const hold = beginKeyHold({
      scope: {},
      sample,
      control: () => shadow._keyDefault(sample),
      replay: () => undefined,
    });
    withKeyHold(hold, () => {
      h.renderer.emit({
        type: "key",
        id: shadow.id,
        kind: "down",
        key,
        code: key,
        repeat: false,
        composing: false,
        modifiers: { shift: false, alt: false, ctrl, meta: false },
      });
    });
    return hold.commit().held;
  };
  for (const editor of [code, page]) {
    expect(held(editor, "Enter")).toBe(false);
    // A page's Edit commands answer its editing chords in the worker: left to
    // the page as well, one Undo would take back two steps.
    for (const key of ["a", "c", "x", "v", "z"])
      expect(held(editor, key, true)).toBe(editor === page);
    // A chord the editor has no use for still waits for the program's answer.
    expect(held(editor, "s", true)).toBe(true);
  }
  await h.settle();
  h.dispose();
});
