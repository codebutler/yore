// RemoteRoot — the `WidgetRoot` of a program whose widget tree lives in a
// worker (#1973, § 2.1). It is what a `WidgetNode` reaches through `_root`
// when the tree was attached with `attachRemoteRoot`: it coalesces the
// kernel's patches exactly as `MountedRoot.queue()` does and posts each
// flush as one `patches` message; renderer commands are posted fire and
// forget; frame reads use an accepted-state mirror and geometry reads make a
// bounded synchronous request to main's live shadow. It owns no focus, input or control state — those
// stay with main's `MountedRoot` under the shadow tree (shadow-tree.ts).
//
// One RemoteRoot per window. The frame node (and its titlebar) is attached
// too, so `windowFrameState` answers for it, but only the content subtree —
// the semantic Window and everything inside it — is mirrored to main. Toolbar
// item content is a second admitted subtree in the frame; other frame chrome
// stays on main.

import { widgetSteps, type WidgetStep } from "./widget-path.ts";
import { requiredValue } from "./invariant.ts";
import { debugFlag } from "../../platform/perf-debug.ts";
import { isWidgetEventResponse } from "./widget-event-response.ts";
import type { UiHostServices } from "./host-services.ts";
import type { UiEnvironment } from "../../platform/ui-environment.ts";
import type {
  RenderCommand,
  RenderPatch,
  RenderResult,
  RenderSnapshot,
  WidgetEvent,
  WidgetEventResponse,
  WidgetId,
  WidgetState,
} from "../../platform/renderer/types.ts";
import type {
  EditingPresentation,
  EditingRequest,
} from "../../platform/renderer/editing-contract.ts";
import type { EditingSessionId } from "./editing-session-contract.ts";
import type {
  WindowFrameCommand,
  WindowFrameProjectionState,
  WindowFrameRect,
} from "../../platform/renderer/window-frame-contract.ts";
import { flagLog } from "../../platform/perf-debug.ts";
import {
  computed,
  effect,
  root,
  signal,
  untrack,
  type Dispose as SignalDispose,
} from "../../std/signal.ts";
import type { Dispose, StatePatch, WidgetRoot, WindowKeyInfo } from "../widget-kernel.ts";
import { attachRemoteRoot, WidgetNode } from "../widget-kernel.ts";
import type { MountedWindowStateTransition } from "./mounted-window-state.ts";
import type { TextEditState } from "./text-editing.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { windowSystem, type Window, type WorkerToolbarState } from "./widgets/window.ts";
import { Widget, runEditOperation, type EditOperation } from "./widgets/widget.ts";
import { menuHasOpenHandler, menuOpening, watchMenu, type Menu } from "./menu-tree.ts";
import { paletteSearchNeeded, paletteSearchPicked, type PaletteSearch } from "./palette-search.ts";
import { Command } from "../commands.ts";
import { windowFrameNode } from "./window-frame/frame-node.ts";
import { EDIT_OPERATIONS, claimsEditingKeys, editChords } from "./edit-operations.ts";
import { runObservedKeyHold, withKeyDispatchOrigin } from "./key-hold.ts";
import type { KeyInput } from "../../platform/keyboard.ts";
import {
  getRichTextDeclaredPolicy,
  registerRichTextPolicyObserver,
  type RichTextDeclaredPolicy,
} from "./rich-text-policy.ts";
import type {
  CodeEditorSelection,
  CodeEditorResult,
} from "../../platform/renderer/code-editor-contract.ts";
import type {
  RichTextState,
  RichTextTreeNode,
} from "../../platform/renderer/rich-text-contract.ts";
import {
  clearLocalDrawingCanvas,
  isLocalDrawingCanvas,
  registerRemoteCanvasTransfer,
  registerRemoteDrawingTarget,
} from "./remote-canvas-targets.ts";
import {
  APP_WORKER_DEBUG,
  wallMs,
  type ChildrenPatch,
  type FrameMirror,
  type RemoteFrameCommand,
  type RemoteWidgetCommand,
  type RouteEntry,
  type Unsequenced,
  type WindowRef,
  type WorkerMessage,
  type WorkerPatch,
  type MirroredCommand,
  type MirroredMenu,
  type WindowChromeMirror,
  type WorkerCodeEditorHistoryState,
} from "./app-worker-protocol.ts";

function menuMirror(menu: Menu, tokenFor: (menu: Menu) => number): MirroredMenu {
  return {
    token: tokenFor(menu),
    text: menu.getText(),
    icon: menu.getIcon(),
    trailingIcon: menu.getTrailingIcon(),
    enabled: menu.isEnabled(),
    checked: menu.isChecked(),
    indicator: menu.getIndicator(),
    hint: menu.getShortcutHint(),
    separator: menu.isSeparator(),
    header: menu.isHeader(),
    visible: menu.isVisible(),
    inPalette: menu.isInCommandPalette(),
    opens: menuHasOpenHandler(menu),
    children: menu.items().map((child) => menuMirror(child, tokenFor)),
  };
}

function commandMirror(command: Command, tokenFor: (menu: Menu) => number): MirroredCommand {
  return {
    id: command.id,
    label: command.getLabel(),
    icon: command.getIcon(),
    group: command.getGroup(),
    tooltip: command.getTooltip(),
    chords: command.getShortcuts(),
    enabled: command.isEnabled(),
    checked: command.isChecked(),
    indicator: command.getIndicator(),
    children: command.getChildren().map((child) => commandMirror(child, tokenFor)),
    menu: command.getSubmenu()
      ? menuMirror(
          requiredValue(command.getSubmenu(), "remote-root.ts: expected command.getSubmenu()"),
          tokenFor,
        )
      : null,
  };
}

const REMOTE_FRAME_COMMANDS: ReadonlySet<WindowFrameCommand["type"]> = new Set([
  "set-title",
  "set-geometry",
  "set-body-size",
  "activate",
  "move-to",
  "detach",
  "set-appearance",
  "set-carried",
]);

const PATCH_AREAS = [
  "children",
  "layout",
  "paint",
  "content",
  "control",
  "semantics",
  "interactions",
] as const;

const WORKER_EDIT_COMMANDS: Readonly<Record<EditOperation, { label: string; icon: string }>> = {
  undo: { label: "Undo", icon: "undo" },
  redo: { label: "Redo", icon: "redo" },
  cut: { label: "Cut", icon: "cut" },
  copy: { label: "Copy", icon: "copy" },
  paste: { label: "Paste", icon: "clipboard" },
  "select-all": { label: "Select All", icon: "square-dashed-cursor" },
};

const WORKER_EDIT_COMMAND_IDS: ReadonlySet<string> = new Set(
  EDIT_OPERATIONS.map((operation) => `edit.${operation}`),
);

const HISTORY_OPERATIONS: readonly EditOperation[] = ["undo", "redo"];

/** What the root posts with; the runtime stamps `seq` and sends. */
export type RemotePost = (message: Unsequenced<WorkerMessage>, transfer?: ArrayBuffer[]) => number;

export interface RemoteRootOptions {
  readonly window: WindowRef;
  readonly post: RemotePost;
  readonly mirror: FrameMirror;
  /** A worker-only, synchronous round trip to main for live geometry. */
  readonly measure: (
    command: Extract<RenderCommand, { type: "measure" | "measure-layout" }>,
  ) => RenderResult;
  /** Optional synchronous round trip to main for binary/JSON renderer reads
   *  (`CanvasDrawing` readPixels/decodeImage/encodePng, `VectorCanvas.measureNode`,
   *  and `CodeEditor` live queries). */
  readonly syncCommand?: (command: RemoteWidgetCommand, initialBytes?: number) => RenderResult;
  /** Optional synchronous live frame read for `Window.sizeToContent()` after
   *  `set-geometry` / `set-body-size`. */
  readonly syncFrameRead?: () => WindowFrameRect | null;
  /** What the worker's host supplies its widgets (widget state over the
   *  worker's mirrored storage). Absent: none. */
  readonly hostServices?: UiHostServices;
  /** The worker-side UI environment (assets, scheduler, overlay mounting,
   *  retirement) so `environmentOf(widget)` resolves inside a worker app. */
  readonly environment?: UiEnvironment;
  /** True for a floating overlay root (menu, popover, listbox, tooltip)
   *  mounted via `environment.mount()` rather than a window frame. */
  readonly overlay?: boolean;
  /** Whether the worker's `WebView` widgets should emit content state for main
   *  to realize (always true when main's ShadowTree owns WebView realization). */
  readonly nativeWebContent?: boolean;
}

const stopsPropagation = (response: WidgetEventResponse): boolean =>
  response.type === "stop-propagation" ||
  response.type === "consume" ||
  response.type === "rich-text-paste" ||
  response.type === "rich-text-url-policy" ||
  response.type === "file-drag-start" ||
  response.type === "file-drop-over";

function stronger(current: WidgetEventResponse, next: unknown): WidgetEventResponse {
  if (!isWidgetEventResponse(next) || next.type === "ignored") return current;
  if (current.type === "ignored") return next;
  if (current.type === next.type) return current;
  return { type: "consume" };
}

export class RemoteRoot implements WidgetRoot {
  readonly environment: UiEnvironment | undefined;
  readonly hostServices: UiHostServices | undefined;
  readonly renderer: { readonly nativeWebContent?: boolean };
  readonly window: WindowRef;
  readonly #overlay: boolean;
  readonly #post: RemotePost;
  readonly #measure: RemoteRootOptions["measure"];
  readonly #syncCommand: RemoteRootOptions["syncCommand"];
  readonly #syncFrameRead: RemoteRootOptions["syncFrameRead"];
  #content: WidgetNode;
  #window: Window | null;
  #frame: WidgetNode;
  #frameOnly = new Set<WidgetId>();
  #toolbarRoots = new Set<WidgetId>();
  #chromeStop: SignalDispose | null = null;
  #chromeIntentStop: Dispose | null = null;
  #chromeScheduled = false;
  #menuStops: SignalDispose[] = [];
  #nextMenuToken = 0;
  #menuTokens = new WeakMap<Menu, number>();
  #menusByToken = new Map<number, Menu>();
  #mirror: FrameMirror;
  #controlRevision = 0;
  #childrenSources = new Map<WidgetId, WidgetNode>();
  /** Main applies and flushes each batch of patches on its own. */
  #batches = 0;
  #coalesced = new Map<string, RenderPatch>();
  #ordered: RenderPatch[] = [];
  #knownGenerations = new Map<WidgetId, number>();
  // Only the last flush's snapshots: a matching follow-up state patch is
  // redundant. Any later divergence queues before the next flush clears it.
  #snapshotStates = new Map<WidgetId, RenderSnapshot["state"]>();
  #scheduled = false;
  #flushing = false;
  #stopped = false;
  #detach: Dispose | null = null;
  #readyWaiters = new Map<number, Array<() => void>>();
  #pendingCommandResults = new Map<number, (result: RenderResult) => void>();
  #pendingRichTextTasks = new Map<
    number,
    { readonly resolve: (value: unknown) => void; readonly reject: (error: Error) => void }
  >();
  #policyObserverStop: Dispose | null = null;
  #editCommandsStop: Dispose | null = null;
  readonly #focusedId = signal<WidgetId | null>(null);
  #lastEditTakersKey = "";
  #deliveringRichTextTab = false;
  #codeSelections = new Map<WidgetId, CodeEditorSelection>();
  #codeHistory = new Map<WidgetId, WorkerCodeEditorHistoryState>();
  #editingSessions = new Map<WidgetId, EditingSessionId>();
  #paletteSearchIds = new WeakMap<PaletteSearch, number>();
  #paletteSearchesById = new Map<number, PaletteSearch>();
  #nextPaletteSearchId = 0;
  #frameGeometryDirty = false;
  #lastSeq = 0;
  /** The highest patches `seq` main has applied: readiness asked after it
   *  settles at once instead of waiting for an ack that never comes. */
  #lastAcked = 0;

  constructor(content: WidgetNode, options: RemoteRootOptions) {
    this.window = options.window;
    this.#overlay = options.overlay === true;
    this.#post = options.post;
    this.#measure = options.measure;
    this.#syncCommand = options.syncCommand;
    this.#syncFrameRead = options.syncFrameRead;
    this.#mirror = options.mirror;
    this.hostServices = options.hostServices;
    this.environment = options.environment;
    this.renderer = Object.freeze(
      options.nativeWebContent !== false ? { nativeWebContent: true } : {},
    );
    this.#content = content;
    if (this.#overlay) {
      this.#window = null;
      this.#frame = content;
    } else {
      this.#window = content as Window;
      this.#frame = windowFrameNode(this.#window);
      const markFrameOnly = (node: WidgetNode): void => {
        if (node === content) return;
        this.#frameOnly.add(node.id);
        for (const child of node.childNodes) markFrameOnly(child);
      };
      markFrameOnly(this.#frame);
    }
  }

  /** The worker's id for the content root, which main maps to its real Window. */
  get contentId(): WidgetId {
    return this.#content.id;
  }

  /** The id of the worker's own (never rendered) frame node. */
  get frameId(): WidgetId {
    return this.#frame.id;
  }

  /** Attach the frame tree; the first flush carries the content snapshot. */
  attach(): void {
    if (this.#detach) throw new Error("remote root is already attached");
    if (this.#window) windowSystem(this.#window).enableWorkerToolbar();
    // The mount: main holds the real Window (or overlay Surface) already, so
    // its content is what crosses, as a children patch of the content root.
    // Queued before the attach, whose host-service hooks may queue patches for
    // those nodes: the patch that introduces them must cross first.
    this.queueChildren(this.#content);
    this.queue({
      type: "layout",
      id: this.#content.id,
      changes: { ...widgetKernel(this.#content).state.layout },
    });
    this.queue({
      type: "paint",
      id: this.#content.id,
      changes: { ...widgetKernel(this.#content).state.paint },
    });
    this.queue({
      type: "content",
      id: this.#content.id,
      changes: { ...widgetKernel(this.#content).state.content },
    });
    this.queue({
      type: "semantics",
      id: this.#content.id,
      changes: { ...widgetKernel(this.#content).state.semantics },
    });
    this.queue({
      type: "interactions",
      id: this.#content.id,
      changes: { ...widgetKernel(this.#content).state.interactions },
    });
    this.#detach = attachRemoteRoot(this.#frame, this);
    this.#policyObserverStop = registerRichTextPolicyObserver(this, (node, policy) => {
      if (this.#stopped || this.#isFrameOnly(node.id)) return;
      this.flush();
      this.#post({ kind: "rich-text-policy", window: this.window, id: node.id, policy });
    });
    const win = this.#window;
    if (!win) return;
    this.#editCommandsStop = this.#installWorkerEditCommands(win);
    this.#chromeStop = root((dispose) => {
      effect(() => {
        win
          .commands()
          .filter((command) => !WORKER_EDIT_COMMAND_IDS.has(command.id))
          .forEach((command) => commandMirror(command, (menu) => this.#tokenForMenu(menu)));
        win.getTitleCommands();
        windowSystem(win).toolbarDeclaration();
        windowSystem(win).toolbarVisible();
        for (const item of win.toolbarItems()) {
          item.getLabel();
          item.getIcon();
          item.getContent();
        }
        windowSystem(win).syncWorkerToolbarContent();
        this.#scheduleChrome();
      });
      return dispose;
    });
    this.#chromeIntentStop = windowSystem(win).bindWorkerChromeIntent((intent) => {
      this.#sendChrome();
      this.#post({ kind: "window-intent", window: this.window, intent });
    });
  }

  applyToolbarState(state: WorkerToolbarState): void {
    if (this.#window) windowSystem(this.#window).applyWorkerToolbarState(state);
  }

  #scheduleChrome(): void {
    if (this.#chromeScheduled || this.#stopped) return;
    this.#chromeScheduled = true;
    queueMicrotask(() => {
      this.#chromeScheduled = false;
      this.#sendChrome();
    });
  }

  #tokenForMenu(menu: Menu): number {
    let token = this.#menuTokens.get(menu);
    if (token === undefined) this.#menuTokens.set(menu, (token = ++this.#nextMenuToken));
    this.#menusByToken.set(token, menu);
    return token;
  }

  #sendChrome(): void {
    const win = this.#window;
    if (this.#stopped || !win) return;
    this.#menusByToken.clear();
    for (const stop of this.#menuStops.splice(0)) stop();
    const menus = new Set<Menu>();
    const visitMenu = (menu: Menu): void => {
      if (menus.has(menu)) return;
      menus.add(menu);
      for (const child of menu.items()) visitMenu(child);
    };
    const visitCommand = (command: Command): void => {
      const menu = command.getSubmenu();
      if (menu) visitMenu(menu);
      for (const child of command.getChildren()) visitCommand(child);
    };
    const commands = win.commands().filter((command) => !WORKER_EDIT_COMMAND_IDS.has(command.id));
    for (const command of commands) visitCommand(command);
    for (const menu of menus)
      this.#menuStops.push(
        watchMenu(menu, () => {
          this.#scheduleChrome();
        }),
      );
    const toolbar = windowSystem(win).toolbarDeclaration();
    this.#toolbarRoots.clear();
    const items = win.toolbarItems().map((item) => {
      const content = item.getContent();
      if (content) this.#toolbarRoots.add(content.id);
      const generations: Array<readonly [WidgetId, number]> = [];
      const collect = (node: WidgetNode): void => {
        generations.push([node.id, node._attachmentGeneration]);
        for (const child of node.childNodes) collect(child);
      };
      if (content) collect(content);
      return {
        id: item.id,
        label: item.getLabel(),
        icon: item.getIcon(),
        content: content ? widgetKernel(content).snapshot() : null,
        generations,
      };
    });
    const paletteSearches = windowSystem(win)
      .paletteSearches()
      .map((search) => {
        let id = this.#paletteSearchIds.get(search);
        if (id === undefined) {
          id = ++this.#nextPaletteSearchId;
          this.#paletteSearchIds.set(search, id);
          this.#paletteSearchesById.set(id, search);
        }
        return {
          id,
          prefix: search.getPrefix(),
          placeholder: search.getPlaceholder(),
          items: search.getItems(),
          empty: search.getEmpty(),
        };
      });
    const mirror: WindowChromeMirror = {
      commands: commands.map((command) =>
        commandMirror(command, (menu) => this.#tokenForMenu(menu)),
      ),
      titleCommands: win.getTitleCommands(),
      toolbar,
      toolbarVisible: windowSystem(win).toolbarVisible(),
      items,
      ...(paletteSearches.length > 0 ? { paletteSearches } : {}),
    };
    this.#post({
      kind: "window-chrome",
      window: this.window,
      mirror,
      controlRevision: this.#controlRevision,
    });
  }

  runCommand(path: readonly string[]): boolean {
    if (!this.#window) return false;
    let command = this.#window.command(path[0] ?? "");
    for (const id of path.slice(1))
      command = command?.getChildren().find((child) => child.id === id) ?? null;
    if (!command) {
      flagLog(APP_WORKER_DEBUG, "apps-worker", "stale command run", path.join("/"));
      return false;
    }
    return command.run();
  }

  menuEvent(kind: "menu-open" | "menu-pick", token: number): boolean {
    const menu = this.#menusByToken.get(token);
    if (!menu) {
      flagLog(APP_WORKER_DEBUG, "apps-worker", "stale menu event", token);
      return false;
    }
    if (kind === "menu-open") menuOpening(menu);
    else menu.click();
    this.#scheduleChrome();
    return true;
  }

  paletteSearchNeeded(searchId: number): boolean {
    const search = this.#paletteSearchesById.get(searchId);
    if (!search) return false;
    paletteSearchNeeded(search);
    this.#scheduleChrome();
    return true;
  }

  paletteSearchPick(searchId: number, itemId: string): boolean {
    const search = this.#paletteSearchesById.get(searchId);
    if (!search) return false;
    paletteSearchPicked(search, itemId);
    return true;
  }

  #installWorkerEditCommands(win: Window): Dispose {
    const stops: Dispose[] = [];
    const added: Command[] = [];
    const computeTakers = () => {
      const takers = new Map<EditOperation, Widget | "history">();
      const childOps: EditOperation[] = [];
      const closed = new Set<EditOperation>();
      let childClaimsEditingKeys = false;
      const visit = (widget: Widget, isChild: boolean): void => {
        const declared = widget.getEditOperations();
        for (const operation of EDIT_OPERATIONS) {
          if (!takers.has(operation) && !closed.has(operation) && declared.includes(operation)) {
            takers.set(operation, widget);
            if (isChild) childOps.push(operation);
          }
        }
        if (claimsEditingKeys(widget)) {
          if (isChild) childClaimsEditingKeys = true;
          for (const operation of HISTORY_OPERATIONS) closed.add(operation);
        }
      };
      const focusedId = this.#focusedId.get();
      let node = focusedId === null ? null : this.#find(focusedId);
      if (node && node.lifecycle !== "mounted") node = null;
      for (let at = node; at && at !== win; at = at.parent) {
        if (at instanceof Widget) visit(at, true);
      }
      visit(win, false);
      const history = win.getUndoHistory();
      if (history) {
        if (!takers.has("undo") && !closed.has("undo") && history.canUndo())
          takers.set("undo", "history");
        if (!takers.has("redo") && !closed.has("redo") && history.canRedo())
          takers.set("redo", "history");
      }
      return {
        takers,
        focusedId: node ? node.id : null,
        childOps,
        childClaimsEditingKeys,
      };
    };
    root((dispose) => {
      stops.push(dispose);
      const state = computed(computeTakers);
      for (const operation of EDIT_OPERATIONS) {
        const id = `edit.${operation}`;
        if (win.command(id)) continue;
        const { label, icon } = WORKER_EDIT_COMMANDS[operation];
        const chords = editChords(operation);
        const command = new Command(id, label)
          .icon(icon)
          .group("Edit")
          .shortcut(chords[0] ?? null, ...chords.slice(1))
          .onRun(() => {
            const taker = untrack(() => state.get().takers.get(operation));
            if (taker === "history") {
              const history = untrack(() => win.getUndoHistory());
              if (operation === "undo") history?.undo();
              else if (operation === "redo") history?.redo();
            } else if (taker) {
              runEditOperation(taker, operation);
            }
          });
        effect(() => {
          command.enabled(state.get().takers.has(operation));
        });
        windowSystem(win).addCommand(command, { listenKeys: false });
        added.push(command);
      }
      effect(() => {
        const { focusedId, childOps, childClaimsEditingKeys } = state.get();
        const key = `${String(focusedId)}:${childClaimsEditingKeys ? "1" : "0"}:${childOps.join(",")}`;
        if (key === this.#lastEditTakersKey) return;
        this.#lastEditTakersKey = key;
        if (!this.#stopped) {
          this.#post({
            kind: "edit-takers",
            window: this.window,
            focusedId,
            operations: childOps,
            claimsEditingKeys: childClaimsEditingKeys,
          });
        }
      });
    });
    return () => {
      for (const stop of stops.splice(0)) stop();
      for (const command of added) {
        if (win.command(command.id) === command) win.removeCommand(command.id);
      }
    };
  }

  dispose(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#policyObserverStop?.();
    this.#policyObserverStop = null;
    this.#editCommandsStop?.();
    this.#editCommandsStop = null;
    this.#chromeStop?.();
    this.#chromeIntentStop?.();
    for (const stop of this.#menuStops.splice(0)) stop();
    this.#coalesced.clear();
    this.#ordered = [];
    this.#childrenSources.clear();
    this.#knownGenerations.clear();
    this.#snapshotStates.clear();
    for (const waiters of this.#readyWaiters.values()) for (const resolve of waiters) resolve();
    this.#readyWaiters.clear();
    for (const resolve of this.#pendingCommandResults.values()) resolve({ type: "none" });
    this.#pendingCommandResults.clear();
    for (const pending of this.#pendingRichTextTasks.values())
      pending.reject(new Error("RichTextEditor retired"));
    this.#pendingRichTextTasks.clear();
    this.#codeSelections.clear();
    this.#codeHistory.clear();
    this.#editingSessions.clear();
    this.#paletteSearchesById.clear();
    this.#detach?.();
    this.#detach = null;
  }

  get stopped(): boolean {
    return this.#stopped;
  }

  // ── Mirrors main keeps current ──────────────────────────────────────

  applyFrameMirror(mirror: FrameMirror): void {
    const previous = this.#mirror;
    this.#mirror = mirror;
    this.#frameGeometryDirty = false;
    if (previous.revision !== mirror.revision || previous.state !== mirror.state)
      this.#frame._publishWindowFrameState(mirror.revision);
  }

  /** Accepted control state from main's controllers (§ 4.5): written
   *  without queuing a patch, so nothing echoes. */
  applyControl(
    changes: readonly {
      readonly id: WidgetId;
      readonly control: Partial<WidgetState["control"]>;
    }[],
    revision: number,
  ): void {
    this.#controlRevision = Math.max(this.#controlRevision, revision);
    for (const change of changes) {
      const node = this.#find(change.id);
      if (!node) continue;
      widgetKernel(node).updateControlFromRenderer(change.control);
    }
  }

  /** Main applied the batch posted as `seq`: readiness waiters settle. */
  acked(seq: number): void {
    if (seq > this.#lastAcked) this.#lastAcked = seq;
    for (const [waited, waiters] of this.#readyWaiters) {
      if (waited > seq) continue;
      this.#readyWaiters.delete(waited);
      for (const resolve of waiters) resolve();
    }
  }

  /** Main answered an asynchronous widget command (e.g. VectorCanvas rasterize or print). */
  deliverResult(to: number, result: RenderResult): boolean {
    const resolve = this.#pendingCommandResults.get(to);
    if (!resolve) return false;
    this.#pendingCommandResults.delete(to);
    resolve(result);
    return true;
  }

  /** Main settled an async RichTextEditor task command. */
  deliverRichTextTaskResult(
    to: number,
    outcome:
      | { readonly ok: true; readonly value: unknown }
      | { readonly ok: false; readonly error: string },
  ): boolean {
    const pending = this.#pendingRichTextTasks.get(to);
    if (!pending) return false;
    this.#pendingRichTextTasks.delete(to);
    if (outcome.ok) pending.resolve(outcome.value);
    else pending.reject(new Error(outcome.error));
    return true;
  }

  /** Main's focus scope moved focus inside this window. */
  applyFocusOwner(id: WidgetId | null): void {
    if (this.#stopped) return;
    this.#focusedId.set(id);
  }

  /** Main's CodeEditor undo/redo state updated (pushed before code-editor-change). */
  applyCodeEditorHistory(id: WidgetId, state: WorkerCodeEditorHistoryState): void {
    if (this.#stopped) return;
    this.#codeHistory.set(id, state);
  }

  /** A key the window led, as main's Window heard it. */
  deliverWindowKey(sample: WindowKeyInfo): WidgetEventResponse {
    const handler = this.#frame._windowKeyHandler();
    if (!handler) return { type: "ignored" };
    return handler(sample) ?? { type: "ignored" };
  }

  /** An event main's kernel dispatched, propagated along this tree (§ 2.2):
   *  capture root → target, then bubble target → root, as `MountedRoot`
   *  does. Rejected when the route no longer describes the tree (§ 3). */
  deliverEvent(
    event: WidgetEvent,
    route: readonly RouteEntry[],
    keyHoldId?: number,
  ): WidgetEventResponse {
    const answerDefault = (): WidgetEventResponse => {
      if (keyHoldId !== undefined && !this.#stopped) {
        this.#post({
          kind: "key-hold-answer",
          window: this.window,
          holdId: keyHoldId,
          verdict: "default",
        });
      }
      return { type: "ignored" };
    };
    if (this.#stopped || route.length === 0) return answerDefault();
    const path: WidgetNode[] = [];
    const target = this.#find(event.id);
    if (!target || target.lifecycle !== "mounted") return answerDefault();
    if (event.type === "code-editor-selection") {
      this.#codeSelections.set(event.id, event.selection);
    } else if (event.type === "code-editor-chrome") {
      this.#editingSessions.set(event.id, event.chrome.session);
    }
    const edited =
      event.type === "code-editor-change" || event.type === "code-editor-breakpoints-moved";
    if (edited) {
      // Made in a document (or on breakpoints) the program has replaced since;
      // main drops it too when the program's own reaches it.
      const state = widgetKernel(target).state.content.codeEditor;
      if (
        (event.documentWrites ?? Infinity) < (state?.documentWrites ?? 0) ||
        (event.type === "code-editor-breakpoints-moved" &&
          (event.breakpointWrites ?? Infinity) < (state?.breakpointWrites ?? 0))
      )
        return answerDefault();
    }
    for (let current: WidgetNode | null = target; current; current = current.parent) {
      path.push(current);
      if (
        current === (this.#content as unknown as WidgetNode) ||
        this.#toolbarRoots.has(current.id)
      )
        break;
    }
    // An edit is the editor's text now, wherever the program has moved the
    // editor since: dropped, the program would save less than the user sees.
    if (edited)
      route = path
        .map((node) => ({ id: node.id, generation: node._attachmentGeneration }))
        .reverse();
    // The route is root first; the path target first.
    if (path.length !== route.length) return answerDefault();
    for (let index = 0; index < path.length; index++) {
      const node = path[index];
      const entry = route[route.length - 1 - index];
      if (!node || !entry) return answerDefault();
      if (node.id !== entry.id || node._attachmentGeneration !== entry.generation)
        return answerDefault();
    }
    const isCurrent = (): boolean => {
      if (this.#stopped || target.lifecycle !== "mounted") return false;
      let current: WidgetNode | null = target;
      for (let index = 0; index < path.length; index++) {
        const expected = path[index];
        const entry = route[route.length - 1 - index];
        if (!expected || !entry) return false;
        if (current !== expected || current.lifecycle !== "mounted") return false;
        if (current._attachmentGeneration !== entry.generation) return false;
        current = current.parent;
      }
      return true;
    };
    const richTextTab =
      event.type === "key" &&
      target.kind === "rich-text-editor" &&
      event.kind === "down" &&
      event.key === "Tab" &&
      !event.composing &&
      !event.modifiers.ctrl &&
      !event.modifiers.meta &&
      !event.modifiers.alt;
    const previousRichTextTab = this.#deliveringRichTextTab;
    if (richTextTab) this.#deliveringRichTextTab = true;
    const dispatch = (): WidgetEventResponse => {
      let response: WidgetEventResponse = { type: "ignored" };
      for (let index = path.length - 1; index >= 0; index--) {
        if (!isCurrent()) return response;
        const node = path[index];
        if (!node) return response;
        response = stronger(
          response,
          withKeyDispatchOrigin(
            node === (this.#content as unknown as WidgetNode) ? "window" : "widget",
            () => node._dispatch(event, "capture", isCurrent),
          ),
        );
        if (stopsPropagation(response)) return response;
      }
      const bubblePath =
        event.type === "pointer" && (event.phase === "enter" || event.phase === "leave")
          ? path.slice(0, 1)
          : path;
      for (const node of bubblePath) {
        if (!isCurrent()) return response;
        response = stronger(
          response,
          withKeyDispatchOrigin(
            node === (this.#content as unknown as WidgetNode) ? "window" : "widget",
            () => node._dispatch(event, "bubble", isCurrent),
          ),
        );
        if (stopsPropagation(response)) return response;
      }
      return response;
    };
    try {
      if (keyHoldId !== undefined && event.type === "key") {
        const sample: KeyInput = {
          kind: event.kind,
          key: event.key,
          code: event.code,
          keyCode: event.keyCode ?? 0,
          location: event.location ?? 0,
          repeat: event.repeat,
          shift: event.modifiers.shift,
          alt: event.modifiers.alt,
          ctrl: event.modifiers.ctrl,
          meta: event.modifiers.meta,
          inText: false,
          composing: event.composing,
          preventDefault() {},
          consume() {},
        };
        return runObservedKeyHold(
          sample,
          dispatch,
          (res) => res.type === "prevent-default" || res.type === "consume",
          (verdict) => {
            if (this.#stopped) return;
            this.flush();
            this.#post({
              kind: "key-hold-answer",
              window: this.window,
              holdId: keyHoldId,
              verdict,
            });
          },
        );
      }
      if (keyHoldId !== undefined) answerDefault();
      return dispatch();
    } finally {
      this.#deliveringRichTextTab = previousRichTextTab;
    }
  }

  #find(id: WidgetId): WidgetNode | null {
    return this.#nodesById.get(id) ?? null;
  }

  /** Where the widget is among the app's own classes, or null when it is gone. */
  describeWidget(id: WidgetId): readonly WidgetStep[] | null {
    const node = this.#find(id);
    return node ? widgetSteps(node) : null;
  }

  #isFrameOnly(id: WidgetId): boolean {
    const node = this.#find(id);
    if (!node) return this.#frameOnly.has(id);
    for (let current: WidgetNode | null = node; current; current = current.parent) {
      if (current === this.#content || this.#toolbarRoots.has(current.id)) return false;
      if (current === this.#frame) return true;
    }
    return false;
  }

  // The same id index MountedRoot keeps (#2000), maintained by the kernel's
  // setRoot/dispose through these three methods.
  readonly #nodesById = new Map<WidgetId, WidgetNode>();

  indexNode(node: WidgetNode): void {
    this.#nodesById.set(node.id, node);
  }

  unindexNode(node: WidgetNode): void {
    if (this.#nodesById.get(node.id) === node) {
      this.#nodesById.delete(node.id);
      clearLocalDrawingCanvas(this.window, node.id);
    }
  }

  unindexSubtree(node: WidgetNode): void {
    if (this.#nodesById.get(node.id) !== node) return;
    this.unindexNode(node);
    for (const child of node.childNodes) this.unindexSubtree(child);
  }

  // ── WidgetRoot ──────────────────────────────────────────────────────

  queueChildren(parent: WidgetNode): void {
    if (this.#stopped) return;
    if (this.#isFrameOnly(parent.id)) {
      if (this.#toolbarRoots.size) this.#scheduleChrome();
      return;
    }
    this.#childrenSources.set(parent.id, parent);
    this.#coalesced.set(`${String(parent.id)}:children`, {
      type: "children",
      id: parent.id,
      children: [],
    });
    this.#schedule();
  }

  queue(patch: RenderPatch): void {
    if (this.#stopped || this.#isFrameOnly(patch.id)) return;
    if (patch.type === "dispose") {
      this.#knownGenerations.delete(patch.id);
      this.#snapshotStates.delete(patch.id);
      this.#childrenSources.delete(patch.id);
      this.#codeSelections.delete(patch.id);
      this.#codeHistory.delete(patch.id);
      this.#editingSessions.delete(patch.id);
      // The patch vocabulary is fixed: remove this node's coalesced entries
      // directly instead of scanning the entire map for every disposed tile.
      for (const area of PATCH_AREAS) this.#coalesced.delete(`${String(patch.id)}:${area}`);
      // A preceding release remains ordered. Main treats it as a no-op, and
      // dropping it here would require a per-dispose scan of #ordered.
      this.#ordered.push(patch);
    } else if (patch.type === "children") {
      this.#coalesced.set(`${String(patch.id)}:children`, patch);
    } else if (patch.type === "release") {
      this.#ordered.push(patch);
    } else {
      const key = `${String(patch.id)}:${patch.type}`;
      const state = this.#snapshotStates.get(patch.id);
      if (
        !this.#coalesced.has(key) &&
        state &&
        Object.entries(patch.changes).every(([key, value]) => {
          const previous = (state[patch.type] as Record<string, unknown>)[key];
          if (Object.is(previous, value)) return true;
          if (typeof previous !== "object" || typeof value !== "object") return false;
          try {
            // WidgetState areas contain plain value data. Serialization may
            // miss an equality when key order differs, but must not hide a
            // real change; non-plain objects do not belong in this protocol.
            return JSON.stringify(previous) === JSON.stringify(value);
          } catch {
            return false;
          }
        })
      )
        return;
      const previous = this.#coalesced.get(key);
      this.#coalesced.set(
        key,
        previous && previous.type === patch.type
          ? ({ ...patch, changes: { ...previous.changes, ...patch.changes } } as RenderPatch)
          : patch,
      );
    }
    this.#schedule();
  }

  #schedule(): void {
    if (this.#flushing || this.#scheduled) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      this.flush();
    });
  }

  get batches(): number {
    return this.#batches;
  }

  flush(): void {
    if (this.#stopped || this.#flushing) return;
    if (!this.#coalesced.size && !this.#ordered.length) return;
    this.#flushing = true;
    try {
      const coalesced = this.#coalesced;
      const ordered = this.#ordered;
      this.#coalesced = new Map();
      this.#ordered = [];
      this.#snapshotStates = new Map();
      const batch: WorkerPatch[] = [];
      const pendingPolicies: Array<readonly [WidgetId, RichTextDeclaredPolicy]> = [];
      for (const patch of coalesced.values()) {
        if (patch.type !== "children") {
          batch.push(patch);
          continue;
        }
        const parent = this.#childrenSources.get(patch.id);
        this.#childrenSources.delete(patch.id);
        if (!parent || parent.lifecycle === "disposed" || parent._root !== this) continue;
        // The parent's own generation rides along: the content root's is
        // in no snapshot (it is the frame's child), and a route starts there.
        const generations: Array<readonly [WidgetId, number]> = [
          [parent.id, parent._attachmentGeneration],
        ];
        const collect = (node: WidgetNode): void => {
          generations.push([node.id, node._attachmentGeneration]);
          this.#knownGenerations.set(node.id, node._attachmentGeneration);
          if (node.kind === "rich-text-editor") {
            const policy = getRichTextDeclaredPolicy(node);
            if (policy) pendingPolicies.push([node.id, policy]);
          }
          for (const child of node.childNodes) collect(child);
        };
        const childEntries = parent.childNodes.map((child) => {
          const known = this.#knownGenerations.get(child.id) === child._attachmentGeneration;
          if (known) {
            generations.push([child.id, child._attachmentGeneration]);
            return { id: child.id };
          }
          collect(child);
          const snapshot = widgetKernel(child).snapshot();
          const remember = (node: RenderSnapshot): void => {
            this.#snapshotStates.set(node.id, node.state);
            for (const descendant of node.children) remember(descendant);
          };
          remember(snapshot);
          return snapshot;
        });
        const children: ChildrenPatch = {
          type: "children",
          id: patch.id,
          children: childEntries,
          generations,
        };
        batch.push(children);
      }
      let disposals: number[] = [];
      const flushDisposals = (): void => {
        if (disposals.length)
          batch.push({ type: "dispose-many", ids: Float64Array.from(disposals) });
        disposals = [];
      };
      for (const patch of ordered) {
        if (patch.type === "dispose") disposals.push(patch.id);
        else {
          flushDisposals();
          batch.push(patch as Exclude<RenderPatch, { type: "children" }>);
        }
      }
      flushDisposals();
      if (!batch.length) return;
      const bulkDebug = debugFlag("yore.apps.patchBulkDebug");
      const workerDebug = debugFlag(APP_WORKER_DEBUG);
      const summary =
        bulkDebug || workerDebug
          ? {
              patches: batch.length,
              snapshots: batch.reduce(
                (count, patch) =>
                  count +
                  (patch.type === "children"
                    ? patch.children.filter((child) => "kind" in child).length
                    : 0),
                0,
              ),
              references: batch.reduce(
                (count, patch) =>
                  count +
                  (patch.type === "children"
                    ? patch.children.filter((child) => !("kind" in child)).length
                    : 0),
                0,
              ),
              disposals: batch.reduce(
                (count, patch) => count + (patch.type === "dispose-many" ? patch.ids.length : 0),
                0,
              ),
              types: batch.reduce<Record<string, number>>((counts, patch) => {
                counts[patch.type] = (counts[patch.type] ?? 0) + 1;
                return counts;
              }, {}),
            }
          : null;
      // Deliver declared RichTextEditor policies BEFORE the patches that
      // realize those nodes so initial HTML admission sees them synchronously.
      for (const [id, policy] of pendingPolicies) {
        this.#post({ kind: "rich-text-policy", window: this.window, id, policy });
      }
      const seq = this.#post(
        {
          kind: "patches",
          window: this.window,
          batch,
          controlRevision: this.#controlRevision,
          sent: wallMs(),
        },
        batch.flatMap((patch) =>
          patch.type === "dispose-many" ? [patch.ids.buffer as ArrayBuffer] : [],
        ),
      );
      if (bulkDebug)
        flagLog("yore.apps.patchBulkDebug", "apps-patch", "worker batch", seq, summary);
      this.#lastSeq = seq;
      this.#batches++;
      if (workerDebug) flagLog(APP_WORKER_DEBUG, "apps-worker", "worker patches", seq, summary);
    } finally {
      this.#flushing = false;
    }
  }

  /** Whether main asks for each next frame of a canvas drawn in a worker. */
  #displayPaced(): boolean {
    return !(this.environment?.services.selfPacedCanvases?.() ?? false);
  }

  command(command: RenderCommand): RenderResult {
    this.flush();
    if (this.#stopped) return { type: "none" };
    if (command.type === "window-frame") {
      const frame = command.command;
      if (frame.type === "read-frame") {
        if (this.#frameGeometryDirty && this.#syncFrameRead) {
          const live = this.#syncFrameRead();
          this.#frameGeometryDirty = false;
          if (live) {
            this.#mirror = { ...this.#mirror, frame: live };
            return { type: "window-frame", result: { type: "frame", frame: live } };
          }
        }
        return this.#mirror.frame
          ? { type: "window-frame", result: { type: "frame", frame: this.#mirror.frame } }
          : { type: "none" };
      }
      if (frame.type === "read-authored-geometry") return { type: "none" };
      if (!REMOTE_FRAME_COMMANDS.has(frame.type)) {
        flagLog(APP_WORKER_DEBUG, "apps-worker", "dropped frame command", frame.type);
        return { type: "none" };
      }
      if (frame.type === "set-geometry" || frame.type === "set-body-size") {
        this.#frameGeometryDirty = true;
      }
      this.#post({ kind: "frame", window: this.window, command: frame as RemoteFrameCommand });
      return { type: "none" };
    }
    if (this.#isFrameOnly(command.id)) return { type: "none" };
    if (command.type === "measure" || command.type === "measure-layout") {
      // A synchronous renderer read cannot answer from an unknown or stale
      // mirror: a first drag, window move, or scroll needs the live rect.
      // Return `{ type: "none" }` when unavailable — matching MountedRoot, so
      // `measure()`/`measureLayout()` still throw while soft callers like
      // `Tree.#layoutRect` degrade to `null`.
      const result = this.#measure(command);
      return result.type === "rect" ? result : { type: "none" };
    }
    if (command.type === "scroll-metrics" || command.type === "read-text-selection") {
      flagLog(APP_WORKER_DEBUG, "apps-worker", "unanswered read", command.type, command.id);
      return { type: "none" };
    }
    if (command.type === "canvas-surface") {
      if (command.action.type === "begin-drawing") {
        return {
          type: "canvas-drawing",
          target: registerRemoteDrawingTarget({
            window: this.window,
            id: command.id,
            width: command.action.width,
            height: command.action.height,
            displayPaced: this.#displayPaced(),
          }),
        };
      }
      if (command.action.type === "transfer-to-worker") {
        return {
          type: "canvas-transfer",
          transfer: registerRemoteCanvasTransfer({
            window: this.window,
            id: command.id,
            width: command.action.width,
            height: command.action.height,
            context: command.action.context,
            displayPaced: this.#displayPaced(),
          }),
        };
      }
      if (
        command.action.type === "worker-frame-committed" ||
        command.action.type === "drawing-picture"
      ) {
        if (isLocalDrawingCanvas(this.window, command.id)) {
          this.#post({ kind: "command", window: this.window, command });
        }
        return { type: "none" };
      }
      if (
        this.#syncCommand &&
        (command.action.type === "read-pixels" ||
          command.action.type === "decode-image" ||
          command.action.type === "encode-png")
      ) {
        const expected =
          command.action.type === "read-pixels"
            ? Math.max(
                65536,
                Math.max(0, Math.ceil(command.action.width)) *
                  Math.max(0, Math.ceil(command.action.height)) *
                  4,
              )
            : command.action.type === "encode-png"
              ? 262144
              : 256;
        return this.#syncCommand(command, expected);
      }
    }
    if (command.type === "vector-canvas") {
      if (command.action.type === "measure") {
        if (this.#syncCommand) return this.#syncCommand(command, 512);
        return { type: "vector-canvas-measure", bounds: null };
      }
      if (command.action.type === "rasterize") {
        const seq = this.#post({ kind: "command", window: this.window, command });
        const bytes = new Promise<Uint8Array>((resolve, reject) => {
          this.#pendingCommandResults.set(seq, (result) => {
            if (result.type === "canvas-bytes") resolve(result.bytes);
            else reject(new Error("VectorCanvas could not rasterize in app worker"));
          });
        });
        return { type: "vector-canvas-png", bytes };
      }
    }
    if (command.type === "print") {
      const seq = this.#post({ kind: "command", window: this.window, command });
      const value = new Promise<void>((resolve) => {
        this.#pendingCommandResults.set(seq, () => {
          resolve();
        });
      });
      return { type: "print-task", value };
    }
    if (command.type === "code-editor") {
      if (
        this.#syncCommand &&
        (command.action.type === "read-selection-range" ||
          command.action.type === "read-expression" ||
          command.action.type === "read-caret-bounds" ||
          command.action.type === "close-completion" ||
          command.action.type === "count-bookmarks")
      ) {
        const synced = this.#syncCommand(command, 4096);
        if (synced.type === "code-editor") return synced;
      }
      const read = this.#readCodeEditor(command.id, command.action.type);
      if (read) return { type: "code-editor", result: read };
      if (command.action.type === "set-document") this.#codeHistory.delete(command.id);
    }
    if (command.type === "rich-text") {
      return this.#richTextCommand(command);
    }
    if (command.type === "focus" && this.#window) {
      this.#focusedId.set(command.id);
    }
    const transfer =
      command.type === "web-view-post-message" && command.transfer.length
        ? [...command.transfer]
        : undefined;
    this.#post({ kind: "command", window: this.window, command }, transfer);
    return { type: "none" };
  }

  #richTextTask<T>(command: Extract<RenderCommand, { type: "rich-text" }>): Promise<T> {
    const seq = this.#post({ kind: "command", window: this.window, command });
    return new Promise<T>((resolve, reject) => {
      this.#pendingRichTextTasks.set(seq, {
        resolve: (value) => {
          resolve(value as T);
        },
        reject,
      });
    });
  }

  #richTextCommand(command: Extract<RenderCommand, { type: "rich-text" }>): RenderResult {
    switch (command.action.type) {
      // Async task actions (16):
      case "checkpoint-document":
        return {
          type: "rich-text",
          result: {
            type: "document-snapshot-task",
            value: this.#richTextTask<RichTextState>(command),
          },
        };
      case "apply-change":
        return {
          type: "rich-text",
          result: {
            type: "nullable-state-task",
            value: this.#richTextTask<RichTextState | null>(command),
          },
        };
      case "checkpoint-tree":
        return {
          type: "rich-text",
          result: {
            type: "tree-task",
            value: this.#richTextTask<RichTextTreeNode>(command),
          },
        };
      case "receive-over":
      case "replace-embed":
        return {
          type: "rich-text",
          result: {
            type: "nullable-string-task",
            value: this.#richTextTask<string | null>(command),
          },
        };
      case "export-pdf":
        return {
          type: "rich-text",
          result: {
            type: "bytes-task",
            value: this.#richTextTask<Uint8Array | ArrayBufferLike>(command).then((value) =>
              value instanceof Uint8Array ? value : new Uint8Array(value),
            ),
          },
        };
      case "checkpoint-html":
      case "load-html":
      case "load-tree":
      case "receive-html":
      case "history-action":
      case "insert-inline":
      case "set-link":
      case "replace-ranges":
      case "paste-text":
      case "remove-embed":
      case "set-embed-layout":
        return {
          type: "rich-text",
          result: {
            type: "string-task",
            value: this.#richTextTask<string>(command),
          },
        };
      // Synchronous reads (18) via growable SAB:
      case "tab":
        if (this.#deliveringRichTextTab) {
          return { type: "rich-text", result: { type: "boolean", value: false } };
        }
        return this.#syncCommand ? this.#syncCommand(command, 4096) : { type: "none" };
      case "read-html":
      case "read-standalone-html":
      case "read-document":
      case "read-offset-text":
      case "read-plain-text":
      case "read-selected-text":
        return this.#syncCommand ? this.#syncCommand(command, 65536) : { type: "none" };
      case "read-history":
      case "read-length":
      case "read-selection":
      case "read-format-state":
      case "read-link":
      case "read-offset-at":
      case "read-selected-embed":
      case "read-embed-rect":
      case "read-embed-layout":
      case "read-embed-attribute":
      case "read-host-rect":
        return this.#syncCommand ? this.#syncCommand(command, 4096) : { type: "none" };
      // Fire-and-forget writes (12):
      case "focus":
        if (this.#window) this.#focusedId.set(command.id);
        this.#post({ kind: "command", window: this.window, command });
        return { type: "none" };
      case "set-document":
      case "set-html":
      case "set-selection":
      case "format":
      case "text-color":
      case "set-highlights":
      case "clear-highlights":
      case "reveal-highlight":
      case "reveal-caret":
      case "replace-range":
      case "select-embed":
      case "set-editable":
        this.#post({ kind: "command", window: this.window, command });
        return { type: "none" };
    }
  }

  #readCodeEditor(id: WidgetId, actionType: string): CodeEditorResult | null {
    const node = this.#find(id);
    const sel = this.#codeSelections.get(id) ?? { line: 1, col: 1 };
    const historyState = this.#codeHistory.get(id);
    switch (actionType) {
      case "read-document":
        return {
          type: "string",
          value: (node ? widgetKernel(node).state.content.codeEditor?.document : undefined) ?? "",
        };
      case "read-selection":
        return { type: "selection", value: sel };
      case "read-selection-range":
        return { type: "range", value: { from: sel, to: sel } };
      case "read-expression":
        return { type: "string", value: "" };
      case "read-caret-bounds":
        return { type: "bounds", value: null };
      case "can-undo":
        return { type: "boolean", value: historyState?.canUndo ?? false };
      case "can-redo":
        return { type: "boolean", value: historyState?.canRedo ?? false };
      case "close-completion":
        return { type: "boolean", value: false };
      case "read-history":
        return {
          type: "history",
          value: historyState
            ? { undo: [...historyState.history.undo], redo: [...historyState.history.redo] }
            : { undo: [], redo: [] },
        };
      case "count-bookmarks":
        return { type: "number", value: 0 };
      default:
        return null;
    }
  }

  textUserEdit(id: WidgetId): void {
    this.flush();
    if (!this.#stopped && !this.#frameOnly.has(id))
      this.#post({ kind: "command", window: this.window, command: { type: "text-user-edit", id } });
  }

  textProgramValue(id: WidgetId, value: string): void {
    this.flush();
    if (!this.#stopped && !this.#frameOnly.has(id))
      this.#post({
        kind: "command",
        window: this.window,
        command: { type: "text-program-value", id, value },
      });
  }

  whenReady(id: WidgetId): Promise<void> {
    this.flush();
    if (this.#stopped) return Promise.resolve();
    if (this.#isFrameOnly(id)) {
      const seq = this.#lastSeq;
      if (seq === 0 || seq <= this.#lastAcked) return Promise.resolve();
      return new Promise((resolve) => {
        const waiters = this.#readyWaiters.get(seq) ?? [];
        waiters.push(resolve);
        this.#readyWaiters.set(seq, waiters);
      });
    }
    return new Promise((resolve) => {
      const seq = this.#post({
        kind: "command",
        window: this.window,
        command: { type: "when-ready", id },
      });
      this.#pendingCommandResults.set(seq, () => {
        resolve();
      });
    });
  }

  editing(id: WidgetId, request: EditingRequest): EditingPresentation {
    this.flush();
    const session =
      request.session ?? this.#editingSessions.get(id) ?? (0 as unknown as EditingSessionId);
    if (request.input.type !== "read" && !this.#stopped && !this.#isFrameOnly(id)) {
      this.#post({
        kind: "command",
        window: this.window,
        command: { type: "editing", id, request },
      });
    }
    const node = this.#find(id);
    const document =
      (node ? widgetKernel(node).state.content.codeEditor?.document : undefined) ??
      (node ? widgetKernel(node).state.control.value : undefined) ??
      "";
    const selection = { anchor: 0, focus: 0 };
    return {
      hover: null,
      hoverChanged: false,
      dataTip: null,
      lineMarkers: [],
      movedBreakpoints: null,
      folds: [],
      hiddenFolds: [],
      completion: null,
      completionChanged: false,
      intent: null,
      goToLine: null,
      search: {
        open: false,
        query: {
          text: "",
          replacement: "",
          caseSensitive: false,
          wholeWord: false,
          regexp: false,
        },
        matches: [],
        pending: false,
        error: null,
        focusRevision: 0,
      },
      session,
      state: { text: document, selection, composing: null, revision: 0 },
      selections: [selection],
      primarySelection: 0,
      bookmarks: [],
      signatureHelp: null,
      syntax: [],
      diagnostics: [],
      activeLines: [],
      brackets: [],
      inlayHints: [],
      preferredVisualX: null,
      remoteSelections: [],
      document,
      handled: request.input.type !== "read",
      changed: false,
      selectionChanged: false,
      userEdit: false,
      result: null,
      replacementIdentity: null,
      replacementAcknowledgment: null,
    };
  }

  selectInputLead(): void {}

  keyRoute(): null {
    return null;
  }

  noteWindowPressActivation(): void {}

  releaseInputFocus(): void {}

  pressAccessKey(): boolean {
    return false;
  }

  pressWindowAction(): boolean {
    return false;
  }

  cancelInput(): boolean {
    return false;
  }

  /** The page's root, where this widget is disposed too, has the focus. */
  releaseDisposedFocus(): void {}

  admitSubtrees(): void {}

  hasSnapshotAdmission(): boolean {
    return false;
  }

  // A control write is a proposal: the node merges it and queues a control
  // patch, which main's controller accepts (and observes back) or refuses.
  updateCheckState(_node: WidgetNode, _patch: StatePatch): boolean {
    return false;
  }

  updateSliderState(_node: WidgetNode, _patch: StatePatch): boolean {
    return false;
  }

  updateCheckMembership(): void {}
  noteChildOrder(_parent: WidgetNode): void {}

  updateSliderMembership(): void {}

  checkEligibilityChanged(_node: WidgetNode, _patch: StatePatch): void {}

  windowFrameState(id: WidgetId): Readonly<WindowFrameProjectionState> {
    if (id !== this.#frame.id) throw new Error("Window frame state is not admitted");
    return this.#mirror.state;
  }

  windowFrameStateRevision(id: WidgetId): number {
    this.windowFrameState(id);
    return this.#mirror.revision;
  }

  reviseWindowFrameState(
    id: WidgetId,
    patch: Partial<WindowFrameProjectionState>,
    onAccepted?: () => void,
    onCommitted?: (transition: MountedWindowStateTransition) => void,
  ): MountedWindowStateTransition {
    this.windowFrameState(id);
    // Optimistic: main's accepted state follows in a frame-state message.
    const state = Object.freeze({ ...this.#mirror.state, ...patch });
    const revision = this.#mirror.revision + 1;
    this.#mirror = { ...this.#mirror, state, revision };
    this.#post({ kind: "frame-state", window: this.window, patch });
    onAccepted?.();
    const transition = { state, revision, current: () => this.#mirror.revision === revision };
    onCommitted?.(transition);
    this.#frame._publishWindowFrameState(revision);
    return transition;
  }

  captureWindowFrameState(id: WidgetId): MountedWindowStateTransition {
    this.windowFrameState(id);
    const revision = this.#mirror.revision;
    return {
      state: this.#mirror.state,
      revision,
      current: () => this.#mirror.revision === revision,
    };
  }

  /** The renderer's editing sessions are main's: a worker program's text
   *  widgets answer the Edit commands the way natively edited fields do. */
  textEditState(): TextEditState | null {
    return null;
  }
}
