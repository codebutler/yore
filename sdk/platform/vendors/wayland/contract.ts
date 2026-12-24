import type { ClientDecoration, WindowFramePacer } from "../../renderer/window-frame-contract.ts";
import type { CoveredSide, WindowGroupPlace } from "../../window-group.ts";
import type { WidgetId } from "../../renderer/widget-id-contract.ts";
import type { CanvasWorkerTransfer, CanvasPixels } from "../../renderer/canvas-values-contract.ts";
import type {
  WindowContentSizeLimits,
  WindowInputMargins,
} from "../../renderer/window-frame-contract.ts";
import type { WaylandClipboardData } from "./clipboard.ts";

export type { WaylandClipboardData } from "./clipboard.ts";

/** A rectangle in desktop pixels. */
export interface WaylandRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** The pointer a guest asks for over its surfaces: a named shape (CSS
 *  cursor names, as Wayland's cursor-shape and the compositor's own resize
 *  and move use), the guest's own picture with its hotspot, or none. */
export type WaylandCursor =
  | { readonly name: string }
  | { readonly image: CanvasPixels; readonly hotspotX: number; readonly hotspotY: number };

/** A guest toplevel's desktop window, as the compositor drives it: the window
 *  system's own operations, realized the same way by every renderer. The
 *  host owns what stands behind it. */
export interface WaylandWindow {
  /** What the titlebar says. */
  label(): string;
  setTitle(title: string): void;
  /** The frame in desktop pixels. */
  frame(): WaylandRect;
  /** Moves and sizes the frame; a field left out stays. */
  setFrame(geometry: Partial<WaylandRect>): void;
  activate(): void;
  /** The guest draws its own title bar and edges (CSD). */
  setClientDecorated(decoration: ClientDecoration): void;
  /** Whether the content area is solid where the guest's picture does not
   *  reach; it is bare otherwise. */
  setBacked(on: boolean): void;
  /** The guest's own min/max content size, which the resize grip keeps to. */
  setContentSizeLimits(limits: WindowContentSizeLimits | null): void;
  /** How far past its frame it takes the pointer: a guest that draws its own
   *  shadow resizes by edges that are in it. */
  setInputMargins(margins: WindowInputMargins): void;
  /** Who decides how large its frame is while it is resized. */
  setPacer(pacer: WindowFramePacer): void;
  /** `fn` runs as the window becomes active or stops being. */
  onActiveChange(fn: (active: boolean) => void): void;
  /** `fn` runs when the user finishes moving or resizing the frame. */
  onGeometrySettled(fn: () => void): void;
  /** `fn` runs as the window's content area changes size. */
  onContentResize(fn: (width: number, height: number) => void): void;
}

/** Worker canvas presentation shared by guest windows and popups. */
interface WaylandCanvasView {
  onWheel?(handler: (dx: number, dy: number, x: number, y: number) => void): void;
  scale(): number;
  transfer(width: number, height: number, due: () => void): CanvasWorkerTransfer;
  committed(): void;
}

/** A guest popup above the desktop, with input in desktop coordinates. */
export interface WaylandPopupView extends WaylandCanvasView {
  onOutsidePress?(handler: (x: number, y: number) => void): void;
  /** Where it shows, in desktop pixels. */
  place(rect: WaylandRect): void;
  /** How high it lies in the desktop's stack from now on. */
  setZ(z: number): void;
  /** Its picture, at the guest buffer's size. */
  blitPixels(pixels: CanvasPixels, x?: number, y?: number): void;
  onPointer(handler: (sample: WaylandPointerSample) => void): void;
  capturePointer(pointerId: number): void;
  releasePointer(pointerId: number): void;
  /** The pointer shown over the popup. */
  setCursor(cursor: WaylandCursor): void;
  dispose(): void;
}

export type WaylandPointerPhase = "down" | "move" | "up" | "cancel" | "enter" | "leave";

export interface WaylandPointerSample {
  readonly phase: WaylandPointerPhase;
  readonly pointerId: number;
  readonly button: number;
  readonly clientX: number;
  readonly clientY: number;
}

export interface WaylandKeySample {
  readonly kind: "down" | "up";
  readonly key: string;
  readonly code: string;
  readonly location: number;
  readonly repeat: boolean;
  readonly modifiers: {
    readonly shift: boolean;
    readonly alt: boolean;
    readonly ctrl: boolean;
    readonly meta: boolean;
  };
}

/** A picture that is not its window's size, and the corner it is kept in. */
export interface WaylandHeldPicture {
  readonly width: number;
  readonly height: number;
  readonly side: "left" | "right";
  readonly end: "top" | "bottom";
}

export interface WaylandSurfaceView extends WaylandCanvasView {
  readonly clientRect: () => WaylandRect;
  readonly backingSize: () => { readonly width: number; readonly height: number };
  readonly setBacking: (width: number, height: number) => void;
  /** Shows the picture at a size of its own in a corner of the window, the
   *  rest of it bare; null: the picture fills the window. */
  readonly hold: (picture: WaylandHeldPicture | null) => void;
  readonly blitPixels: (pixels: CanvasPixels, x?: number, y?: number) => void;
  readonly onPointer: (handler: (sample: WaylandPointerSample) => void) => void;
  /** Answers whether the key is kept from the desktop's own chords. */
  readonly onKey: (handler: (sample: WaylandKeySample) => boolean) => void;
  readonly focus: () => void;
  readonly capturePointer: (pointerId: number) => void;
  readonly releasePointer: (pointerId: number) => void;
  readonly setDragBlocked: (blocked: boolean) => void;
  /** The pointer shown over the surface. */
  readonly setCursor: (cursor: WaylandCursor) => void;
  readonly dispose: () => void;
}

export interface WaylandMountedWindow {
  readonly window: WaylandWindow;
  readonly surface: WaylandSurfaceView;
}

export interface WaylandSheet {
  readonly on: WaylandWindow;
  /** The height of the titlebar the window's client draws; 0: it has none.
   *  The client dims what is under it as well. */
  readonly titlebar: number;
  /** The sheet could not be shown after all, or went with the window. */
  readonly failed: (error: unknown) => void;
}

export interface WaylandWindowHost {
  readonly presentationFrame: (callback: (time: number) => void) => () => void;
  /**
   * Whether anybody can see the window: not minimized, hidden, rolled up or
   * on another desktop. Occlusion by other windows is not counted — only the
   * compositor can prove a cover opaque, and it withholds a display-paced
   * surface's frame callbacks for that itself.
   */
  readonly isPresented: (window: WaylandWindow) => boolean;
  /** What the desktop knows the window by, where input goes. */
  readonly rootOf: (window: WaylandWindow) => WidgetId;
  /** Whether the window, its frame included, is the one seen at a point. */
  readonly isFrontmostAt: (window: WaylandWindow, x: number, y: number) => boolean;
  /** Calls `fn` whenever `isPresented(window)` may have changed. Returns a stop. */
  readonly onPresentationChange: (window: WaylandWindow, fn: () => void) => () => void;
  readonly mountToplevel: (options: {
    /** The app the window is one of, on the taskbar and in the switcher
     *  ("linux", the guest's own, when absent). */
    readonly app?: string;
    readonly instanceKey: string;
    readonly title: string;
    /** Its glyph, where that is not its app's. */
    readonly icon?: string;
    readonly clientDecorated: ClientDecoration;
    readonly hideFromTaskbar: boolean;
    /** The size its client drew it at: it is placed and shown at that size,
     *  and where it was is not kept for a later window. */
    readonly bodySize?: { readonly width: number; readonly height: number };
    /** The sizes its client allows, for where it opens: one larger than the
     *  screen is not maximized if it has a single size. */
    readonly limits?: WindowContentSizeLimits;
    /** Shown as a sheet on a window that takes one (`takesSheet`). It is
     *  given back before it slides out, for its picture to be in it. */
    readonly sheet?: WaylandSheet;
  }) => Promise<WaylandMountedWindow>;
  /** Whether a sheet can hang from the window now: it is there to be seen. */
  readonly takesSheet: (window: WaylandWindow) => boolean;
  /** Makes a window one of its program's group, docked as `place` says. */
  readonly joinGroup: (
    window: WaylandWindow,
    place: WindowGroupPlace,
    /** Hears which edge its program is not to draw. */
    covered: (side: CoveredSide) => void,
  ) => void;
  /** A popup over every window; `stack` orders popups among themselves. */
  readonly mountPopup: (options: { readonly stack: number }) => WaylandPopupView;
  /** A surface of its own at `z` of the desktop's stack, outside any window;
   *  the pointer goes through one that takes no `input`. Nothing shows through
   *  one that `covers`: what is under it is not drawn. */
  readonly mountLayer: (options: {
    readonly z: number;
    readonly input: boolean;
    readonly covers?: boolean;
  }) => WaylandPopupView;
  readonly maximize: (window: WaylandWindow) => void;
  readonly unmaximize: (window: WaylandWindow) => void;
  readonly minimize: (window: WaylandWindow) => void;
  readonly close: (window: WaylandWindow) => void;
  /** Route the window's close request (its × and closeWindow) to `action`
   *  instead of the default teardown; null restores the default. */
  readonly setCloseAction: (window: WaylandWindow, action: (() => void) | null) => void;
  readonly setBodySize: (window: WaylandWindow, width: number, height: number) => boolean;
  /** Moves a window with a pointer pressed at a place in it, as its titlebar
   *  would: for a program that draws its own. */
  readonly beginDrag: (window: WaylandWindow, pointerId: number, x: number, y: number) => void;
  /** Whether the window covers its whole screen: it is then not kept in the
   *  room beside the taskbar. */
  readonly setCoversScreen: (window: WaylandWindow, on: boolean) => void;
  /** Keeps a dialog with the window it belongs to: above it, brought forward,
   *  hidden and moved to another desktop with it, and without a taskbar button
   *  of its own while it is not minimized by itself; null: with none. */
  readonly setOwner: (window: WaylandWindow, owner: WaylandWindow | null) => void;
  readonly setTaskButtonHidden: (window: WaylandWindow, hidden: boolean) => void;
  /** Set or withdraw a request to pulse this exact window's taskbar item. */
  readonly setAttention: (window: WaylandWindow, requested: boolean) => void;
  readonly frameState: (window: WaylandWindow) => {
    readonly active: boolean;
    readonly maximized: boolean;
  };
  readonly isResizing: (window: WaylandWindow) => boolean;
  /** Whether the window is on its way to another size: being maximized,
   *  tiled or put back. */
  readonly isMorphing: (window: WaylandWindow) => boolean;
  /** The room on the screen a window is on (the primary, for none). */
  readonly workingArea: (window?: WaylandWindow) => {
    readonly width: number;
    readonly height: number;
  };
  /** The desktop's clipboard text, or null when there is none it may give
   *  (a guest pastes it). */
  readonly readClipboard: () => Promise<string | null>;
  /** Replaces the desktop's clipboard text (a guest copied it). */
  readonly writeClipboard: (text: string) => Promise<void>;
  /** The desktop's multi-MIME clipboard snapshot (text, HTML, images, extra
   *  MIMEs), or null when there is none it may give (a guest pastes it). */
  readonly readClipboardData?: () => Promise<WaylandClipboardData | null>;
  /** Replaces the desktop's clipboard with a multi-MIME selection copied in a guest. */
  readonly writeClipboardData?: (data: WaylandClipboardData) => Promise<void>;
  /** Whether a desktop window belonging to a Linux session (such as Terminal
   *  running a Linux shell, in addition to mounted Wayland toplevels) is
   *  currently active, permitting focusless Wayland data-control writes
   *  (`wl-copy`) to mirror to the desktop clipboard. */
  readonly isLinuxSessionActive?: () => boolean;
}
