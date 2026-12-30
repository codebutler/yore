import { setWindowGeometryKey, windowGeometryKey } from "../window-frame/geometry-key.ts";
import type { Dispose, WidgetId, WindowKeyHandler } from "../../widget-kernel.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import type { WidgetEventResponse } from "../../../platform/renderer/types.ts";
import { computed, effect, root, signal, untrack, type ReadSignal } from "../../../std/signal.ts";
import { requiredItem } from "../../../std/array.ts";
import type { JsonValue } from "../../../std/json-value.ts";
import { Listeners } from "../listeners.ts";
import { inLoad, withLoadContext } from "../load-context.ts";
import type { UndoHistory } from "../../undo-history.ts";
import { createHeldKeys, type HeldKeys } from "../held-keys.ts";
import { onWindowBlur } from "../../../platform/input.ts";
import {
  buildApplicationWindow,
  applySheetLayout,
  applyWindowGroupPresentation,
  windowCanCollapse,
} from "../window-frame/application-window.ts";
import type { WindowFrameNode } from "../window-frame/frame-node.ts";
import { currentKeyHold } from "../key-hold.ts";
import { WindowFramePolicyController } from "../window-frame/policy-controller.ts";
import {
  normalizeWindowFrameGeometry,
  copyWindowFramePaperAppearance,
  validateWindowFrameBodySize,
  validateWindowFrameInitialGeometry,
} from "../../../platform/renderer/window-frame-contract.ts";
import type {
  WindowFrameBooleanSource,
  WindowFrameAppearance,
  WindowFrameAuthoredGeometry,
  WindowCarriedPhase,
  WindowFrameCommand,
  WindowFrameCommandResult,
  WindowFrameEventSink,
  WindowFrameGeometry,
  WindowFrameIdentity,
  WindowFrameRect,
  WindowFrameOptions,
  WindowFramePaperAppearance,
  WindowFramePacer,
  WindowFramePositionClamp,
  WindowFrameProjectionState,
  WindowFrameTitleEdit,
} from "../../../platform/renderer/window-frame-contract.ts";
import type { PrintOptions, Rect } from "../../../platform/renderer/types.ts";
import { isWebAddress } from "../../../platform/web-address.ts";
import type { CanvasPixels } from "../../../platform/renderer/canvas-values-contract.ts";
import { WindowTitleBar } from "../window-frame/title-bar.ts";
import { WindowTitle } from "../window-frame/title.ts";
import { titleChevronShown, WindowTitleChevron } from "../window-frame/title-chevron.ts";
import { WindowTitleLabel } from "../window-frame/title-label.ts";
import { WindowTitleIcon } from "../window-frame/title-icon.ts";
import type { FileDragSource } from "../../../platform/renderer/file-transfer-contract.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { PrintHost } from "./print-host.ts";
import { openMenu } from "../menu-engine.ts";
import { setAsked } from "../opened-by.ts";
import type { Menu } from "../menu-tree.ts";
import type { Bounds } from "../floating-layer.ts";
import { curatedList, type PaletteList } from "../palette-model.ts";
import {
  openCommandPalette as openPaletteOverlay,
  type CommandPalette,
} from "./command-palette.ts";
import type { PaletteSearch } from "../palette-search.ts";
import { quickOpenWidth } from "./quick-open.ts";
import type { Command } from "../../commands.ts";
import type {
  ToolbarEntry,
  ToolbarItem,
  ToolbarLabels,
  WindowToolbarOptions,
} from "../../toolbar-item.ts";
import {
  NOTHING_SAVED,
  TOOLBAR_SPACERS,
  arrangementKey,
  parseSavedToolbar,
  resolveArrangement,
  serializeSavedToolbar,
  type SavedToolbar,
} from "../toolbar-arrangement.ts";
import {
  readPersistentValue,
  writePersistentValue,
} from "../../../platform/renderer/persistent-storage.ts";
import { WindowToolbar } from "./window-toolbar.ts";
import { Box } from "./box.ts";
import {
  availableShortcuts,
  chordMatches,
  parseChord,
  shortcutPlatform,
  type ChordSample,
} from "../../shortcuts.ts";
import { inputRoutingScopeFor } from "../input-routing-scope.ts";
import { claimsEditingKeys, isEditingChord } from "../edit-operations.ts";
import { WindowBody } from "./window-body.ts";
import { windowColor, type KeyStrokeSample, type LengthValue, type Widget } from "./widget.ts";
import { contentFitted, nextFrameSizeForContent } from "../window-content-fit.ts";
import { keepWindow, markWindowOpening, windowSettled } from "../window-presenter.ts";
import { flagLog } from "../../../platform/perf-debug.ts";
import { initializeMobileShell } from "../../../platform/mobile.ts";
import { FRAME_EDGE } from "../../../platform/renderer/frame-defaults.ts";
import { PROGRAM_Z_MAX, Z_LAYERS } from "../../../platform/z-bands.ts";
import type { WindowHost } from "../host-services.ts";
import { setWindowDrawing } from "../window-drawing.ts";
import { noteQuestion } from "../open-questions.ts";
import { windowLifetime } from "../window-lifetime.ts";
import {
  attachDocument,
  documentAttached,
  documentFrame,
  documentOf,
  type WindowDocument,
} from "../document.ts";
import type { DrawingThread } from "../../../platform/drawing/thread.ts";
import type { ProgramContext } from "../../../std/program-context.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { registeredWindowSystemAdapter } from "../window-system-adapters.ts";
import { HandlerSlot, subscribed } from "../listeners.ts";

/** The page a window's prints start from (`Window.pageSetup`). */
export interface PageSetup {
  /** Portrait (the default) or landscape. */
  readonly orientation?: "portrait" | "landscape";
  /** The page margin: the browser's normal one, narrow, or none. */
  readonly margin?: "normal" | "narrow" | "none";
}

/** How long `paletteList()` waits for the palette-opening listeners. */
const PALETTE_OPENING_WAIT_MS = 1000;

/** Disposes the content of toolbar items that left their window. */
function disposeToolbarItems(items: readonly ToolbarItem[]): void {
  for (const item of items) {
    const content = untrack(() => item.getContent());
    if (content && content.lifecycle !== "disposed") content.dispose();
  }
}

/** What a window puts back when a content generation ends. */
interface GenerationMark {
  readonly handler: WindowKeyHandler | null;
  readonly commands: readonly Command[];
  readonly commandKeys: boolean;
  readonly searches: readonly PaletteSearch[];
  readonly toolbarItems: readonly ToolbarItem[];
  readonly toolbarVisible: boolean;
}

/** How `Window.openCommandPalette` opens the palette. */
export interface CommandPaletteOpenOptions {
  /** The field's text on open; a search's prefix opens on that search.
   *  When a search takes the plain query (its prefix is empty), "" opens on
   *  that search and no query on the commands, with `>` typed. */
  readonly query?: string;
  /** Where it hangs: under the title ("title"), or from the top of the
   *  window's content ("center", the default). */
  readonly anchor?: "title" | "center";
}

export type WorkerChromeIntent =
  | { readonly type: "open-palette"; readonly options: CommandPaletteOpenOptions }
  | { readonly type: "toolbar-entries"; readonly entries: readonly ToolbarEntry[] | null }
  | { readonly type: "toolbar-labels"; readonly labels: ToolbarLabels | null }
  | { readonly type: "toolbar-hidden"; readonly hidden: boolean | null };

export interface WorkerToolbarState {
  readonly entries: readonly ToolbarEntry[];
  readonly labels: ToolbarLabels;
  readonly hidden: boolean;
}

/** What `WindowSystem.openCommandPalette` takes: the public options, or a
 *  box to hang under (the title pill the frame reported a press on). */
export interface WindowCommandPaletteRequest {
  /** The field's text on open. */
  readonly query?: string;
  /** The box the palette hangs under, centred; null: the window's content top. */
  readonly anchor?: Bounds | null;
}

/** A key pressed while the window is active (`Window.onKey`). */
export interface WindowKeySample {
  /** The key's value ("a", "Enter", "ArrowUp"). */
  readonly key: string;
  /** The physical key ("KeyF"), for a chord whose `key` a modifier changes (⌥⇧F types "Ï" on a Mac). */
  readonly code: string;
  /** Whether Control was held. */
  readonly ctrl: boolean;
  /** Whether Meta (Command) was held. */
  readonly meta: boolean;
  /** Whether Alt (Option) was held. */
  readonly alt: boolean;
  /** Whether Shift was held. */
  readonly shift: boolean;
  /** Whether the focus is in a text field. */
  readonly inText: boolean;
  /** Whether the focus is in a control that uses the key itself (a list's arrows). */
  readonly inLocalControl: boolean;
  /**
   * Stops what the key does by default in the page. From Wren it counts until the block first waits, or for one second.
   *
   * @wren-local
   */
  preventDefault(): void;
  /**
   * Keeps the key from the window's content: the handler took it. From Wren, prevents a held key's default and commands until the block first waits or for one second. Handlers already reached still run.
   *
   * @wren-local
   */
  consume(): void;
}

/** A right-click on the window's frame (`Window.onContextMenu`): where, on the page. */
export interface WindowContextSample {
  /** Where the pointer was, in pixels from the left of the page. */
  readonly x: number;
  /** Where the pointer was, in pixels from the top of the page. */
  readonly y: number;
  /**
   * Stops the desktop's own menu for the click. From Wren it is recorded, and the embedder that
   * runs the handler honours it after the handler returns.
   *
   * @wren-local
   */
  preventDefault(): void;
}

/** Where a window goes and how big it is, in pixels; a field left out stays as it is. */
export interface WindowGeometry {
  /** The frame's left edge (null: the desktop's default place). */
  readonly left?: number | null;
  /** The frame's top edge (null: the desktop's default place). */
  readonly top?: number | null;
  /** The frame's width (null: the window's default size). */
  readonly width?: number | null;
  /** The frame's height (null: the window's default size). */
  readonly height?: number | null;
  /** Its place in the stack of windows (null: the desktop's). */
  readonly zIndex?: number | null;
}

/** Frame names for windows built in code: unique within the page. */
let codeWindows = 0;

export interface WindowOptions {
  readonly frame: WindowFrameOptions;
  /** The document it shows (a document app's window for one file, from
   *  DocumentKind.onOpen): `window.document` from the start, its frame's
   *  label and document icon (a peer's copy of a shared document has no file
   *  and no document chrome), and the desktop mounts it with the document
   *  chrome. */
  readonly document?: WindowDocument | null;
}

export interface WindowFrameTransition {
  readonly state: Readonly<WindowFrameProjectionState>;
  readonly revision: number;
  current(): boolean;
}

export interface DeferredWindowReveal {
  current(): boolean;
  reveal(sheetOwnsAppear: boolean): boolean;
}

/**
 * What a document window's title icon stands for: its file, the way a macOS
 * proxy icon does. The window system installs it (`setTitleIconProxy`).
 */
export interface WindowTitleIconProxy {
  /** The file drag a press on the icon starts: the same payload a Filer
   *  tile's drag carries. */
  readonly drag: FileDragSource;
  /** Opens the icon's menu at a point (a right-click or ⌘-click on it). */
  readonly menu: (point: { readonly x: number; readonly y: number }) => void;
}

/**
 * The window system's half of a Window: its identity in the desktop's
 * policy (group, instance key, document), its frame state and the frame
 * commands no program needs. sdk/system, shell and the toolkit reach it
 * with `windowSystem(window)`; programs never do, and Wren has none of it.
 */
/** How a Window is presented on the desktop: an ordinary window, a sheet
 *  attached to a parent window, or a screen modal. */
export type WindowPresentationKind = "window" | "sheet" | "modal";

export interface WindowSystem {
  /**
   * Renderer identity of the realized frame. `id` stays the content root's,
   * like any widget; only host code that looks a window up in a renderer's
   * frame registry needs this one.
   */
  frameId(): WidgetId;
  /** Whether the semantic frame still has a mounted owner for state reads. */
  frameMounted(): boolean;
  /** Observe pointers anywhere on the window, titlebar and resize grip included. */
  onFramePointerEvent(...args: Parameters<WindowFrameNode["onPointerEvent"]>): Window;
  /** The group of windows the window belongs to, or null. */
  group(): string | null;
  /** Whether the window leads its group. */
  isGroupLead(): boolean;
  /** Whether the window has a taskbar button (not hidden from it, not pinned). */
  showsInTaskbar(): boolean;
  /** Immutable stacking band selected when the window was built. */
  isAlwaysOnTop(): boolean;
  /** Whether the window asks the user for permission: no other may cover it. */
  isQuestion(): boolean;
  /** Makes it one. Before it is shown. */
  markQuestion(): void;
  /** Whether this group member currently requests independent raise order. */
  usesIndependentStack(): boolean;
  /** Free-floating group members are excluded from shared dock placement. */
  isGroupDetached(): boolean;
  /** Mounted with the shared document-window chrome (a file-backed editor). */
  isDocument(): boolean;
  /** What its close box does, from code: the close request handler the
   *  program gave (`onCloseRequest`), or — none given — the window
   *  closes. A host whose own policy closes a window as its user would (its
   *  file is gone; a test host's close box) calls it. */
  pressCloseBox(): void;
  /** How far the frame's edge reaches past its content on each side: the
   *  frame edge's width, or 0 for a frame that draws none (a phone frame, a
   *  guest that decorates its own window). */
  frameEdge(): number;
  /** The image the window uses as its icon, by URL, or null. */
  iconImage(): string | null;
  /** The window's own icon as pixels, when a program supplied one. */
  iconPixels(): CanvasPixels | null;
  /** Whether the window is on the current virtual desktop. */
  isOnCurrentWorkspace(): boolean;
  /** Run registered `onUnload` handlers once when the window starts closing
   *  through the desktop window system (`TOPIC_BEFORE_CLOSE`). */
  fireUnload(): void;
  /** Run registered `onUnload` handlers and clear them for an in-place HMR rebuild. */
  resetUnload(): void;
  /** Shows (true) or hides (false) the window frame directly, bypassing any host hook. */
  setVisibility(visible: boolean): void;
  /** Run `fn` as the window starts to leave its desktop — closed by its
   *  program (close(), after its Unload), its lifetime ended, or
   *  its close box — while it is still mounted, before its host takes it
   *  away. Once. Not run for a window disposed without leaving. */
  onLeave(fn: () => void): void;
  /** Reserves this detached window for an external presentation of its content.
   *  Ordinary show/dialog admission is refused while claimed. The release is
   *  for construction rollback; a successful presentation owns its disposal. */
  claimPresentation(): () => void;
  /** Whether the window is on its desktop: mounted and not left (closed by
   *  its window system). A window whose Unload is running is closed
   *  (`isClosed()`) and still here — a valid owner for the sheet that asks
   *  "Save changes?" — until its window goes. */
  onDesktop(): boolean;
  /** How this window is presented: ordinary window, sheet, or screen modal. */
  presentation(): WindowPresentationKind;
  /** Records the window's presentation kind (set by Window.present and by
   *  transient window presentations). */
  setPresentation(kind: WindowPresentationKind): void;
  /** The explicit initial-focus widget requested on this window, or null. */
  initialFocusTarget(): Widget | null;
  /** The key the window is cached under in its app (a file's inode, a peer). */
  instanceKey(): string | number | null;
  /** Host window/group policy selects which semantic root receives shortcuts. */
  selectInputLead(selected: boolean, fallback?: Window): Window;
  /** Record whether a pointer press made this window the key target. */
  notePointerActivation(pointerId: number, activated: boolean): void;
  /** Host window policy: the window is no longer where keys go (another
   *  window was activated), so it gives up the keyboard focus it holds. */
  releaseInputFocus(): Window;
  /** Read the renderer's complete authored geometry without resolving percentages. */
  authoredGeometry(): WindowFrameAuthoredGeometry;
  /** Moves and sizes the frame in frame lengths (percentages of the desktop included). */
  setFrameGeometry(geometry: WindowFrameGeometry): Window;
  /** Starts editing the title in place in the titlebar. */
  beginTitleEdit(edit: WindowFrameTitleEdit): Dispose;
  /** Hears the frame's events (geometry settled, close requested…). */
  onFrameEvent(event: WindowFrameEventSink): Dispose;
  /** Hears right-clicks on the frame until the returned disposer runs. */
  onFrameContextMenu(handler: (sample: WindowContextSample) => void): Dispose;
  /**
   * Hears a right-click on the titlebar that no `Window.onContextMenu`
   * handler took (none called `preventDefault()`), until the returned
   * disposer runs: where the window system opens the frame menu.
   */
  onFrameMenu(handler: (point: { readonly x: number; readonly y: number }) => void): Dispose;
  /**
   * Hears a right-click on the window's toolbar strip until the returned
   * disposer runs: where the window system opens the toolbar's menu (Hide
   * Toolbar, Customize Toolbar…).
   */
  onToolbarMenu(handler: (point: { readonly x: number; readonly y: number }) => void): Dispose;
  /**
   * What the app declared its toolbar as: its default arrangement and labels
   * style, as a reactive read; null while the window has no toolbar.
   */
  toolbarDefaults(): {
    readonly entries: readonly ToolbarEntry[];
    readonly labels: ToolbarLabels;
  } | null;
  toolbarDeclaration(): {
    readonly id: string;
    readonly defaults: readonly ToolbarEntry[];
    readonly labels: ToolbarLabels;
  } | null;
  toolbarVisible(): boolean;
  paletteSearches(): readonly PaletteSearch[];
  setPaletteSearches(searches: readonly PaletteSearch[]): void;
  enableWorkerToolbar(): void;
  syncWorkerToolbarContent(): void;
  syncMirroredToolbarContent(): void;
  bindWorkerChromeIntent(handler: (intent: WorkerChromeIntent) => void): Dispose;
  applyWorkerToolbarState(state: WorkerToolbarState): void;
  applyWorkerToolbar(
    declaration: {
      readonly id: string;
      readonly defaults: readonly ToolbarEntry[];
      readonly labels: ToolbarLabels;
    } | null,
    visible: boolean,
  ): void;
  removeWorkerToolbarItem(id: string): void;
  /** Gives the keyboard to the window's toolbar, for content that keeps every
   *  key to itself and must have a way out; false when no toolbar shows, or
   *  nothing on it can take the focus. */
  focusToolbar(): boolean;
  /** Whether the window can roll up to its titlebar (it has a collapse button). */
  canCollapse(): boolean;
  /**
   * Says whether the window is tiled to a region of the desktop (snapped
   * left, a quarter…). A tiled window, like a maximized one, keeps its frame
   * when its toolbar comes or goes: the content takes the difference.
   */
  setTiled(tiled: boolean): Window;
  /** Opens the window's Command Palette, hung under `anchor` when one is
   *  given (the title pill's box). An open palette closes first. */
  openCommandPalette(request?: WindowCommandPaletteRequest): Window;
  /** Closes the window's Command Palette (or cancels one still opening);
   *  false when there was neither. */
  closeCommandPalette(): boolean;
  /** The window's open Command Palette, or null. */
  commandPalette(): CommandPalette | null;
  /**
   * Adds a command that belongs to the window system (Window, Edit, Toolbar
   * and document commands): unlike `Window.addCommand`, no content
   * generation takes it away, so a view rebuilt in place (the dev loop's hot
   * rebuild) keeps it even when it was added while that view was live.
   * Throws on a duplicate id, as `addCommand` does.
   */
  addCommand(command: Command, options?: { readonly listenKeys?: boolean }): Window;
  /**
   * Runs the command a key press names, as the window's own keys would, for
   * a host that held the press back and lets it go later (a program's key
   * handler that did not prevent it): the window's focused widget keeps its
   * editing keys, a disabled command leaves the key alone. True when a
   * command ran.
   */
  runCommandKeys(sample: ChordSample): boolean;
  /** Deliver a host-owned key through the focused widget's handlers and its
   *  ancestors. This runs no key default or command. */
  deliverKey(sample: KeyStrokeSample, from?: WidgetNode): WidgetEventResponse;
  /** Hears the Command Palette about to open, before it reads the window's
   *  commands: state that is read live (a policy's predicate, a history's
   *  counts) is brought up to date here; what a handler returns is awaited
   *  only by `paletteList()`. Returns the disposer. */
  onPaletteOpening(handler: () => void | Promise<void>): Dispose;
  /**
   * Keeps a press on the title from doing anything while `blocked` answers
   * true (a sheet, or a modal the window system does not know of, holds the
   * window), until the returned disposer runs.
   */
  blockTitlePress(blocked: () => boolean): Dispose;
  /**
   * Makes the title icon (a document window's) a proxy for its file until
   * the returned disposer runs: a press on it that becomes a drag starts
   * `proxy.drag`, and a right-click or ⌘-click (Ctrl-click off a Mac) on it
   * opens `proxy.menu` instead of the Window menu. A plain click on it stays
   * a title click. A window without a title icon ignores it.
   */
  setTitleIconProxy(proxy: WindowTitleIconProxy): Dispose;
  /**
   * Says the title icon's file changed, so the bytes prepared for a drag of
   * it out of the desktop are old: they are prepared again, once no press or
   * drag of the icon is under way.
   */
  refreshTitleIconExport(): void;
  /** The curated list the window's Command Palette opens on (what the
   *  title shows with nothing typed). */
  paletteList(): Promise<PaletteList>;
  /** `frameState()` as a reactive read (null while the frame is not mounted):
   *  an effect that calls it runs again when the state changes. */
  watchFrameState(): Readonly<WindowFrameProjectionState> | null;
  /** Sets the window's identity in the desktop's policy: its app and instance. */
  configure(identity: WindowFrameIdentity): Window;
  /** Apply parent-attached sheet chrome before mounting a prebuilt window. */
  prepareSheet(): Window;
  /** Apply screen-modal chrome (no minimize, maximize, or task button) before
   *  mounting a prebuilt window. */
  prepareModal(): Window;
  /** Settles once the window host it was shown by has put it on the desktop,
   *  or has given up on it; at once when it was never handed to one. */
  opened(): Promise<void>;
  /** Settles once the window has been handed to its host and that host has
   *  put it up (or given up on it), or once it goes without being shown: a
   *  Form presents only after its Load, so a caller that started its show
   *  waits here rather than on `opened()`, which reads the show so far. */
  presented(): Promise<void>;
  /** Sets an image, by URL, as the window's icon (null: none). */
  setIconImage(imageUrl: string | null | undefined): Window;
  /** Read frame state as values; native classes/attributes remain renderer-private. */
  frameState(): Readonly<WindowFrameProjectionState>;
  /** A number that changes whenever the frame state does. */
  frameStateRevision(): number;
  /** Apply accepted semantic state. onCommitted runs after semantic and renderer
   * commits, before reactive publication/input suspension, and may reenter or throw. */
  applyFrameState(
    patch: Partial<WindowFrameProjectionState>,
    onCommitted?: (receipt: WindowFrameTransition) => void,
  ): WindowFrameTransition;
  /** The computer's window system shows the window nowhere (true) or again
   *  (false), however its frame is: `isSuspended` follows. */
  outOfSight(on: boolean): void;
  /** Capture one deferred reveal for this exact mounted lifetime. */
  deferReveal(): DeferredWindowReveal;
  /** The frame state as it is now, to check later whether it moved on. */
  captureFrameTransition(): WindowFrameTransition;
  /** Shows the window (the desktop's reveal; a sheet may own the appearance). */
  reveal(sheetOwnsAppear: boolean): Window;
  /** Rolls the window up to its titlebar, or back down. */
  toggleCollapse(): Window;
  /** Keeps a dragged window's position inside a clamp (null: none). */
  setDragClamp(clamp: WindowFramePositionClamp | null): Window;
  /** Who decides how large the window is while it is resized (null: the pointer). */
  setPacer(pacer: WindowFramePacer | null): Window;
  /** Snaps a dragged window to the desktop grid while the source says so (null: never). */
  setSnapToGrid(source: WindowFrameBooleanSource | null): Window;
  /** Presents the window as moved by another window's drag (null: settled). */
  setCarried(phase: WindowCarriedPhase | null): Window;
  /** Moves the window with a pointer that was pressed at a place in its own
   *  content, as a press on its titlebar would. */
  beginDrag(pointerId: number, x: number, y: number): Window;
  /** Reports the frame's current place as settled, for a window that policy
   *  moved rather than its own gesture (a group member carried by a drag). */
  settleGeometry(): Window;
}

/** A window's `WindowSystem` half (see there). Not for programs. */
export let windowSystem: (window: Window) => WindowSystem = () => {
  throw new Error("Window is not loaded");
};

// Window ownership is desktop policy, shared by DOM and Skia presentations.
// The runtime installs its exact window system after composition; a Window
// still sends the closed frame command for renderers that mirror ownership.
let windowOwnerPolicy: ((window: Window, owner: Window | null) => void) | null = null;
export function bindWindowOwnerPolicy(
  policy: (window: Window, owner: Window | null) => void,
): Dispose {
  if (windowOwnerPolicy) throw new Error("Window owner policy is already bound");
  windowOwnerPolicy = policy;
  return () => {
    if (windowOwnerPolicy === policy) windowOwnerPolicy = null;
  };
}

/** The window host a window shown on `owner` (or none) in `environment` (or
 *  none) goes to: the environment's, else the one its owner is shown in.
 *  Never another environment's: with neither, there is none, and it throws. */
function windowHostFor(owner: Window | null, environment: UiEnvironment | undefined): WindowHost {
  const route = environment ? "explicit" : owner ? "owner" : "none";
  const services = environment
    ? environment.hostServices
    : owner
      ? widgetKernel(owner).hostServices
      : null;
  const host = services?.windows;
  flagLog("yore.gui.hostDebug", "gui-host", "Window.show", route, host ? "present" : "absent");
  if (!host) throw new Error("no window host: the window was shown with no desktop to go on");
  return host;
}

const noop = (): void => {};

/** The widget with this id inside `root` (itself included), or null. */
function findIn(root: WidgetNode, id: WidgetId): WidgetNode | null {
  if (root.id === id) return root;
  for (const child of root.childNodes) {
    const found = findIn(child, id);
    if (found) return found;
  }
  return null;
}

/** The content size a window built in code gets when none is given. */
const DEFAULT_BODY_SIZE = { width: 320, height: 200 } as const;

/**
 * The semantic application window: the program-facing content root, plus the
 * typed frame API for its renderer-realized chrome.
 *
 * A Window IS its own content host, so ordinary fluent composition reads as one
 * chain — `window.flexCol().fill().background(windowColor()).child(toolbar)` styles and
 * fills the content, exactly like any other widget. The frame around it
 * (titlebar, resize grip) is renderer-owned and private; app code reaches it
 * only through the named frame methods below.
 *
 * That split is the one sharp edge worth knowing: inherited widget methods act
 * on CONTENT (`hidden()`, `bindVisible()`, `opacity()`, `onPointerEvent()`,
 * `measure()`), while the named frame methods act on the WINDOW
 * (`visible()`, `hide()`, `rect()`, `setGeometry()`, `onFramePointerEvent()`).
 *
 * @example
 * ```ts
 * import { Text, Window, windowColor } from "../../sdk/gui/toolkit.ts";
 * // An app's own window is `cx.window` in its view; a window built in code:
 * const about = new Window().title("About").setBodySize(240, 80);
 * about.flexCol().p(12).background(windowColor()).child(new Text("Made in Yore."));
 * about.show(window); // a window of the program `window` belongs to
 * ```
 */
export class Window extends WindowBody {
  static {
    // Real Windows build their private half once. Structural fixtures must
    // register an explicit adapter before entering window policy.
    windowSystem = (w) => {
      if (!(#system in w)) {
        const adapter = registeredWindowSystemAdapter(w);
        if (!adapter) throw new TypeError("Window has no registered window system adapter");
        return adapter;
      }
      return (w.#system ??= {
        frameId: () => w.frameId(),
        frameMounted: () => w.#frame.lifecycle === "mounted" && w.#frame._root !== null,
        prepareSheet: () => w.prepareSheet(),
        prepareModal: () => w.prepareModal(),
        opened: () => w.#opened,
        presented: () => w.#whenPresented(),
        onFramePointerEvent: (handler, phase) => {
          widgetKernel(w.#frame).onPointerEvent(handler, phase);
          return w;
        },
        group: () => w.group(),
        isGroupLead: () => w.isGroupLead(),
        showsInTaskbar: () => w.showsInTaskbar(),
        isAlwaysOnTop: () => w.isAlwaysOnTop(),
        isQuestion: () => w.#question,
        markQuestion: () => {
          w.#question = true;
          w.own(() => {
            setAsked(w, false);
          });
        },
        usesIndependentStack: () => w.usesIndependentStack(),
        isGroupDetached: () => w.isGroupDetached(),
        isDocument: () => w.isDocument(),
        pressCloseBox: () => {
          w.#pressCloseBox();
        },
        frameEdge: () => (w.#clientDecorated || w.#frameOptions.mobile ? 0 : FRAME_EDGE.width),
        iconImage: () => w.iconImage(),
        iconPixels: () => w.iconPixels(),
        isOnCurrentWorkspace: () => w.isOnCurrentWorkspace(),
        onDesktop: () => w.#onDesktop(),
        presentation: () => w.#presentationKind,
        setPresentation: (kind) => {
          w.#presentationKind = kind;
        },
        initialFocusTarget: () => w.#initialFocusWidget,
        fireUnload: () => {
          // A Window presented through a host (`show()` / `showDialog()`) owns
          // its own close lifecycle via `closeRequest` -> `onCloseRequest` ->
          // `close()` (which awaits async `onUnload` handlers before leaving).
          // Firing unload synchronously in `windowClosing` (before the close
          // action runs) would skip `onCloseRequest` (e.g. hide-to-tray), break
          // async unload awaiting, and set Wrench's `closed_` before `closeBox_`.
          if (w.#host) return;
          w.#fireUnloadSync();
        },
        resetUnload: () => {
          w.#resetUnload();
        },
        setVisibility: (visible) => {
          w.#setFrameVisibility(visible);
        },
        onLeave: (fn) => {
          w.#leaveHooks.push(fn);
        },
        claimPresentation: () => {
          if (w.#presentationClaim || w.#frame.lifecycle !== "detached" || w.isClosed())
            throw new Error("The window already has a presentation or is closed.");
          const claim = {};
          w.#presentationClaim = claim;
          return () => {
            if (w.#presentationClaim === claim) w.#presentationClaim = null;
          };
        },
        instanceKey: () => w.instanceKey(),
        selectInputLead: (selected, fallback) => w.selectInputLead(selected, fallback),
        notePointerActivation: (pointerId, activated) => {
          widgetKernel(w.#frame).noteWindowPressActivation(pointerId, activated);
        },
        releaseInputFocus: () => w.releaseInputFocus(),
        authoredGeometry: () => w.authoredGeometry(),
        setFrameGeometry: (geometry) => w.#setFrameGeometry(geometry),
        beginTitleEdit: (edit) => w.beginTitleEdit(edit),
        onFrameEvent: (event) => w.onFrameEvent(event),
        onFrameContextMenu: (handler) => w.#frameContextMenu(handler),
        onFrameMenu: (handler) => w.#onFrameMenu(handler),
        onToolbarMenu: (handler) => {
          w.#toolbarMenuHandlers.add(handler);
          return () => void w.#toolbarMenuHandlers.delete(handler);
        },
        toolbarDefaults: () => {
          const decl = w.#toolbarDecl.get();
          return decl ? { entries: decl.defaults, labels: decl.labels } : null;
        },
        toolbarDeclaration: () => w.#toolbarDecl.get(),
        toolbarVisible: () => w.#toolbarVisible.get(),
        paletteSearches: () => w.#paletteSearches.get(),
        setPaletteSearches: (searches) => {
          w.#paletteSearches.set(searches);
        },
        enableWorkerToolbar: () => {
          if (w.#workerToolbarHolder) return;
          w.#workerToolbarHolder = new Box().hidden(true);
          w.#frame.append(w.#workerToolbarHolder);
          w.#syncWorkerToolbarContent();
        },
        syncWorkerToolbarContent: () => {
          w.#syncWorkerToolbarContent();
        },
        syncMirroredToolbarContent: () => {
          w.#syncMirroredToolbarContent();
        },
        bindWorkerChromeIntent: (handler) => {
          w.#workerChromeIntent = handler;
          return () => {
            if (w.#workerChromeIntent === handler) w.#workerChromeIntent = null;
          };
        },
        applyWorkerToolbarState: (state) => {
          w.#workerToolbarState = state;
        },
        applyWorkerToolbar: (declaration, visible) => {
          if (!w.#mirroredToolbarHolder) {
            w.#mirroredToolbarHolder = new Box().hidden(true);
            w.#frame.append(w.#mirroredToolbarHolder);
          }
          w.#toolbarDecl.set(declaration);
          w.#toolbarVisible.set(visible);
          if (declaration) {
            w.#loadToolbarSaved();
            w.#ensureToolbarSlot();
          }
        },
        removeWorkerToolbarItem: (id) => {
          const items = w.#toolbarItems.get();
          const leaving = items.filter((item) => item.id === id);
          w.#toolbarItems.set(items.filter((item) => item.id !== id));
          disposeToolbarItems(leaving);
        },
        focusToolbar: () => w.#toolbarSlot?.focusFirst() ?? false,
        canCollapse: () => windowCanCollapse(w.#frameOptions),
        setTiled: (tiled) => {
          w.#tiled = tiled;
          return w;
        },
        openCommandPalette: (request = {}) => w.#openPalette(request),
        closeCommandPalette: () => w.#closePalette(),
        commandPalette: () => w.#palette,
        addCommand: (command, options) => {
          w.#addCommandInternal(command, options?.listenKeys !== false);
          w.#systemCommands.add(command);
          return w;
        },
        runCommandKeys: (sample) => w.#runFocusedCommandKeys(sample),
        deliverKey: (sample, from) => w.#deliverKey(sample, from),
        onPaletteOpening: (handler) => {
          w.#paletteOpening.add(handler);
          return () => void w.#paletteOpening.delete(handler);
        },
        blockTitlePress: (blocked) => {
          w.#titleBlocks.add(blocked);
          return () => void w.#titleBlocks.delete(blocked);
        },
        setTitleIconProxy: (proxy) => w.#setTitleIconProxy(proxy),
        refreshTitleIconExport: () => {
          w.#refreshTitleIconExport();
        },
        paletteList: async () => {
          // A listener that never settles holds the list back only so long.
          let timer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([
            w.#notifyPaletteOpening(),
            new Promise<void>((resolve) => (timer = setTimeout(resolve, PALETTE_OPENING_WAIT_MS))),
          ]);
          clearTimeout(timer);
          return curatedList(w);
        },
        watchFrameState: () => {
          w.#frameStateTick.get();
          return w.#frame.lifecycle === "mounted" && w.#frame._root !== null
            ? w.frameState()
            : null;
        },
        configure: (identity) => w.configure(identity),
        setIconImage: (imageUrl) => w.setIconImage(imageUrl),
        frameState: () => w.frameState(),
        frameStateRevision: () => w.frameStateRevision(),
        applyFrameState: (patch, onCommitted) => w.applyFrameState(patch, onCommitted),
        outOfSight: (on) => {
          w.#outOfSight.set(on);
        },
        deferReveal: () => w.deferReveal(),
        captureFrameTransition: () => w.captureFrameTransition(),
        reveal: (sheetOwnsAppear) => w.reveal(sheetOwnsAppear),
        toggleCollapse: () => w.toggleCollapse(),
        setDragClamp: (clamp) => w.setDragClamp(clamp),
        setPacer: (pacer) => {
          w.#command({ type: "set-pacer", pacer });
          return w;
        },
        setSnapToGrid: (source) => w.setSnapToGrid(source),
        setCarried: (phase) => w.setCarried(phase),
        beginDrag: (pointerId, x, y) => w.beginDrag(pointerId, x, y),
        settleGeometry: () => w.settleGeometry(),
      });
    };
  }

  #system: WindowSystem | null = null;

  readonly #frame: WindowFrameNode;
  readonly #showing: ReadSignal<boolean>;
  readonly #suspended: ReadSignal<boolean>;
  readonly #outOfSight = signal(false);
  readonly #active: ReadSignal<boolean>;
  readonly #policy: WindowFramePolicyController;
  #name: string;
  #label: string;
  #app: string | null = null;
  #instanceKey: string | number | null = null;
  #frameOptions: WindowFrameOptions;
  #groupLead: boolean;
  #independentClose: boolean;
  #independentStack = false;
  #groupDetached = false;
  #question = false;
  #clientDecorated = false;
  #icon: string | null = null;
  #iconImage: string | null = null;
  #iconPixels: CanvasPixels | null = null;
  #taskLabel: string | null = null;
  // Bumped when the title or an icon changes, so a reader in an effect (a
  // taskbar button) follows them.
  readonly #presentation = signal(0);
  /** Its content is one size only (a guest program's fixed window). */
  readonly #oneSize = signal(false);
  readonly #frameStateTick = signal(0);
  #frameStatePublication = 0;
  #lifecyclePublication = 0;
  #disposingFrame = false;
  #deferredReveal: { active: boolean } | null = null;
  #pageSetup: PageSetup = {};
  #printHost: PrintHost | null = null;
  #presentationKind: WindowPresentationKind = "window";
  #initialFocusWidget: Widget | null = null;
  #startPosition: "auto" | "center" = "auto";
  #loaded = false;
  #loadFailed = false;
  #wasMounted = false;
  #closed = false;
  #unloadFired = false;
  #lifetimeEnded = false;
  readonly #load = new Listeners<(arg: JsonValue) => void | Promise<void>>();
  /** The load under way (or done): every Load handler, one after another. */
  #loading: Promise<void> | null = null;
  readonly #unload = new Listeners<() => void | Promise<void>>();
  /** The close under way: its Unload handlers, one after another. */
  #closing: Promise<this> | null = null;
  #answer: ((result: JsonValue) => void) | null = null;
  /** The show or showDialog whose load is under way: its own Load may put
   *  the window up first (`presented`), and then the outer call does not. */
  #pending: { presented: boolean; readonly dialog: boolean } | null = null;

  #isLifecycleClosed(): boolean {
    return this.#closed;
  }

  #pressCloseBox(): void {
    const request = this.#closeRequest.get();
    if (request) request();
    else void this.close().catch(() => {});
  }

  #fireUnloadSync(): void {
    if (this.#unloadFired || this.#lifetimeEnded || this.#loadFailed) return;
    this.#unloadFired = true;
    for (const handler of this.#unload.values()) {
      try {
        const result = handler();
        if (result instanceof Promise) {
          void result.catch((error: unknown) => {
            console.error("[window] unload handler failed:", error);
          });
        }
      } catch (error) {
        console.error("[window] unload handler failed:", error);
      }
    }
  }

  #resetUnload(): void {
    this.#fireUnloadSync();
    this.#unload.clear();
    this.#unloadFired = false;
  }

  #endLifetime(): void {
    if (this.#closed) return;
    this.#lifetimeEnded = true;
    this.#loaded = false;
    this.#closed = true;
    this.#answer = null;
    void this.leave();
  }

  /**
   * Makes a window. With no options it is a window built in code: give it a
   * title and content, then `show()` it.
   */
  constructor(options?: WindowOptions) {
    super();
    // Built in code: a window's own background, like any app window's.
    if (!options) this.paintBackground(windowColor());
    options ??= { frame: { name: `window-${String(++codeWindows)}` } };
    validateWindowFrameInitialGeometry(options.frame);
    const document = options.document ?? null;
    const frame = Object.freeze({
      ...options.frame,
      ...(document ? documentFrame(document) : {}),
      // A window a program builds itself (Window.new) gets the phone chrome
      // on a phone, as the desktop's own windows are given it.
      ...(options.frame.mobile === undefined && initializeMobileShell() ? { mobile: true } : {}),
    });
    validateWindowFrameInitialGeometry(frame);
    this.#frameOptions = frame;
    this.#name = frame.name;
    this.#label = frame.label ?? frame.name;
    this.#identityGroup = frame.group ?? null;
    this.#groupLead = frame.groupLead ?? false;
    this.#independentClose = frame.independentClose ?? false;
    this.#frame = buildApplicationWindow(this, frame, {
      publishState: () => {
        this.#frameStateTick.set(++this.#frameStatePublication);
      },
      dialogHooks: {
        isDialogPresentation: () => this.#presentationKind !== "window",
        initialFocusTarget: () => this.#initialFocusWidget,
        hasCloseBox: () => !this.#frameOptions.noClose,
        pressCloseBox: () => {
          this.#pressCloseBox();
        },
      },
    });
    this.#frame._setDeferredKeyCommands(
      (sample, focusId) => this.#runCommandKeys(sample, focusId)?.type === "consume",
    );
    this.#showing = computed(() => {
      this.#frameStateTick.get();
      return this.lifecycle === "mounted" ? this.frameState().visible : false;
    });
    this.#suspended = computed(() => {
      this.#frameStateTick.get();
      if (this.lifecycle !== "mounted") return true;
      const state = this.frameState();
      return (
        !state.visible ||
        state.closed ||
        state.minimized ||
        state.offDesktop ||
        this.#outOfSight.get()
      );
    });
    this.#active = computed(() => {
      this.#frameStateTick.get();
      return this.lifecycle === "mounted" && this.frameState().active;
    });
    this.#policy = new WindowFramePolicyController({
      command: (command) => this.#frame.sendCommand(command),
    });
    widgetKernel(this.#frame).onWindowFrameEvent(({ event }) => {
      this.#policy.emit(event);
    });
    this.#wireTitle();
    // Its toolbar items' content goes with it, placed on the toolbar or not.
    this.own(() => {
      disposeToolbarItems(untrack(() => this.#toolbarItems.get()));
    });
    this.afterMount(() => {
      this.#wasMounted = true;
    });
    // A window disposed without close() (its sheet's parent closed, etc.) still
    // runs Unload (if any handlers were registered and it was loaded/mounted)
    // and answers a pending dialog with null — unless the program's lifetime
    // ended (§2.5), in which case no Unload runs and no answer resumes a dead
    // owner.
    this.own(() => {
      if (this.#lifetimeEnded) {
        this.#answer = null;
        return;
      }
      const shouldUnload =
        (this.#loaded || this.#wasMounted) && !this.#loadFailed && this.#unload.values().length > 0;
      if (shouldUnload && !this.#closed && !this.#closing) {
        void this.#closeInternal(null, true).catch(() => {});
        return;
      }
      this.#loaded = false;
      this.#closed = true;
      const answer = this.#answer;
      this.#answer = null;
      answer?.(null);
    });
    // The document it shows, from the start; its host then gives the window
    // what a document window has before it is shown.
    if (document) {
      attachDocument(this, document);
      documentAttached(document, this);
    }
  }

  // A pressable title (every app window's) opens the Command Palette, hung
  // under it, on the first press of a click — with no delay — and closes it
  // when it is open. A double-click's second press closes it and does
  // nothing more to the frame: the bare titlebar's double-click maximizes,
  // the title's never does (a document window renames in place: its handler
  // hears the same press after this one). The chevron after it shows on hover,
  // while the palette is open, and on touch. A document's title icon is a proxy for
  // its file (#wireTitleIcon).
  #wireTitle(): void {
    let title: WindowTitle | null = null;
    let chevron: WindowTitleChevron | null = null;
    let icon: WindowTitleIcon | null = null;
    const nodes: WidgetNode[] = [...this.#frame.childNodes];
    for (const node of nodes) {
      if (node instanceof WindowTitle) title = node;
      else if (node instanceof WindowTitleChevron) chevron = node;
      else if (node instanceof WindowTitleIcon) icon = node;
      nodes.push(...node.childNodes);
    }
    if (!title || !chevron) return;
    const pill = title;
    const arrow = chevron;
    this.#titlePill = pill;
    if (icon) this.#wireTitleIcon(icon);
    const pillBounds = (event: { readonly bounds: Rect }): Rect => {
      try {
        return pill.measure();
      } catch {
        return event.bounds;
      }
    };
    widgetKernel(pill).onPressEvent((event) => {
      if (this.lifecycle !== "mounted") return;
      // A modal holds the window: its title does nothing, rename included.
      if (this.#titleBlocked()) return { type: "consume" };
      if (event.clickCount > 1) this.#closePalette();
      else if (!this.#closePalette())
        // A press on the icon inside reports the icon's box; the palette
        // still hangs under the whole title.
        this.#openPalette({ anchor: event.id === pill.id ? event.bounds : pillBounds(event) });
      return;
    });
    const hovered = signal(false);
    pill.onHoverChange((on) => {
      hovered.set(on);
    });
    const shown = computed(() => {
      // Touch is the host's to say, readable once mounted (a frame-state
      // publication follows the mount).
      this.#frameStateTick.get();
      return titleChevronShown({
        hovered: hovered.get(),
        touch: this.environment?.services.pointer?.coarse?.() ?? false,
        paletteOpen: this.#paletteOpen.get(),
      });
    });
    // Painted only when it changes, not on every frame-state publication.
    this.own(
      effect(() => {
        const on = shown.get();
        untrack(() => {
          arrow.shown(on);
          pill.mR(on ? -arrow.slotWidth : 0);
        });
      }),
    );
  }

  // A document window's title icon stands in for its file. Its own press
  // handler takes only a ⌘-click (Ctrl-click off a Mac) for the path menu;
  // a plain press bubbles on to the title (the palette, a double-click's
  // rename). A press that becomes a drag is the renderer's file drag of the
  // proxy's source — the icon blocks the window drag — and a right-click on
  // it reaches #listenForContext flagged `titleIcon`.
  #wireTitleIcon(icon: WindowTitleIcon): void {
    this.#titleIcon = icon;
    widgetKernel(icon).onPressEvent((event) => {
      const proxy = this.#titleIconProxy;
      if (this.lifecycle !== "mounted" || !proxy) return;
      // ⌘-click; Ctrl-click off a Mac. On a Mac a Ctrl-click is the context
      // click, which opens the menu on its own (#listenForContext): its
      // press, should one be reported, is neither the menu nor a title click.
      const mac = shortcutPlatform() === "mac";
      if (mac && event.modifiers.ctrl && !event.modifiers.meta) return { type: "consume" };
      if (!event.modifiers.meta && !(event.modifiers.ctrl && !mac)) return;
      if (this.#titleBlocked()) return { type: "consume" };
      this.#closePalette();
      proxy.menu({ x: event.bounds.left, y: event.bounds.bottom });
      return { type: "consume" };
    });
    // Whether a press or a drag of the icon is under way: its file drag's
    // source is not swapped then (#refreshTitleIconExport).
    widgetKernel(icon).onPointerEvent((event) => {
      if (event.phase === "down") this.#titleIconHeld = true;
      else if (event.phase === "up" || event.phase === "cancel") {
        this.#titleIconHeld = false;
        this.#settleTitleIconExport();
      }
    });
  }

  #titleIcon: WindowTitleIcon | null = null;
  #titleIconProxy: WindowTitleIconProxy | null = null;
  #titleIconHeld = false;
  #titleIconDragging = false;
  #titleIconStale = false;

  #setTitleIconProxy(proxy: WindowTitleIconProxy): Dispose {
    const icon = this.#titleIcon;
    if (!icon) return () => {};
    this.#titleIconProxy = proxy;
    this.#titleIconStale = false;
    this.#applyTitleIconDrag(icon, proxy);
    this.#listenForContext();
    return () => {
      if (this.#titleIconProxy !== proxy) return;
      this.#titleIconProxy = null;
      if (icon.lifecycle !== "disposed") widgetKernel(icon).fileDragSource(null);
      this.#releaseContextListener();
    };
  }

  // A fresh source object every time: the renderer drops the bytes it
  // prepared for the old one.
  #applyTitleIconDrag(icon: WindowTitleIcon, proxy: WindowTitleIconProxy): void {
    widgetKernel(icon).fileDragSource({
      ...proxy.drag,
      // A drag of the file is no press on the title: an open palette goes.
      onStart: (paths) => {
        this.#titleIconDragging = true;
        this.#closePalette();
        proxy.drag.onStart?.(paths);
      },
      onEnd: () => {
        this.#titleIconDragging = false;
        proxy.drag.onEnd?.();
        this.#settleTitleIconExport();
      },
    });
  }

  // The file changed: what was prepared for a drag out of the desktop is
  // old. A press or drag under way keeps its source (swapping it would lose
  // the export that drag carries); the swap waits for it to end.
  #refreshTitleIconExport(): void {
    if (!this.#titleIconProxy) return;
    this.#titleIconStale = true;
    this.#settleTitleIconExport();
  }

  #settleTitleIconExport(): void {
    const icon = this.#titleIcon;
    const proxy = this.#titleIconProxy;
    if (!this.#titleIconStale || !icon || !proxy) return;
    if (this.#titleIconHeld || this.#titleIconDragging || icon.lifecycle === "disposed") return;
    this.#titleIconStale = false;
    this.#applyTitleIconDrag(icon, proxy);
  }

  #titleBlocked(): boolean {
    for (const blocked of this.#titleBlocks) if (blocked()) return true;
    return false;
  }

  /** The renderer mounts the frame; the Window itself is its content child. */
  protected override mountRootNode(): WidgetNode {
    return this.#frame;
  }

  override _mountableAsRoot(): boolean {
    return this.#frame._mountableAsRoot();
  }

  /** @internal Input/focus admission ends before the frame detaches its body. */
  _presentationAlive(): boolean {
    return !this.#disposingFrame && this.lifecycle !== "disposed";
  }

  /** Disposing a window disposes its frame, which cascades back into content. */
  override dispose(): void {
    this.#closePalette();
    if (this.#frame.lifecycle !== "disposed" && !this.#disposingFrame) {
      this.#disposingFrame = true;
      this.#frame.dispose();
      return;
    }
    super.dispose();
  }

  /**
   * Renderer identity of the realized frame.
   *
   * `id` stays the content root's, like any widget; only host code that looks a
   * window up in a renderer's frame registry needs this one.
   */
  private frameId(): WidgetId {
    return this.#frame.id;
  }

  /**
   * Sets the title in the window's titlebar (null: its name).
   *
   * @example
   * ```ts
   * window.title("notes.txt — Text");
   * ```
   */
  title(value: string | null): this {
    if (value !== null && value !== this.#label) {
      this.#label = value;
      this.#presentation.set(this.#presentation.get() + 1);
    }
    const nodes = [...this.#frame.childNodes];
    for (const node of nodes) {
      if (node instanceof WindowTitleLabel) node.setLabel(value ?? this.#name);
      else nodes.push(...node.childNodes);
    }
    // Before it is shown the title waits for the frame (show() carries it).
    if (this.#frame.lifecycle !== "detached") this.#command({ type: "set-title", title: value });
    return this;
  }

  /** The title in the window's titlebar. */
  getTitle(): string {
    return this.#label;
  }

  /**
   * Sets the page every print from this window starts from: its content's
   * `print()`, `printContent()` and `Printer.print`. Options a print gives
   * win over it.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Window
   * var win = Window.new().pageSetup({"orientation": "landscape"})
   * System.print(win.getPageSetup().orientation) //> landscape
   * ```
   */
  pageSetup(setup: PageSetup): this {
    this.#pageSetup = { ...setup };
    return this;
  }

  /** The page prints from this window start from (pageSetup's). */
  getPageSetup(): PageSetup {
    return { ...this.#pageSetup };
  }

  /**
   * Prints `content` without ever showing it — a report, a listing, pages
   * composed only for paper — on this window's page setup. The window must be
   * showing. The content is released (disposed) once the print has ended, or
   * at the next print on a renderer that cannot tell when it ends.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Text, Window
   * var win = Window.new()
   * if (false) win.printContent(Text.new("Only on paper"))
   * ```
   */
  printContent(content: WidgetNode, options: PrintOptions = {}): this {
    if (!this.#printHost || this.#printHost.parent !== this) {
      this.#printHost = new PrintHost();
      this.child(this.#printHost);
    }
    this.#printHost.printContent(content, { ...this.printDefaults(), ...options });
    return this;
  }

  /**
   * Pops `menu`'s items up as a menu over this window: at `x`, `y` (pixels
   * from its content's corner), else where the pointer is. It returns at
   * once; a pick runs the item's Click handlers. The window must be showing.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Menu, Window
   * var edit = Menu.new().add(Menu.new("Cut")).add(Menu.new("Paste"))
   * var win = Window.new()
   * if (false) win.popupMenu(edit, 10, 20)
   * ```
   */
  popupMenu(menu: Menu, x?: number, y?: number): this {
    const environment = this.requireEnvironment();
    let at: { x: number; y: number } | null = null;
    if (x !== undefined && y !== undefined) {
      const box = this.measure();
      at = { x: box.left + x, y: box.top + y };
    } else {
      at = environment.services.pointer?.read() ?? null;
      if (!at) {
        const box = this.measure();
        at = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      }
    }
    openMenu({ x: at.x, y: at.y, items: menu, opener: this }, environment);
    return this;
  }

  readonly #commands = signal<readonly Command[]>([]);
  /** Commands the window system added (`windowSystem(win).addCommand`): no
   *  content generation takes them away. */
  readonly #systemCommands = new WeakSet<Command>();
  readonly #titleCommands = signal<readonly string[]>([]);
  #commandKeys = false;
  #deliveringKey = false;

  /**
   * Adds a command to the window: its key chords run it (again on every
   * repeat of a held key) while the window has the focus, and the title
   * palette and menus can list it. A plain key yields to a text field or a
   * control that uses the key itself, like a slider's arrows. When two
   * commands share a chord, the first enabled one added wins. Throws when
   * the window already has a command with the same id. Commands added while
   * a view is built leave with that view's content generation (the window
   * system's own commands stay).
   *
   * @example
   * ```wren
   * import "gui/commands" for Command
   * import "gui/toolkit" for Window
   * var win = Window.new().title("Notes")
   * win.addCommand(Command.new("save", "Save").shortcut("mod+s").onRun {|e| System.print("saved") })
   * System.print(win.command("save").getLabel()) //> Save
   * ```
   */
  addCommand(command: Command): this {
    return this.#addCommandInternal(command, true);
  }

  #addCommandInternal(command: Command, listenKeys: boolean): this {
    if (untrack(() => this.#commands.get()).some((c) => c.id === command.id)) {
      throw new Error(`duplicate command id: ${command.id}`);
    }
    this.#commands.set([...untrack(() => this.#commands.get()), command]);
    if (listenKeys) this.#listenForCommandKeys();
    return this;
  }

  /** Runs the window's commands from its keys, once. */
  #listenForCommandKeys(): void {
    if (!this.#commandKeys) {
      this.#commandKeys = true;
      // A held key repeats its command, as it did through Window.onKey.
      // With nothing inside focused, the content hears a key as its own
      // stroke (rootKey) and the commands run from it too, as they do from a
      // focused widget's bubbling key: before the app's `onKey`.
      this.onKeyEvent((event) => {
        if (this.#deliveringKey) return;
        if (event.kind !== "down") return;
        const sample = {
          key: event.key,
          code: event.code,
          ctrl: event.modifiers.ctrl,
          meta: event.modifiers.meta,
          alt: event.modifiers.alt,
          shift: event.modifiers.shift,
          inText: event.inText ?? false,
          inLocalControl: event.inLocalControl ?? false,
        };
        const hold = currentKeyHold();
        if (hold?.hasDeferrals && this.#matchCommandKey(sample, event.id)) {
          hold.deferCommands();
          return;
        }
        return this.#runCommandKeys(sample, event.id);
      });
      // A key the content did not hear (no focus owner and no root stroke)
      // reaches the frame's key handler, which runs the commands then.
      this.#frame.setKeyHandler(this.#frameKeys(this.#keyHandler));
    }
  }

  /** Runs the command a key press names, if one is enabled; `focusId` is the
   *  focused widget the press came from (null: nothing in the window). */
  #runCommandKeys(sample: ChordSample, focusId: WidgetId | null): WidgetEventResponse | undefined {
    return this.#matchCommandKey(sample, focusId)?.run() ? { type: "consume" } : undefined;
  }

  #matchCommandKey(sample: ChordSample, focusId: WidgetId | null): Command | null {
    // A focused text field or editor answers its editing keys (⌘C, ⌘Z…)
    // itself: no command takes them from it, the Edit commands included.
    if (focusId !== null && isEditingChord(sample) && this.#editingKeysClaimed(focusId))
      return null;
    // A chord that names the Shift a press has beats one that leaves it
    // out (a sign matches with or without Shift): ⇧⌘] is Bring to Front's,
    // never Bring Forward's ⌘], even while there is nothing to bring.
    // A submenu's children run by their keys too (Tile ▸ Left), so the key
    // a palette row or menu row shows always works.
    const keyed: Command[] = [];
    const seen = new Set<Command>();
    const walk = (commands: readonly Command[]) => {
      for (const command of commands) {
        if (seen.has(command)) continue;
        seen.add(command);
        keyed.push(command);
        walk(command.getChildren());
      }
    };
    untrack(() => {
      walk(this.#commands.get());
    });
    let exactMatch = false;
    for (const exact of [true, false]) {
      if (!exact && exactMatch) break;
      for (const command of keyed) {
        for (const chord of availableShortcuts(command.getShortcuts())) {
          const parsed = parseChord(chord);
          if (exact !== (parsed.shift === sample.shift)) continue;
          if (!chordMatches(parsed, sample)) continue;
          exactMatch ||= exact;
          // A disabled or hidden command leaves its key for whoever is next.
          if (!command.isEnabled() || !command.isVisible()) continue;
          return command;
        }
      }
    }
    return null;
  }

  /** Runs a command's key as if it came from the window's focused widget
   *  (or from nothing inside it). */
  #runFocusedCommandKeys(sample: ChordSample): boolean {
    const environment = widgetKernel(this).environment;
    const owner = environment ? inputRoutingScopeFor(environment).focus.current() : null;
    const focusId = owner && Object.is(owner.root, this._root) ? owner.id : null;
    return this.#runCommandKeys(sample, focusId)?.type === "consume";
  }

  #deliverKey(sample: KeyStrokeSample, from?: WidgetNode): WidgetEventResponse {
    const environment = widgetKernel(this).environment;
    const owner = environment ? inputRoutingScopeFor(environment).focus.current() : null;
    const focused = owner && Object.is(owner.root, this._root) ? owner.id : null;
    const find = (node: WidgetNode): WidgetNode | null => {
      if (node.id === focused) return node;
      for (const child of node.childNodes) {
        const found = find(child);
        if (found) return found;
      }
      return null;
    };
    const target =
      from?._root === this._root ? from : focused === null ? this : (find(this) ?? this);
    const event = {
      type: "key" as const,
      id: target.id,
      kind: sample.kind,
      key: sample.key,
      code: sample.code,
      keyCode: sample.keyCode,
      location: sample.location,
      repeat: sample.repeat,
      composing: sample.composing,
      inText: sample.inText,
      inLocalControl: sample.inLocalControl,
      modifiers: { shift: sample.shift, ctrl: sample.ctrl, alt: sample.alt, meta: sample.meta },
    };
    this.#deliveringKey = true;
    try {
      return widgetKernel(target).dispatchEvent(event);
    } finally {
      this.#deliveringKey = false;
    }
  }

  /** The frame's key handler: a command's chord runs before the app's `onKey`.
   *  A focused widget in this window has already offered the chord to its
   *  command listener, so only a fallback route scans commands here. */
  #frameKeys(handler: WindowKeyHandler | null): WindowKeyHandler | null {
    if (!this.#commandKeys) return handler;
    return (info) => {
      const environment = widgetKernel(this).environment;
      const owner = environment ? inputRoutingScopeFor(environment).focus.current() : null;
      // (A focus route and a widget root are one object for a mounted root.)
      if (!owner || !Object.is(owner.root, this._root)) {
        const response = this.#runCommandKeys(
          {
            key: info.key,
            ...(info.code !== undefined ? { code: info.code } : {}),
            ctrl: info.ctrl,
            meta: info.meta,
            alt: info.alt,
            shift: info.shift,
            inText: info.inText,
            inLocalControl: info.inLocalControl ?? false,
          },
          null,
        );
        if (response) return response;
      }
      return handler?.(info);
    };
  }

  /** Whether the widget with this id inside the window, or one around it,
   *  answers the editing keys itself (`claimEditingKeys`). */
  #editingKeysClaimed(id: WidgetId): boolean {
    const find = (node: WidgetNode): WidgetNode | null => {
      if (node.id === id) return node;
      for (const child of node.childNodes) {
        const found = find(child);
        if (found) return found;
      }
      return null;
    };
    for (let node = find(this); node && node !== this; node = node.parent)
      if (claimsEditingKeys(node)) return true;
    return false;
  }

  /** Takes the command with this id off the window, and its keys with it. */
  removeCommand(id: string): this {
    this.#commands.set(untrack(() => this.#commands.get()).filter((c) => c.id !== id));
    return this;
  }

  /** The window's commands in the order they were added. */
  commands(): readonly Command[] {
    return this.#commands.get();
  }

  /** The command with this id, or null. */
  command(id: string): Command | null {
    return this.#commands.get().find((c) => c.id === id) ?? null;
  }

  readonly #undoHistory = signal<UndoHistory | null>(null);

  /**
   * Gives the window an undo history (null takes it away): the History
   * command and panel show its steps, and Undo and Redo act on it when
   * nothing focused (a field, an editor, the window's own edit operations)
   * takes them.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Window
   * import "gui/undo-history" for UndoHistory
   * var win = Window.new().undoHistory(UndoHistory.new())
   * System.print(win.getUndoHistory() != null) //> true
   * ```
   */
  undoHistory(value: UndoHistory | null): this {
    this.#undoHistory.set(value);
    return this;
  }

  /** The window's undo history, or null (a reactive read). */
  getUndoHistory(): UndoHistory | null {
    return this.#undoHistory.get();
  }

  /**
   * Sets the commands the title palette lists, in order: command ids, and
   * "separator" for a rule between groups. An id the window has no command
   * for is skipped when the palette is drawn.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Window
   * var win = Window.new().titleCommands(["save", "separator", "print"])
   * System.print(win.getTitleCommands().count) //> 3
   * ```
   */
  titleCommands(entries: readonly string[]): this {
    this.#titleCommands.set(entries.slice());
    return this;
  }

  /** The command ids and separators the title palette lists. */
  getTitleCommands(): readonly string[] {
    return this.#titleCommands.get();
  }

  // ── The toolbar slot ────────────────────────────────────────────────────
  // One optional toolbar per window, drawn by the frame between the titlebar
  // and the content while it has a command or an item to show and the user
  // has not hidden it. The app declares a default arrangement; the user's
  // arrangement, labels style and hidden flag are saved per app and toolbar
  // id (`yore-toolbar.<app>.<id>`), null meaning the app's default.

  readonly #toolbarDecl = signal<{
    readonly id: string;
    readonly defaults: readonly ToolbarEntry[];
    readonly labels: ToolbarLabels;
  } | null>(null);
  readonly #toolbarItems = signal<readonly ToolbarItem[]>([]);
  #workerToolbarHolder: Box | null = null;
  #mirroredToolbarHolder: Box | null = null;
  #workerChromeIntent: ((intent: WorkerChromeIntent) => void) | null = null;
  #workerToolbarState: WorkerToolbarState | null = null;
  readonly #toolbarSaved = signal<SavedToolbar>(NOTHING_SAVED);
  /** The key #toolbarSaved was read from (null: not read yet). */
  #toolbarSavedKey: string | null = null;
  #toolbarSlot: WindowToolbar | null = null;
  readonly #toolbarMenuHandlers = new Set<(point: { x: number; y: number }) => void>();
  /** Set while the user's own choice (an arrangement, labels or the hidden
   *  flag) is being applied. */
  #toolbarUserChange = false;
  /** Whether the frame's size came from an exact content size
   *  (`setBodySize`, a `contentWidth` mount) that no frame size has
   *  replaced since. */
  #exactBody = false;

  /**
   * Gives the window a toolbar: `defaults` is the app's arrangement — command
   * ids, toolbar item ids, "separator", "space" and "flexible-space" — and
   * `options.id` names the toolbar, so the user's own arrangement of it is
   * saved for the app. An id the window has no command or item for is left
   * out until it has one. The toolbar is drawn only while it shows a command
   * or an item and the user has not hidden it.
   *
   * @example
   * ```wren
   * import "gui/commands" for Command
   * import "gui/toolkit" for Window
   * var win = Window.new().title("Notes")
   * win.addCommand(Command.new("bold", "Bold").icon("format-bold"))
   * win.toolbar(["bold", "separator", "italic"], {"id": "main"})
   * System.print(win.toolbarEntries()) //> [bold, separator]
   * ```
   *
   * @example
   * ```ts
   * import { Command } from "../../sdk/gui/commands.ts";
   * window.addCommand(new Command("bold", "Bold").icon("format-bold"));
   * window.toolbar(["bold", "separator", "italic"], { id: "main", labels: "icons" });
   * ```
   */
  toolbar(defaults: readonly ToolbarEntry[], options: WindowToolbarOptions): this {
    this.#toolbarDecl.set({
      id: options.id,
      defaults: defaults.slice(),
      labels: options.labels ?? "icons",
    });
    this.#workerToolbarState = null;
    this.#loadToolbarSaved();
    if (!this.#workerToolbarHolder) this.#ensureToolbarSlot();
    return this;
  }

  /** Offers a widget for the toolbar under the item's id, for the
   *  arrangement to name. An item with the same id is replaced. Items added
   *  while a view is built leave with that view's content generation. */
  addToolbarItem(item: ToolbarItem): this {
    const all = untrack(() => this.#toolbarItems.get());
    const replaced = all.filter((i) => i.id === item.id && i !== item);
    this.#toolbarItems.set([...all.filter((i) => i.id !== item.id), item]);
    this.#syncWorkerToolbarContent();
    disposeToolbarItems(replaced);
    return this;
  }

  #syncWorkerToolbarContent(): void {
    const holder = this.#workerToolbarHolder;
    if (!holder) return;
    for (const item of this.#toolbarItems.get()) {
      const content = item.getContent();
      if (content && content.lifecycle !== "disposed" && content.parent !== holder)
        holder.append(content);
    }
  }

  #syncMirroredToolbarContent(): void {
    const holder = this.#mirroredToolbarHolder;
    if (!holder) return;
    for (const item of this.#toolbarItems.get()) {
      const content = item.getContent();
      if (content && content.lifecycle !== "disposed" && !content.parent) holder.append(content);
    }
  }

  /** The toolbar items the window offers, in the order they were added. */
  toolbarItems(): readonly ToolbarItem[] {
    return this.#toolbarItems.get();
  }

  /** What the toolbar shows, in order: the user's arrangement or the app's
   *  default, less any id the window has no command or item for. Empty when
   *  the window has no toolbar. */
  toolbarEntries(): readonly ToolbarEntry[] {
    if (this.#workerToolbarState) return this.#workerToolbarState.entries;
    const decl = this.#toolbarDecl.get();
    if (!decl) return [];
    const known = new Set<ToolbarEntry>();
    for (const command of this.#commands.get()) known.add(command.id);
    for (const item of this.#toolbarItems.get()) known.add(item.id);
    return resolveArrangement(decl.defaults, this.#toolbarSaved.get().entries, known);
  }

  /** Sets the user's arrangement of the toolbar and saves it (null: back to
   *  the app's default). */
  setToolbarEntries(entries: readonly ToolbarEntry[] | null): this {
    if (this.#workerChromeIntent) {
      this.#workerChromeIntent({
        type: "toolbar-entries",
        entries: entries ? entries.slice() : null,
      });
      return this;
    }
    return this.#saveToolbar({ entries: entries ? entries.slice() : null });
  }

  /** The user's saved arrangement of the toolbar, or null where it follows the app's default. */
  getToolbarEntries(): readonly ToolbarEntry[] | null {
    return this.#toolbarSaved.get().entries;
  }

  /** How the toolbar's command buttons look: "icons" or "icons-and-text". */
  toolbarLabels(): ToolbarLabels {
    if (this.#workerToolbarState) return this.#workerToolbarState.labels;
    return this.#toolbarSaved.get().labels ?? this.#toolbarDecl.get()?.labels ?? "icons";
  }

  /** Sets how the toolbar's command buttons look and saves it (null: back
   *  to the app's default). */
  setToolbarLabels(labels: ToolbarLabels | null): this {
    if (this.#workerChromeIntent) {
      this.#workerChromeIntent({ type: "toolbar-labels", labels });
      return this;
    }
    return this.#saveToolbar({ labels });
  }

  /** The user's saved look of the toolbar's buttons, or null where it follows the app's default. */
  getToolbarLabels(): ToolbarLabels | null {
    return this.#toolbarSaved.get().labels;
  }

  /** Whether the user has hidden the toolbar. */
  toolbarHidden(): boolean {
    if (this.#workerToolbarState) return this.#workerToolbarState.hidden;
    return this.#toolbarSaved.get().hidden ?? false;
  }

  /** Hides (true) or shows (false) the toolbar and saves it (null: back to
   *  shown). */
  setToolbarHidden(hidden: boolean | null): this {
    if (this.#workerChromeIntent) {
      this.#workerChromeIntent({ type: "toolbar-hidden", hidden });
      return this;
    }
    return this.#saveToolbar({ hidden });
  }

  /** Whether the user saved the toolbar hidden, or null where it follows the default (shown). */
  isToolbarHidden(): boolean | null {
    return this.#toolbarSaved.get().hidden;
  }

  /** Whether the app shows the toolbar (`toolbarVisible`), apart from the
   *  user's own Hide Toolbar. */
  readonly #toolbarVisible = signal(true);

  /**
   * Shows (true, the default) or hides (false) the toolbar for the app's
   * own reasons — a full-window mode, say — without touching the user's Hide
   * Toolbar choice. Its commands keep their keys while it is hidden.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Window
   * // Playing a slideshow: the strip goes, its keys stay.
   * var win = Window.new().title("Slides").toolbarVisible(false)
   * ```
   */
  toolbarVisible(visible: boolean): this {
    this.#toolbarVisible.set(visible);
    return this;
  }

  /**
   * Whether the app shows the toolbar (`toolbarVisible`), apart from the user's own Hide Toolbar.
   */
  isToolbarVisible(): boolean {
    return this.#toolbarVisible.get();
  }

  /** `toolbarVisible()` that follows a signal: the toolbar shows while it
   *  reads true. */
  bindToolbarVisible(visible: ReadSignal<boolean>): this {
    return this.own(effect(() => this.toolbarVisible(visible.get())));
  }

  #toolbarKey(): string | null {
    const decl = untrack(() => this.#toolbarDecl.get());
    return decl ? arrangementKey(this.#app, decl.id) : null;
  }

  /** Reads the saved arrangement when the key it lives under has changed
   *  (the toolbar was declared, or the window learned its app). */
  #loadToolbarSaved(): void {
    const key = this.#toolbarKey();
    if (key === this.#toolbarSavedKey) return;
    this.#toolbarSavedKey = key;
    this.#toolbarSaved.set(key ? parseSavedToolbar(readPersistentValue(key)) : NOTHING_SAVED);
  }

  #saveToolbar(change: Partial<SavedToolbar>): this {
    this.#loadToolbarSaved();
    const next = { ...untrack(() => this.#toolbarSaved.get()), ...change };
    // The strip follows at once (effects run on set), as the user's change.
    this.#toolbarUserChange = true;
    try {
      this.#toolbarSaved.set(next);
    } finally {
      this.#toolbarUserChange = false;
    }
    const key = this.#toolbarSavedKey;
    if (key) writePersistentValue(key, serializeSavedToolbar(next));
    return this;
  }

  /** Whether the window wants its strip: the toolbar shows a command or an
   *  item, neither the app nor the user has hidden it, and the window has
   *  commands. */
  #toolbarWanted(): boolean {
    if (!this.#toolbarVisible.get() || this.toolbarHidden()) return false;
    if (this.#commands.get().length === 0) return false;
    return this.toolbarEntries().some((entry) => !TOOLBAR_SPACERS.has(entry));
  }

  /** Whether the window is rolled up to its titlebar. */
  #toolbarRolledUp(): boolean {
    this.#frameStateTick.get();
    return this.#frame.lifecycle === "mounted" && this.frameState().collapsed;
  }

  /** Makes the slot the first time the window gets a toolbar, and keeps it
   *  in the frame while #toolbarWanted says. The slot and its effect belong
   *  to the window, not to the view that declared the toolbar. */
  #ensureToolbarSlot(): void {
    if (this.#workerToolbarHolder) return;
    if (this.#toolbarSlot) return;
    const slot = new WindowToolbar({
      entries: () => this.toolbarEntries(),
      labels: () => this.toolbarLabels(),
      command: (id) => this.command(id),
      item: (id) => this.#toolbarItems.get().find((item) => item.id === id) ?? null,
      retain: (content) => {
        if (this.#mirroredToolbarHolder) this.#mirroredToolbarHolder.append(content);
        else content.parent?.remove(content);
      },
      menu: (x, y) => {
        for (const handler of Array.from(this.#toolbarMenuHandlers)) handler({ x, y });
      },
    });
    this.#toolbarSlot = slot;
    const stop = root((dispose) => {
      effect(() => {
        const wanted = this.#toolbarWanted();
        const rolledUp = this.#toolbarRolledUp();
        untrack(() => {
          this.#placeToolbarSlot(slot, wanted, rolledUp);
        });
      });
      return dispose;
    });
    this.own(() => {
      stop();
      if (slot.lifecycle !== "disposed") slot.dispose();
    });
  }

  /**
   * Puts the slot between the titlebar and the content, or takes it out.
   * On a placed window whose height the window system set (not maximized,
   * not sized to its content by the frame), the frame grows or shrinks by
   * the strip so the content keeps its size, as a body sized with
   * `contentWidth`/`setBodySize` before the view declared its toolbar must.
   *
   * It does that when the user shows or hides the strip (or changes what
   * it holds), and when the frame was sized from its content. A strip that
   * arrives with the view on a frame restored from its saved geometry (or
   * sized by the app's frame width and height) comes out of the content
   * instead: that frame already is the size the user left it at, strip
   * included, so a saved height never grows from one launch to the next.
   *
   * Rolling the window up only hides the strip: the frame keeps its room
   * for it, so rolling down again changes nothing. (A strip that comes or
   * goes while the window is rolled up cannot be measured, so the content
   * takes the difference then.)
   */
  #placeToolbarSlot(slot: WindowToolbar, wanted: boolean, rolledUp: boolean): void {
    const frame = this.#frame;
    if (slot.isHidden() !== rolledUp) slot.hidden(rolledUp);
    if (wanted === (slot.parent === frame)) return;
    const keepContent = !rolledUp && (this.#toolbarUserChange || this.#exactBody);
    const before = keepContent ? this.#bodyHeightForToolbar() : null;
    if (wanted) frame.insert(slot, frame.childNodes.indexOf(this));
    else frame.remove(slot);
    if (before === null) return;
    try {
      const delta = before - this.measureLayout().height;
      if (Math.abs(delta) >= 0.5)
        this.#setFrameGeometry({ height: Math.round(this.frame().height + delta) });
    } catch {
      // A renderer that cannot measure keeps the frame as it is.
    }
  }

  /** The content's height when the frame should keep it across the strip
   *  coming or going, or null when the frame keeps its own size. */
  #bodyHeightForToolbar(): number | null {
    if (this.#frame.lifecycle !== "mounted" || this.#frame._root === null) return null;
    try {
      const state = this.frameState();
      // Maximized, tiled or rolled up, the frame's size is the desktop's
      // (or the titlebar's): it stays, and the content takes the difference.
      if (state.maximized || this.#tiled || state.collapsed || this.#frameOptions.mobile)
        return null;
      if (typeof this.authoredGeometry().height !== "number") return null;
      // No box to measure (a DOM window held display:none while minimized):
      // the content takes the difference.
      const height = this.measureLayout().height;
      return height > 0 ? height : null;
    } catch {
      return null;
    }
  }

  /** Whether the window is tiled to a region of the desktop (`setTiled`). */
  #tiled = false;
  readonly #paletteSearches = signal<readonly PaletteSearch[]>([]);
  #titlePill: WindowTitle | null = null;
  readonly #titleBlocks = new Set<() => boolean>();
  #palette: CommandPalette | null = null;
  readonly #paletteOpen = signal(false);

  /**
   * Adds a search to the window's Command Palette: a query that starts with
   * its prefix searches its items instead of the commands, and a pick
   * reports the item's id. A search whose prefix is empty takes every plain
   * query, and the commands are typed after `>`. Searches added while a view
   * is built leave with that view's content generation.
   *
   * @example
   * ```wren
   * import "gui/palette" for PaletteSearch
   * import "gui/toolkit" for Window
   * var notes = PaletteSearch.new("@", "Go to a note").items([{"id": "a", "label": "Apples"}])
   * var win = Window.new().title("Notes").addPaletteSearch(notes)
   * ```
   *
   * @example
   * ```ts
   * import { PaletteSearch, Window } from "../../sdk/gui/toolkit.ts";
   * const notes = new PaletteSearch("@", "Go to a note").onPick(({ id }) => console.log(id));
   * new Window().title("Notes").addPaletteSearch(notes);
   * ```
   */
  addPaletteSearch(search: PaletteSearch): this {
    this.#paletteSearches.set([...untrack(() => this.#paletteSearches.get()), search]);
    return this;
  }

  /**
   * Opens the window's Command Palette: its commands, the curated ones
   * first, searchable as you type. It hangs under the title ("title") or
   * from the top of the window's content ("center", the default); a query
   * opens it with that text typed. The window must be showing.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Window
   * var win = Window.new().title("Notes")
   * if (false) win.openCommandPalette({"anchor": "title"})
   * ```
   *
   * @example
   * ```ts
   * import { Window } from "../../sdk/gui/toolkit.ts";
   * const win = new Window().title("Notes");
   * if (win.isShowing()) win.openCommandPalette({ query: "save" });
   * ```
   */
  openCommandPalette(options: CommandPaletteOpenOptions = {}): this {
    if (this.#workerChromeIntent) {
      if (!this.isShowing()) throw new Error("Cannot open a hidden window's command palette");
      this.#workerChromeIntent({ type: "open-palette", options });
      return this;
    }
    const anchor = options.anchor === "title" ? this.#titleBounds() : null;
    return this.#openPalette({
      ...(options.query !== undefined ? { query: options.query } : {}),
      anchor,
    });
  }

  /** The title pill's box, or null when the frame shows none. */
  #titleBounds(): Bounds | null {
    const nodes: WidgetNode[] = [...this.#frame.childNodes];
    for (const node of nodes) {
      if (node.kind === "window-title") {
        const box = node.measure();
        return box.right > box.left ? box : null;
      }
      nodes.push(...node.childNodes);
    }
    return null;
  }

  readonly #paletteOpening = new Set<() => void | Promise<void>>();

  /** Tells the palette-opening listeners, each on its own: one that throws
   *  or rejects is reported and the others (and the palette) carry on. The
   *  promise settles when every listener has, never with an error. */
  #notifyPaletteOpening(): Promise<void> {
    const settled = Array.from(this.#paletteOpening, (handler) => {
      try {
        return Promise.resolve(handler()).catch((error: unknown) => {
          console.warn("[command-palette] an opening listener failed:", error);
        });
      } catch (error) {
        console.warn("[command-palette] an opening listener failed:", error);
        return Promise.resolve();
      }
    });
    return Promise.all(settled).then(() => {});
  }

  #openPalette(request: WindowCommandPaletteRequest): this {
    this.#closePalette();
    void this.#notifyPaletteOpening();
    const environment = this.requireEnvironment();
    if (this.#frame.lifecycle !== "mounted") return this;
    const content = this.measure();
    const anchor = request.anchor ?? null;
    const palette = openPaletteOverlay(
      {
        window: this,
        at: anchor
          ? { center: (anchor.left + anchor.right) / 2, top: anchor.bottom + 2 }
          : { center: (content.left + content.right) / 2, top: content.top + 4 },
        width: quickOpenWidth(content),
        searches: untrack(() => this.#paletteSearches.get()),
        ...(request.query !== undefined ? { query: request.query } : {}),
        // A press on the title toggles it: the title's handler closes it.
        ...(this.#titlePill ? { trigger: this.#titlePill } : {}),
      },
      environment,
    );
    this.#palette = palette;
    this.#paletteOpen.set(true);
    // A window that goes away (closed, hidden, minimized, off its desktop)
    // takes its palette with it: nothing may run on a window nobody sees.
    const stopWatch = root((dispose) => {
      effect(() => {
        if (this.#suspended.get()) untrack(() => this.#closePalette());
      });
      return dispose;
    });
    palette.onDismiss(() => {
      stopWatch();
      if (this.#palette === palette) {
        this.#palette = null;
        this.#paletteOpen.set(false);
      }
    });
    return this;
  }

  /** Closes the palette; false when none was open. */
  #closePalette(): boolean {
    const palette = this.#palette;
    this.#palette = null;
    if (!palette) return false;
    this.#paletteOpen.set(false);
    palette.close();
    return true;
  }

  protected override printDefaults(): PrintOptions {
    return { title: this.#label, ...this.#pageSetup };
  }

  /**
   * Shows the window. The first time, it goes on the desktop as a window of
   * the program `owner` belongs to (a script's own window, supplied for it);
   * after that it comes back where it was. Given a lifetime (a script's,
   * supplied for it), the window closes when the lifetime ends. Its
   * canvases paint in that program's drawing thread (supplied for it). It
   * is put up by the window host of `environment` (the program's, supplied
   * for it), else of the environment `owner` is shown in; with neither
   * there is no window host, and showing it throws. It settles once the
   * window is on the desktop (or its host gave up on it), so the code after
   * it finds the window's content mounted.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Window, Text
   * Window.new().title("Hello").setBodySize(240, 80).children([Text.new("Hi!")]).show()
   * ```
   */
  /**
   * Loads the window: its Load handlers run, once, one after another, each
   * finishing (an async one included) before the next. `arg` is what they
   * get (showDialog's argument). Settles when the last has finished; a
   * failing handler fails the load ("Load failed"), and the ones after it
   * do not run.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Window
   * var win = Window.new()
   * win.onLoad {|e| System.print("loading %(e.arg)") }
   * win.load(3) //> loading 3
   * win.load(4)
   * ```
   */
  async load(arg: JsonValue = null): Promise<this> {
    if (this.#closed || this.#closing) return this;
    // Called from inside its own Load (a handler that loads the window): the
    // load under way is that handler's caller, so waiting for it would wait
    // for itself. It answers at once. Any other caller waits for the load.
    if (inLoad(this)) return this;
    if (!this.#loading) {
      this.#loaded = true;
      this.#loading = (async () => {
        for (const fn of this.#load.values()) {
          if (this.#closed) return;
          try {
            await withLoadContext([this], () => fn(arg));
          } catch (cause) {
            // A Load that failed leaves nothing to show or unload: the window
            // is done (one-shot), and its Unload does not run.
            this.#loaded = false;
            this.#loadFailed = true;
            const failure = new Error("Load failed", { cause });
            try {
              await this.close();
            } catch (cleanup) {
              throw new AggregateError([failure, cleanup], "Window load and cleanup failed");
            }
            throw failure;
          }
        }
      })();
    }
    await this.#loading;
    return this;
  }

  /** Whether the window is loaded (its Load has run and it is not closed). */
  isLoaded(): boolean {
    return this.#loaded;
  }

  /**
   * Shows the window, loading it first: it appears once its Load has
   * finished, and the call settles once it is on the desktop, so the code
   * after it finds the window's controls there. With no Load handlers it
   * presents synchronously. A Load that fails leaves it unshown, and the call
   * fails too; one that closes the window shows nothing. Called from inside
   * its own Load, it shows the window at once.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Window, Text
   * Window.new().title("Hello").setBodySize(240, 80).children([Text.new("Hi!")]).show()
   * ```
   */
  show(
    owner: Window | null = null,
    signal?: AbortSignal,
    drawing?: DrawingThread,
    program?: ProgramContext,
    environment?: UiEnvironment,
  ): Promise<this> {
    if (this.#closed || this.#closing) throw new Error("the window was closed");
    const present = () =>
      this.present(
        owner,
        { sheet: false, center: this.#startPosition === "center" },
        signal,
        drawing,
        program,
        environment,
      );
    if (inLoad(this)) {
      const outer = this.#pending;
      if (!outer?.dialog) {
        if (outer) outer.presented = true;
        present();
      }
      return this.#opened.then(() => this);
    }
    if (!this.#loading && this.#load.values().length === 0) {
      // No Load handlers: present synchronously so callers without Load see
      // synchronous host/lifetime validation and synchronous presentation.
      this.#loaded = true;
      present();
      return this.#opened.then(() => this);
    }
    // Validate lifetime and host synchronously before awaiting Load so "no
    // window host" and "has ended" still throw before Load runs.
    const lifetime = windowLifetime(this) ?? signal;
    if (lifetime?.aborted) throw new Error("the program that showed the window has ended");
    if (this.#frame.lifecycle !== "mounted") {
      if (this.#frame.lifecycle === "disposed") throw new Error("the window was closed");
      windowHostFor(owner, environment);
    }
    return (async () => {
      if (!this.#loading) {
        const pending = { presented: false, dialog: false };
        this.#pending = pending;
        try {
          await this.load();
        } finally {
          if (this.#pending === pending) this.#pending = null;
        }
        if (this.#isLifecycleClosed()) return this;
        if (!pending.presented) present();
      } else {
        await this.load();
        if (this.#isLifecycleClosed()) return this;
        present();
      }
      await this.#opened;
      return this;
    })();
  }

  /**
   * Loads the window with `arg`, shows it as a dialog and waits: the answer is
   * what `close(result)` passed — null when the user closed it. It is a sheet
   * on the caller's window when reachable, else a screen modal; on mobile, a
   * screen modal.
   */
  showDialog(
    arg: JsonValue = null,
    owner: Window | null = null,
    environment?: UiEnvironment,
    drawing?: DrawingThread,
    program?: ProgramContext,
    signal?: AbortSignal,
  ): Promise<JsonValue> {
    const answer = this.#showDialog(arg, owner, environment, drawing, program, signal);
    noteQuestion(owner, answer, {
      signal: windowLifetime(this) ?? signal,
      isOver: () => this.#lifetimeEnded,
    });
    return answer;
  }

  async #showDialog(
    arg: JsonValue,
    owner: Window | null,
    environment?: UiEnvironment,
    drawing?: DrawingThread,
    program?: ProgramContext,
    signal?: AbortSignal,
  ): Promise<JsonValue> {
    const lifetime = windowLifetime(this) ?? signal;
    if (lifetime?.aborted) return new Promise<JsonValue>(() => {});
    if (this.#closed || this.#closing) throw new Error("the window was closed");
    const inside = inLoad(this);
    if (this.#loaded && !inside) throw new Error("the window is already loaded: close() it first");
    if (this.#answer) throw new Error("the window is already a dialog");
    const answer = new Promise<JsonValue>((resolve) => {
      this.#answer = resolve;
    });
    const present = () =>
      this.present(
        owner,
        { sheet: owner !== null, modal: owner === null, center: true },
        signal,
        drawing,
        program,
        environment,
      );
    if (inside) {
      if (this.#pending) this.#pending.presented = true;
      present();
      return answer;
    }
    const pending = { presented: false, dialog: true };
    this.#pending = pending;
    try {
      await this.load(arg);
    } catch (error) {
      this.#answer = null;
      throw error;
    } finally {
      if (this.#pending === pending) this.#pending = null;
    }
    if (this.#lifetimeEnded || (!this.#isLifecycleClosed() && lifetime?.aborted)) {
      this.#answer = null;
      return new Promise<JsonValue>(() => {});
    }
    if (!this.#isLifecycleClosed() && !pending.presented) {
      try {
        present();
      } catch (error) {
        this.#answer = null;
        throw error;
      }
    }
    return answer;
  }

  /** Whether the window is shown as a dialog: from showDialog until it closes. */
  isDialog(): boolean {
    return this.#answer !== null;
  }

  /** Hides the window. It stays loaded: its controls keep their values. */
  hide(): this {
    this.conceal();
    return this;
  }

  /**
   * Closes the window programmatically: its Unload handlers run, one after
   * another, each finishing (an async one included) before the next, then its
   * window leaves the desktop (a dialog's sheet slides away). A dialog's
   * `showDialog` answers `result` (null when none is given). Never asks about
   * unsaved changes. A failing handler does not stop later handlers or the
   * close, and the call fails afterwards ("Unload failed"). Called from inside
   * its own Unload, it answers at once.
   */
  close(result: JsonValue = null): Promise<this> {
    return this.#closeInternal(result, false);
  }

  #closeInternal(result: JsonValue, fromDispose: boolean): Promise<this> {
    if (this.#closed) return Promise.resolve(this);
    if (this.#closing) return inLoad(this) ? Promise.resolve(this) : this.#closing;
    const shouldUnload =
      !this.#unloadFired &&
      !this.#lifetimeEnded &&
      !this.#loadFailed &&
      (this.#loaded || this.#wasMounted);
    if (shouldUnload) this.#unloadFired = true;
    const handlers = shouldUnload ? this.#unload.values() : [];
    let failure: { cause: unknown } | null = null;
    const finish = (): this | Promise<this> => {
      this.#loaded = false;
      this.#closed = true;
      this.#closing = null;
      const answer = this.#answer;
      this.#answer = null;
      const departed = fromDispose ? undefined : this.leave();
      if (departed instanceof Promise) {
        return departed.then(() => {
          if (!this.#lifetimeEnded) answer?.(result);
          if (failure) throw new Error("Unload failed", failure);
          return this;
        });
      }
      if (!this.#lifetimeEnded) answer?.(result);
      if (failure) throw new Error("Unload failed", failure);
      return this;
    };
    const from = (i: number): this | Promise<this> => {
      for (; i < handlers.length; i++) {
        let ran: void | Promise<void>;
        try {
          ran = withLoadContext([this], requiredItem(handlers, i));
        } catch (cause) {
          failure ??= { cause };
          continue;
        }
        if (ran instanceof Promise) {
          const next = i + 1;
          return ran.then(
            () => from(next),
            (cause: unknown) => {
              failure ??= { cause };
              return from(next);
            },
          );
        }
      }
      return finish();
    };
    let resolve!: (win: this) => void;
    let reject!: (error: unknown) => void;
    const closing = new Promise<this>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    closing.catch(() => {});
    this.#closing = closing;
    this.#host?.leaving?.(this, closing);
    try {
      const done = from(0);
      if (done instanceof Promise) done.then(resolve, reject);
      else resolve(done);
    } catch (error) {
      this.#closing = null;
      reject(error);
    }
    return closing;
  }

  /** Where the window opens when no explicit position is set: `"auto"`
   *  (cascade, the default) or `"center"` (centred on the desktop). */
  startPosition(position: "auto" | "center"): this {
    this.#startPosition = position;
    return this;
  }

  /** Where the window opens when no explicit position is set (`"auto"` or `"center"`). */
  getStartPosition(): "auto" | "center" {
    return this.#startPosition;
  }

  /** The window is loading: set it up here. It gets `showDialog`'s argument. A
   *  handler may be async: the window shows once it has finished. */
  onLoad(handler: (arg: JsonValue) => void | Promise<void>): this {
    this.#load.add(handler);
    return this;
  }

  /** The window is closing (`close()`, its close box, or disposal). A handler
   *  may be async: the window goes once it has finished. */
  onUnload(handler: () => void | Promise<void>): this {
    this.#unload.add(handler);
    return this;
  }

  #presentationClaim: object | null = null;

  /** Puts the window on the desktop the first time (a subclass's dialog
   *  shows as a sheet on its owner); after that brings it back. The window
   *  host is `environment`'s, else the one `owner` is shown in. */
  protected present(
    owner: Window | null,
    how: { readonly sheet: boolean; readonly center: boolean; readonly modal?: boolean },
    signal?: AbortSignal,
    drawing?: DrawingThread,
    program?: ProgramContext,
    environment?: UiEnvironment,
  ): this {
    if (this.#presentationClaim) throw new Error("The window already has a presentation.");
    if (drawing) setWindowDrawing(this, drawing);
    const lifetime = windowLifetime(this) ?? signal;
    if (lifetime?.aborted) throw new Error("the program that showed the window has ended");
    if (this.#frame.lifecycle === "mounted") {
      if (this.#host?.show) this.#host.show(this);
      else this.#setFrameVisibility(true).activate();
      return this;
    }
    if (this.#frame.lifecycle === "disposed") throw new Error("the window was closed");
    // The host before the lifetime: a show that cannot happen keeps nothing.
    const host = windowHostFor(owner, environment);
    if (lifetime)
      keepWindow(lifetime, this, () => {
        this.#endLifetime();
      });
    this.#host = host;
    this.#presentationKind = how.sheet ? "sheet" : how.modal ? "modal" : "window";
    const shown = host.present(this, {
      owner,
      ...(program ? { program } : {}),
      title: this.#label,
      bodySize: this.#pendingBodySize,
      position: this.#pendingPosition,
      sheet: how.sheet,
      ...(how.modal ? { modal: true } : {}),
      center: how.center && !this.#pendingPosition,
      closeRequest: () => {
        this.#pressCloseBox();
      },
    });
    if (shown instanceof Promise) this.#opened = shown.then(noop, noop);
    // A caller waiting for this present (`presented`) waits for its host too.
    const waiter = this.#presentWaiter;
    this.#presentWaiter = null;
    if (waiter) void this.#opened.then(waiter);
    // Not mounted yet: it is opening in the environment it joins, and what is
    // inside it belongs there meanwhile — until it mounts, closes, or its
    // host gives up on it.
    const joining = environment ?? (owner ? widgetKernel(owner).environment : null);
    // (Read afresh: a host may have mounted it while it was being shown.)
    const frame: WidgetNode = this.#frame;
    if (joining && frame.lifecycle === "detached") {
      markWindowOpening(joining, this);
      const settled = () => {
        windowSettled(joining, this);
      };
      this.own(settled);
      this.afterMount(settled);
      if (shown instanceof Promise) void shown.then(settled, settled);
    }
    return this;
  }

  readonly #closeRequest = new HandlerSlot<() => void>();

  #heldKeys: HeldKeys<WidgetId, KeyStrokeSample> | null = null;

  /**
   * Names the widget that receives keyboard focus when this window opens
   * (`null` leaves the default rule in charge: for dialogs, the first text
   * field or the default button; for ordinary windows, nothing).
   */
  initialFocus(widget: Widget | null): this {
    this.#initialFocusWidget = widget;
    return this;
  }

  /** The widget named to receive keyboard focus when this window opens, or null. */
  getInitialFocus(): Widget | null {
    return this.#initialFocusWidget;
  }

  /**
   * Releases the keys still held down when the window stops being the
   * active one or the page loses focus: each gets its key-up, from the widget
   * it went down in. The real release goes to another window, or nowhere,
   * so a game would otherwise keep the key held for ever (SDL does the same
   * when a window loses the keyboard). Off unless asked.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Window
   * var game = Window.new().title("Game").releaseKeysWhenInactive()
   * ```
   */
  releaseKeysWhenInactive(on = true): this {
    this.#releasingKeys = on;
    if (!on) {
      this.#heldKeys?.release();
      return this;
    }
    if (this.#heldKeys) return this;
    // Listened to once, for the window's life; turning it off and on again
    // only flips #releasingKeys.
    const held = (this.#heldKeys = createHeldKeys<WidgetId, KeyStrokeSample>());
    let from: WidgetId = this.id;
    // Which widget the key came through: listened to before anything routes it.
    this.onKeyEvent((event) => void (from = event.id), "capture");
    this.onKeyStroke((sample) => {
      if (this.#releasingKeys) held.note(sample, from);
    });
    // Not only a shown window: a program's window may hear keys while it is
    // not on the desktop (a made wallpaper's, whose layer delivers them).
    const release = () => {
      if (!this.#releasingKeys || this.#frame.lifecycle === "disposed") return;
      for (const { sample, from: id } of held.release())
        this.#deliverKey(sample, findIn(this, id) ?? undefined);
    };
    this.onActiveChange((active) => {
      if (!active) release();
    });
    this.own(onWindowBlur(release));
    return this;
  }

  /** Whether the window lets go of held keys when it stops being the active one. */
  isReleaseKeysWhenInactive(): boolean {
    return this.#releasingKeys;
  }

  #releasingKeys = false;

  /** The window host it was shown by. */
  #host: WindowHost | null = null;
  /** A wait for its first present (windowSystem's `presented`). */
  #presentWaiter: (() => void) | null = null;
  #presentWait: Promise<void> | null = null;
  #whenPresented(): Promise<void> {
    if (this.#host !== null || this.#frame.lifecycle !== "detached") return this.#opened;
    if (!this.#presentWait) {
      this.#presentWait = new Promise<void>((resolve) => (this.#presentWaiter = resolve));
      // Gone without being shown: nothing to wait for.
      this.own(() => this.#presentWaiter?.());
    }
    return this.#presentWait;
  }
  /** Settles once that host has mounted it (or given up). */
  #opened: Promise<void> = Promise.resolve();

  /** Puts the window away as its host hides one (kept, to show again). */
  protected conceal(): void {
    if (this.#frame.lifecycle === "mounted" && this.#host?.hide) this.#host.hide(this);
    else this.#setFrameVisibility(false);
  }

  /** Takes the window off the desktop as its host closes one (a sheet or
   *  modal leaving through its presentation), disposing it once it has
   *  gone; a window not on a desktop is disposed at once. */
  protected leave(): void | Promise<void> {
    // Told first, while the window is still on its desktop (windowSystem's
    // onLeave), once.
    const hooks = this.#leaveHooks.splice(0);
    for (const hook of hooks) hook();
    const host = this.#host;
    if (
      host?.close &&
      (this.#frame.lifecycle === "mounted" || this.#frame.lifecycle === "detached")
    )
      return host.close(this);
    this.dispose();
  }

  /** What runs as the window starts to leave its desktop (windowSystem's
   *  onLeave): before its host takes it away, or before it is disposed. */
  readonly #leaveHooks: (() => void)[] = [];

  /**
   * Takes over the close box: pressing it calls the handler instead of
   * closing the window, which stays until the handler closes it (a form
   * runs its Unload first). The latest handler wins. Set it before the
   * window is shown.
   */
  onCloseRequest(handler: () => void): this {
    this.#closeRequest.set(handler);
    return this;
  }

  #pendingBodySize: { width: number; height: number } | null = null;
  #pendingPosition: { left: number; top: number } | null = null;

  /** Moves the window's frame to x, y on the desktop and, given a width or
   *  height, sizes its content area. */
  override move(x: number, y: number, width?: number, height?: number): this {
    if (this.#frame.lifecycle === "detached") this.#pendingPosition = { left: x, top: y };
    else this.setGeometry({ left: x, top: y });
    if (width !== undefined || height !== undefined)
      this.setBodySize(width ?? this.getWidth(), height ?? this.getHeight());
    return this;
  }

  /** Moves the frame's left edge to this many pixels from the desktop's. */
  override left(value: LengthValue): this {
    return this.move(typeof value === "number" ? value : this.getLeft(), this.getTop());
  }

  /** Moves the frame's top edge to this many pixels from the desktop's. */
  override top(value: LengthValue): this {
    return this.move(this.getLeft(), typeof value === "number" ? value : this.getTop());
  }

  /** Sizes the content area this many pixels wide. */
  override width(value: number): this {
    return this.setBodySize(value, this.getHeight());
  }

  /** Sizes the content area this many pixels tall. */
  override height(value: number): this {
    return this.setBodySize(this.getWidth(), value);
  }

  /** The frame's left edge on the desktop, in pixels. */
  override getLeft(): number {
    if (this.#frame.lifecycle === "detached") return this.#pendingPosition?.left ?? 0;
    return Math.round(this.frame().left);
  }

  /** The frame's top edge on the desktop, in pixels. */
  override getTop(): number {
    if (this.#frame.lifecycle === "detached") return this.#pendingPosition?.top ?? 0;
    return Math.round(this.frame().top);
  }

  /** The content area's width, in pixels. */
  override getWidth(): number {
    if (this.#frame.lifecycle === "detached")
      return this.#pendingBodySize?.width ?? DEFAULT_BODY_SIZE.width;
    return Math.round(this.measureLayout().width);
  }

  /** The content area's height, in pixels. */
  override getHeight(): number {
    if (this.#frame.lifecycle === "detached")
      return this.#pendingBodySize?.height ?? DEFAULT_BODY_SIZE.height;
    return Math.round(this.measureLayout().height);
  }

  /** Brings the window in front of the others and makes it the active one. */
  override bringToFront(): this {
    return this.activate();
  }

  /**
   * Whether the window is showing on the desktop. Read in a computed or an
   * effect, it is followed: the computed runs again when the window shows or
   * hides.
   */
  isShowing(): boolean {
    return this.#showing.get();
  }

  /** The window started (true) or stopped (false) showing on the desktop. */
  onShowingChange(handler: (showing: boolean) => void): this {
    return this.#onChange(this.#showing, handler);
  }

  /**
   * Whether nobody can see the window: minimized, on another virtual desktop,
   * hidden, or not shown yet. The toolkit's version of xdg-toplevel's
   * `suspended` state, for work the DISPLAY does not already pace — a
   * simulation tick, a poll, a self-paced render worker. A display-paced
   * worker surface needs nothing here: its frame callbacks simply stop
   * (`Canvas.onWorkerFrameDue`). Followed like `isShowing`.
   */
  isSuspended(): boolean {
    return this.#suspended.get();
  }

  /** Nobody can see the window any more (true), or somebody can again (false). */
  onSuspendedChange(handler: (suspended: boolean) => void): this {
    return this.#onChange(this.#suspended, handler);
  }

  /**
   * The window became the one the user is working in (true), or stopped being it (false): another window was clicked, or it was minimized or closed.
   *
   * A key held down as it stops being active is released somewhere else (see
   * `releaseKeysWhenInactive`).
   */
  onActiveChange(handler: (active: boolean) => void): this {
    return this.#onChange(this.#active, handler);
  }

  #onChange(value: ReadSignal<boolean>, handler: (value: boolean) => void): this {
    let previous = untrack(() => value.get());
    return this.own(
      effect(() => {
        const next = value.get();
        if (next === previous) return;
        previous = next;
        untrack(() => {
          handler(next);
        });
      }),
    );
  }

  /** The window's name: unique among the program's windows, and what it is found by. */
  name(): string {
    return this.#name;
  }

  /** The window's label: how lists of windows (the taskbar's, Butler's) name it. */
  label(): string {
    this.#presentation.get();
    return this.#label;
  }

  /** The id of the app the window belongs to, or null for one no app owns. */
  app(): string | null {
    return this.#app;
  }

  private group(): string | null {
    return this.#identityGroup;
  }

  private isGroupLead(): boolean {
    return this.#groupLead;
  }

  /** Immutable stacking band selected when this semantic Window was built. */
  private isAlwaysOnTop(): boolean {
    return this.#frameOptions.alwaysOnTop === true;
  }

  /** Free-floating group members are excluded from shared dock placement. */
  private isGroupDetached(): boolean {
    return this.#groupDetached;
  }

  /** Whether this cluster member currently requests independent raise order. */
  private usesIndependentStack(): boolean {
    return this.#independentStack;
  }

  private showsInTaskbar(): boolean {
    return !this.frameState().taskButtonHidden && !this.frameState().pinned;
  }

  /** Whether the user can close the window (it has a close button). */
  canClose(): boolean {
    return !this.#frameOptions.noClose;
  }

  /** Mounted with the shared document-window chrome (a file-backed editor). */
  private isDocument(): boolean {
    return this.#frameOptions.document === true;
  }

  /**
   * The document the window shows, or null when it shows none.
   *
   * A made app's document form (Project Properties ▸ App ▸ Document) opens
   * one window per file, and this is that file: its path, and its content
   * as one value to read, replace and hear changes to.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Window
   * class Jot is Window {
   *   windowLoad() {
   *     if (document != null) System.print(document.name)
   *   }
   * }
   * System.print(Jot is Class) //> true
   * ```
   */
  get document(): WindowDocument | null {
    return documentOf(this);
  }

  /** Whether the user can minimize the window. */
  canMinimize(): boolean {
    return !this.#frameOptions.noMinimize;
  }

  /** Whether the user can maximize the window. */
  canMaximize(): boolean {
    return !this.#frameOptions.noMaximize && !this.#oneSize.get();
  }

  /** The window's icon: a `px-` glyph name, or null for its app's. */
  icon(): string | null {
    this.#presentation.get();
    return this.#icon;
  }

  private iconImage(): string | null {
    this.#presentation.get();
    return this.#iconImage;
  }

  private iconPixels(): CanvasPixels | null {
    this.#presentation.get();
    return this.#iconPixels;
  }

  /** What the window's taskbar button says, or null for its title. */
  taskLabel(): string | null {
    this.#presentation.get();
    return this.#taskLabel;
  }

  /** Whether the window is asking for attention (its taskbar button pulses). */
  attention(): boolean {
    return this.frameState().attention;
  }

  /** Whether the window is maximized. */
  isMaximized(): boolean {
    return this.frameState().maximized;
  }

  private isOnCurrentWorkspace(): boolean {
    return !this.frameState().offDesktop;
  }

  private instanceKey(): string | number | null {
    return this.#instanceKey;
  }

  #identityGroup: string | null = null;

  #keyHandler: WindowKeyHandler | null = null;

  /**
   * Hears keys left by this window's content and commands while it is
   * activated (a command's chord runs first, focused or not). In a group,
   * unconsumed keys from the activated member also reach the group's lead.
   * `consume()` takes the key. null removes the handler. A view's
   * `cx.bindKeys` keymap is usually what you want; this is the raw hook.
   *
   * @example
   * ```ts
   * window.onKey((key) => {
   *   if (key.key === "Escape" && !key.inText) {
   *     window.hide();
   *     key.consume();
   *   }
   * });
   * ```
   *
   * @wren-hold key
   */
  onKey(handler: ((key: WindowKeySample) => void) | null): this {
    return this.#setKeyHandler(
      handler &&
        ((info) => {
          let response: WidgetEventResponse | undefined;
          handler({
            key: info.key,
            code: info.code ?? "",
            ctrl: info.ctrl,
            meta: info.meta,
            alt: info.alt,
            shift: info.shift,
            inText: info.inText,
            inLocalControl: info.inLocalControl ?? false,
            preventDefault: () => {
              if (response?.type !== "consume") response = { type: "prevent-default" };
            },
            consume: () => {
              response = { type: "consume" };
            },
          });
          return response;
        }),
    );
  }

  #setKeyHandler(handler: WindowKeyHandler | null): this {
    this.#keyHandler = handler;
    this.#frame.setKeyHandler(this.#frameKeys(handler));
    return this;
  }

  /** A content generation on a window also covers the window key handler:
   * disposing it puts back whichever handler was installed at the mark (none
   * for the outermost generation, an enclosing view's handler for a nested
   * one). The frame — title, geometry, stacking, visibility, close wiring — is
   * untouched, so a new generation can be built into the same live window
   * (the dev-loop hot rebuild in sdk/system/windows/toolkit-app.ts). */
  override _contentGenerationMark(): unknown {
    const mark: GenerationMark = {
      handler: this.#keyHandler,
      commands: untrack(() => this.#commands.get()),
      commandKeys: this.#commandKeys,
      searches: untrack(() => this.#paletteSearches.get()),
      toolbarItems: untrack(() => this.#toolbarItems.get()),
      toolbarVisible: untrack(() => this.#toolbarVisible.get()),
    };
    return mark;
  }

  override _contentGenerationDisposed(mark: unknown): void {
    const { handler, commands, commandKeys, searches, toolbarItems, toolbarVisible } =
      mark as GenerationMark;
    // A view that hid the toolbar (a full-window mode) leaves it as it found it.
    this.#toolbarVisible.set(toolbarVisible);
    // The palette lists the view's commands and searches: it goes with them.
    this.#closePalette();
    this.#paletteSearches.set(searches);
    // Commands a view added while it was built go with it — not the window
    // system's, which it may add at any time (a document's commands as its
    // state settles, Move to Desktop when the desktops start). The kernel
    // has already dropped the key handler a view's first command installed.
    const kept = untrack(() => this.#commands.get()).filter(
      (c) => commands.includes(c) || this.#systemCommands.has(c),
    );
    if (kept.length !== untrack(() => this.#commands.get()).length) this.#commands.set(kept);
    if (!commandKeys) this.#commandKeys = false;
    // The frame's handler too (it runs the commands only while they have keys).
    this.#setKeyHandler(handler);
    // A system command added during the generation keeps its keys.
    if (kept.length) this.#listenForCommandKeys();
    // So do the toolbar items it offered (the toolbar's arrangement stays).
    const items = untrack(() => this.#toolbarItems.get());
    const leaving = items.filter((item) => !toolbarItems.includes(item));
    if (leaving.length) {
      this.#toolbarItems.set(items.filter((item) => toolbarItems.includes(item)));
      disposeToolbarItems(leaving);
    }
  }

  /** Host window/group policy selects which semantic root receives shortcuts. */
  private selectInputLead(selected: boolean, fallback?: Window): this {
    widgetKernel(this.#frame).setInputRouteLead(selected, fallback ? fallback.#frame : undefined);
    return this;
  }

  /** Host window policy: give up the keyboard focus held inside the window. */
  private releaseInputFocus(): this {
    widgetKernel(this.#frame).releaseInputRouteFocus();
    return this;
  }

  override activate(): this {
    this.#command({ type: "activate" });
    return this;
  }

  /** The window frame's place and size on the desktop, in pixels. */
  frame(): WindowFrameRect {
    const result = this.#command({ type: "read-frame" });
    if (result.type !== "frame") throw new Error("window frame returned no frame");
    return result.frame;
  }

  /** Read the renderer's complete authored geometry without resolving percentages. */
  private authoredGeometry(): WindowFrameAuthoredGeometry {
    const result = this.#command({ type: "read-authored-geometry" });
    if (result.type !== "authored-geometry")
      throw new Error("window frame returned no authored geometry");
    return result.geometry;
  }

  /**
   * Sets the key the desktop remembers the window's place and size under
   * (null: the window's name). Windows that share a key reopen where the last
   * one was.
   */
  setGeometryPersistenceKey(key: string | null): this {
    setWindowGeometryKey(this, key);
    return this;
  }

  /**
   * The key the desktop remembers the window's place and size under, or null for the window's name.
   */
  getGeometryPersistenceKey(): string | null {
    return windowGeometryKey(this, null);
  }

  /** Whether this is the window the user is working in. */
  isActive(): boolean {
    return this.#frame.lifecycle === "mounted" && this.frameState().active;
  }

  /** Whether the window was closed (a window not yet shown is not). */
  isClosed(): boolean {
    if (this.#closed || this.#closing !== null) return true;
    if (this.#frame.lifecycle === "disposed") return true;
    return this.#frame.lifecycle === "mounted" && this.frameState().closed;
  }

  /** Mounted and not closed by its window system (windowSystem's onDesktop):
   *  the frame's own state, whatever a subclass's isClosed() adds. */
  #onDesktop(): boolean {
    return this.#frame.lifecycle === "mounted" && !this.frameState().closed;
  }

  /** Whether the window is minimized to the taskbar. */
  isMinimized(): boolean {
    return this.#frame.lifecycle === "mounted" && this.frameState().minimized;
  }

  /** Whether the window is showing: on the desktop (or opening there), not
   *  hidden and not closed. A window never shown is not. */
  override isVisible(): boolean {
    if (this.#frame.lifecycle === "disposed") return false;
    // Opening on its host's desktop (not mounted yet) counts as showing.
    if (this.#frame.lifecycle !== "mounted") return this.#host !== null;
    // Its frame's own state: a window whose Unload runs is closed and still
    // showing until its window goes.
    return this.#onDesktop() && this.frameState().visible;
  }

  /** Shows the window (or, given false, hides it through its host). */
  override visible(value = true): this {
    if (!value) return this.hide();
    if (this.#frame.lifecycle === "mounted" && this.#host?.show) {
      this.#host.show(this);
      return this;
    }
    return this.#setFrameVisibility(true);
  }

  /** The user finished moving or resizing the window: its new place and size. */
  onGeometryChange(handler: (frame: WindowFrameRect) => void): this {
    return this.own(
      this.onFrameEvent((event) => {
        if (event.type === "geometry-settled") handler(event.frame);
      }),
    );
  }

  override rect(): Rect {
    const result = this.#command({ type: "read-frame" });
    if (result.type !== "frame") throw new Error("window frame returned no frame");
    const { left, top, width, height } = result.frame;
    return { left, top, right: left + width, bottom: top + height, width, height };
  }

  /** Sets the frame's height in pixels, keeping its width. */
  setHeight(height: number): this {
    return this.setGeometry({ height });
  }

  /** Moves the frame's top-left corner to left, top, sliding there over durationMs (0: at once). */
  moveTo(left: number, top: number, durationMs = 0): Promise<void> {
    const result = this.#command({ type: "move-to", left, top, durationMs });
    return result.type === "completion" ? result.completion : Promise.resolve();
  }

  private beginTitleEdit(edit: WindowFrameTitleEdit): Dispose {
    const nodes = [...this.#frame.childNodes];
    for (const node of nodes) {
      if (node instanceof WindowTitleLabel) return node.beginEdit(edit);
      nodes.push(...node.childNodes);
    }
    return () => {};
  }

  private onFrameEvent(event: WindowFrameEventSink): Dispose {
    return this.#policy.onEvent(event);
  }

  private prepareSheet(): this {
    if (this.#frame.lifecycle !== "detached")
      throw new Error("Sheet presentation must be configured before mounting");
    if (this.#frameOptions.sheet) return this;
    // A sheet is part of its parent's window: no titlebar, no task button.
    this.#frameOptions = Object.freeze({
      ...this.#frameOptions,
      sheet: true,
      noTitlebar: true,
      noTaskButton: true,
    });
    widgetKernel(this.#frame).content({ windowFrame: this.#frameOptions });
    this.#frame.replaceChildren(
      this.#frame.childNodes.filter((node) => !(node instanceof WindowTitleBar)),
    );
    applySheetLayout(this.#frame);
    return this;
  }

  private prepareModal(): this {
    if (this.#frame.lifecycle !== "detached")
      throw new Error("Modal presentation must be configured before mounting");
    if (
      this.#frameOptions.noMinimize &&
      this.#frameOptions.noMaximize &&
      this.#frameOptions.noTaskButton
    )
      return this;
    // A screen modal cannot be minimized, maximized, or shown as a taskbar item.
    this.#frameOptions = Object.freeze({
      ...this.#frameOptions,
      noMinimize: true,
      noMaximize: true,
      noTaskButton: true,
    });
    widgetKernel(this.#frame).content({ windowFrame: this.#frameOptions });
    for (const bar of this.#frame.childNodes) {
      if (!(bar instanceof WindowTitleBar)) continue;
      bar.replaceChildren(
        bar.childNodes.filter(
          (node) => node.kind !== "window-minimize" && node.kind !== "window-maximize",
        ),
      );
    }
    return this;
  }

  private configure(identity: WindowFrameIdentity): this {
    this.#app = identity.app;
    // The toolbar's saved arrangement is the app's: read it now the app is known.
    this.#loadToolbarSaved();
    this.#instanceKey = identity.instanceKey ?? null;
    if (identity.startClosed) this.applyFrameState({ closed: true, visible: false });
    this.#command({ type: "configure", identity });
    return this;
  }

  /**
   * Sets how the window's frame and taskbar button look and stack: its group,
   * whether it draws its own title bar, its icon and taskbar label. A field
   * left out stays as it is.
   */
  appearance(appearance: WindowFrameAppearance): this {
    if (appearance.contentSizeLimits !== undefined) {
      const limits = appearance.contentSizeLimits;
      this.#oneSize.set(
        limits !== null &&
          limits.maxWidth > 0 &&
          limits.maxHeight > 0 &&
          limits.maxWidth <= limits.minWidth &&
          limits.maxHeight <= limits.minHeight,
      );
    }
    // The taskbar shows it too, whose widgets are not the program's.
    const { iconImage } = appearance;
    if (iconImage && isWebAddress(iconImage)) {
      const allowed = this.webAccessAllows(() => {
        if (this.lifecycle !== "disposed") this.appearance({ iconImage });
      });
      if (!allowed) appearance = { ...appearance, iconImage: undefined };
    }
    if (appearance.independentStack !== undefined)
      this.#independentStack = appearance.independentStack;
    if (appearance.group !== undefined) this.#identityGroup = appearance.group;
    if (appearance.groupLead !== undefined) this.#groupLead = appearance.groupLead;
    if (appearance.icon !== undefined) this.#icon = appearance.icon;
    if (appearance.iconImage !== undefined) this.#iconImage = appearance.iconImage;
    if (appearance.iconPixels !== undefined) this.#iconPixels = appearance.iconPixels;
    if (appearance.taskLabel !== undefined) this.#taskLabel = appearance.taskLabel;
    if (appearance.clientDecorated !== undefined)
      this.#clientDecorated = appearance.clientDecorated !== false;
    if (
      appearance.icon !== undefined ||
      appearance.iconImage !== undefined ||
      appearance.iconPixels !== undefined ||
      appearance.taskLabel !== undefined
    )
      this.#presentation.set(this.#presentation.get() + 1);
    this.#command({ type: "set-appearance", appearance });
    if (appearance.detached !== undefined) this.#groupDetached = appearance.detached;
    if (appearance.independentClose !== undefined)
      this.#independentClose = appearance.independentClose;
    if (
      appearance.group !== undefined ||
      appearance.groupLead !== undefined ||
      appearance.independentClose !== undefined
    ) {
      applyWindowGroupPresentation(this.#frame, {
        ...this.#frameOptions,
        group: this.#identityGroup ?? undefined,
        groupLead: this.#groupLead,
        independentClose: this.#independentClose,
      });
    }
    return this;
  }

  /** Sets the window's icon: a `px-` glyph name, or null for its app's. */
  setIcon(icon: string | null): this {
    return this.appearance({ icon });
  }

  /** The window's icon (a `px-` glyph name), or null for its app's. */
  getIcon(): string | null {
    return this.#icon;
  }

  private setIconImage(imageUrl: string | null | undefined): this {
    return this.appearance({ iconImage: imageUrl ?? null });
  }

  /**
   * Shows these pixels as the window's icon (its taskbar button); null restores the app's.
   *
   * @wren-ts-only A window icon as raw pixels is for programs that produce pixels themselves
   * (an emulator's guest windows); a Wren program names its icon with setIcon.
   */
  setIconPixels(pixels: CanvasPixels | null): this {
    return this.appearance({ iconPixels: pixels });
  }

  /**
   * The pixels the window shows as its icon, or null for its app's icon.
   *
   * @wren-ts-only A window icon as raw pixels is for programs that produce pixels themselves
   * (an emulator's guest windows); a Wren program names its icon with setIcon.
   */
  getIconPixels(): CanvasPixels | null {
    return this.#iconPixels;
  }

  /** Sets what the window's taskbar button says (null: its title). */
  setTaskLabel(label: string | null): this {
    return this.appearance({ taskLabel: label });
  }

  /** What the window's taskbar button says, or null for its title. */
  getTaskLabel(): string | null {
    return this.#taskLabel;
  }

  /**
   * Keeps this window above `owner`, hidden while it is minimized and closed
   * with it (null: no owner). In Wren `owner()` takes no argument: the owner
   * is the program's own window.
   */
  owner(owner: Window | null): this {
    this.#owner = owner;
    this.#command({ type: "set-owner", ownerId: owner?.frameId() ?? null });
    windowOwnerPolicy?.(this, owner);
    return this;
  }

  /**
   * The window this one is kept above (`owner`), or null for none.
   *
   * @wren-ts-only A window reaches a Wren program only as the program's own window (a caller-supplied value), never as a result; a program's `owner()` always names its own window.
   */
  getOwner(): Window | null {
    return this.#owner;
  }

  #owner: Window | null = null;

  /** Takes the window off the desktop for good, without asking. */
  detach(): this {
    this.#command({ type: "detach" });
    return this;
  }

  /** Read frame state as values; native classes/attributes remain renderer-private. */
  private frameState(): Readonly<WindowFrameProjectionState> {
    return this.#frame.readState();
  }

  private frameStateRevision(): number {
    return this.#frame.stateRevision();
  }

  /** Apply accepted semantic state. onCommitted runs after semantic and renderer
   * commits, before reactive publication/input suspension, and may reenter or throw. */
  private applyFrameState(
    patch: Partial<WindowFrameProjectionState>,
    onCommitted?: (receipt: WindowFrameTransition) => void,
  ): WindowFrameTransition {
    return this.#applyFrameState(patch, true, onCommitted);
  }

  /** Capture one deferred reveal for this exact mounted lifetime. Explicit
   * accepted availability writes cancel it; appearance/state refinements do not. */
  private deferReveal(): DeferredWindowReveal {
    const lifetime = this.#lifecyclePublication;
    const intent = { active: true };
    if (this.#deferredReveal) this.#deferredReveal.active = false;
    this.#deferredReveal = intent;
    const current = () =>
      intent.active &&
      this.#deferredReveal === intent &&
      this.lifecycle === "mounted" &&
      this.#lifecyclePublication === lifetime;
    return {
      current,
      reveal: (sheetOwnsAppear) => {
        if (!current()) return false;
        this.#frame.reviseState({ visible: true }, () => {
          if (this.#deferredReveal === intent) {
            intent.active = false;
            this.#deferredReveal = null;
          }
        });
        void sheetOwnsAppear;
        return true;
      },
    };
  }

  private captureFrameTransition(): WindowFrameTransition {
    return this.#frame.captureState();
  }

  /** Sets the paper a `paperSkin` window is drawn on: its colour's id and palette (null: none). */
  setPaperAppearance(appearance: WindowFramePaperAppearance | null | undefined): this {
    widgetKernel(this.#frame).content({
      windowPaper: appearance ? copyWindowFramePaperAppearance(appearance) : undefined,
    });
    return this;
  }

  /** The paper a `paperSkin` window is drawn on, or null when it has none. */
  getPaperAppearance(): WindowFramePaperAppearance | null {
    const paper = widgetKernel(this.#frame).state.content.windowPaper;
    return paper ? copyWindowFramePaperAppearance(paper) : null;
  }

  /** The id of the window's paper colour, or null when it has none. */
  paperColorId(): string | null {
    return widgetKernel(this.#frame).state.content.windowPaper?.colorId ?? null;
  }

  /** Whether the window is pinned to the desktop (it stays put, under the others, off the taskbar). */
  isPinned(): boolean {
    return this.frameState().pinned;
  }

  /**
   * Pins the window to the desktop (true) or lets it go (false). A pinned
   * window leaves the taskbar and the window switcher; an unpinned one
   * returns to them.
   */
  setPinned(pinned: boolean): this {
    // Pin and task-button flags stay paired, or an unpinned sticky note
    // never gets its taskbar button back.
    this.applyFrameState({ pinned, taskButtonHidden: pinned });
    return this;
  }

  /** The user right-clicked the window's frame: where; `preventDefault()` keeps the desktop's menu away. */
  onContextMenu(handler: (sample: WindowContextSample) => void): this {
    this.#contextHandlers.add(handler);
    this.#listenForContext();
    const release = (): void => {
      if (!this.#contextHandlers.delete(handler)) return;
      this.#releaseContextListener();
    };
    subscribed(release);
    return this.own(release);
  }

  // The program's frame right-click handlers and the window system's frame
  // menu share ONE renderer listener, so the program's handlers always answer
  // first: the frame menu is offered only on the titlebar, and only when none
  // of them called `preventDefault()`. The order is the same on every renderer.
  readonly #contextHandlers = new Set<(sample: WindowContextSample) => void>();
  readonly #frameMenuHandlers = new Set<(point: { x: number; y: number }) => void>();
  #contextListener: Dispose | null = null;

  #onFrameMenu(handler: (point: { x: number; y: number }) => void): Dispose {
    this.#frameMenuHandlers.add(handler);
    this.#listenForContext();
    return () => {
      this.#frameMenuHandlers.delete(handler);
      this.#releaseContextListener();
    };
  }

  #listenForContext(): void {
    if (this.#contextListener) return;
    const result = this.#command({
      type: "on-context-menu",
      handler: (sample) => {
        let response: WidgetEventResponse | undefined;
        for (const handler of Array.from(this.#contextHandlers)) {
          if (!this.#contextHandlers.has(handler)) continue;
          handler({
            x: sample.x,
            y: sample.y,
            preventDefault: () => {
              response = { type: "prevent-default" };
            },
          });
        }
        if (response || !sample.titlebar) return response;
        // On a document's title icon: its file's path menu, not the Window
        // menu (nothing while a modal holds the window).
        const proxy = this.#titleIconProxy;
        if (sample.titleIcon && proxy) {
          if (!this.#titleBlocked()) {
            this.#closePalette();
            proxy.menu({ x: sample.x, y: sample.y });
          }
          return { type: "prevent-default" };
        }
        if (this.#frameMenuHandlers.size === 0) return response;
        for (const handler of Array.from(this.#frameMenuHandlers))
          handler({ x: sample.x, y: sample.y });
        return { type: "prevent-default" };
      },
    });
    this.#contextListener = result.type === "dispose" ? result.dispose : null;
  }

  #releaseContextListener(): void {
    if (this.#contextHandlers.size || this.#frameMenuHandlers.size || this.#titleIconProxy) return;
    const release = this.#contextListener;
    this.#contextListener = null;
    release?.();
  }

  #frameContextMenu(handler: (sample: WindowContextSample) => void): Dispose {
    const result = this.#command({
      type: "on-context-menu",
      handler: (sample) => {
        let response: WidgetEventResponse | undefined;
        handler({
          x: sample.x,
          y: sample.y,
          preventDefault: () => {
            response = { type: "prevent-default" };
          },
        });
        return response;
      },
    });
    return result.type === "dispose" ? result.dispose : () => {};
  }

  /** Shows (true) or hides (false) the window frame directly (windowSystem's `setVisibility`). */
  #setFrameVisibility(visible: boolean): this {
    this.applyFrameState({ visible });
    return this;
  }

  private reveal(sheetOwnsAppear: boolean): this {
    void sheetOwnsAppear;
    this.applyFrameState({ visible: true });
    return this;
  }

  /**
   * Moves and sizes the window frame, in pixels; a field left out stays as
   * it is.
   *
   * @example
   * ```ts
   * window.setGeometry({ left: 40, top: 40, width: 480, height: 320 });
   * ```
   */
  setGeometry(geometry: WindowGeometry): this {
    // A frame size replaces an exact content size (#placeToolbarSlot).
    if (geometry.width !== undefined || geometry.height !== undefined) this.#exactBody = false;
    // Only a question about permission lies where those do.
    const { zIndex } = geometry;
    if (zIndex != null && this.#question) setAsked(this, zIndex >= Z_LAYERS.asked);
    return this.#setFrameGeometry(
      zIndex != null && zIndex > PROGRAM_Z_MAX && !this.#question
        ? { ...geometry, zIndex: PROGRAM_Z_MAX }
        : geometry,
    );
  }

  #setFrameGeometry(geometry: WindowFrameGeometry): this {
    this.#command({ type: "set-geometry", geometry: normalizeWindowFrameGeometry(geometry) });
    return this;
  }

  /**
   * Sizes the window so its content area is width × height pixels.
   *
   * @example
   * ```ts
   * window.setBodySize(320, 240); // the content box, not the frame
   * ```
   */
  setBodySize(width: number, height: number): this {
    validateWindowFrameBodySize(width, height);
    this.#exactBody = true;
    // Before it is shown the size waits for the frame (show() carries it).
    // (Its frame, not its content: content can leave a mounted frame.)
    if (this.#frame.lifecycle === "detached") this.#pendingBodySize = { width, height };
    else this.#command({ type: "set-body-size", width, height });
    return this;
  }

  /**
   * Size the frame so `target` — a descendant widget of this window — measures
   * exactly width × height.
   *
   * `setBodySize` is the special case where the target is the whole body. Use
   * this one when a fixed-size picture lives BELOW the body root, under bands
   * the app itself composes (a play bar, a toolbar + statusbar): everything
   * between the frame edge and the target — window chrome AND those sibling
   * bands — is measured here, never assumed. Hand-added `+16`/`+44` allowances
   * are what this replaces; they silently rot when either side changes.
   *
   * Best effort: converges in one pass for the usual "fixed bands + one
   * flexible target" layout, and settles at the closest realizable frame when
   * a resize floor or the target's own minimum prevents an exact fit.
   */
  sizeToContent(target: Widget, width: number, height: number): this {
    validateWindowFrameBodySize(width, height);
    for (let pass = 0; pass < 4; pass++) {
      // Layout metrics, not a visual box: a window mid-reveal carries a scale
      // transform, and getBoundingClientRect would feed that scale straight
      // back into the frame size. `frame()` reads authored geometry for the
      // same reason, so both sides of the delta are transform-free.
      const box = target.measureLayout();
      if (contentFitted(box, { width, height })) return this;
      const frame = this.frame();
      const next = nextFrameSizeForContent(frame, box, { width, height });
      if (!next) return this;
      this.setGeometry(next);
      const settled = this.frame();
      if (settled.width === frame.width && settled.height === frame.height) return this;
    }
    return this;
  }

  /** Makes the window the active one (true), or not (false). */
  setActive(active: boolean): this {
    this.applyFrameState({ active });
    return this;
  }

  private toggleCollapse(): this {
    if (this.lifecycle === "disposed") {
      this.applyFrameState({ collapsed: false });
      return this;
    }
    this.applyFrameState({ collapsed: !this.frameState().collapsed });
    return this;
  }

  private setDragClamp(clamp: WindowFramePositionClamp | null): this {
    this.#command({ type: "set-drag-clamp", clamp });
    return this;
  }

  private setSnapToGrid(source: WindowFrameBooleanSource | null): this {
    this.#command({ type: "set-snap-to-grid", source });
    return this;
  }

  private setCarried(phase: WindowCarriedPhase | null): this {
    this.#command({ type: "set-carried", phase });
    return this;
  }

  private beginDrag(pointerId: number, x: number, y: number): this {
    this.#command({ type: "begin-drag", pointerId, x, y });
    return this;
  }

  private settleGeometry(): this {
    this.#policy.emit({ type: "geometry-settled", frame: this.frame() });
    return this;
  }

  /** Draws the window as a sheet of paper (a sticky note's look); its colour is `setPaperAppearance`'s. */
  paperSkin(): this {
    widgetKernel(this.#frame).paint({ recipe: "paper-window" });
    return this;
  }

  #command(command: WindowFrameCommand): WindowFrameCommandResult {
    return this.#policy.command(command);
  }

  override _publishLifecycle(): void {
    this.#lifecyclePublication++;
    this.#frameStateTick.set(++this.#frameStatePublication);
  }

  #applyFrameState(
    patch: Partial<WindowFrameProjectionState>,
    cancelDeferredReveal: boolean,
    onCommitted?: (receipt: WindowFrameTransition) => void,
  ): WindowFrameTransition {
    const availabilityWrite =
      patch.visible !== undefined ||
      patch.minimized !== undefined ||
      patch.closed !== undefined ||
      patch.offDesktop !== undefined;
    const pending = cancelDeferredReveal && availabilityWrite ? this.#deferredReveal : null;
    return this.#frame.reviseState(
      patch,
      () => {
        if (pending && this.#deferredReveal === pending) {
          pending.active = false;
          this.#deferredReveal = null;
        }
      },
      onCommitted,
    );
  }
}
