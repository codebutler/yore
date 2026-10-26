// ShadowTree — main's copy of a worker program's widget tree (#1973 § 2.2).
//
// One shadow node per worker widget, of the same kind with the same six
// state areas, built from the snapshots in `children` patches and updated by
// the state patches, under the REAL window the window system mounted. It is
// an ordinary subtree of a `MountedRoot` under the real renderer, so focus,
// tab traversal, button / check / slider behaviour, scroll policy, tooltips
// and drags run on main exactly as for a main-thread app. The shadow nodes
// hold no app handlers: one capture-phase relay per event type on the window
// posts each kernel dispatch ONCE, with the route main captured, and the
// worker propagates it along its own tree.
//
// Accepted control state (a checkbox the user ticked, a field's text) flows
// back unconditionally (§ 4.5): main observes every control after each
// `change` / `input` it relays and posts the values before the event, and a
// worker-sent control area older than what main accepted is refused.

import { effect, type Dispose as SignalDispose } from "../../std/signal.ts";
import type {
  ControlState,
  RenderCommand,
  RenderSnapshot,
  WidgetEvent,
  WidgetEventResponse,
  WidgetId,
  WidgetKind,
} from "../../platform/renderer/types.ts";
import type { WindowFrameRect } from "../../platform/renderer/window-frame-contract.ts";
import { flagLog } from "../../platform/perf-debug.ts";
import { WidgetNode, type Dispose, type WindowKeyInfo } from "../widget-kernel.ts";
import { chordMatches } from "../view.ts";
import { parseChord, type Chord } from "../shortcuts.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { windowSystem, type Window } from "./widgets/window.ts";
import {
  APP_WORKER_DEBUG,
  wallMs,
  type FrameMirror,
  type MainMessage,
  type RemoteFrameCommand,
  type RouteEntry,
  type Unsequenced,
  type WindowRef,
  type WorkerPatch,
} from "./app-worker-protocol.ts";

/** What the tree posts with; the runtime stamps `seq` and sends. */
export type ShadowPost = (message: Unsequenced<MainMessage>) => number;

export interface ShadowTreeOptions {
  readonly window: Window;
  readonly ref: WindowRef;
  readonly post: ShadowPost;
}

/** The kinds whose accepted state main's controllers own (§ 4.5). */
const CONTROL_KINDS: ReadonlySet<WidgetKind> = new Set<WidgetKind>([
  "checkbox",
  "radio",
  "slider",
  "text-field",
  "text-area",
]);

/** The event types an interaction flag declares, for the relays. */
const EVENTS_BY_INTERACTION: Readonly<Record<string, readonly WidgetEvent["type"][]>> = {
  press: ["press"],
  outsidePress: ["outside-press"],
  contextPress: ["context-press"],
  input: ["input"],
  change: ["change"],
  pointer: ["pointer"],
  wheel: ["wheel"],
  keyboard: ["key"],
  textInput: ["text-input"],
  focus: ["focus"],
  scroll: ["scroll"],
  resize: ["resize"],
  visibility: ["visibility"],
  drag: ["drag"],
  link: ["link"],
  imageLoad: ["image-load"],
  imageError: ["image-error"],
  word: ["word"],
  fileDropTarget: ["file-drop", "file-drop-over", "file-drop-leave", "file-drop-error"],
  fileDragSource: ["file-drag-prepare", "file-drag-start", "file-drag-end", "file-drag-refused"],
};

function eventTypesFor(interaction: string): readonly WidgetEvent["type"][] {
  const known = EVENTS_BY_INTERACTION[interaction];
  if (known) return known;
  if (interaction === "window-frame" || interaction === "dragBlock" || interaction === "drop")
    return [];
  return [interaction.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`) as WidgetEvent["type"]];
}

/** A main-side stand-in for one worker widget: kind and state, no handlers. */
class ShadowNode extends WidgetNode {
  constructor(kind: WidgetKind) {
    super(kind);
  }

  /** A check control keeps its accessible `checked` with its value, as
   *  `CheckControl` does; the worker's class does the same on its side. */
  protected override updateControlFromRenderer(changes: Partial<ControlState>): void {
    super.updateControlFromRenderer(changes);
    if ((this.kind === "checkbox" || this.kind === "radio") && changes.checked !== undefined)
      widgetKernel(this).semantics({ checked: changes.checked });
  }
}

interface SentControl {
  checked?: boolean;
  value?: string;
}

export class ShadowTree {
  readonly window: Window;
  readonly ref: WindowRef;
  readonly #post: ShadowPost;
  /** The worker's id → main's node (the content root maps to the real Window). */
  readonly #byWorker = new Map<WidgetId, WidgetNode>();
  /** Main's id → the worker's. */
  readonly #byMain = new Map<WidgetId, WidgetId>();
  /** The worker's attachment generation per node, mirrored (§ 3). */
  readonly #generations = new Map<WidgetId, number>();
  readonly #relayed = new Set<WidgetEvent["type"]>();
  readonly #controls = new Set<WidgetNode>();
  readonly #sentControl = new Map<WidgetId, SentControl>();
  readonly #accepted = new Map<WidgetId, number>();
  #controlRevision = 0;
  #chords: Chord[] = [];
  #contentId: WidgetId | null = null;
  #disposed = false;
  readonly #cleanups: Dispose[] = [];
  /** Statistics for the instrument (§ 8.4). */
  readonly stats = { batches: 0, patches: 0, applyMs: 0, worstApplyMs: 0, events: 0 };

  constructor(options: ShadowTreeOptions) {
    this.window = options.window;
    this.ref = options.ref;
    this.#post = options.post;
    this.#relay("change");
    this.#relay("input");
    this.#installWindowKey();
    this.#mirrorFrame();
    this.window.own(() => this.dispose());
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const cleanup of this.#cleanups.splice(0).reverse()) cleanup();
    this.#byWorker.clear();
    this.#byMain.clear();
    this.#generations.clear();
    this.#controls.clear();
  }

  /** The current frame mirror, for the mount reply. */
  frameMirror(): FrameMirror {
    const system = windowSystem(this.window);
    let frame: WindowFrameRect | null = null;
    try {
      frame = this.window.frame();
    } catch {
      frame = null;
    }
    return { state: system.frameState(), revision: system.frameStateRevision(), frame };
  }

  // ── Patches from the worker ─────────────────────────────────────────

  apply(batch: readonly WorkerPatch[], controlRevision: number, seq: number): void {
    if (this.#disposed) return;
    const started = performance.now();
    for (const patch of batch) this.#applyPatch(patch, controlRevision);
    this.window.flush();
    const ms = performance.now() - started;
    this.stats.batches++;
    this.stats.patches += batch.length;
    this.stats.applyMs += ms;
    if (ms > this.stats.worstApplyMs) this.stats.worstApplyMs = ms;
    flagLog(APP_WORKER_DEBUG, "apps-worker", "main apply", seq, batch.length, `${ms.toFixed(2)}ms`);
    this.#post({ kind: "ack", handled: seq, applied: wallMs() });
  }

  #applyPatch(patch: WorkerPatch, controlRevision: number): void {
    if (patch.type === "children") {
      // The first children patch names the content root.
      if (this.#contentId === null) {
        this.#contentId = patch.id;
        this.#byWorker.set(patch.id, this.window);
        this.#byMain.set(this.window.id, patch.id);
      }
      const parent = this.#byWorker.get(patch.id);
      if (!parent) return;
      for (const [id, generation] of patch.generations) this.#generations.set(id, generation);
      const children = patch.children.map((snapshot) => this.#nodeFor(snapshot));
      parent.replaceChildren(children);
      return;
    }
    if (patch.type === "dispose") {
      const node = this.#byWorker.get(patch.id);
      if (!node || node === this.window) return;
      this.#forget(node);
      node.dispose();
      return;
    }
    if (patch.type === "release") return;
    const node = this.#byWorker.get(patch.id);
    if (!node) return;
    const kernel = widgetKernel(node);
    switch (patch.type) {
      case "layout":
        kernel.layout(patch.changes);
        break;
      case "paint":
        kernel.paint(patch.changes);
        break;
      case "content":
        kernel.content(patch.changes);
        break;
      case "semantics":
        kernel.semantics(patch.changes);
        break;
      case "interactions":
        kernel.interactions(patch.changes);
        this.#relayFor(patch.changes as Record<string, unknown>);
        break;
      case "control": {
        const accepted = this.#accepted.get(patch.id) ?? 0;
        if (accepted > controlRevision) {
          // Older than what main accepted for this node: refused, and the
          // accepted state is sent again.
          flagLog(APP_WORKER_DEBUG, "apps-worker", "stale control refused", patch.id);
          this.#observeControls(true);
          break;
        }
        kernel.control(patch.changes);
        const sent = this.#sentControl.get(patch.id) ?? {};
        if ("checked" in patch.changes) sent.checked = kernel.state.control.checked;
        if ("value" in patch.changes) sent.value = kernel.state.control.value;
        this.#sentControl.set(patch.id, sent);
        break;
      }
    }
  }

  #nodeFor(snapshot: RenderSnapshot): WidgetNode {
    const existing = this.#byWorker.get(snapshot.id);
    if (existing) {
      // A kept node moves; its state came by its own patches (§ 4.1).
      const kept = snapshot.children.map((child) => this.#nodeFor(child));
      if (
        kept.length !== existing.childNodes.length ||
        kept.some((child, index) => child !== existing.childNodes[index])
      )
        existing.replaceChildren(kept);
      return existing;
    }
    const node = new ShadowNode(snapshot.kind);
    const kernel = widgetKernel(node);
    const { layout, paint, content, control, semantics, interactions } = snapshot.state;
    if (Object.keys(layout).length) kernel.layout(layout);
    if (Object.keys(paint).length) kernel.paint(paint);
    if (Object.keys(content).length) kernel.content(content);
    if (Object.keys(control).length) kernel.control(control);
    if (Object.keys(semantics).length) kernel.semantics(semantics);
    if (Object.keys(interactions).length) {
      kernel.interactions(interactions);
      this.#relayFor(interactions as Record<string, unknown>);
    }
    this.#byWorker.set(snapshot.id, node);
    this.#byMain.set(node.id, snapshot.id);
    if (CONTROL_KINDS.has(node.kind)) {
      this.#controls.add(node);
      this.#sentControl.set(snapshot.id, {
        checked: control.checked,
        value: control.value,
      });
    }
    for (const child of snapshot.children) node.append(this.#nodeFor(child));
    return node;
  }

  #forget(node: WidgetNode): void {
    const workerId = this.#byMain.get(node.id);
    if (workerId !== undefined) {
      this.#byWorker.delete(workerId);
      this.#generations.delete(workerId);
      this.#sentControl.delete(workerId);
      this.#accepted.delete(workerId);
    }
    this.#byMain.delete(node.id);
    this.#controls.delete(node);
    for (const child of node.childNodes) this.#forget(child);
  }

  // ── Events to the worker ────────────────────────────────────────────

  #relayFor(interactions: Record<string, unknown>): void {
    for (const [interaction, on] of Object.entries(interactions))
      if (on) for (const type of eventTypesFor(interaction)) this.#relay(type);
  }

  #relay(type: WidgetEvent["type"]): void {
    if (this.#relayed.has(type)) return;
    this.#relayed.add(type);
    widgetKernel(this.window).onEvent(type, (event) => this.#relayEvent(event), "capture", {
      declare: false,
    });
  }

  #routeFor(mainId: WidgetId): RouteEntry[] | null {
    const target = this.#findMain(mainId);
    if (!target) return null;
    const route: RouteEntry[] = [];
    for (let current: WidgetNode | null = target; current; current = current.parent) {
      const workerId = this.#byMain.get(current.id);
      if (workerId === undefined) return null;
      route.push({ id: workerId, generation: this.#generations.get(workerId) ?? 0 });
      if (current === (this.window as unknown as WidgetNode)) break;
    }
    return route.reverse();
  }

  #findMain(id: WidgetId): WidgetNode | null {
    const visit = (node: WidgetNode): WidgetNode | null => {
      if (node.id === id) return node;
      for (const child of node.childNodes) {
        const found = visit(child);
        if (found) return found;
      }
      return null;
    };
    return visit(this.window as unknown as WidgetNode);
  }

  #relayEvent(event: WidgetEvent): WidgetEventResponse | void {
    if (this.#disposed) return;
    const workerId = this.#byMain.get(event.id);
    if (workerId === undefined) return;
    const route = this.#routeFor(event.id);
    if (!route) return;
    if (event.type === "change" || event.type === "input") this.#observeControls(false);
    this.stats.events++;
    this.#post({
      kind: "event",
      window: this.ref,
      event: { ...event, id: workerId } as WidgetEvent,
      route,
    });
    flagLog(APP_WORKER_DEBUG, "apps-worker", "main relay", event.type, workerId);
    // Async with default (§ 5.1): main's own policy decides the default.
    return undefined;
  }

  /** Post every control whose accepted state differs from what the worker
   *  last heard (all of them when `all`), before the event that follows. */
  #observeControls(all: boolean): void {
    const changes: Array<{ id: WidgetId; control: Partial<ControlState> }> = [];
    for (const node of this.#controls) {
      const workerId = this.#byMain.get(node.id);
      if (workerId === undefined) continue;
      const state = widgetKernel(node).state.control;
      const sent = this.#sentControl.get(workerId) ?? {};
      const control: { checked?: boolean; value?: string } = {};
      if (all || state.checked !== sent.checked) control.checked = state.checked;
      if (all || state.value !== sent.value) control.value = state.value;
      if (!Object.keys(control).length) continue;
      changes.push({ id: workerId, control });
      this.#sentControl.set(workerId, { checked: state.checked, value: state.value });
    }
    if (!changes.length) return;
    const revision = ++this.#controlRevision;
    for (const change of changes) this.#accepted.set(change.id, revision);
    this.#post({ kind: "control", window: this.ref, revision, changes });
  }

  // ── The window itself ───────────────────────────────────────────────

  /** The chords `cx.bindKeys` declared in the worker (§ 5.3). */
  declareKeymap(chords: readonly string[]): void {
    this.#chords = chords.map((chord) => parseChord(chord));
  }

  #installWindowKey(): void {
    this.window.onKey((key) => {
      const sample: WindowKeyInfo & { inLocalControl: boolean } = {
        key: key.key,
        code: key.code,
        ctrl: key.ctrl,
        meta: key.meta,
        alt: key.alt,
        shift: key.shift,
        inText: key.inText,
        inLocalControl: key.inLocalControl ?? false,
      };
      if (this.#chords.some((chord) => chordMatches(chord, sample))) key.consume();
      this.#post({ kind: "window-key", window: this.ref, sample });
    });
    this.#cleanups.push(() => this.window.onKey(null));
  }

  #mirrorFrame(): void {
    let first = true;
    const stop: SignalDispose = effect(() => {
      // Each is reactive on the frame state tick; the mirror itself is the
      // window system's accepted state.
      this.window.isShowing();
      this.window.isSuspended();
      this.window.isActive();
      if (first) {
        first = false;
        return;
      }
      if (this.window.lifecycle !== "mounted") return;
      this.#post({ kind: "frame-state", window: this.ref, mirror: this.frameMirror() });
    });
    this.#cleanups.push(stop);
    this.window.onGeometryChange(() => {
      if (this.#disposed || this.window.lifecycle !== "mounted") return;
      this.#post({ kind: "frame-state", window: this.ref, mirror: this.frameMirror() });
    });
    this.#cleanups.push(
      windowSystem(this.window).onFrameEvent((event) => {
        if (this.#disposed) return;
        this.#post({ kind: "frame-event", window: this.ref, event });
      }),
    );
  }

  /** A frame command the worker's Window sent. */
  applyFrameCommand(command: RemoteFrameCommand): void {
    if (this.#disposed || this.window.lifecycle !== "mounted") return;
    const system = windowSystem(this.window);
    switch (command.type) {
      case "set-title":
        this.window.title(command.title);
        break;
      case "set-geometry":
        system.setFrameGeometry(command.geometry);
        break;
      case "set-body-size":
        this.window.setBodySize(command.width, command.height);
        break;
      case "activate":
        this.window.activate();
        break;
      case "move-to":
        void this.window.moveTo(command.left, command.top, command.durationMs);
        break;
      case "detach":
        this.window.detach();
        break;
      case "set-appearance":
        this.window.appearance(command.appearance);
        break;
      case "set-carried":
        system.setCarried(command.phase);
        break;
    }
  }

  /** A renderer command the worker's node sent. */
  applyCommand(command: RenderCommand): void {
    if (this.#disposed) return;
    const node = this.#byWorker.get(command.id);
    if (!node) return;
    switch (command.type) {
      case "focus":
        node.focus(command.preventScroll);
        break;
      case "blur":
        node.blur();
        break;
      case "activate":
        node.activate();
        break;
      case "scroll-into-view":
        node.scrollIntoView(command.block);
        break;
      case "scroll-to":
        if (command.smooth) node.scrollTo(command.left, command.top);
        else node.scrollTo(command.left, command.top);
        break;
      case "scroll-to-end":
        node.scrollToEnd();
        break;
      default:
        flagLog(APP_WORKER_DEBUG, "apps-worker", "dropped command", command.type);
    }
  }
}
