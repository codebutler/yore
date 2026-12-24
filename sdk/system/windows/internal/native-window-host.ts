// A standalone app's window root (`DesktopRootHost`): every top-level Yore
// window is a borderless OS window of its own, wearing only the Yore frame.
//
// Yore moves and resizes the windows: a titlebar drag or an edge or grip
// resize is the renderer's own frame gesture, with the pointer captured, and
// the OS window follows by `setRect`. The OS window is not resizable and has
// no drag or resize regions, so no AppKit tracking loop parks the app's one
// thread (`osFrameGestures` restores them, to measure that stall).
//
// The host keeps the two in step and decides nothing. Yore's frame state
// (minimized, maximized, shown, its size and title, its hit regions) is
// carried to the OS window; what the OS does to a window (the Dock minimizes
// it, the user drags or resizes it, it gains or loses the key window) is
// handed to the window system, whose policy answers it as it answers the
// same act on the desktop: focus raises the window, a close request closes
// it with its prompts, and leaving the app paints every window inactive.
//
// Window policy is the window system's (`.claude/rules/platform-layering.md`);
// the drawing is the renderer's (`NativeWindowRenderer`).

import { debugFlag } from "../../../platform/perf-debug.ts";
import type {
  NativeFrameRate,
  NativeScreenRect,
  NativeSkiaApp,
  NativeSkiaAppEvent,
  NativeSkiaWindow,
} from "../../../platform/native/skia/objects.ts";
import type {
  NativeDesktopGeometry,
  NativePopupBounds,
  NativeWindowPlacement,
  NativeWindowRenderer,
} from "../../../platform/native/window-host/skia-window-renderer.ts";
import type { FloatingArea, UiEnvironment, UiMount } from "../../../platform/ui-environment.ts";
import type { WidgetMountOptions, WidgetNode } from "../../../gui/widget-kernel.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import type { Window } from "../../../gui/toolkit.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import { frameHitRegions, frameResizes } from "../../../gui/internal/window-frame/hit-regions.ts";
import type { DesktopRootHost } from "./semantic-window-mounts.ts";
import type { WindowManifest } from "./window-mount-contract.ts";
import type {
  SheetMotion,
  WindowPresentationPeer,
  WindowPresentationRequest,
} from "./window-presentation-contract.ts";
import { dismissOverlay } from "../../../gui/internal/widgets/overlay.ts";
import { isFullScreen } from "../../../gui/internal/full-screen.ts";
import { Surface, foregroundColor } from "../../../gui/toolkit.ts";
import { inputRoutingScopeFor } from "../../../gui/internal/input-routing-scope.ts";
import { nextPointerPress } from "../../../platform/renderer/pointer-press.ts";
import { isInAsked } from "../../../gui/internal/opened-by.ts";
import { mountedEnvironmentOf } from "../../../gui/environment.ts";
import { SHEET_DIM_OPACITY } from "../../../platform/renderer/dialog-layout.ts";
import { Z_LAYERS } from "../../../platform/z-bands.ts";
import type { DesktopWindowSystem } from "./desktop-window-system.ts";
import {
  beginNativePump,
  nativePhase,
  noteNativePump,
} from "../../../platform/native/window-host/frame-profile.ts";
import { coalesceNativeWheels } from "../../../platform/native/native-input-dispatch.ts";
import { hearNativeGamepad } from "../../../platform/native/gamepads.ts";
import { closeWindow, minimizeWindow, restoreWindow } from "../../windows.ts";
import { windowAnimationState } from "./window-state.ts";
import { frameDue } from "./frame-due.ts";
import { createPresentDrain, type PresentDrain } from "./present-drain.ts";

/** The window system's answers to what the OS did to a window. */
export interface NativeWindowPolicy {
  /** The window became the key window: it comes to the front, active. */
  activate(win: Window): void;
  /** The app has no key window any more (another app is frontmost). */
  deactivate(): void;
  /** The OS asked to close the window (the Dock, ⌘W): close it as its
   *  close box would, prompts included. */
  close(win: Window): void;
  /** The OS minimized the window (the Dock, ⌘M). */
  minimize(win: Window): void;
  /** The OS restored the minimized window (a Dock click). */
  restore(win: Window): void;
  /** The window `win` belongs to (a dock panel's float its layout's
   *  window), or null. */
  ownerOf(win: Window): Window | null;
  /** Whether `win` takes pointer input now: not while a modal of the app
   *  (or a sheet of its, beyond its frame) has it (the desktop router's
   *  admission). */
  acceptsPointer(win: Window): boolean;
  /** Whether `win` takes keys and text now (not while a modal has them). */
  acceptsInput(win: Window): boolean;
  /** Whether `win` is a dialog on its way out, whose keys go to the window
   *  under it already. */
  isLeaving(win: Window): boolean;
  /** Whether keys go to `win` (it is the window system's input lead). */
  isInputLead(win: Window): boolean;
  /** The app's own quit (⌘Q, the Dock's Quit, a logout): the app runtime's
   *  quit, with its documents' close prompts, which may cancel it. Not a
   *  close of each window: a window that only hides when closed (a tray
   *  app's) would keep the app running with nothing on screen. True once the
   *  app has quit, false when it was cancelled. */
  quit(): Promise<boolean>;
  /** What macOS asked the app to open: a file (Finder, its Dock icon, a
   *  Finder drop on a window that takes no drop), or a URL. */
  open(request: NativeOpenRequest): void;
}

/** A file (its absolute path) or URL the system asked the app to open, or a
 *  command to run in it (`yore-terminal -e vim`: from the command line only,
 *  never from a URL). */
export interface NativeOpenRequest {
  readonly kind: "file" | "url" | "command";
  readonly value: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
}

/** The desktop window system's policy, read when it is needed (the host is
 *  made before the runtime that owns the window system). `quit` is the app
 *  runtime's quit (`requestQuit`). */
export function desktopNativeWindowPolicy(
  windows: () => DesktopWindowSystem,
  quit: () => Promise<boolean>,
  open: (request: NativeOpenRequest) => void,
): NativeWindowPolicy {
  return Object.freeze({
    activate: (win: Window) => void windows().bringToFront(win),
    deactivate: () => {
      windows().deactivateDesktop();
    },
    close: (win: Window) => void closeWindow(win),
    minimize: (win: Window) => {
      minimizeWindow(win);
    },
    restore: (win: Window) => {
      restoreWindow(win);
    },
    ownerOf: (win: Window) => windows().ownerOf(win),
    acceptsPointer: (win: Window) => windows().acceptsWindowPointer(win),
    acceptsInput: (win: Window) => windows().acceptsWindowInput(win),
    isLeaving: (win: Window) => windows().isTransientLeaving(win),
    isInputLead: (win: Window) => windows().inputLead() === win,
    quit,
    open,
  });
}

/** `localStorage["yore.native.windowDebug"]="1"`: every minimize, maximize
 *  and restore asked of the OS and reported by it, as `[native-window]`
 *  lines with the time, beside the renderer's `present` lines. */
function trace(win: Window, what: string): void {
  if (debugFlag("yore.native.windowDebug"))
    console.log(`[native-window] ${what} "${win.label()}" at=${performance.now().toFixed(1)}`);
}

/** What one OS window was last told, and what it last reported. */
interface WindowRecord {
  readonly win: Window;
  readonly os: NativeSkiaWindow;
  /** The OS window's place and size on the screen, points. */
  screen: NativeScreenRect;
  revision: number;
  /** Its display's scale, as its OS window last reported it. */
  scale: number;
  shown: boolean;
  /** Shown, but its OS window still hidden while the renderer holds its
   *  first frame back (`holdsFirstFrame`): the run loop takes turns until
   *  it shows. */
  awaitingShow: boolean;
  minimized: boolean;
  maximized: boolean;
  /** Whether this host believes the window holds the OS keyboard focus. */
  key: boolean;
  /** What its display link was last asked to do (`frameRate`; null: never
   *  asked), and whether the window could do it (false: it has no link). */
  frameRate: NativeFrameRate | null;
  linked: boolean;
  /** Under its display link, the ticks left out to drain its presentation
   *  queue (present-drain.ts). */
  readonly drain: PresentDrain;
  /** It was the active window the keys go to, when last carried to the OS. */
  leads: boolean;
  /** Where the frame was moved while the OS owned its place (maximized or
   *  minimized): applied once it is a plain window again (a restore puts
   *  the frame back where it was before the zoom). */
  pending: { x: number; y: number } | null;
  title: string | null;
  /** What the hit regions were last computed from, and what was sent. */
  regionsFrom: string;
  regions: string;
  /** Whether its frame's edges resize it (`render.edgeResize`). */
  edgeResize: boolean;
  /** Where a window Yore maximized was before (its OS window takes the
   *  usable area by `setRect`, not by the OS's zoom). */
  unzoomed: NativeScreenRect | null;
  /** Where the OS is taking the window step by step (`animateRect`), until
   *  a step it reports gets there or another rect is asked for. */
  animatingTo: NativeScreenRect | null;
  /** The window it is a child of (`setParent`): a sheet's parent, a tool
   *  window's owner. */
  parent: WindowRecord | null;
  /** A screen modal: centred on `display` (its opener's), whatever place
   *  the shared policy `asked` for (which is what it reads back). */
  modal: { readonly display: NativeScreenRect; asked: { left: number; top: number } } | null;
  /** Its sheets: while one is open it only drags (`setParent` modal). */
  readonly sheets: Set<WindowRecord>;
  /** What fills the whole screen over it (`isFullScreen`). */
  readonly fills: Set<WidgetNode>;
  /** Whether it covers its screen for them; `leaving` until the OS has given it
   *  a size of its own again. Its frame, under them, keeps its place and size. */
  fullScreen: "no" | "yes" | "leaving";
  /** The OS gave its keyboard to one of its popups (a menu opening): the
   *  focus gained when the popup gives it back is not news. */
  lentToPopup: boolean;
  /** A press it took is still held (its moves and release are delivered
   *  whatever modal opened meanwhile). */
  pressing: boolean;
  disposed: boolean;
}

/** A `panel` is what an overlay over the whole desktop holds: this app has
 *  no desktop to cover, so its panel is a window over the one it was opened
 *  from, nothing is dimmed, and it takes the keyboard as a menu does (its
 *  keys are its window's). */
type PopupKind = "menu" | "tooltip" | "panel";

/** A floating root shown in a popup OS window of the window it was opened
 *  from. */
interface PopupRecord {
  readonly root: WidgetNode;
  readonly kind: PopupKind;
  /** The keyboard is its while it is open. */
  readonly takesKeyboard: boolean;
  /** The window whose coordinates it lies in, and whose child it is. */
  readonly base: WindowRecord;
  os: NativeSkiaWindow | null;
  /** Where its window is, in `base`'s coordinates. */
  bounds: NativePopupBounds | null;
  /** What fills the screen since it opened, and so lies over it. */
  behind: WidgetNode | null;
  /** Its window is hidden while a question about permission that did not open it
   *  is asked, or something fills the screen over it. */
  under: boolean;
  disposed: boolean;
}

/** Which popup window a root that is not an app window gets, from what it
 *  declares: a popover or a menu is a menu, a tooltip a tooltip, an overlay
 *  that dims the desktop a panel. Anything else (a sheet's dim, the dock's
 *  drag guides) is drawn over a window. */
function popupKind(root: WidgetNode): PopupKind | null {
  const state = widgetKernel(root).state;
  if (state.semantics.role === "tooltip") return "tooltip";
  if (root.kind === "popover" || state.semantics.role === "menu") return "menu";
  if (state.content.surface?.backdrop) return "panel";
  return null;
}

/** Whether the keyboard goes to a popup's window as it opens: to a menu's, a
 *  popover's and a panel's, not to a tooltip's, nor to one that says its keys
 *  are its opener's. */
const popupTakesKeyboard = (root: WidgetNode, kind: PopupKind): boolean =>
  kind !== "tooltip" && widgetKernel(root).state.interactions.keysWithOpener !== true;

/** A `size` rect centred on `display`, screen points. */
function centredOn(
  display: NativeScreenRect,
  size: { readonly width: number; readonly height: number },
): NativeScreenRect {
  return {
    x: display.x + (display.width - size.width) / 2,
    y: display.y + (display.height - size.height) / 2,
    width: size.width,
    height: size.height,
  };
}

/** Until a window says which display the app is on. */
const FALLBACK_DESKTOP: NativeDesktopGeometry = Object.freeze({
  width: 1280,
  height: 800,
  scale: 2,
});

const PROVISIONAL_SIZE = { width: 320, height: 200 } as const;

export interface NativeWindowHost extends DesktopRootHost {
  /** Reads the OS windows' events, hands them on, and brings every OS window
   *  in step with its frame, then draws. Call once per frame. True when the
   *  pump had something to do (an OS event, a frame to draw or one the GPU
   *  was not ready for): the run loop's next turn is due at the next display
   *  interval. False when it found nothing: the loop may wait. */
  pump(): boolean;
  /** Whether a `pump` now would have something to do: an OS event waits, or
   *  a window has something to draw. Much cheaper than a pump (it takes the
   *  OS's input into the app's queue and nothing more), so a run loop with
   *  nothing to do asks it between turns rather than pumping. */
  pending(): boolean;
  /** The key window's display refresh rate in Hz, or null when the host
   *  cannot tell (or no window is open). */
  refreshRate(): number | null;
  /** Runs or stops the display links of the windows on screen: each tick
   *  wakes the native idle wait (`NativeSkiaWindow.frameRate`). A window
   *  that is not on screen (not shown yet, holding its first frame, hidden,
   *  minimized) gets no running link: its link would never tick (design §4,
   *  risk 9). `linked`: a window on screen has a running link; `onScreen`:
   *  any window is on screen (false at launch, before the first shows). */
  frameRate(rate: NativeFrameRate): { readonly linked: boolean; readonly onScreen: boolean };
  /** When the windows last committed a frame (media clock, ms; stamped
   *  natively at the commit). `oldest`: the oldest newest commit of the
   *  windows whose links run, so a tick is skipped only when every one of
   *  them has a frame after its vsync (-Infinity while none has committed,
   *  or none runs). `newest`: any window's newest commit (-Infinity before
   *  the first). */
  committed(): { readonly oldest: number; readonly newest: number };
  /** Since the host opened, the ticks windows were left out of to drain
   *  their presentation queues, and those that left a refresh with no new
   *  frame (present-drain.ts). */
  drained(): { readonly skips: number; readonly gaps: number };
  /** The OS window that realizes `win`, or null. */
  nativeWindow(win: Window): NativeSkiaWindow | null;
  /** The usable part of the app's display, which the windows are placed on. */
  desktop(): NativeDesktopGeometry;
  /** Hears the desktop change size. */
  onDesktopChange(listener: () => void): () => void;
  /** The window keys go to, or the last one opened. */
  keyWindow(): Window | null;
  /** Every window still open, oldest first. */
  windows(): Window[];
  /** Mounts a root that is not an app window (`UiEnvironment`'s root mount):
   *  a menu, popover or tooltip in a popup window of the window it was
   *  opened from; anything else over the key window. */
  mountRoot(
    widget: WidgetNode,
    environment: UiEnvironment,
    options: WidgetMountOptions | undefined,
  ): UiMount;
  /** Where popup root `root` may lie: its display, in its window's
   *  coordinates (`geometry.floatingArea`); null for any other root. */
  floatingArea(root: WidgetNode): FloatingArea | null;
  /** The scale of the display root `root`'s window is on (a window's frame,
   *  or a popup of it), or null for a root that is not one
   *  (`geometry.scaleOf`). */
  scaleOf(root: WidgetNode): number | null;
  /** Closes every OS window. A terminate request still waiting (the Dock's
   *  Quit, a logout) is answered as the app goes: allowed when `quitting`
   *  (the app quit and its session is ending), cancelled otherwise (a
   *  restart, which is not the quit macOS asked for). */
  dispose(quitting?: boolean): void;
}

/** The largest a popup may be on the desktop. */
export interface PopupRoom {
  readonly width: number;
  readonly height: number;
}

export function createNativeWindowHost(
  app: NativeSkiaApp,
  render: NativeWindowRenderer,
  policy: NativeWindowPolicy,
  options: {
    readonly revealReady?: () => Promise<void>;
    /** Measurement only (`YORE_NATIVE_OS_DRAG=1`): the OS moves and resizes
     *  windows from their frames' hit regions, in AppKit's tracking loops,
     *  instead of Yore. */
    readonly osFrameGestures?: boolean;
    /** What is behind a window shows where it draws nothing (`seeThrough`),
     *  and the OS gives a popup no shadow. */
    readonly seeThroughPopups?: boolean;
    /** The largest a popup may be beside the taskbar, where the OS does not
     *  say (null: it is not known). */
    readonly popupRoom?: () => PopupRoom | null;
    /** Runs the menu bar item the user chose (app event 38: its command id). */
    readonly menuCommand?: (id: string) => void;
  } = {},
): NativeWindowHost {
  const records = new Map<Window, WindowRecord>();
  const byOs = new Map<NativeSkiaWindow, WindowRecord>();
  const popups = new Map<WidgetNode, PopupRecord>();
  const popupsByOs = new Map<NativeSkiaWindow, PopupRecord>();
  /** The windows that had lent their keyboard to a popup that closed. */
  const lenders = new WeakMap<NativeSkiaWindow, WindowRecord>();
  /** Read from the OS as a window closed, for the next turn: a window takes
   *  what waits for it along. */
  const unread: NativeSkiaAppEvent[] = [];
  /** Ticks left out to drain a window's presentation queue, and the gaps
   *  that windows closed since had left (`drained`). */
  let drainSkipsGone = 0;
  let drainGapsGone = 0;
  /** The window whose input was dispatched last: a menu or tooltip opened
   *  now is opened from it. */
  let inputWindow: WindowRecord | null = null;
  /** The window a root that is not a popup is drawn over, while one is
   *  opened for a particular window (a sheet's dim). */
  let overlayOver: Window | null = null;
  /** The screen modals up now (`presentWindow` with no parent). */
  const screenModals = new Set<WindowRecord>();
  let desktop = FALLBACK_DESKTOP;
  /** The screen point the desktop's (0, 0) is: the display's usable origin. */
  let origin: { x: number; y: number } | null = null;
  const desktopListeners = new Set<() => void>();
  let focused: Window | null = null;
  /** What this pump's events did: the OS took the key window from one of
   *  ours (a field, as the events are read in helpers). */
  const batch = { focusLost: false };
  let disposed = false;
  /** Terminate requests (event 37) whose quit has not settled. */
  let waitingTerminations = 0;
  const osFrameGestures = options.osFrameGestures === true;

  function adoptDisplay(os: NativeSkiaWindow) {
    if (origin) return;
    const display = os.displayBounds();
    origin = { x: display.usable.x, y: display.usable.y };
    desktop = Object.freeze({
      width: display.usable.width,
      height: display.usable.height,
      scale: display.scale,
    });
    render.desktopChanged();
    for (const listener of desktopListeners) listener();
  }

  function at(): { x: number; y: number } {
    return origin ?? { x: 0, y: 0 };
  }

  /** The OS window's rect for `rect`: whole points, at least one wide. */
  function screenRect(rect: NativeScreenRect): NativeScreenRect {
    return {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.max(1, Math.ceil(rect.width)),
      height: Math.max(1, Math.ceil(rect.height)),
    };
  }

  function sameRect(a: NativeScreenRect, b: NativeScreenRect): boolean {
    return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
  }

  /** Whether giving the OS window `rect` changes its size, not only its
   *  place (a zoom that only moves it has no step to wait for). */
  function changesSize(record: WindowRecord, rect: NativeScreenRect): boolean {
    const next = screenRect(rect);
    return next.width !== record.screen.width || next.height !== record.screen.height;
  }

  /** A step the OS reported took the window where it was animating to. */
  function arrived(record: WindowRecord) {
    if (record.animatingTo && sameRect(record.animatingTo, record.screen))
      record.animatingTo = null;
  }

  /** Gives the OS window `rect`. True when the OS animates the change.
   *
   *  `animate`: the change is a zoom (a maximize, or the way back), which
   *  the OS window makes over a moment. The frame follows each step it
   *  reports (`observeSize`), so nothing here asks again meanwhile. Asked
   *  for any other rect meanwhile, the OS window takes it at once and the
   *  animation ends there. */
  function setRect(record: WindowRecord, rect: NativeScreenRect, animate = false): boolean {
    const next = screenRect(rect);
    // Where the window is, or where the OS is still taking it: while it
    // does, the frame follows each step, and asks for the step it is at.
    if (sameRect(next, record.screen)) return false;
    if (record.animatingTo && sameRect(next, record.animatingTo)) return false;
    trace(
      record.win,
      `ask ${animate ? "animated " : ""}rect ${String(next.x)},${String(next.y)} ${String(next.width)}x${String(next.height)}`,
    );
    // A window nobody sees takes the rect at once.
    if (animate && record.shown && !record.minimized) {
      // The OS takes the window there step by step, and reports each step
      // (a move, a resize): `record.screen` follows those, as it does a
      // drag, and reaches `next` with the last.
      record.animatingTo = next;
      record.os.animateRect(next);
      return true;
    }
    record.animatingTo = null;
    record.screen = next;
    record.os.setRect(next);
    return false;
  }

  function placement(record: () => WindowRecord): NativeWindowPlacement {
    return {
      position() {
        const current = record();
        // A screen modal's place is its display's centre; the policy's own
        // place for it is what it reads back.
        if (current.modal) return current.modal.asked;
        const { screen } = current;
        return { left: screen.x - at().x, top: screen.y - at().y };
      },
      screenPosition() {
        const { screen } = record();
        return { left: screen.x - at().x, top: screen.y - at().y };
      },
      dragTo(left, top) {
        const current = record();
        // Dragged by its user, a screen modal stays where it is put.
        if (current.modal) current.modal = null;
        this.moveTo(left, top);
      },
      moveTo(left, top) {
        const current = record();
        if (current.disposed) return;
        if (current.modal) {
          current.modal.asked = { left, top };
          setRect(current, centredOn(current.modal.display, current.screen));
          return;
        }
        const x = left + at().x;
        const y = top + at().y;
        // A maximized or minimized window's place is the OS's until it is
        // a plain window again.
        const state = windowSystem(current.win).frameMounted()
          ? windowSystem(current.win).frameState()
          : null;
        if (state?.maximized || state?.minimized) {
          current.pending = { x, y };
          return;
        }
        current.pending = null;
        setRect(current, { ...current.screen, x, y });
      },
    };
  }

  function forget(record: WindowRecord) {
    if (record.disposed) return;
    record.disposed = true;
    const drained = record.drain.stats();
    drainSkipsGone += drained.skips;
    drainGapsGone += drained.gaps;
    records.delete(record.win);
    byOs.delete(record.os);
    if (focused === record.win) focused = null;
    if (inputWindow === record) inputWindow = null;
    record.parent?.sheets.delete(record);
    record.parent = null;
    screenModals.delete(record);
    // Its popups close with it (the OS closes a window's children with
    // it), and so do their roots: a menu with no window to show in is not
    // left open.
    for (const popup of popups.values())
      if (popup.base === record) {
        // The root first: its tree lets go of the popup's GPU target before
        // the popup window closes (mountRoot).
        if (popup.root.lifecycle !== "disposed") popup.root.dispose();
        forgetPopup(popup);
      }
    // A window parented to it (a sheet, a tool window) is the window
    // system's to close: it is unparented first, so the OS does not close
    // it underneath its window.
    for (const child of records.values())
      if (child.parent === record) {
        child.parent = null;
        record.sheets.delete(child);
        child.os.setParent(null, false);
      }
    // Its accessibility, text accessibility and file drop let go of the OS
    // window before it closes.
    try {
      render.release(record.win);
    } finally {
      try {
        if (!disposed) unread.push(...app.events());
      } finally {
        record.os.dispose();
      }
    }
  }

  function forgetPopup(popup: PopupRecord) {
    if (popup.disposed) return;
    popup.disposed = true;
    popups.delete(popup.root);
    if (popup.os) {
      popupsByOs.delete(popup.os);
      const os = popup.os;
      if (popup.takesKeyboard) lenders.set(os, popup.base);
      try {
        render.releasePopup(popup.root);
      } finally {
        os.dispose();
      }
    }
  }

  /** A sheet's parent slides to make room for it. Where the window system
   *  moves the windows, it does that: here nothing would show for as long. */
  async function slide(motion: SheetMotion): Promise<void> {
    if (osFrameGestures) motion.step(1);
    else await motion.slide();
  }

  function isSheet(record: WindowRecord): boolean {
    return !!record.parent?.sheets.has(record);
  }

  /** A modal or sheet (`DesktopRootHost.presentWindow`): a sheet is a modal
   *  child of its parent's OS window, so it moves with it and the parent
   *  takes no input while it is open; a screen modal is a window of its
   *  own. Where each goes is the shared policy's. The backdrop: a sheet dims
   *  its parent's content, drawn in the parent; a screen modal has none (no
   *  window of the app covers the screen). */
  function presentWindow(win: Window, request: WindowPresentationRequest): WindowPresentationPeer {
    const record = records.get(win);
    if (!record) throw new Error("A transient window must be mounted first");
    const parent = request.sheet ? records.get(request.sheet) : undefined;
    let dim: Surface | null = null;
    if (!parent) {
      // App-modal: on the display of the window it was opened from (the
      // key window's, else its own), and the app's other windows only drag
      // while it is up.
      const from = opener(record);
      const display = (from ?? record).os.displayBounds().usable;
      const frame = win.frame();
      record.modal = { display, asked: { left: frame.left, top: frame.top } };
      screenModals.add(record);
    }
    if (parent) {
      record.parent = parent;
      parent.sheets.add(record);
      record.os.setParent(parent.os, true);
      const environment = mountedEnvironmentOf(parent.win);
      if (environment) {
        const shade = new Surface()
          .fixed()
          .background(foregroundColor())
          .opacity(SHEET_DIM_OPACITY);
        overlayOver = parent.win;
        try {
          shade.open(environment);
        } finally {
          overlayOver = null;
        }
        dim = shade;
      }
    }
    const release = () => {
      if (!parent) {
        screenModals.delete(record);
        record.modal = null;
        return;
      }
      parent.sheets.delete(record);
      if (record.parent === parent) record.parent = null;
      if (!record.disposed) record.os.setParent(null, false);
    };
    return {
      backdrop(rect) {
        if (!dim || !parent) return;
        // The policy's rect is on the desktop; the dim is in its parent.
        const at = parent.win.frame();
        dim
          .left(rect.left - at.left)
          .top(rect.top - at.top)
          .w(rect.width)
          .h(rect.height);
      },
      async appear(motion) {
        if (motion) await slide(motion);
      },
      async dismiss(hide, motion) {
        if (motion) await slide(motion);
        const receipt = hide();
        return !!receipt?.current() && !receipt.visible;
      },
      setVisible(visible) {
        dim?.hidden(!visible);
      },
      dispose() {
        dim?.dispose();
        dim = null;
        release();
      },
    };
  }

  /** Whether one of the window's popups holds its keyboard (a menu). */
  function hasPopups(record: WindowRecord): boolean {
    for (const popup of popups.values())
      if (popup.base === record && popup.os && !popup.under && popup.takesKeyboard) return true;
    return false;
  }

  /** The window a menu or tooltip opened now is opened from: the one whose
   *  input was dispatched last, else the key window, else the newest. */
  function opener(except: WindowRecord | null = null): WindowRecord | null {
    if (inputWindow && !inputWindow.disposed && inputWindow !== except) return inputWindow;
    const key = focused && records.get(focused);
    if (key && key !== except) return key;
    return [...records.values()].filter((each) => each !== except).at(-1) ?? null;
  }

  function mountRoot(
    widget: WidgetNode,
    environment: UiEnvironment,
    mountOptions: WidgetMountOptions | undefined,
  ): UiMount {
    const kind = popupKind(widget);
    const base = opener();
    if (!kind || !base) {
      const over = overlayOver ?? keyWindow();
      const fills = isFullScreen(widget);
      const mounted = render.mountOverlay(widget, environment, mountOptions, over, fills);
      const record = fills && over && records.get(over);
      if (record) {
        record.fills.add(widget);
        for (const popup of popups.values()) if (popup.base === record) popup.behind = widget;
        widget.own(() => {
          record.fills.delete(widget);
        });
      }
      return mounted;
    }
    const popup: PopupRecord = {
      root: widget,
      kind,
      takesKeyboard: popupTakesKeyboard(widget, kind),
      base,
      os: null,
      bounds: null,
      behind: null,
      under: false,
      disposed: false,
    };
    popups.set(widget, popup);
    let mounted: UiMount;
    try {
      mounted = render.mountPopup(
        widget,
        environment,
        mountOptions,
        base.win,
        popup.takesKeyboard,
        kind === "panel"
          ? {
              seeThrough: options.seeThroughPopups === true,
              // Where the window system places the windows, no app knows
              // where its own is, and a popup is kept on the screen for it.
              area: () => (osFrameGestures ? null : floatingArea(widget)),
            }
          : undefined,
      );
    } catch (error) {
      forgetPopup(popup);
      throw error;
    }
    // The popup window closes once its tree has let go of what it drew on
    // the popup's GPU target, as a window's does: the real host refuses to
    // close a window with live GPU resources. So it closes after the mount
    // goes, not from a cleanup of the root's: a popover's close disposes its
    // mount, which disposes the root (and its cleanups) before it unmounts
    // the tree. A root disposed by itself unmounts through its environment.
    const closeAfter = (operation: () => void) => {
      try {
        operation();
      } finally {
        forgetPopup(popup);
      }
    };
    return {
      flush: () => {
        mounted.flush();
      },
      unmount: () => {
        closeAfter(() => {
          mounted.unmount();
        });
      },
      dispose: () => {
        closeAfter(() => {
          mounted.dispose();
        });
      },
    };
  }

  function scaleOf(root: WidgetNode): number | null {
    const popup = popups.get(root);
    if (popup && !popup.disposed) return popup.base.scale;
    for (const record of records.values())
      if (root === record.win || root.id === windowSystem(record.win).frameId())
        return record.scale;
    return null;
  }

  function floatingArea(root: WidgetNode): FloatingArea | null {
    const popup = popups.get(root);
    if (!popup || popup.disposed) return null;
    const { usable } = popup.base.os.displayBounds();
    const at = popup.base.screen;
    // Where the desktop places the windows it moves the popup to where there is
    // room, but one that is too long for that stays so.
    const most = options.popupRoom?.();
    return {
      left: usable.x - at.x,
      top: usable.y - at.y,
      width: usable.width,
      height: usable.height,
      ...(most ? { most } : {}),
    };
  }

  /** Whether a question about permission is asked now. The OS keeps a popup's
   *  window over the app's others, so while one is, only its own popups show:
   *  on a desktop of ours the others lie under it (`Z_LAYERS.asked`). */
  function isAsking(): boolean {
    for (const { win } of records.values())
      if (
        windowSystem(win).isQuestion() &&
        (windowSystem(win).authoredGeometry().zIndex ?? 0) >= Z_LAYERS.asked
      )
        return true;
    return false;
  }

  /** Gives a popup root its window once it has a size, and keeps the
   *  window where the root is. */
  function reconcilePopup(popup: PopupRecord, under: boolean) {
    if (under !== popup.under) {
      popup.under = under;
      if (popup.os && popup.bounds) {
        if (under) popup.os.hide();
        else {
          // Drawn again: a hidden window may have lost its picture.
          render.showPopup(popup.root, popup.os, popup.bounds);
          popup.os.show();
        }
      }
    }
    const bounds = render.popupBounds(popup.root);
    if (!bounds) return;
    const rect = {
      x: Math.round(bounds.left),
      y: Math.round(bounds.top),
      width: Math.max(1, Math.ceil(bounds.width)),
      height: Math.max(1, Math.ceil(bounds.height)),
    };
    const placed = { left: rect.x, top: rect.y, width: rect.width, height: rect.height };
    if (!popup.os) {
      const os = app.createWindow({
        width: rect.width,
        height: rect.height,
        borderless: true,
        kind: popup.kind === "panel" ? "menu" : popup.kind,
        ...(popup.kind === "panel" && options.seeThroughPopups ? { seeThrough: true } : {}),
        takesKeyboard: popup.takesKeyboard,
        parent: popup.base.os,
        offset: { x: rect.x, y: rect.y },
        hidden: true,
      });
      popup.os = os;
      popup.bounds = placed;
      popupsByOs.set(os, popup);
      render.showPopup(popup.root, os, placed);
      if (!popup.under) os.show();
      return;
    }
    const was = popup.bounds;
    if (
      was &&
      was.left === placed.left &&
      was.top === placed.top &&
      was.width === placed.width &&
      was.height === placed.height
    )
      return;
    popup.bounds = placed;
    // A popup's place is in its parent's coordinates.
    popup.os.setRect(rect);
    render.showPopup(popup.root, popup.os, placed);
  }

  /** The desktop put a popup elsewhere than asked, to keep it in sight. What
   *  opens from it (a submenu) is placed by where it is. One that asks for its
   *  first place again and is moved as before gets no second event: `bounds` is
   *  then where it asked to be. */
  function popupMoved(popup: PopupRecord, x: number, y: number) {
    const { bounds, os, kind } = popup;
    if (!bounds || !os || popup.disposed || kind === "panel") return;
    const by = { x: x - bounds.left, y: y - bounds.top };
    if (by.x === 0 && by.y === 0) return;
    const root = widgetKernel(popup.root);
    const { left, top } = root.state.layout;
    if (left?.unit !== "px" || top?.unit !== "px") return;
    root.layout({
      left: { unit: "px", value: left.value + by.x },
      top: { unit: "px", value: top.value + by.y },
    });
    popup.bounds = { ...bounds, left: x, top: y };
    render.showPopup(popup.root, os, popup.bounds);
  }

  /** Another window has the user now: the panels of `except`'s stay. */
  function dismissPanels(except: WindowRecord | null) {
    for (const popup of popups.values())
      if (popup.kind === "panel" && popup.base !== except && !popup.disposed)
        dismissOverlay(popup.root);
  }

  /** What the OS sent a popup window: its pointer and keys are its base
   *  window's input; its focus is its base window's (a popup menu takes the
   *  keyboard from it while it is open, and gives it back). */
  function popupEvent(popup: PopupRecord, event: NativeSkiaAppEvent) {
    const kind = event.values[0];
    if (kind === 10) {
      // Focus moves between the window and its popups as they open and
      // close; the app leaving with a menu open is its window's loss.
      if (!app.status().active) osEvent(popup.base, event);
      return;
    }
    // The window system took the popup down.
    if (kind === 1 && popup.kind === "panel") dismissOverlay(popup.root);
    if (kind === 11 || kind === 1) return;
    if (kind === 28 && osFrameGestures)
      popupMoved(popup, event.values[2] ?? 0, event.values[3] ?? 0);
    if (kind !== undefined && kind >= 2 && kind <= 9) {
      inputWindow = popup.base;
      render.popupInput(popup.root, event);
    }
    // VoiceOver pressing or focusing an item of a menu.
    // And the pointer leaving.
    if (kind === 20 || kind === 21 || kind === 44) render.popupInput(popup.root, event);
  }

  /** What the OS had sent a window before it heard that the window closed: its
   *  keys and text go where the keyboard went. That is a popup's own window,
   *  which has it back, and for a dialog the window that the keys go to now.
   *  Without the release of the key that closed it, that key would count as
   *  held, and the text after it would go nowhere. */
  function closedWindowEvent(os: NativeSkiaWindow, event: NativeSkiaAppEvent) {
    if (!isTyped(event)) return;
    const lender = lenders.get(os);
    const base = lender ? !lender.disposed && lender.key && lender : inputLead();
    if (base) osEvent(base, event);
  }

  /** Whether it is a key, or text. */
  function isTyped({ values: [kind = 0] }: NativeSkiaAppEvent): boolean {
    return kind >= 6 && kind <= 9;
  }

  function inputLead(): WindowRecord | null {
    return [...records.values()].find((each) => policy.isInputLead(each.win)) ?? null;
  }

  function mountWindow(win: Window, presentation?: WindowManifest) {
    if (disposed) throw new Error("The native window host is disposed");
    // Yore moves and resizes the window (its frame's own drag and edges,
    // pointer capture, `setRect`): the OS window is not resizable, so no
    // AppKit live-resize loop parks the app's one thread.
    const resizable = osFrameGestures && frameResizes(win);
    const os = app.createWindow({
      ...PROVISIONAL_SIZE,
      borderless: true,
      resizable,
      // A tool window (a dock panel's float) is one the OS keeps above its
      // owner and out of the Dock's window list. An app's own utility-framed
      // window (`utility`: Yore's compact frame) is an ordinary window.
      ...(presentation?.toolWindow ? { kind: "utility" as const } : {}),
      ...(presentation?.seeThrough ? { seeThrough: true } : {}),
      hidden: true,
    });
    let record: WindowRecord | undefined;
    try {
      adoptDisplay(os);
      const status = os.poll();
      const created: WindowRecord = {
        win,
        os,
        screen: os.screenRect(),
        revision: status.revision,
        scale: status.geometry.geometry.scale,
        shown: false,
        awaitingShow: false,
        minimized: false,
        maximized: false,
        key: false,
        leads: false,
        pending: null,
        title: null,
        regionsFrom: "",
        regions: "",
        edgeResize: true,
        unzoomed: null,
        animatingTo: null,
        parent: null,
        modal: null,
        frameRate: null,
        linked: false,
        drain: createPresentDrain(
          debugFlag("yore.native.drainDebug")
            ? (line) => {
                console.log(line);
              }
            : undefined,
        ),
        sheets: new Set(),
        fills: new Set(),
        fullScreen: "no",
        lentToPopup: false,
        pressing: false,
        disposed: false,
      };
      record = created;
      records.set(win, created);
      byOs.set(os, created);
      // Owned before the mount, so it runs after the mount's own cleanups
      // (a window's cleanups run newest first): the OS window closes only
      // once its tree has let go of everything drawn on its GPU target —
      // a painter canvas's surface and image. Closed first, the host
      // refuses (`host has live GPU resources`) and quitting fails.
      win.own(() => {
        forget(created);
      });
      return render.mount(
        win,
        windowSystem(win).frameId(),
        os,
        placement(() => created),
        presentation?.seeThrough,
      );
    } catch (error) {
      if (record) forget(record);
      else os.dispose();
      throw error;
    }
  }

  /** Carries what the OS did to a window to the window system. */
  /** Whether the window system takes input event `kind` for the window now:
   *  while a modal of the app is up, the app's other windows take no
   *  presses, moves or wheel, keys or text (as the desktop router refuses
   *  them). A release, a key's release and focus changes always pass, so a
   *  press begun before the modal is not left captured. */
  function admitted(record: WindowRecord, kind: number): boolean {
    switch (kind) {
      case 2:
        return record.pressing || policy.acceptsPointer(record.win);
      case 3:
      case 5:
        return policy.acceptsPointer(record.win);
      case 6:
      case 8:
      case 9:
        return policy.acceptsInput(record.win);
      default:
        return true;
    }
  }

  function osEvent(record: WindowRecord, event: NativeSkiaAppEvent) {
    const v = event.values;
    const kind = v[0];
    const { win } = record;
    if (kind !== undefined && kind >= 2 && kind <= 9) {
      if (!admitted(record, kind)) return;
      inputWindow = record;
      if (kind === 3) record.pressing = true;
      else if (kind === 4) record.pressing = false;
    }
    switch (kind) {
      case 1:
        trace(win, "os close request");
        policy.close(win);
        return;
      case 11:
        // The keyboard back from one of its own popups: it never left.
        if (record.lentToPopup) {
          record.lentToPopup = false;
          return;
        }
        // Another window took the keyboard: one lent to a popup is gone too.
        for (const other of records.values()) other.lentToPopup = false;
        dismissPanels(record);
        focused = win;
        record.key = true;
        render.input(win, event);
        // Keys follow the key window, also between windows painted active
        // together (an owner and its tool windows).
        if (!windowSystem(win).frameState().active || !policy.isInputLead(win))
          policy.activate(win);
        return;
      case 10:
        // The keyboard went to one of its own popups (a menu opening): the
        // window stays the app's key window, its roots keep their focus.
        if (hasPopups(record) && app.status().active) {
          record.lentToPopup = true;
          return;
        }
        record.lentToPopup = false;
        if (focused === win) {
          focused = null;
          batch.focusLost = true;
        }
        record.key = false;
        record.pressing = false;
        render.input(win, event);
        return;
      case 28: {
        const x = v[2];
        const y = v[3];
        if (x !== undefined && y !== undefined && Number.isFinite(x) && Number.isFinite(y))
          record.screen = { ...record.screen, x, y };
        arrived(record);
        render.moved(win);
        return;
      }
      case 29:
        trace(win, "os minimized");
        if (record.minimized) return;
        record.minimized = true;
        render.releasePointer(win);
        if (!windowSystem(win).frameState().minimized) policy.minimize(win);
        return;
      case 31:
        // Back from the Dock, or unzoomed: a present it refused meanwhile
        // can find a drawable now.
        trace(win, "os restored");
        render.exposed(win);
        if (record.minimized) {
          record.minimized = false;
          if (windowSystem(win).frameState().minimized) policy.restore(win);
        } else if (record.maximized && record.fullScreen !== "yes") {
          record.maximized = false;
          if (windowSystem(win).frameState().maximized)
            windowSystem(win).applyFrameState({ maximized: false });
        }
        return;
      case 30:
        trace(win, "os maximized");
        record.maximized = true;
        if (!windowSystem(win).frameState().maximized)
          windowSystem(win).applyFrameState({ maximized: true });
        return;
      case 32:
        windowSystem(win).outOfSight(false);
        render.exposed(win);
        return;
      case 40:
        windowSystem(win).outOfSight(false);
        render.awaited(win);
        return;
      case 41:
        // Minimized by the desktop, or on another virtual one: a Wayland
        // window is told only that nobody can see it.
        trace(win, "os out of sight");
        windowSystem(win).outOfSight(true);
        return;
      case 33:
      case 34:
      // Its last frame was shown: the turn this event makes draws the next.
      case 42:
        return;
      default:
        render.input(win, event);
    }
  }

  /** The OS window's size changed (or its scale): the frame takes it. */
  function observeSize(record: WindowRecord) {
    const status = record.os.poll();
    if (status.revision === record.revision) return;
    record.revision = status.revision;
    const { width, height, scale } = status.geometry.geometry;
    // Moved to a display of another scale: what is drawn at the display's
    // density in it (a canvas) hears it.
    if (scale !== record.scale) {
      record.scale = scale;
      for (const listener of desktopListeners) listener();
    }
    const before = record.screen;
    record.screen = { ...before, width: Math.round(width), height: Math.round(height) };
    arrived(record);
    render.resized(record.win, status);
    if (record.fullScreen === "yes") return;
    if (record.fullScreen === "leaving") {
      if (sameRect(before, record.screen)) return;
      record.fullScreen = "no";
    }
    if (width > 0 && height > 0 && windowSystem(record.win).frameMounted()) {
      const frame = record.win.frame();
      if (
        Math.ceil(frame.width) !== Math.round(width) ||
        Math.ceil(frame.height) !== Math.round(height)
      )
        record.win.setGeometry({ width, height });
    }
  }

  /** The OS's hit regions, only when the OS moves and resizes windows (the
   *  measurement mode): recomputed when the frame's state, size, title or
   *  modality changes, not every pump. */
  function reconcileRegions(record: WindowRecord, state: { readonly maximized: boolean }) {
    const { win, os } = record;
    // While a sheet is open the window only drags: the sheet is modal. So
    // does every other window while a screen modal is up (app-modal).
    const blocked = record.sheets.size > 0 || [...screenModals].some((modal) => modal !== record);
    const frame = win.frame();
    const from = [
      windowSystem(win).frameStateRevision(),
      frame.width,
      frame.height,
      win.label(),
      blocked,
      state.maximized,
      record.fullScreen === "yes",
    ].join("|");
    if (from === record.regionsFrom) return;
    record.regionsFrom = from;
    const own = record.fullScreen === "yes" ? [] : frameHitRegions(win);
    const regions = own.map((region) =>
      blocked && region.kind !== "drag" ? { ...region, kind: "normal" as const } : region,
    );
    const key = JSON.stringify(regions);
    if (key !== record.regions) {
      record.regions = key;
      os.setHitRegions(regions);
    }
  }

  /** Where the desktop sizes the windows, one covers its screen while something
   *  fills it, and is as before after that. */
  function reconcileFullScreen(record: WindowRecord) {
    if (!osFrameGestures) return;
    const { win, os, screen } = record;
    const wanted = record.fills.size > 0;
    if (wanted !== (record.fullScreen === "yes")) {
      trace(win, wanted ? "ask full screen" : "ask no full screen");
      record.fullScreen = wanted ? "yes" : "leaving";
      os.fullScreen(wanted);
    }
    // One that never got larger, or is as large as its screen, gets no new size.
    const { width, height } = win.frame();
    if (
      record.fullScreen === "leaving" &&
      Math.ceil(width) === screen.width &&
      Math.ceil(height) === screen.height
    )
      record.fullScreen = "no";
  }

  /** Carries the frame's state to its OS window. */
  function reconcile(record: WindowRecord) {
    const { win, os } = record;
    if (!windowSystem(win).frameMounted()) return;
    const state = windowSystem(win).frameState();
    // This turn zooms or unzooms the window itself.
    let zoom = false;
    if (state.minimized !== record.minimized) {
      record.minimized = state.minimized;
      trace(win, state.minimized ? "ask minimize" : "ask restore");
      if (state.minimized) {
        render.releasePointer(win);
        os.minimize();
      } else os.restore();
    } else if (!state.minimized && state.maximized !== record.maximized) {
      record.maximized = state.maximized;
      trace(win, state.maximized ? "ask maximize" : "ask unmaximize");
      if (osFrameGestures) {
        if (state.maximized) os.maximize();
        else os.restore();
        // The OS sizes and places the window, in its own time: until then the
        // frame is as large as the window still is. Drawn at the size it is
        // to have, it would show that for a moment in a window of another
        // size. Only a tile is a place of Yore's own.
        if (windowAnimationState(win).snapRegion === null) {
          record.pending = null;
          const { width, height } = record.screen;
          const frame = win.frame();
          if (width > 0 && height > 0 && (frame.width !== width || frame.height !== height))
            win.setGeometry({ width, height });
        }
      } else if (state.maximized) {
        // A window that is not resizable is not zoomed by the OS: it takes
        // its display's usable area itself. Maximized again on its way back
        // from a zoom, it goes back to where that way was going, not to the
        // step it had reached; the frame's own restore size, read from the
        // frame the steps resized, is put right too.
        const rest = record.animatingTo;
        record.unzoomed = rest ?? record.screen;
        const restore = windowAnimationState(win).preMaxRect;
        if (rest && restore) {
          // The step's place and size were the frame's: moved by as much as
          // the step was short of the rest.
          const shift = (length: typeof restore.left, by: number) =>
            typeof length === "number" ? length + by : length;
          windowAnimationState(win).preMaxRect = {
            left: shift(restore.left, rest.x - record.screen.x),
            top: shift(restore.top, rest.y - record.screen.y),
            width: rest.width,
            height: rest.height,
          };
        }
        const { usable } = os.displayBounds();
        // Growing, Yore's frame is already laid out at the far end, so what
        // each step uncovers is built before the step shows it.
        const resized = changesSize(record, usable);
        if (setRect(record, usable, true) && resized) render.stepping(win);
      } else {
        zoom = true;
        // Back where it was, unless Yore moved it meanwhile.
        const unzoomed = record.unzoomed;
        record.unzoomed = null;
        if (unzoomed && !record.pending) record.pending = { x: unzoomed.x, y: unzoomed.y };
      }
    }
    reconcileFullScreen(record);
    if (!state.minimized && !state.maximized && record.fullScreen === "no") {
      const frame = win.frame();
      const place = record.pending ?? record.screen;
      record.pending = null;
      if (frame.width > 0 && frame.height > 0) {
        const size = { width: frame.width, height: frame.height };
        const from = record.screen;
        const target = record.modal
          ? centredOn(record.modal.display, size)
          : { x: place.x, y: place.y, ...size };
        const resized = changesSize(record, target);
        if (setRect(record, target, zoom) && resized) {
          // Shrinking, Yore's frame goes back to the size the window still
          // has and follows each step from there (`observeSize`): left at
          // the far end, what the window shows on the way would be only
          // what the smaller window keeps.
          win.setGeometry({ width: from.width, height: from.height });
          render.stepping(win);
        }
      }
    }
    const title = win.label();
    if (title !== record.title) {
      record.title = title;
      os.setTitle(title);
    }
    // An owned window (a dock float) stays above its owner.
    const owner = policy.ownerOf(win);
    const ownerRecord = owner ? (records.get(owner) ?? null) : null;
    if (!isSheet(record) && ownerRecord !== record.parent) {
      record.parent = ownerRecord;
      os.setParent(ownerRecord?.os ?? null, false);
    }
    if (osFrameGestures) reconcileRegions(record, state);
    // While a sheet is open the window only drags: its edges do not resize
    // it (its grip is under the sheet's dim).
    const resizes = record.sheets.size === 0;
    if (resizes !== record.edgeResize) {
      record.edgeResize = resizes;
      render.edgeResize(win, resizes);
    }
    // A window shown for the first time stays hidden while the renderer
    // holds its first frame back (its icons still loading), at most a few
    // frames: the OS window then appears with that frame complete.
    let shown = state.visible && !state.closed;
    record.awaitingShow = shown && !record.shown && render.holdsFirstFrame(win);
    if (record.awaitingShow) shown = false;
    if (shown !== record.shown) {
      record.shown = shown;
      if (shown) os.show();
      else {
        render.releasePointer(win);
        if (!state.minimized) os.hide();
      }
    }
    // Yore activated the window (a new window, a close that activates the
    // one behind): it becomes the key window. Only on the change, and only the
    // one the keys go to: a dialog's owner and the windows of a group are
    // painted active beside it, and asking for them too would pass the key
    // window back and forth for ever, or take one of them for it.
    if (shown && !state.minimized) {
      const leads = state.active && policy.isInputLead(win);
      const asks = leads && !record.leads && !record.key;
      record.leads = leads;
      if (asks) {
        record.key = true;
        focused = win;
        os.focus();
      }
    }
  }

  function pump(): boolean {
    if (disposed) return false;
    const end = beginNativePump();
    try {
      return pumpOnce();
    } finally {
      end();
    }
  }

  function pumpOnce(): boolean {
    const events = nativePhase("events", () =>
      coalesceNativeWheels([...unread.splice(0), ...app.events()]),
    );
    if (events.length)
      noteNativePump((sample) => {
        // The OS's clock (a window's `nativeNow`), read without a window
        // poll: that pumps the OS queue again, after the read.
        sample.eventsReadAt = app.mediaNow();
      });
    const closing = events.some((event) => event.values[0] === 1 && event.window !== null);
    let quitting = false;
    nativePhase("events", () => {
      for (const event of events) {
        if (event.window === null) {
          appEvent(event, closing, quitting);
          if (event.values[0] === 1) quitting = true;
          continue;
        }
        const record = byOs.get(event.window);
        if (record && !record.disposed) {
          const isAhead = isTyped(event) && policy.isLeaving(record.win);
          osEvent((isAhead && inputLead()) || record, event);
        } else {
          const popup = popupsByOs.get(event.window);
          if (popup) popupEvent(popup, event);
          else closedWindowEvent(event.window, event);
        }
      }
    });
    // Losing the key window to another of the app's windows hands it over in
    // the same batch; losing it with no window of ours gaining it is the app
    // going to the background. A key window that closed lost nothing: the
    // window system has already activated the one behind it.
    if (batch.focusLost && focused === null) {
      policy.deactivate();
      dismissPanels(null);
      // Whatever took the focus is outside every menu and palette left open
      // here, though no press of it reaches this app.
      const [record] = records.values();
      const environment = record && mountedEnvironmentOf(record.win);
      if (environment)
        inputRoutingScopeFor(environment).pointerDown({
          press: nextPointerPress(),
          clientX: -1,
          clientY: -1,
          targetWidgets: [],
        });
    }
    batch.focusLost = false;
    nativePhase("size", () => {
      for (const record of records.values()) {
        // Yore's frame first, then what the OS window became: `setRect`
        // resizes the OS window at once, so the size it took (clamped, say)
        // is read in the same turn and the frame is drawn at it. Read the
        // other way round, a frame resized this turn drew against the OS
        // window's previous geometry (`NativeSkiaGeometryChanged`), and the
        // next turn's read put the frame back to that geometry.
        reconcile(record);
        observeSize(record);
      }
    });
    let busy = events.length > 0;
    // Under display links, each window is drawn once per vsync of its own
    // screen (frame-due.ts): a turn another screen's tick woke leaves it be.
    // Without links (`frameRate` never asked to run) nothing is read.
    // A window whose newest frame showed later than its frames can is left
    // out of one tick, so its queued frame covers that refresh
    // (present-drain.ts).
    let now: number | null = null;
    let skipped = false;
    for (const record of records.values()) {
      let leaveOut: (() => boolean) | undefined;
      if (record.frameRate === "running" && record.linked) {
        now ??= app.mediaNow();
        const tick = record.os.frameTick();
        if (!frameDue(tick, now)) {
          skipped = true;
          continue;
        }
        const at = now;
        leaveOut = () => {
          if (!record.drain.skip(tick, at)) return false;
          skipped = true;
          return true;
        };
      }
      if (render.draw(record.win, leaveOut)) busy = true;
    }
    nativePhase("popups", () => {
      const isAsked = popups.size > 0 && isAsking();
      for (const popup of popups.values()) {
        if (popup.disposed) continue;
        const { behind, base } = popup;
        const isBehind = behind !== null && base.fills.has(behind);
        reconcilePopup(popup, isBehind || (isAsked && !isInAsked(popup.root)));
        if (!popup.os) continue;
        // A popup shows on its window's screen: once per vsync of it, like
        // the window (frame-due.ts), by the window's tick and its own commit.
        if (!base.disposed && base.frameRate === "running" && base.linked) {
          now ??= app.mediaNow();
          const tick = base.os.frameTick();
          const committed = popup.os.frameTick().committed;
          if (!frameDue({ ...tick, committed }, now)) {
            skipped = true;
            continue;
          }
        }
        if (render.drawPopup(popup.root)) busy = true;
      }
    });
    // A window or popup left for its own vsync that has something to draw
    // keeps the links running until it is drawn.
    if (skipped && render.wantsDraw()) busy = true;
    return busy;
  }

  function frameRate(rate: NativeFrameRate): { linked: boolean; onScreen: boolean } {
    let linked = false;
    let onScreen = false;
    for (const record of records.values()) {
      if (record.disposed) continue;
      // Links attach only once the window is on screen: shown (its first
      // frame no longer held) and not minimized. Its OS window's link would
      // not tick before, and a loop waiting on it would wait out its
      // fallback, deaf to wakes.
      const shown = record.shown && !record.minimized;
      if (shown) onScreen = true;
      const asked: NativeFrameRate = shown ? rate : "paused";
      if (record.frameRate !== asked) {
        record.frameRate = asked;
        record.linked = record.os.frameRate(asked);
      }
      if (asked !== "paused" && record.linked) linked = true;
    }
    return { linked, onScreen };
  }

  function committed(): { oldest: number; newest: number } {
    let oldest = Infinity;
    let newest = -Infinity;
    for (const record of records.values()) {
      if (record.disposed) continue;
      const at = record.os.frameTick().committed || -Infinity;
      newest = Math.max(newest, at);
      if (record.frameRate === "running" && record.linked) oldest = Math.min(oldest, at);
    }
    for (const popup of popups.values())
      if (!popup.disposed && popup.os)
        newest = Math.max(newest, popup.os.frameTick().committed || -Infinity);
    return { oldest: oldest === Infinity ? -Infinity : oldest, newest };
  }

  function refreshRate(): number | null {
    const win = keyWindow();
    const record = win && records.get(win);
    if (!record || record.disposed) return null;
    return record.os.displayBounds().refreshRate ?? null;
  }

  /** An app-wide event: a quit, a terminate request to answer, something
   *  to open, a menu bar item chosen. */
  function appEvent(event: NativeSkiaAppEvent, closing: boolean, quitting: boolean) {
    if (hearNativeGamepad(event.values)) return;
    switch (event.values[0]) {
      case 1:
        // The quit that follows the last window's close request is that
        // request's: the window's close (and its prompt) decides. A quit of
        // its own (⌘Q) is the app runtime's quit.
        if (!closing && !quitting) void policy.quit();
        return;
      case 35:
        if (event.text) policy.open({ kind: "file", value: event.text });
        return;
      case 36:
        if (event.text) policy.open({ kind: "url", value: event.text });
        return;
      case 38:
        if (event.text) options.menuCommand?.(event.text);
        return;
      case 37:
        // The Dock's Quit or a logout, waiting for the answer: the app's quit
        // decides, and a cancelled one stops the logout. An app that has
        // gone answers it as it goes (allowed).
        // A host disposed first (a session restart) has answered it already.
        waitingTerminations++;
        void policy.quit().then(
          (allowed) => {
            answerTermination(allowed);
          },
          () => {
            answerTermination(false);
          },
        );
        return;
    }
  }

  function answerTermination(allowed: boolean) {
    if (disposed || waitingTerminations === 0) return;
    waitingTerminations--;
    app.replyTerminate(allowed);
  }

  function keyWindow(): Window | null {
    if (focused && records.has(focused)) return focused;
    return [...records.keys()].at(-1) ?? null;
  }

  return {
    mountWindow,
    presentWindow,
    attachWindow() {},
    revealReady: options.revealReady ?? (() => Promise.resolve()),
    pump,
    pending: () =>
      !disposed &&
      (unread.length > 0 ||
        app.pending() > 0 ||
        render.wantsDraw() ||
        [...records.values()].some((record) => record.awaitingShow)),
    refreshRate,
    frameRate,
    committed,
    drained: () => {
      let skips = drainSkipsGone;
      let gaps = drainGapsGone;
      for (const record of records.values()) {
        const drained = record.drain.stats();
        skips += drained.skips;
        gaps += drained.gaps;
      }
      return { skips, gaps };
    },
    nativeWindow: (win) => records.get(win)?.os ?? null,
    desktop: () => desktop,
    onDesktopChange(listener) {
      desktopListeners.add(listener);
      return () => {
        desktopListeners.delete(listener);
      };
    },
    keyWindow,
    windows: () => [...records.keys()],
    mountRoot,
    floatingArea,
    scaleOf,
    dispose(quitting = false) {
      if (disposed) return;
      disposed = true;
      // A quit still waiting is not going to finish here: a logout must not
      // wait on it. The app quitting is the answer it asked for; a session
      // restarting is not.
      if (waitingTerminations) {
        waitingTerminations = 0;
        app.replyTerminate(quitting);
      }
      for (const popup of popups.values()) forgetPopup(popup);
      for (const record of records.values()) forget(record);
      desktopListeners.clear();
    },
  };
}
