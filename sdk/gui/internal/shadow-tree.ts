// ShadowTree — main's copy of a worker program's widget tree (#1973 § 2.2).
//
// One shadow node per worker widget, of the same kind with the same six
// state areas, built from the snapshots in `children` patches (or a toolbar
// item's content snapshot) and updated by the state patches, under the REAL window the window system mounted. It is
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

import { afterTask } from "./after-task.ts";
import { requiredValue } from "./invariant.ts";
import { effect, untrack, type Dispose as SignalDispose } from "../../std/signal.ts";
import type {
  ControlState,
  InteractionState,
  PaintState,
  RenderResult,
  RenderSnapshot,
  RichTextAction,
  SemanticsState,
  WidgetEvent,
  WidgetEventResponse,
  WidgetId,
  WidgetKind,
} from "../../platform/renderer/types.ts";
import type { WindowFrameRect } from "../../platform/renderer/window-frame-contract.ts";
import { flagLog } from "../../platform/perf-debug.ts";
import {
  WidgetNode,
  detachForDisposal,
  type Dispose,
  type WindowKeyInfo,
} from "../widget-kernel.ts";
import { chordMatches, parseChord, type Chord } from "../shortcuts.ts";
import { claimEditingKeys, isEditingChord } from "./edit-operations.ts";
import { inputRoutingScopeFor } from "./input-routing-scope.ts";
import { deferKeyDefault, type KeyDeferral, type KeyVerdict } from "./key-hold.ts";
import { applyTextKey, editorKeyDefault, richTextKeyDefault, textKeyDefault } from "./text-keys.ts";
import type { KeyInput } from "../../platform/keyboard.ts";
import {
  evaluateRichTextPastePolicy,
  evaluateRichTextSchemes,
  type RichTextDeclaredPolicy,
} from "./rich-text-policy.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { holdWindowPresentation, windowPresentationHeld } from "../../platform/window-work.ts";
import { windowFrameNode } from "./window-frame/frame-node.ts";
import {
  answerSyncRectRead,
  answerSyncValueError,
  answerSyncValueNone,
  answerSyncValueRead,
  answerSyncValueRetry,
  encodeSyncRenderResult,
} from "./app-worker-sync-read.ts";
import type { EditingSessionId } from "./editing-session-contract.ts";
import { windowSystem, type Window, type WorkerChromeIntent } from "./widgets/window.ts";
import { Command } from "../commands.ts";
import { ToolbarItem } from "../toolbar-item.ts";
import { Menu } from "./menu-tree.ts";
import { PaletteSearch } from "./palette-search.ts";
import { Widget, type EditOperation } from "./widgets/widget.ts";
import { WebView } from "./widgets/web-view.ts";
import type { ContentState } from "../../platform/renderer/types.ts";
import {
  APP_WORKER_DEBUG,
  wallMs,
  type FrameMirror,
  type MainMessage,
  type RelayedEvent,
  type RemoteWidgetCommand,
  type RemoteFrameCommand,
  type RouteEntry,
  type Unsequenced,
  type WindowRef,
  type WorkerPatch,
  type MirroredCommand,
  type MirroredMenu,
  type WindowChromeMirror,
} from "./app-worker-protocol.ts";
import { propertyAt } from "../../std/record.ts";

/** What the tree posts with; the runtime stamps `seq` and sends. */
export type ShadowPost = (message: Unsequenced<MainMessage>) => number;

export interface ShadowTreeOptions {
  /** The real semantic Window for a window shadow; omitted for an overlay shadow. */
  readonly window?: Window;
  /** The real root WidgetNode for an overlay shadow (surface, menu, popover). */
  readonly root?: WidgetNode;
  readonly overlay?: boolean;
  /** Worker widget id of the overlay root so commands (e.g. `measure`) can address it immediately. */
  readonly contentId?: WidgetId;
  readonly ref: WindowRef;
  readonly post: ShadowPost;
  /** Preserve one input order across every window owned by a worker. */
  readonly beforeRelay?: (tree: ShadowTree) => void;
  /** Cross-tree lookup for `outside-press` target widget ids (e.g. a trigger
   *  button in a parent window when an overlay is open). */
  readonly resolveMainId?: (mainId: WidgetId) => WidgetId | undefined;
  /** Optional retry cache for variable-length synchronous binary/JSON reads. */
  readonly storeSyncRetry?: (payload: {
    readonly kind: number;
    readonly bytes: Uint8Array;
    readonly meta0: number;
    readonly meta1: number;
  }) => number;
  readonly trace?: boolean;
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
  textCommit: [],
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
  webViewNavigation: ["web-view-navigation"],
  webViewLoad: ["web-view-load"],
  webViewMessage: ["web-view-message"],
  fileDropTarget: ["file-drop", "file-drop-over", "file-drop-leave", "file-drop-error"],
  fileDragSource: ["file-drag-prepare", "file-drag-start", "file-drag-end", "file-drag-refused"],
  richTextInput: ["rich-text-input"],
  richTextError: ["rich-text-error"],
  richTextPaste: ["rich-text-paste"],
  richTextSelection: ["rich-text-selection"],
  richTextLink: ["rich-text-link"],
  richTextContextMenu: ["rich-text-context-menu"],
  richTextEmbed: ["rich-text-embed"],
  richTextEmbedGeometry: ["rich-text-embed-geometry"],
  richTextUrlPolicy: ["rich-text-url-policy"],
  richTextHistory: ["rich-text-history"],
  canvasWorkerFrame: ["canvas-worker-frame"],
};

const ASYNC_RICH_TEXT_ACTIONS: ReadonlySet<RichTextAction["type"]> = new Set([
  "checkpoint-document",
  "checkpoint-html",
  "checkpoint-tree",
  "load-html",
  "load-tree",
  "receive-html",
  "receive-over",
  "apply-change",
  "history-action",
  "insert-inline",
  "set-link",
  "replace-ranges",
  "paste-text",
  "replace-embed",
  "remove-embed",
  "set-embed-layout",
  "export-pdf",
]);

function cloneSafeError(error: unknown): unknown {
  if (
    error instanceof Error ||
    typeof error === "string" ||
    typeof error === "number" ||
    typeof error === "boolean" ||
    error === null ||
    error === undefined
  ) {
    return error;
  }
  if (typeof error === "object" && "message" in error && typeof error.message === "string") {
    return new Error(error.message);
  }
  try {
    return JSON.stringify(error);
  } catch {
    return new Error("RichTextEditor error");
  }
}

/** Equal as values: the state areas hold plain data (strings, numbers,
 *  small objects such as a length or a colour), compared structurally. */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function eventTypesFor(interaction: string): readonly WidgetEvent["type"][] {
  const known = propertyAt(EVENTS_BY_INTERACTION, interaction);
  if (known) return known;
  if (interaction === "window-frame" || interaction === "dragBlock" || interaction === "drop")
    return [];
  return [interaction.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`) as WidgetEvent["type"]];
}

/** A main-side stand-in for one worker widget: kind and state, no handlers. */
class ShadowNode extends Widget {
  #onReplayedInput?: (node: ShadowNode, value: string) => void;

  // Expose the protected base constructor only for this maintained renderer stand-in.
  constructor(kind: WidgetKind, onReplayedInput?: (node: ShadowNode, value: string) => void) {
    super(kind);
    this.#onReplayedInput = onReplayedInput;
  }

  override _keyDefault(sample: KeyInput): "replay" | "native" | "none" {
    if (this.kind === "text-field" || this.kind === "text-area")
      return textKeyDefault(sample, this.kind === "text-area");
    if (this.kind === "button") {
      return !sample.ctrl &&
        !sample.meta &&
        !sample.alt &&
        (sample.key === " " || sample.key === "Enter")
        ? "replay"
        : "none";
    }
    if (this.kind === "checkbox" || this.kind === "radio")
      return !sample.ctrl && !sample.meta && !sample.alt && sample.key === " " ? "replay" : "none";
    if (this.kind === "link")
      return !sample.ctrl && !sample.meta && !sample.alt && sample.key === "Enter"
        ? "replay"
        : "none";
    if (this.kind === "code-editor") return editorKeyDefault(sample);
    if (this.kind === "rich-text-editor") return richTextKeyDefault(sample);
    return super._keyDefault(sample);
  }

  override _replayKey(sample: KeyInput): void {
    if (this.kind === "code-editor") {
      const action = { type: "type-text", text: sample.key } as const;
      this._root?.command({ type: "code-editor", id: this.id, action });
      return;
    }
    if (this.kind === "text-field" || this.kind === "text-area") {
      if (this.state.control.readOnly === true) return;
      const was = this.state.control.value ?? "";
      const sel = this.textSelection();
      const edit = applyTextKey(sample.key, was, sel ? { from: sel.start, to: sel.end } : null);
      if (!edit) return;
      const max = this.state.control.maxLength ?? 0;
      if (max > 0 && edit.value.length > max && edit.value.length > was.length) return;
      this.control({ value: edit.value });
      this.setTextSelection({ start: edit.caret, end: edit.caret });
      this._root?.textUserEdit(this.id);
      this.#onReplayedInput?.(this, edit.value);
      return;
    }
    if (
      this.kind === "button" ||
      this.kind === "checkbox" ||
      this.kind === "radio" ||
      this.kind === "link"
    ) {
      this.activate();
    }
  }

  /** A check control keeps its accessible `checked` with its value, as
   *  `CheckControl` does; the worker's class does the same on its side. */
  protected override updateControlFromRenderer(changes: Partial<ControlState>): void {
    super.updateControlFromRenderer(changes);
    if ((this.kind === "checkbox" || this.kind === "radio") && changes.checked !== undefined)
      widgetKernel(this).semantics({ checked: changes.checked });
  }
}

/** Create a bare main-side shadow node (used by `app-worker-client` to mount
 *  a floating overlay root such as a `surface`). */
export function createShadowNode(kind: WidgetKind): WidgetNode {
  return new ShadowNode(kind);
}

interface SentControl {
  checked?: boolean;
  value?: string;
}

const PRESENTATION_INPUT_EVENTS = new Set<WidgetEvent["type"]>(["press", "key"]);
/** Longer than a normal worker round (~6 ms), shorter than one display frame. */
export const APP_WORKER_PRESENTATION_HOLD_MS = 12;

export class ShadowTree {
  readonly window: Window | null;
  readonly rootNode: WidgetNode;
  readonly overlay: boolean;
  readonly ref: WindowRef;
  readonly #post: ShadowPost;
  readonly #beforeRelay?: (tree: ShadowTree) => void;
  readonly #resolveMainId?: (mainId: WidgetId) => WidgetId | undefined;
  readonly #storeSyncRetry?: ShadowTreeOptions["storeSyncRetry"];
  readonly #trace: boolean;
  readonly #editingSessionTokens = new WeakMap<EditingSessionId, number>();
  readonly #editingSessionsByToken = new Map<number, EditingSessionId>();
  #nextEditingSessionToken = 0;
  readonly #richTextPolicies = new Map<WidgetId, RichTextDeclaredPolicy>();
  readonly #keyDeferrals = new Map<number, readonly KeyDeferral[]>();
  #nextKeyHoldId = 0;
  readonly #editCommandWired = new WeakSet<Widget>();
  #editTarget: Widget | null = null;
  #lastFocusedWorkerId: WidgetId | null = null;
  /** The worker's id → main's node (the content root maps to the real Window). */
  readonly #byWorker = new Map<WidgetId, WidgetNode>();
  /** Main's id → the worker's. */
  readonly #byMain = new Map<WidgetId, WidgetId>();
  readonly #mirroredCommands = new Map<string, Command>();
  readonly #mirroredItems = new Map<string, ToolbarItem>();
  readonly #mirroredPaletteSearches = new Map<number, PaletteSearch>();
  readonly #mirroredMenus = new Map<string, Menu>();
  readonly #menuTokens = new Map<string, number>();
  readonly #menuOpenWired = new Set<string>();
  readonly #toolbarRoots = new Set<WidgetId>();
  /** The worker's attachment generation per node, mirrored (§ 3). */
  readonly #generations = new Map<WidgetId, number>();
  readonly #relayed = new Set<WidgetEvent["type"]>();
  readonly #controls = new Set<WidgetNode>();
  readonly #sentControl = new Map<WidgetId, SentControl>();
  readonly #accepted = new Map<WidgetId, number>();
  #controlRevision = 0;
  #rawChords: Chord[] = [];
  #commandChords: Chord[] = [];
  /** Events relayed in the current task, posted together at its end. */
  #pendingEvents: RelayedEvent[] = [];
  /** Pointers whose stream-ending sample (`up` with buttons===0 or `cancel`)
   *  is sitting in `#pendingEvents` waiting to be posted. */
  readonly #pendingEndedPointers = new Set<number>();
  /** Pointers whose stream-ending sample was posted in batch `seq` and not yet
   *  acknowledged by the worker. A `capture-pointer` arriving before that ack
   *  belongs to the ended gesture and must not capture a subsequent press that
   *  reused the same pointerId (e.g. mouse pointerId 1). */
  readonly #endedPointerSeq = new Map<number, number>();
  #eventsScheduled = false;
  #inputFlushScheduled = false;
  #pendingRelayAt: number | null = null;
  /** Keep the last complete window picture until the worker's input round
   * finishes, but never longer than one short frame budget. */
  #presentationHold: Dispose | null = null;
  #presentationTimer: ReturnType<typeof setTimeout> | null = null;
  #presentationTimedOut = false;
  #unpostedInput = false;
  #latestInputRound = 0;
  #acknowledgedInputRound = 0;
  #contentId: WidgetId | null = null;
  #disposed = false;
  readonly #cleanups: Dispose[] = [];
  /** Statistics for the instrument (§ 8.4): `patchMs` is the kernel's
   *  state application, `flushMs` the renderer's `apply` behind it. */
  readonly stats = {
    batches: 0,
    patches: 0,
    applyMs: 0,
    patchMs: 0,
    flushMs: 0,
    worstApplyMs: 0,
    events: 0,
  };

  constructor(options: ShadowTreeOptions) {
    this.overlay = options.overlay === true;
    const rootNode = this.overlay ? options.root : (options.window as unknown as WidgetNode);
    if (!rootNode) throw new Error("ShadowTree requires a window or overlay root");
    this.window = this.overlay ? null : (options.window ?? null);
    this.rootNode = rootNode;
    this.ref = options.ref;
    if (options.contentId !== undefined) {
      this.#contentId = options.contentId;
      this.#byWorker.set(options.contentId, rootNode);
      this.#byMain.set(rootNode.id, options.contentId);
    }
    this.#post = options.post;
    this.#beforeRelay = options.beforeRelay;
    this.#resolveMainId = options.resolveMainId;
    this.#storeSyncRetry = options.storeSyncRetry;
    this.#trace = options.trace === true;
    this.#relay("change");
    this.#relay("input");
    if (this.window) {
      this.#installWindowKey();
      this.#mirrorFrame();
      this.#mirrorToolbarState();
      this.#mirrorFocus();
    }
    this.rootNode.own(() => {
      this.dispose();
    });
  }

  /** Map a main-side shadow widget id back to its worker widget id, if owned by this tree. */
  workerIdForMain(mainId: WidgetId): WidgetId | undefined {
    return this.#byMain.get(mainId);
  }

  /** Look up the main-side shadow node for a worker widget id, if owned by this tree. */
  nodeForWorker(workerId: WidgetId): WidgetNode | undefined {
    return this.#byWorker.get(workerId);
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#pendingEvents = [];
    this.#pendingEndedPointers.clear();
    this.#endedPointerSeq.clear();
    this.#releasePresentationHold();
    this.#latestInputRound = 0;
    this.#acknowledgedInputRound = 0;
    for (const cleanup of this.#cleanups.splice(0).reverse()) cleanup();
    if (this.window) {
      for (const id of this.#mirroredCommands.keys()) this.window.removeCommand(id);
      const system = windowSystem(this.window);
      for (const id of this.#mirroredItems.keys()) system.removeWorkerToolbarItem(id);
      system.applyWorkerToolbar(null, true);
      system.setPaletteSearches([]);
      this.window.titleCommands([]);
    }
    this.#byWorker.clear();
    this.#byMain.clear();
    this.#mirroredCommands.clear();
    this.#mirroredItems.clear();
    this.#mirroredPaletteSearches.clear();
    this.#mirroredMenus.clear();
    this.#menuTokens.clear();
    this.#menuOpenWired.clear();
    this.#toolbarRoots.clear();
    this.#generations.clear();
    this.#controls.clear();
    this.#editingSessionsByToken.clear();
    this.#richTextPolicies.clear();
    for (const list of this.#keyDeferrals.values()) {
      for (const deferral of list) deferral.answer("default");
    }
    this.#keyDeferrals.clear();
    this.#editTarget = null;
  }

  /** Settle a deferred key-down hold started when relaying a key to the worker. */
  answerKeyHold(holdId: number, verdict: KeyVerdict): void {
    const list = this.#keyDeferrals.get(holdId);
    if (!list) return;
    this.#keyDeferrals.delete(holdId);
    for (const deferral of list) deferral.answer(verdict);
  }

  /** The current frame mirror, for the mount reply. */
  frameMirror(): FrameMirror {
    if (!this.window)
      throw new Error("ShadowTree.frameMirror() is only available for window shadows");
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
    // Every node a children snapshot names exists before any state is
    // applied, so a reference to a sibling made later in the same batch
    // (a label's access target) translates to a main id that exists.
    for (const patch of batch) if (patch.type === "children") this.#allocate(patch);
    const allocated = performance.now();
    // Detach retired siblings once. WidgetNode.dispose otherwise repeatedly
    // splices the same long child list, turning a filter into quadratic work.
    const retired: WidgetNode[] = [];
    for (const patch of batch) {
      if (patch.type === "dispose-many") {
        for (const id of patch.ids) {
          const node = this.#byWorker.get(id as WidgetId);
          if (node && node !== this.rootNode) retired.push(node);
        }
      } else if (patch.type === "dispose") {
        const node = this.#byWorker.get(patch.id);
        if (node && node !== this.rootNode) retired.push(node);
      }
    }
    const outermost = (nodes: readonly WidgetNode[]): WidgetNode[] => {
      const set = new Set(nodes);
      return nodes.filter((node) => {
        for (let parent = node.parent; parent; parent = parent.parent)
          if (set.has(parent)) return false;
        return true;
      });
    };
    // Detach the old roots before a large sibling list is reconciled, but do
    // not dispose them yet — and skip any retired root that still holds a
    // surviving descendant moved by a children patch in this same batch.
    // Detaching such a root first would queue its parent's children patch ahead
    // of the destination's, causing a renderer (like DOM/Skia canvas hosts) to
    // tear down the moving subtree before the destination adopts it.
    const earlyDetach = outermost(retired);
    if (earlyDetach.length) {
      const retiredSet = new Set(retired);
      const holdsRescued = new Set<WidgetNode>();
      const noRetiredAncestor = new Set<WidgetNode>();
      const checkRescued = (node: WidgetNode | undefined): void => {
        if (!node || !node.parent || retiredSet.has(node)) return;
        const start = node.parent;
        if (noRetiredAncestor.has(start)) return;
        let hit = false;
        for (let anc: WidgetNode | null = start; anc; anc = anc.parent) {
          if (holdsRescued.has(anc)) {
            hit = true;
            break;
          }
          if (retiredSet.has(anc)) {
            holdsRescued.add(anc);
            hit = true;
          }
        }
        if (!hit) noRetiredAncestor.add(start);
      };
      const scanSnapshot = (snapshot: RenderSnapshot): void => {
        checkRescued(this.#byWorker.get(snapshot.id));
        for (const child of snapshot.children) scanSnapshot(child);
      };
      for (const patch of batch) {
        if (patch.type !== "children") continue;
        for (const entry of patch.children) {
          if ("kind" in entry) scanSnapshot(entry);
          else checkRescued(this.#byWorker.get(entry.id));
        }
      }
      detachForDisposal(
        holdsRescued.size ? earlyDetach.filter((node) => !holdsRescued.has(node)) : earlyDetach,
      );
    }
    const detachedAt = performance.now();
    for (const patch of batch)
      if (patch.type !== "dispose" && patch.type !== "dispose-many")
        this.#applyPatch(patch, controlRevision);
    const reconciledAt = performance.now();
    const retiredRoots = outermost(retired.filter((node) => this.#byMain.has(node.id)));
    detachForDisposal(retiredRoots);
    for (const node of retiredRoots) {
      const id = this.#byMain.get(node.id);
      if (id !== undefined) this.#disposeId(id);
    }
    const patched = performance.now();
    this.rootNode.flush();
    const ms = performance.now() - started;
    this.stats.batches++;
    this.stats.patches += batch.length;
    this.stats.applyMs += ms;
    this.stats.patchMs += patched - started;
    this.stats.flushMs += ms - (patched - started);
    if (ms > this.stats.worstApplyMs) this.stats.worstApplyMs = ms;
    flagLog("yore.apps.patchBulkDebug", "apps-patch", "main batch", {
      seq,
      patches: batch.length,
      retiredRoots: retiredRoots.length,
      allocateMs: +(allocated - started).toFixed(2),
      detachMs: +(detachedAt - allocated).toFixed(2),
      reconcileMs: +(reconciledAt - detachedAt).toFixed(2),
      retireMs: +(patched - reconciledAt).toFixed(2),
      flushMs: +(ms - (patched - started)).toFixed(2),
    });
    flagLog(APP_WORKER_DEBUG, "apps-worker", "main apply", seq, batch.length, `${ms.toFixed(2)}ms`);
    this.#postAfterEvents({ kind: "ack", handled: seq, applied: wallMs() });
  }

  applyChrome(mirror: WindowChromeMirror, controlRevision: number): void {
    const win = this.window;
    if (this.#disposed || !win) return;
    const incoming = new Set(mirror.commands.map((command) => command.id));
    for (const [id] of this.#mirroredCommands) {
      if (incoming.has(id)) continue;
      win.removeCommand(id);
      this.#mirroredCommands.delete(id);
    }
    for (const state of mirror.commands) {
      let command = this.#mirroredCommands.get(state.id);
      if (!command) {
        if (win.command(state.id))
          throw new Error(`app worker command bridge: duplicate main-thread command ${state.id}`);
        command = new Command(state.id);
        command.onRun(() => {
          // Main consumes the browser default, but the worker's widget gets
          // first refusal before its own window command runs.
          if (this.#pendingEvents.some((entry) => entry.event.type === "key")) return;
          this.#postAfterEvents({ kind: "run-command", window: this.ref, path: [state.id] });
        });
        this.#mirroredCommands.set(state.id, command);
        win.addCommand(command);
      }
      this.#updateCommand(command, state, [state.id]);
    }
    this.#commandChords = mirror.commands
      .filter((command) => command.enabled)
      .flatMap((command) => command.chords.map(parseChord));
    win.titleCommands(mirror.titleCommands);
    const system = windowSystem(win);
    system.applyWorkerToolbar(mirror.toolbar, mirror.toolbarVisible);
    const itemIds = new Set(mirror.items.map((item) => item.id));
    for (const [id, item] of this.#mirroredItems) {
      if (itemIds.has(id)) continue;
      const content = item.getContent();
      if (content) {
        const workerId = this.#byMain.get(content.id);
        if (workerId !== undefined) this.#forget(content);
        if (workerId !== undefined) this.#toolbarRoots.delete(workerId);
      }
      system.removeWorkerToolbarItem(id);
      this.#mirroredItems.delete(id);
    }
    for (const state of mirror.items) {
      let item = this.#mirroredItems.get(state.id);
      if (!item) {
        if (win.toolbarItems().some((existing) => existing.id === state.id))
          throw new Error(`app worker toolbar bridge: duplicate main-thread item ${state.id}`);
        item = new ToolbarItem(state.id, state.label);
        this.#mirroredItems.set(state.id, item);
        win.addToolbarItem(item);
      }
      item.label(state.label).icon(state.icon);
      const previous = item.getContent();
      if (previous && (!state.content || this.#byWorker.get(state.content.id) !== previous)) {
        const workerId = this.#byMain.get(previous.id);
        if (workerId !== undefined) {
          this.#forget(previous);
          this.#toolbarRoots.delete(workerId);
        }
      }
      if (state.content) {
        this.#allocateSnapshot(state.content);
        for (const [id, generation] of state.generations) this.#generations.set(id, generation);
        const content = this.#reconcile(state.content, controlRevision);
        this.#toolbarRoots.add(state.content.id);
        item.content(content as Widget);
      } else item.content(null);
    }
    system.syncMirroredToolbarContent();
    const rawSearches = mirror.paletteSearches ?? [];
    const seenSearchIds = new Set<number>();
    const mirroredSearches: PaletteSearch[] = [];
    for (const spec of rawSearches) {
      seenSearchIds.add(spec.id);
      let search = this.#mirroredPaletteSearches.get(spec.id);
      if (!search) {
        const searchId = spec.id;
        search = new PaletteSearch(spec.prefix, spec.placeholder)
          .onItemsNeeded(() => {
            this.#postAfterEvents({
              kind: "palette-search-needed",
              window: this.ref,
              searchId,
            });
          })
          .onPick(({ id }) => {
            this.#postAfterEvents({
              kind: "palette-search-pick",
              window: this.ref,
              searchId,
              itemId: id,
            });
          });
        this.#mirroredPaletteSearches.set(spec.id, search);
      }
      search.items(spec.items);
      search.empty(spec.empty);
      mirroredSearches.push(search);
    }
    for (const id of Array.from(this.#mirroredPaletteSearches.keys())) {
      if (!seenSearchIds.has(id)) this.#mirroredPaletteSearches.delete(id);
    }
    system.setPaletteSearches(mirroredSearches);
  }

  applyWindowIntent(intent: WorkerChromeIntent): void {
    const win = this.window;
    if (this.#disposed || !win) return;
    switch (intent.type) {
      case "open-palette":
        win.openCommandPalette(intent.options);
        break;
      case "toolbar-entries":
        win.setToolbarEntries(intent.entries);
        break;
      case "toolbar-labels":
        win.setToolbarLabels(intent.labels);
        break;
      case "toolbar-hidden":
        win.setToolbarHidden(intent.hidden);
        break;
    }
  }

  #mirrorToolbarState(): void {
    const win = this.window;
    if (!win) return;
    let first = true;
    const stop = effect(() => {
      const state = {
        entries: win.toolbarEntries(),
        labels: win.toolbarLabels(),
        hidden: win.toolbarHidden(),
      };
      if (first) {
        first = false;
        return;
      }
      this.#postAfterEvents({ kind: "toolbar-state", window: this.ref, state });
    });
    this.#cleanups.push(stop);
  }

  #updateCommand(command: Command, state: MirroredCommand, path: readonly string[]): void {
    command
      .label(state.label)
      .icon(state.icon)
      .group(state.group)
      .tooltip(state.tooltip)
      .shortcut(state.chords[0] ?? null, ...state.chords.slice(1))
      .enabled(state.enabled)
      .checked(state.checked)
      .indicator(state.indicator);
    if (state.menu) command.submenu(this.#mirrorMenu(state.menu, path, []));
    else if (state.children.length) {
      command.submenu(
        state.children.map((child) => {
          const childPath = [...path, child.id];
          const mirrored = new Command(child.id);
          mirrored.onRun(() =>
            this.#postAfterEvents({ kind: "run-command", window: this.ref, path: childPath }),
          );
          this.#updateCommand(mirrored, child, childPath);
          return mirrored;
        }),
      );
    } else command.submenu(null);
  }

  #mirrorMenu(state: MirroredMenu, command: readonly string[], path: readonly number[]): Menu {
    const key = JSON.stringify([command, path]);
    this.#menuTokens.set(key, state.token);
    let menu = this.#mirroredMenus.get(key);
    if (!menu) {
      menu = new Menu();
      this.#mirroredMenus.set(key, menu);
      menu.onClick(() => {
        const token = this.#menuTokens.get(key);
        if (token !== undefined)
          this.#postAfterEvents({ kind: "menu-pick", window: this.ref, token });
      });
    }
    menu
      .text(state.text)
      .icon(state.icon)
      .trailingIcon(state.trailingIcon)
      .enabled(state.enabled)
      .checked(state.checked)
      .indicator(state.indicator)
      .shortcutHint(state.hint)
      .visible(state.visible)
      .inCommandPalette(state.inPalette);
    if (state.separator || state.header) menu.clear();
    menu.separator(state.separator);
    menu.header(state.header);
    if (!state.separator && !state.header) {
      if (state.opens && !this.#menuOpenWired.has(key)) {
        this.#menuOpenWired.add(key);
        menu.onOpen(() => {
          const token = this.#menuTokens.get(key);
          if (token !== undefined)
            this.#postAfterEvents({ kind: "menu-open", window: this.ref, token });
        });
      }
      menu.replaceItems(
        state.children.map((child, index) => this.#mirrorMenu(child, command, [...path, index])),
      );
    }
    return menu;
  }

  /** Register main nodes for every new snapshot in a children patch. */
  #allocate(patch: Extract<WorkerPatch, { type: "children" }>): void {
    if (this.#contentId === null) {
      this.#contentId = patch.id;
      this.#byWorker.set(patch.id, this.rootNode);
      this.#byMain.set(this.rootNode.id, patch.id);
    }
    for (const child of patch.children) if ("kind" in child) this.#allocateSnapshot(child);
  }

  #allocateSnapshot(snapshot: RenderSnapshot): void {
    const nativeWeb = this.rootNode._root?.renderer.nativeWebContent === true;
    const visit = (snapshot: RenderSnapshot): void => {
      if (!this.#byWorker.has(snapshot.id)) {
        const node: WidgetNode =
          snapshot.kind === "web-view" && !nativeWeb
            ? this.#createEngineWebView(snapshot.id)
            : new ShadowNode(snapshot.kind, (n, value) => {
                this.#relayEvent({ type: "input", id: n.id, value });
              });
        this.#byWorker.set(snapshot.id, node);
        this.#byMain.set(node.id, snapshot.id);
        if (CONTROL_KINDS.has(node.kind)) {
          this.#controls.add(node);
          this.#sentControl.set(snapshot.id, {
            checked: snapshot.state.control.checked,
            value: snapshot.state.control.value,
          });
        }
        if (node.kind === "rich-text-editor") {
          claimEditingKeys(node);
          this.#relay("rich-text-url-policy");
          this.#relay("rich-text-paste");
          this.#relay("rich-text-link");
          this.#relay("rich-text-context-menu");
          this.#relay("key");
        }
      }
      for (const child of snapshot.children) visit(child);
    };
    visit(snapshot);
  }

  #createEngineWebView(workerId: WidgetId): WebView {
    const view = new WebView();
    const relaySynthetic = (event: WidgetEvent): void => {
      if (this.#disposed) return;
      const route = this.#routeFor(view.id);
      if (!route) return;
      this.#pendingEvents.push({ event, route });
      if (!this.#eventsScheduled) {
        this.#eventsScheduled = true;
        afterTask(() => {
          this.#postEvents();
        });
      }
    };
    view.onLink((href) => {
      relaySynthetic({
        type: "web-view-navigation",
        id: workerId,
        navigation: { type: "link", href },
      });
    });
    view.onForm((verb, fields, action) => {
      relaySynthetic({
        type: "web-view-navigation",
        id: workerId,
        navigation: { type: "form", verb, fields, action },
      });
    });
    view.onLoad(() => {
      relaySynthetic({ type: "web-view-load", id: workerId });
    });
    view.onMessage((message) => {
      relaySynthetic({ type: "web-view-message", id: workerId, message });
    });
    return view;
  }

  #applyEngineWebViewContent(view: WebView, changes: Partial<ContentState>): void {
    if ("webSandbox" in changes && changes.webSandbox !== undefined) {
      view.sandbox(changes.webSandbox);
    }
    if ("webSource" in changes && changes.webSource !== undefined) {
      view.source(changes.webSource);
    } else if ("webDocument" in changes && changes.webDocument !== undefined) {
      view.document(changes.webDocument, {
        desktopChrome: changes.webDesktopChrome === true,
      });
    } else if (
      ("webSource" in changes && changes.webSource === undefined) ||
      ("webDocument" in changes && changes.webDocument === undefined)
    ) {
      view.source(null);
    }
  }

  #applyPatch(patch: WorkerPatch, controlRevision: number): void {
    if (patch.type === "children") {
      const parent = this.#byWorker.get(patch.id);
      if (!parent) return;
      for (const [id, generation] of patch.generations) this.#generations.set(id, generation);
      const children = patch.children.map((entry) =>
        "kind" in entry
          ? this.#reconcile(entry, controlRevision)
          : requiredValue(
              this.#byWorker.get(entry.id),
              "shadow-tree.ts: expected this.#byWorker.get(entry.id)",
            ),
      );
      parent.replaceChildren(children);
      return;
    }
    if (patch.type === "dispose-many") {
      for (const id of patch.ids) this.#disposeId(id as WidgetId);
      return;
    }
    if (patch.type === "dispose") {
      this.#disposeId(patch.id);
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
        kernel.paint(this.#translatePaint(patch.changes));
        break;
      case "content":
        if (node instanceof WebView) this.#applyEngineWebViewContent(node, patch.changes);
        else kernel.content(this.#keepTypedText(node, patch.changes));
        break;
      case "semantics":
        kernel.semantics(this.#translateSemantics(patch.changes));
        break;
      case "interactions":
        kernel.interactions(this.#translateInteractions(patch.changes));
        this.#relayFor(patch.changes as Record<string, unknown>);
        break;
      case "control":
        this.#applyControl(node, patch.id, patch.changes, controlRevision);
        break;
    }
  }

  #disposeId(id: WidgetId): void {
    const node = this.#byWorker.get(id);
    if (!node || node === this.rootNode) return;
    this.#forget(node);
    node.dispose();
  }

  /** A worker-sent control area is a proposal; one older than what main
   *  accepted for the node is refused and the accepted state sent again. */
  #applyControl(
    node: WidgetNode,
    workerId: WidgetId,
    changes: Partial<ControlState>,
    controlRevision: number,
  ): void {
    const kernel = widgetKernel(node);
    const accepted = this.#accepted.get(workerId) ?? 0;
    if (accepted > controlRevision) {
      flagLog(APP_WORKER_DEBUG, "apps-worker", "stale control refused", workerId);
      this.#observeControls(true);
      return;
    }
    kernel.control(changes);
    const sent = this.#sentControl.get(workerId) ?? {};
    if ("checked" in changes) sent.checked = kernel.state.control.checked;
    if ("value" in changes) sent.value = kernel.state.control.value;
    this.#sentControl.set(workerId, sent);
  }

  /** Main's editing session owns a code editor's text, and its breakpoints,
   *  which follow the text. The worker sends the editor's state whole
   *  (completions, colours, marks), with the text and lines it had last heard
   *  of: older than main's while the user types. Only what the program wrote
   *  replaces main's; for a copy main keeps its own. */
  #keepTypedText(node: WidgetNode, changes: Partial<ContentState>): Partial<ContentState> {
    const sent = changes.codeEditor;
    const live = widgetKernel(node).state.content.codeEditor;
    if (!sent || !live || sent.documentWrites !== live.documentWrites) return changes;
    if (sent.document !== live.document)
      flagLog(
        APP_WORKER_DEBUG,
        "apps-worker",
        "older editor text not taken",
        node.id,
        sent.document.length,
        "for",
        live.document.length,
      );
    const breakpoints =
      sent.breakpointWrites === live.breakpointWrites ? live.breakpoints : sent.breakpoints;
    return { ...changes, codeEditor: { ...sent, document: live.document, breakpoints } };
  }

  /** Bring an allocated node to its snapshot. A new node takes every area;
   *  a kept node (a move, a reorder, a reattach) takes what differs — a
   *  widget edited while detached has no root to patch through, so its
   *  snapshot is the only word on its state — with its accepted control
   *  state kept under the revision rule. */
  #reconcile(snapshot: RenderSnapshot, controlRevision: number): WidgetNode {
    const node = this.#byWorker.get(snapshot.id);
    if (!node) throw new Error(`shadow node ${String(snapshot.id)} was not allocated`);
    const kernel = widgetKernel(node);
    const diff = <K extends keyof RenderSnapshot["state"]>(
      area: K,
    ): Partial<RenderSnapshot["state"][K]> | null => {
      const target = snapshot.state[area] as Record<string, unknown>;
      const current = kernel.state[area] as Record<string, unknown>;
      const changes: Record<string, unknown> = {};
      for (const key of Object.keys(current)) if (!(key in target)) changes[key] = undefined;
      for (const [key, value] of Object.entries(target))
        if (!sameValue(current[key], value)) changes[key] = value;
      return Object.keys(changes).length ? (changes as Partial<RenderSnapshot["state"][K]>) : null;
    };
    const layout = diff("layout");
    if (layout) kernel.layout(layout);
    const paint = diff("paint");
    if (paint) kernel.paint(this.#translatePaint(paint));
    const content = diff("content");
    if (content) {
      if (node instanceof WebView) this.#applyEngineWebViewContent(node, content);
      else kernel.content(this.#keepTypedText(node, content));
    }
    const semantics = diff("semantics");
    if (semantics) kernel.semantics(this.#translateSemantics(semantics));
    const interactions = diff("interactions");
    if (interactions) {
      kernel.interactions(this.#translateInteractions(interactions));
      this.#relayFor(interactions as Record<string, unknown>);
    }
    const control = diff("control");
    if (control) this.#applyControl(node, snapshot.id, control, controlRevision);
    if (!(node instanceof WebView)) {
      const children = snapshot.children.map((child) => this.#reconcile(child, controlRevision));
      if (
        children.length !== node.childNodes.length ||
        children.some((child, index) => child !== node.childNodes[index])
      )
        node.replaceChildren(children);
    }
    return node;
  }

  /** A worker widget id in state becomes main's id for its shadow. */
  #mainId(id: WidgetId): WidgetId {
    return this.#byWorker.get(id)?.id ?? id;
  }

  #translatePaint(changes: Partial<PaintState>): Partial<PaintState> {
    const titledFrame = changes.titledFrame;
    if (!titledFrame) return changes;
    return { ...changes, titledFrame: { ...titledFrame, title: this.#mainId(titledFrame.title) } };
  }

  #translateSemantics(changes: Partial<SemanticsState>): Partial<SemanticsState> {
    const out = { ...changes };
    for (const key of ["accessTarget", "controls", "activeDescendant", "describedBy"] as const) {
      const value = changes[key];
      if (value !== undefined) out[key] = this.#mainId(value);
    }
    return out;
  }

  #translateInteractions(changes: Partial<InteractionState>): Partial<InteractionState> {
    const visibility = changes.visibility;
    if (!visibility) return changes;
    return { ...changes, visibility: { ...visibility, root: this.#mainId(visibility.root) } };
  }

  #forget(node: WidgetNode): void {
    const workerId = this.#byMain.get(node.id);
    if (workerId !== undefined) {
      this.#byWorker.delete(workerId);
      this.#generations.delete(workerId);
      this.#sentControl.delete(workerId);
      this.#accepted.delete(workerId);
      this.#richTextPolicies.delete(workerId);
    }
    if (this.#editTarget === node) this.#editTarget = null;
    this.#byMain.delete(node.id);
    this.#controls.delete(node);
    for (const child of node.childNodes) this.#forget(child);
  }

  /** Store a worker RichTextEditor's declared synchronous verdict policies. */
  applyRichTextPolicy(workerId: WidgetId, policy: RichTextDeclaredPolicy): void {
    if (this.#disposed) return;
    this.#richTextPolicies.set(workerId, policy);
    this.#relay("rich-text-url-policy");
    this.#relay("rich-text-paste");
    this.#relay("rich-text-link");
    this.#relay("rich-text-context-menu");
    this.#relay("key");
  }

  /** Mirror the focused worker widget's declared Edit operations onto main's
   *  shadow node so the Command Palette and Edit shortcuts stay live. */
  applyEditTakers(
    focusedId: WidgetId | null,
    operations: readonly EditOperation[],
    claims: boolean,
  ): void {
    if (this.#disposed || !this.window) return;
    const targetNode =
      focusedId !== null && focusedId !== this.#contentId ? this.#byWorker.get(focusedId) : null;
    const target = targetNode instanceof Widget ? targetNode : null;
    if (this.#editTarget && this.#editTarget !== target) {
      if (this.#editTarget.lifecycle !== "disposed") this.#editTarget.editOperations([]);
      this.#editTarget = null;
    }
    if (!target || target.lifecycle === "disposed") return;
    if (!this.#editCommandWired.has(target)) {
      this.#editCommandWired.add(target);
      target.onEditCommand((operation) => {
        if (!this.#disposed) {
          this.#postAfterEvents({
            kind: "run-command",
            window: this.ref,
            path: [`edit.${operation}`],
          });
        }
      });
    }
    if (claims) claimEditingKeys(target);
    target.editOperations(operations);
    this.#editTarget = target;
  }

  #mirrorFocus(): void {
    const win = this.window;
    if (!win) return;
    let installed = false;
    const install = (): void => {
      if (installed || this.#disposed) return;
      const env = widgetKernel(win).environment;
      if (!env) return;
      installed = true;
      const scope = inputRoutingScopeFor(env);
      const stop = effect(() => {
        const owner = scope.focus.watchCurrent();
        untrack(() => {
          if (this.#disposed) return;
          const root = win._root;
          let next = this.#lastFocusedWorkerId;
          if (owner && root && Object.is(owner.root, root)) {
            const mapped = this.#byMain.get(owner.id);
            next = mapped ?? null;
          } else if (next !== null) {
            const existing = this.#byWorker.get(next);
            if (!existing || existing.lifecycle !== "mounted" || existing._root !== root) {
              next = null;
            }
          }
          if (next === this.#lastFocusedWorkerId) return;
          this.#lastFocusedWorkerId = next;
          this.#postAfterEvents({ kind: "focus-owner", window: this.ref, id: next });
        });
      });
      this.#cleanups.push(stop);
    };
    if (widgetKernel(win).environment) install();
    else widgetKernel(win).whenHostServices(install, install);
  }

  // ── Events to the worker ────────────────────────────────────────────

  #relayFor(interactions: Record<string, unknown>): void {
    for (const [interaction, on] of Object.entries(interactions))
      if (on) for (const type of eventTypesFor(interaction)) this.#relay(type);
  }

  #relay(type: WidgetEvent["type"]): void {
    if (this.#relayed.has(type)) return;
    this.#relayed.add(type);
    const target = this.window ? windowFrameNode(this.window) : this.rootNode;
    widgetKernel(target).onEvent(type, (event) => this.#relayEvent(event), "capture", {
      declare: false,
    });
  }

  #routeFor(mainId: WidgetId): RouteEntry[] | null {
    const workerId = this.#byMain.get(mainId);
    const target = workerId === undefined ? null : this.#byWorker.get(workerId);
    if (!target) return null;
    const route: RouteEntry[] = [];
    for (let current: WidgetNode | null = target; current; current = current.parent) {
      const workerId = this.#byMain.get(current.id);
      if (workerId === undefined) return null;
      route.push({ id: workerId, generation: this.#generations.get(workerId) ?? 0 });
      if (current === this.rootNode || this.#toolbarRoots.has(workerId)) return route.reverse();
    }
    // A retained worker node can be detached from the shown window. The ID
    // maps still own it, but no input path may reach it until reattachment.
    return null;
  }

  #relayEvent(event: WidgetEvent): WidgetEventResponse | undefined {
    if (this.#disposed) return;
    const workerId = this.#byMain.get(event.id);
    if (workerId === undefined) return;
    const route = this.#routeFor(event.id);
    if (!route) return;
    const node = this.#byWorker.get(workerId);
    // Synchronous URL-admission policy for RichTextEditor: answer directly on
    // main without relaying every candidate URL across the worker boundary.
    if (event.type === "rich-text-url-policy") {
      const policy = this.#richTextPolicies.get(workerId);
      const allowed = policy?.allowedLinkSchemes
        ? evaluateRichTextSchemes(policy.allowedLinkSchemes, event.href)
        : false;
      return { type: "rich-text-url-policy", allowed };
    }
    let verdict: WidgetEventResponse | undefined;
    if (event.type === "rich-text-paste") {
      const policy = this.#richTextPolicies.get(workerId);
      if (policy?.paste) {
        const editable = node ? widgetKernel(node).state.control.readOnly !== true : true;
        verdict = {
          type: "rich-text-paste",
          verdict: evaluateRichTextPastePolicy(policy.paste, event.sample, editable),
        };
      }
    } else if (event.type === "rich-text-link") {
      const policy = this.#richTextPolicies.get(workerId);
      if (
        policy?.handledLinkSchemes &&
        evaluateRichTextSchemes(policy.handledLinkSchemes, event.href)
      ) {
        verdict = { type: "consume" };
      } else {
        // Unhandled scheme (e.g. external http/https): let the editor follow it.
        return { type: "ignored" };
      }
    } else if (event.type === "link") {
      // A link a worker widget on the route handles (`onLink`) is the
      // worker's: main's kernel must not also open it through its default
      // opener (#2906). One nothing on the route handles is main's default
      // alone, so it is not relayed at all.
      const handled = route.some((entry) => {
        const routeNode = this.#byWorker.get(entry.id);
        return routeNode !== undefined && widgetKernel(routeNode).state.interactions.link === true;
      });
      if (!handled) return { type: "ignored" };
      verdict = { type: "consume" };
    } else if (event.type === "rich-text-context-menu") {
      if (node && widgetKernel(node).state.interactions.richTextContextMenu) {
        verdict = { type: "consume" };
      }
    } else if (
      event.type === "key" &&
      event.kind === "down" &&
      !event.composing &&
      node?.kind === "rich-text-editor"
    ) {
      const { ctrl, meta, alt, shift } = event.modifiers;
      if (event.key === "Tab" && !ctrl && !meta && !alt) {
        const result = node._root?.command({
          type: "rich-text",
          id: node.id,
          action: { type: "tab", backward: shift },
        });
        if (result?.type === "rich-text" && result.result.type === "boolean" && result.result.value)
          verdict = { type: "consume" };
      } else {
        const rules = this.#richTextPolicies.get(workerId)?.keys;
        if (rules?.length) {
          for (const rule of rules) {
            if (rule.key !== event.key) continue;
            if (!rule.when || rule.when === "always") {
              verdict = { type: rule.response };
              break;
            }
            const result = node._root?.command({
              type: "rich-text",
              id: node.id,
              action: { type: "read-selected-embed" },
            });
            if (
              result?.type === "rich-text" &&
              result.result.type === "embed" &&
              result.result.value !== null
            ) {
              verdict = { type: rule.response };
              break;
            }
          }
        }
      }
    } else if (
      event.type === "file-drop-over" &&
      node &&
      widgetKernel(node).state.interactions.fileDropTarget &&
      !event.external &&
      event.paths.length > 0
    ) {
      verdict = { type: "file-drop-over", accepted: true, effect: "copy" };
    }
    // Main owns text entry, controls, buttons, hover, wheel and scroll paint.
    // Only a worker-owned press/key response can safely reuse the old picture.
    const interactive =
      PRESENTATION_INPUT_EVENTS.has(event.type) &&
      node !== undefined &&
      !CONTROL_KINDS.has(node.kind) &&
      node.kind !== "button" &&
      node.kind !== "rich-text-editor" &&
      node.kind !== "code-editor";
    if (interactive) {
      if (this.#trace && this.#pendingRelayAt === null) this.#pendingRelayAt = wallMs();
      this.#unpostedInput = true;
      this.#beginPresentationHold();
    }
    this.#beforeRelay?.(this);
    if (event.type === "change" || event.type === "input") this.#observeControls(false);
    if (event.type === "code-editor-change" && node?.kind === "code-editor")
      this.#pushCodeEditorHistory(node, workerId);
    this.stats.events++;
    let relayed = { ...event, id: workerId } as WidgetEvent;
    if (relayed.type === "outside-press")
      relayed = {
        ...relayed,
        // Main ids the worker does not know are outside its trees.
        targetWidgets: relayed.targetWidgets.flatMap((id) => {
          const mapped = this.#byMain.get(id) ?? this.#resolveMainId?.(id);
          return mapped === undefined ? [] : [mapped];
        }),
      };
    else if (relayed.type === "rich-text-error") {
      relayed = { ...relayed, error: cloneSafeError(relayed.error) };
    } else if (relayed.type === "code-editor-change") {
      const writes = node && widgetKernel(node).state.content.codeEditor?.documentWrites;
      relayed = { ...relayed, documentWrites: writes };
    } else if (relayed.type === "code-editor-breakpoints-moved") {
      const live = node && widgetKernel(node).state.content.codeEditor;
      if (live) {
        widgetKernel(node).content({ codeEditor: { ...live, breakpoints: relayed.lines } });
        const { documentWrites, breakpointWrites } = live;
        relayed = { ...relayed, documentWrites, breakpointWrites };
      }
    } else if (relayed.type === "code-editor-chrome") {
      const session = relayed.chrome.session;
      let token = this.#editingSessionTokens.get(session);
      if (token === undefined) {
        token = ++this.#nextEditingSessionToken;
        this.#editingSessionTokens.set(session, token);
        this.#editingSessionsByToken.set(token, session);
      }
      relayed = {
        ...relayed,
        chrome: {
          ...relayed.chrome,
          session: token as unknown as EditingSessionId,
        },
      };
    }
    if (event.type === "pointer") {
      if (event.phase === "down" && this.#pendingEndedPointers.has(event.pointerId)) {
        // Flush the ended gesture in its own batch so a stale capture-pointer
        // from that gesture stays distinguishable from this new press.
        this.#postEvents();
      }
      if (event.phase === "cancel" || (event.phase === "up" && event.buttons === 0)) {
        this.#pendingEndedPointers.add(event.pointerId);
      }
    }
    let keyHoldId: number | undefined;
    if (
      event.type === "key" &&
      event.kind === "down" &&
      !event.composing &&
      verdict === undefined
    ) {
      let widgetListens = false;
      let windowListens = false;
      for (const entry of route) {
        const routeNode = this.#byWorker.get(entry.id);
        if (!routeNode || widgetKernel(routeNode).state.interactions.keyboard !== true) continue;
        if (routeNode === this.rootNode) windowListens = true;
        else widgetListens = true;
      }
      if (widgetListens || windowListens) {
        const list: KeyDeferral[] = [];
        if (widgetListens) {
          const d = deferKeyDefault({ origin: "widget" });
          if (d) list.push(d);
        }
        if (windowListens) {
          const d = deferKeyDefault({ origin: "window" });
          if (d) list.push(d);
        }
        if (list.length > 0) {
          keyHoldId = ++this.#nextKeyHoldId;
          this.#keyDeferrals.set(keyHoldId, list);
        }
      }
    }
    this.#pendingEvents.push({
      event: relayed,
      route,
      ...(keyHoldId !== undefined ? { keyHoldId } : {}),
    });
    if ((interactive || keyHoldId !== undefined) && !this.#inputFlushScheduled) {
      // Interactive callbacks are few and need the worker message before a
      // browser frame. Visibility observers still use the task boundary to
      // coalesce thousands of callbacks from one notification task.
      this.#inputFlushScheduled = true;
      queueMicrotask(() => {
        this.#postEvents();
      });
    }
    if (!this.#eventsScheduled) {
      this.#eventsScheduled = true;
      // A task boundary, not a microtask: the browser runs a microtask
      // checkpoint after EVERY callback, so one task's 469 intersection
      // observers (Glyphs' tiles) would each flush their own message.
      afterTask(() => {
        this.#postEvents();
      });
    }
    flagLog(APP_WORKER_DEBUG, "apps-worker", "main relay", event.type, workerId);
    // Declared verdict when present (§ 5.1); otherwise async with default.
    return verdict;
  }

  /** The task's relayed events, as one message: the worker delivers them in
   *  order and flushes once. */
  #postEvents(): void {
    this.#eventsScheduled = false;
    this.#inputFlushScheduled = false;
    if (this.#disposed || !this.#pendingEvents.length) return;
    const events = this.#pendingEvents;
    this.#pendingEvents = [];
    const endedPointers = this.#pendingEndedPointers.size ? [...this.#pendingEndedPointers] : null;
    this.#pendingEndedPointers.clear();
    const input = this.#unpostedInput;
    this.#unpostedInput = false;
    const trace =
      input && this.#trace
        ? { relayAt: this.#pendingRelayAt ?? wallMs(), postedAt: wallMs() }
        : undefined;
    this.#pendingRelayAt = null;
    const seq = this.#post({ kind: "events", window: this.ref, events, trace });
    if (endedPointers && seq > this.#acknowledgedInputRound) {
      for (const pointerId of endedPointers) this.#endedPointerSeq.set(pointerId, seq);
    }
    if (input) this.#latestInputRound = seq;
  }

  #pushCodeEditorHistory(node: WidgetNode, workerId: WidgetId): void {
    const root = node._root;
    if (!root) return;
    const undoRes = root.command({
      type: "code-editor",
      id: node.id,
      action: { type: "can-undo" },
    });
    const redoRes = root.command({
      type: "code-editor",
      id: node.id,
      action: { type: "can-redo" },
    });
    const histRes = root.command({
      type: "code-editor",
      id: node.id,
      action: { type: "read-history" },
    });
    if (
      undoRes.type !== "code-editor" ||
      undoRes.result.type !== "boolean" ||
      redoRes.type !== "code-editor" ||
      redoRes.result.type !== "boolean" ||
      histRes.type !== "code-editor" ||
      histRes.result.type !== "history"
    )
      return;
    this.#post({
      kind: "code-editor-history",
      window: this.ref,
      id: workerId,
      state: {
        canUndo: undoRes.result.value,
        canRedo: redoRes.result.value,
        history: {
          undo: [...histRes.result.value.undo],
          redo: [...histRes.result.value.redo],
        },
      },
    });
  }

  #beginPresentationHold(): void {
    if (!this.window || this.#presentationHold || this.#presentationTimedOut) return;
    const expiresAt = performance.now() + APP_WORKER_PRESENTATION_HOLD_MS;
    this.#presentationHold = holdWindowPresentation(windowFrameNode(this.window).id, expiresAt);
    this.#presentationTimer = setTimeout(() => {
      this.#presentationTimedOut = true;
      flagLog(APP_WORKER_DEBUG, "apps-worker", "presentation hold timed out", this.ref);
      this.#releasePresentationHold();
    }, APP_WORKER_PRESENTATION_HOLD_MS);
    flagLog(APP_WORKER_DEBUG, "apps-worker", "presentation hold started", this.ref);
  }

  #releasePresentationHold(): void {
    if (this.#presentationTimer) clearTimeout(this.#presentationTimer);
    this.#presentationTimer = null;
    const release = this.#presentationHold;
    this.#presentationHold = null;
    release?.();
  }

  #retireEndedPointers(handled: number): void {
    for (const [pointerId, seq] of this.#endedPointerSeq) {
      if (handled >= seq) this.#endedPointerSeq.delete(pointerId);
    }
  }

  #isPointerEndUnacked(pointerId: number): boolean {
    return this.#pendingEndedPointers.has(pointerId) || this.#endedPointerSeq.has(pointerId);
  }

  /** The worker's ack follows every patch it flushed for this input round. */
  workerAck(handled: number): void {
    this.#retireEndedPointers(handled);
    if (handled <= this.#acknowledgedInputRound) return;
    this.#acknowledgedInputRound = handled;
    if (handled < this.#latestInputRound || this.#unpostedInput) return;
    this.#presentationTimedOut = false;
    if (this.#presentationHold)
      flagLog(APP_WORKER_DEBUG, "apps-worker", "presentation hold answered", this.ref);
    this.#releasePresentationHold();
  }

  /** The mailbox's patch was the last worker update for this input, proven
   * by the worker's completion watermark. Keep the port ack for all other
   * rounds and for eventual accounting. */
  workerPatchPresented(round: number): boolean {
    if (
      !this.window ||
      this.#disposed ||
      this.#presentationTimedOut ||
      !this.#presentationHold ||
      this.#unpostedInput ||
      round !== this.#latestInputRound
    )
      return false;
    if (!windowPresentationHeld(windowFrameNode(this.window).id)) {
      this.#presentationTimedOut = true;
      this.#releasePresentationHold();
      return false;
    }
    this.#acknowledgedInputRound = Math.max(this.#acknowledgedInputRound, round);
    this.#retireEndedPointers(this.#acknowledgedInputRound);
    this.#releasePresentationHold();
    return true;
  }

  /** Flush this window's pending batch before another window or control posts. */
  flushPendingEvents(): void {
    this.#postEvents();
  }

  /** Preserve the dispatch order across event batches and every other
   * message type, even when a later input task runs before afterTask. */
  #postAfterEvents(message: Unsequenced<MainMessage>): number {
    this.#postEvents();
    return this.#post(message);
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
    this.#postAfterEvents({ kind: "control", window: this.ref, revision, changes });
  }

  // ── The window itself ───────────────────────────────────────────────

  /** The chords `cx.bindKeys` declared in the worker (§ 5.3). */
  declareKeymap(chords: readonly string[]): void {
    this.#rawChords = chords.map((chord) => parseChord(chord));
  }

  #installWindowKey(): void {
    const win = this.window;
    if (!win) return;
    win.onKey((key) => {
      // Older window-key providers may omit the local-control capability.
      const compatibilityKey: { readonly inLocalControl?: boolean } = key;
      const sample: WindowKeyInfo & { inLocalControl: boolean } = {
        key: key.key,
        code: key.code,
        ctrl: key.ctrl,
        meta: key.meta,
        alt: key.alt,
        shift: key.shift,
        inText: key.inText,
        inLocalControl: compatibilityKey.inLocalControl ?? false,
      };
      if (
        this.#rawChords.some((chord) => chordMatches(chord, sample)) ||
        (!(key.inText && isEditingChord(sample)) &&
          this.#commandChords.some((chord) => chordMatches(chord, sample)))
      )
        key.consume();
      if (!key.inText && !key.inLocalControl) this.#beginPresentationHold();
      const seq = this.#postAfterEvents({ kind: "window-key", window: this.ref, sample });
      if (!key.inText && !key.inLocalControl) this.#latestInputRound = seq;
    });
    this.#cleanups.push(() => win.onKey(null));
  }

  #mirrorFrame(): void {
    const win = this.window;
    if (!win) return;
    let first = true;
    const stop: SignalDispose = effect(() => {
      // Subscribe to every frame-state publication (active, minimized, visible,
      // maximized, collapsed, closed, pinned, unsaved, attention).
      windowSystem(win).watchFrameState();
      if (first) {
        first = false;
        return;
      }
      if (win.lifecycle !== "mounted") return;
      this.#postAfterEvents({ kind: "frame-state", window: this.ref, mirror: this.frameMirror() });
    });
    this.#cleanups.push(stop);
    win.onGeometryChange(() => {
      if (this.#disposed || win.lifecycle !== "mounted") return;
      this.#postAfterEvents({ kind: "frame-state", window: this.ref, mirror: this.frameMirror() });
    });
    this.#cleanups.push(
      windowSystem(win).onFrameEvent((event) => {
        if (this.#disposed) return;
        this.#postAfterEvents({ kind: "frame-event", window: this.ref, event });
      }),
    );
  }

  /** A frame command the worker's Window sent. */
  applyFrameCommand(command: RemoteFrameCommand, sync?: SharedArrayBuffer): void {
    const win = this.window;
    if (this.#disposed || !win || win.lifecycle !== "mounted") {
      if (sync) answerSyncRectRead(sync, { type: "none" });
      return;
    }
    const system = windowSystem(win);
    switch (command.type) {
      case "read-frame": {
        if (!sync) break;
        let result: RenderResult = { type: "none" };
        try {
          const frame = win.frame();
          result = {
            type: "rect",
            rect: {
              left: frame.left,
              top: frame.top,
              right: frame.left + frame.width,
              bottom: frame.top + frame.height,
              width: frame.width,
              height: frame.height,
            },
          };
        } catch {
          result = { type: "none" };
        }
        answerSyncRectRead(sync, result);
        break;
      }
      case "set-title":
        win.title(command.title);
        break;
      case "set-geometry":
        system.setFrameGeometry(command.geometry);
        break;
      case "set-body-size":
        win.setBodySize(command.width, command.height);
        break;
      case "activate":
        win.activate();
        break;
      case "move-to":
        void win.moveTo(command.left, command.top, command.durationMs);
        break;
      case "detach":
        win.detach();
        break;
      case "set-appearance":
        win.appearance(command.appearance);
        break;
      case "set-carried":
        system.setCarried(command.phase);
        break;
    }
  }

  #answerSyncValue(sync: SharedArrayBuffer, run: () => RenderResult): void {
    try {
      const result = run();
      const encoded = encodeSyncRenderResult(result);
      if (!encoded) {
        answerSyncValueNone(sync);
        return;
      }
      if (answerSyncValueRead(sync, encoded.kind, encoded.bytes, encoded.meta0, encoded.meta1))
        return;
      if (this.#storeSyncRetry) {
        const retryId = this.#storeSyncRetry(encoded);
        answerSyncValueRetry(sync, retryId, encoded.bytes.byteLength);
        return;
      }
      answerSyncValueError(
        sync,
        `app worker sync read exceeded buffer (${String(encoded.bytes.byteLength)} bytes)`,
      );
    } catch (error) {
      answerSyncValueError(sync, error instanceof Error ? error.message : String(error));
    }
  }

  /** Renderer commands from the worker. A synchronous geometry read always
   * measures the live shadow, including its current position after moves and
   * scrolls; it never changes the widget's resize subscription. */
  applyCommand(command: RemoteWidgetCommand, seq: number, sync?: SharedArrayBuffer): void {
    const rectRead = command.type === "measure" || command.type === "measure-layout";
    const unavailable = () => {
      if (rectRead) {
        if (sync) answerSyncRectRead(sync, { type: "none" });
        else this.#postAfterEvents({ kind: "result", to: seq, result: { type: "none" } });
      } else if (sync) {
        answerSyncValueNone(sync);
      } else if (command.type === "rich-text" && ASYNC_RICH_TEXT_ACTIONS.has(command.action.type)) {
        this.#postAfterEvents({
          kind: "rich-text-task-result",
          to: seq,
          ok: false,
          error: "RichTextEditor is unavailable",
        });
      } else if (
        command.type === "print" ||
        command.type === "when-ready" ||
        (command.type === "vector-canvas" && command.action.type === "rasterize")
      ) {
        this.#postAfterEvents({ kind: "result", to: seq, result: { type: "none" } });
      }
    };
    if (this.#disposed) {
      unavailable();
      return;
    }
    const node = this.#byWorker.get(command.id);
    const root = node?._root ?? null;
    if (!node || !root) {
      unavailable();
      return;
    }
    switch (command.type) {
      case "measure":
      case "measure-layout": {
        let result: RenderResult = { type: "none" };
        try {
          const rect = command.type === "measure" ? node.measure() : node.measureLayout();
          result = { type: "rect", rect };
        } catch (error) {
          flagLog(APP_WORKER_DEBUG, "apps-worker", "read failed", command.type, String(error));
        }
        if (sync) answerSyncRectRead(sync, result);
        else this.#postAfterEvents({ kind: "result", to: seq, result });
        break;
      }
      case "focus":
        node.focus(command.preventScroll);
        break;
      case "blur":
        node.blur();
        break;
      case "text-user-edit":
        root.textUserEdit(node.id);
        break;
      case "text-program-value":
        root.textProgramValue(node.id, command.value);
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
      case "write-clipboard":
        node.writeClipboard(command.text);
        break;
      case "set-text-selection":
        node.setTextSelection(command.selection);
        break;
      case "capture-pointer":
        if (this.#isPointerEndUnacked(command.pointerId)) {
          flagLog(
            APP_WORKER_DEBUG,
            "apps-worker",
            "stale pointer capture dropped",
            command.pointerId,
          );
          break;
        }
        try {
          node.capturePointer(command.pointerId);
        } catch (error) {
          // Pointer streams live on main: by the time the worker handles
          // `pointer down` and replies with `capture-pointer`, the pointer may
          // already have ended (`up` / `cancel`) or be retiring on main.
          flagLog(
            APP_WORKER_DEBUG,
            "apps-worker",
            "pointer capture failed",
            command.pointerId,
            String(error),
          );
        }
        break;
      case "release-pointer":
        try {
          node.releasePointer(command.pointerId);
        } catch (error) {
          flagLog(
            APP_WORKER_DEBUG,
            "apps-worker",
            "pointer release failed",
            command.pointerId,
            String(error),
          );
        }
        break;
      case "canvas-surface":
        if (sync) {
          this.#answerSyncValue(sync, () => root.command({ ...command, id: node.id }));
        } else {
          root.command({ ...command, id: node.id });
        }
        break;
      case "vector-canvas":
        if (command.action.type === "measure" && sync) {
          this.#answerSyncValue(sync, () => root.command({ ...command, id: node.id }));
        } else if (command.action.type === "rasterize") {
          const result = root.command({ ...command, id: node.id });
          if (result.type === "vector-canvas-png") {
            void result.bytes.then(
              (bytes) => {
                if (!this.#disposed) {
                  this.#postAfterEvents({
                    kind: "result",
                    to: seq,
                    result: { type: "canvas-bytes", bytes },
                  });
                }
              },
              () => {
                if (!this.#disposed) {
                  this.#postAfterEvents({ kind: "result", to: seq, result: { type: "none" } });
                }
              },
            );
          } else {
            this.#postAfterEvents({ kind: "result", to: seq, result: { type: "none" } });
          }
        } else {
          root.command({ ...command, id: node.id });
        }
        break;
      case "when-ready": {
        const ready = root.whenReady(node.id);
        void ready.then(
          () => {
            if (!this.#disposed) {
              this.#postAfterEvents({ kind: "result", to: seq, result: { type: "none" } });
            }
          },
          () => {
            if (!this.#disposed) {
              this.#postAfterEvents({ kind: "result", to: seq, result: { type: "none" } });
            }
          },
        );
        break;
      }
      case "print": {
        const result = root.command({ ...command, id: node.id });
        if (result.type === "print-task") {
          void result.value.finally(() => {
            if (!this.#disposed) {
              this.#postAfterEvents({ kind: "result", to: seq, result: { type: "none" } });
            }
          });
        } else {
          this.#postAfterEvents({ kind: "result", to: seq, result: { type: "none" } });
        }
        break;
      }
      case "code-editor":
        if (sync) {
          this.#answerSyncValue(sync, () => root.command({ ...command, id: node.id }));
          if (node.kind === "code-editor") this.#pushCodeEditorHistory(node, command.id);
          if (this.#pendingEvents.length > 0) this.#postEvents();
        } else {
          root.command({ ...command, id: node.id });
          if (node.kind === "code-editor") this.#pushCodeEditorHistory(node, command.id);
          if (this.#pendingEvents.length > 0) this.#postEvents();
        }
        break;
      case "editing": {
        const rawSession = command.request.session as unknown;
        let resolvedRequest = command.request;
        if (typeof rawSession === "number") {
          const session = this.#editingSessionsByToken.get(rawSession);
          if (!session) break;
          resolvedRequest = { ...command.request, session };
        }
        try {
          root.editing(node.id, resolvedRequest);
          root.queue({ type: "content", id: node.id, changes: {} });
        } catch (error) {
          flagLog(APP_WORKER_DEBUG, "apps-worker", "editing failed", String(error));
        }
        if (node.kind === "code-editor") this.#pushCodeEditorHistory(node, command.id);
        if (this.#pendingEvents.length > 0) this.#postEvents();
        break;
      }
      case "rich-text":
        if (sync) {
          this.#answerSyncValue(sync, () => root.command({ ...command, id: node.id }));
          if (this.#pendingEvents.length > 0) this.#postEvents();
        } else if (ASYNC_RICH_TEXT_ACTIONS.has(command.action.type)) {
          const result = root.command({ ...command, id: node.id });
          if (
            result.type === "rich-text" &&
            (result.result.type === "string-task" ||
              result.result.type === "nullable-string-task" ||
              result.result.type === "tree-task" ||
              result.result.type === "document-snapshot-task" ||
              result.result.type === "nullable-state-task" ||
              result.result.type === "bytes-task")
          ) {
            void (result.result.value as Promise<unknown>).then(
              (value) => {
                if (!this.#disposed) {
                  this.#postAfterEvents({
                    kind: "rich-text-task-result",
                    to: seq,
                    ok: true,
                    value,
                  });
                }
              },
              (error: unknown) => {
                if (!this.#disposed) {
                  this.#postAfterEvents({
                    kind: "rich-text-task-result",
                    to: seq,
                    ok: false,
                    error: error instanceof Error ? error.message : String(error),
                  });
                }
              },
            );
          } else {
            this.#postAfterEvents({
              kind: "rich-text-task-result",
              to: seq,
              ok: false,
              error: "Renderer returned no rich-text task",
            });
          }
        } else {
          root.command({ ...command, id: node.id });
          if (this.#pendingEvents.length > 0) this.#postEvents();
        }
        break;
      case "web-view-post-message":
        if (node instanceof WebView) {
          node.postMessageWithTransfer(command.message, command.transfer);
        } else {
          root.command({ ...command, id: node.id });
        }
        break;
      default:
        flagLog(APP_WORKER_DEBUG, "apps-worker", "dropped command", command.type);
    }
  }
}
