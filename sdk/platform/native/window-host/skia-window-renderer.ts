// Draws each window of a standalone app into its own OS window, on one
// shared Skia renderer, text engine and clock (`NativeWindowRenderer`, the
// half of the native window host that knows Skia).
//
// Coordinates are the window's own. A window's frame tree sits at (0, 0) on
// its OS window's surface, and the frame's place on the desktop is its OS
// window's: a window-frame command that moves the frame moves the OS window
// instead, and one that reads it reads the OS window's place. So pointer
// events arrive in tree coordinates, and a menu opened from a window opens
// at its own coordinates.

import type { EditorKeyboardPlatform } from "../../renderer/editor-key.ts";
import type { Window } from "../../../gui/toolkit.ts";
import type { WidgetMountOptions, WidgetNode } from "../../../gui/widget-kernel.ts";
import type { NativeSkiaAppEvent, NativeSkiaStatus, NativeSkiaWindow } from "../skia/objects.ts";
import { NativeSkiaGeometryChanged } from "../skia/objects.ts";
import { FULL_DAMAGE, isEmpty, type OutputDamage } from "../../renderer/output-damage.ts";
import { outputDamageDisabled } from "../../renderer/output-damage-debug.ts";
import { nativePhase, noteNativePump } from "./frame-profile.ts";
import { dispatchNativeInput } from "../native-input-dispatch.ts";
import { createNativePointerLock, type NativePointerLock } from "../pointer-lock.ts";
import {
  SkiaWidgetRenderer,
  type SkiaLayoutProvider,
  type SkiaTarget,
  type SkiaTree,
} from "../../renderer/skia-renderer-core.ts";
import type { RenderCommand, RenderResult, WidgetId } from "../../renderer/types.ts";
import {
  normalizeWindowFrameGeometry,
  resolveWindowFrameLength,
  type WindowFrameGeometry,
  type WindowFramePositionClamp,
} from "../../renderer/window-frame-contract.ts";
import { WINDOW_TYPOGRAPHY } from "../../font-assets.ts";
import { debugFlag } from "../../perf-debug.ts";
import {
  AT_SPI_ACCESSIBILITY,
  createNativeAccessibilityTree,
  type NativeAccessibleSource,
} from "../accessibility-tree.ts";
import type { HeldFileDrop } from "../../renderer/file-transfer-contract.ts";
import { createNativeTextAccessibility } from "../text-accessibility.ts";
import { skiaAccessibleRevision, skiaAccessibleRoot } from "../../renderer/skia-desktop-queries.ts";
import type { PaintState } from "../../renderer/types.ts";
import type { PrintDocument } from "../../renderer/document-pages.ts";
import type { ShadowState } from "../../renderer/paint-contract.ts";
import type { FloatingArea, UiEnvironment, UiMount } from "../../ui-environment.ts";
import type { UiKeyboard } from "../../ui-keyboard.ts";

const SDL_SCANCODE_ESCAPE = 41;

/** Where a window's frame is on the desktop: the place of its OS window. */
export interface NativeWindowPlacement {
  /** The frame's top-left corner on the desktop. */
  position(): { readonly left: number; readonly top: number };
  /** Moves the frame on the desktop, which moves its OS window. */
  moveTo(left: number, top: number): void;
  /** Where the OS window is now, on the desktop (a screen modal's included,
   *  whatever place the shared policy reads back for it). */
  screenPosition(): { readonly left: number; readonly top: number };
  /** The user moved the frame (a titlebar drag): it goes where it is put,
   *  a screen modal too. */
  dragTo(left: number, top: number): void;
}

/** The desktop a standalone app's windows are placed on: the usable part of
 *  its display, in points. */
export interface NativeDesktopGeometry {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

/** The half of the native window host that draws (`createNativeWindowHost`). */
export interface NativeWindowRenderer {
  /** Mounts `win`'s frame into its own target on `os`. */
  mount(
    win: Window,
    frameId: WidgetId,
    os: NativeSkiaWindow,
    placement: NativeWindowPlacement,
    /** What is behind the OS window shows where the window draws nothing. */
    seeThrough?: boolean,
  ): UiMount;
  /** A pointer, wheel, key, text or focus event for `win`'s OS window. */
  input(win: Window, event: NativeSkiaAppEvent): void;
  /** `win`'s OS window changed size or scale (its `poll()` revision moved). */
  resized(win: Window, status: NativeSkiaStatus): void;
  /** `win`'s OS window moved: the frame has settled there. */
  moved(win: Window): void;
  /** `win`'s OS window was shown or restored: a frame its last present
   *  could not show is wanted again (`wantsDraw`). */
  exposed(win: Window): void;
  /** The OS waits for a frame of `win`: the next pump presents one, whole,
   *  though nothing in it changed. */
  awaited(win: Window): void;
  /** The OS is about to take `win`'s OS window to another size step by step
   *  (an animated zoom). The frame it shows stays until the first step: the
   *  window's content has already answered the change (a list drops the
   *  rows the smaller window will not show), and drawn now it would be that
   *  content in a window that has not moved yet. */
  stepping(win: Window): void;
  /** Whether a press on `win`'s frame edges resizes it (off while a sheet
   *  of it is open: the window only drags). */
  edgeResize(win: Window, on: boolean): void;
  /** Whether a window or popup has something to draw (cheap: a run loop
   *  with nothing else to do asks it between turns). One whose last present
   *  found no drawable does not count until an OS event for it (input, a
   *  resize, a move, `exposed`): it gets a drawable from the OS, not from
   *  the run loop asking again, and a pump still retries it. */
  wantsDraw(): boolean;
  /** How many draws the windows and popups have left for later because two
   *  frames were still in flight (presentation backpressure), counting up:
   *  a loop paced by display links counts those on its ticks' turns as
   *  `linkSkip`s. */
  backpressure(): number;
  /** Whether `win`'s OS window should stay hidden for now although `win` is
   *  shown: its first frame is not complete yet (its masks and images are
   *  still loading) and its short hold has not run out (`SkiaTree.
   *  updateFirstPaintHold`). The host shows the OS window once this is
   *  false, and draws it in the same turn. */
  holdsFirstFrame(win: Window): boolean;
  /** Draws `win`'s OS window if anything in it changed. True when it
   *  wanted a frame and should get another turn soon: it drew, or two
   *  frames were still on the GPU. A window with nothing new, one off
   *  screen, and one whose present found no drawable say false: a run loop
   *  need not hurry for them. `leaveOut` is asked once a frame is ready to
   *  present (laid out, changed, a drawable free): true leaves it for a
   *  later turn, still wanted (a display-link loop draining its
   *  presentation queue, present-drain.ts). */
  draw(win: Window, leaveOut?: () => boolean): boolean;
  /** The desktop changed size: frame lengths in percent follow it. */
  desktopChanged(): void;
  /** The palette, colour scheme or motion setting changed: every window and
   *  popup repaints. */
  appearanceChanged(): void;
  /** `win`'s OS window is about to close: its accessibility, text
   *  accessibility and file drop let go of it first. */
  release(win: Window): void;
  /** `win` leaves the screen (minimized, hidden): a mouse held in it is the
   *  desktop's again. */
  releasePointer(win: Window): void;
  /** Popup root `root`'s window is about to close. */
  releasePopup(root: WidgetNode): void;
  /** Mounts a floating root (a menu, a popover, a tooltip) that a popup OS
   *  window shows: it lies in `base`'s coordinates, where it was opened.
   *  `panel`: an overlay over the whole desktop, whose popup window shows
   *  only what it holds, in the middle of `base`'s window. */
  mountPopup(
    widget: WidgetNode,
    environment: UiEnvironment,
    options: WidgetMountOptions | undefined,
    base: Window,
    takesKeyboard: boolean,
    panel?: PanelPopup,
  ): UiMount;
  /** Mounts a root that is not an app window over `over`'s window, drawn
   *  in its surface (a modal's backdrop, the dock's drag guides). `fills`: its
   *  room is that window, however large it gets, and not the desktop. */
  mountOverlay(
    widget: WidgetNode,
    environment: UiEnvironment,
    options: WidgetMountOptions | undefined,
    over: Window | null,
    fills?: boolean,
  ): UiMount;
  /** Where popup root `root` lies, laid out, in its base window's
   *  coordinates; null when it has no size (yet). */
  popupBounds(root: WidgetNode): NativePopupBounds | null;
  /** Shows popup root `root` in `os`, whose top-left corner is at `origin`
   *  in its base window's coordinates. */
  showPopup(root: WidgetNode, os: NativeSkiaWindow, origin: NativePopupBounds): void;
  /** A pointer, wheel, key or text event for popup root `root`'s window. */
  popupInput(root: WidgetNode, event: NativeSkiaAppEvent): void;
  /** Draws popup root `root`'s window if anything in it changed. */
  drawPopup(root: WidgetNode): boolean;
}

/** How an overlay's panel is shown in a popup window of its own. */
export interface PanelPopup {
  /** The window system shows what is behind the popup where it draws nothing
   *  and gives it no shadow: the panel's own is drawn in it. */
  readonly seeThrough: boolean;
  /** Where it may lie, in its base window's coordinates; null when the window
   *  system keeps it on the screen itself. */
  area(): FloatingArea | null;
}

/** A popup root's place in its base window's coordinates, points. */
export interface NativePopupBounds {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** What every window's target shares. */
export interface SkiaWindowRendererOptions {
  readonly kit: SkiaTarget["kit"];
  readonly text: SkiaTarget["text"];
  readonly layout: SkiaLayoutProvider;
  readonly keyboard: UiKeyboard;
  /** Whose editing keys text fields answer to ("mac" when absent). */
  readonly keyboardPlatform?: EditorKeyboardPlatform;
  /** Screen readers hear of the windows over AT-SPI: a popup is a part of its
   *  base window there, and is none of its own. */
  readonly atSpi?: boolean;
  readonly clock: NonNullable<SkiaTarget["clock"]>;
  readonly assets: NonNullable<SkiaTarget["assets"]>;
  readonly palette: () => SkiaTarget["palette"];
  readonly colorScheme: () => "light" | "dark";
  readonly reducedMotion: () => boolean;
  readonly desktop: () => NativeDesktopGeometry;
  /** Gives a canvas to a worker that draws into it (an emulator, a game's
   *  engine); refused without. */
  readonly workerSurfaces?: SkiaTarget["workerSurfaces"];
  /** Plays an AudioPlayer; refused without. */
  readonly audioMedia?: SkiaTarget["audioMedia"];
  /** Plays a VideoPlayer; refused without. */
  readonly videoMedia?: SkiaTarget["videoMedia"];
  /** The environment windows and overlays are owned by (built after this). */
  readonly environment: () => UiEnvironment;
  /** Shows the cursor the pointer is over, in the window it last moved in
   *  (null: the default arrow). The OS shows one cursor, over that window. */
  readonly cursor?: (value: PaintState["cursor"] | null) => void;
  /** Prints for a window, where the OS has no print panel. */
  readonly print?: (win: Window) => PrintDocument;
  /** Saves every print to this PDF instead of showing the print panel. */
  readonly printDestination?: string;
  /** Reads the files a window is given from Finder (the host's file IO:
   *  `createExternalFileDrop`), into the roots `drop` names. */
  readonly fileDrop: (drop: NativeFileDropTarget) => NativeFileDrop;
  /** Hands files dragged out of a window on to the system, by path; absent
   *  where they are not the machine's own. */
  readonly dragPaths?: (os: NativeSkiaWindow, paths: readonly string[]) => boolean;
  /** A file drop that failed (the files could not be read). */
  readonly onError: (error: unknown) => void;
  /** Something in a window or popup changed outside a pump (an image or a
   *  mask landed): a run loop waiting for input can take its turn now. */
  readonly invalidated?: () => void;
}

/** Where files dropped onto one window go: its roots, in its points. */
export interface NativeFileDropTarget {
  over(x: number, y: number): boolean;
  /** What files let go at a point go to, now or once they are known. */
  hold(x: number, y: number): HeldFileDrop;
  cancel(): void;
  onError(error: unknown): void;
}

/** One window's drop from Finder: SDL's 13 begin, 14 over, 15 a path, 16
 *  dropped, 43 dropped with its 15s and 16 to come, both of them with the same
 *  `number`; a file promise's 26 accepted and 27 its files. */
export interface NativeFileDrop {
  event(kind: number, x: number, y: number, text: string, token: number, number?: number): void;
  cancel(): void;
  dispose(): Promise<void>;
}

type Surface = SkiaTarget["surface"];

/** What an OS window's frames are drawn on, and what of the last one is
 *  still there. A window draws straight into the frame its OS window gives
 *  it (the GPU), as the full-screen desktop does
 *  (`skia-desktop-environment.ts`); with the host's output texture that
 *  surface keeps the last frame, so a frame recomposes only its damage. */
interface FrameState {
  /** Whether what is behind the window shows where it draws nothing. */
  readonly seeThrough: boolean;
  /** The surface of the frame being drawn: the target's, from acquire to
   *  release, null otherwise. */
  surface: Surface | null;
  /** The surface the last frame was presented from, while the host keeps
   *  it (`NativeSkiaAcquiredFrame.retained`), at its geometry revision:
   *  what a screenshot reads. */
  shown: { readonly surface: Surface; readonly revision: number } | null;
  /** Bumped by a frame that touched the surface without completing: the
   *  next frame is then whole, whatever age the host reports. */
  generation: number;
  /** The generation and font revision of the last completed frame. */
  completed: number;
  completedFonts: number;
  /** A present was refused (no drawable): the surface holds the frame, and
   *  the next present shows all of it, even with nothing new drawn. */
  owed: boolean;
}

function frameState(seeThrough = false): FrameState {
  return {
    seeThrough,
    surface: null,
    shown: null,
    generation: 0,
    completed: -1,
    completedFonts: -1,
    owed: false,
  };
}

interface WindowView {
  readonly win: Window;
  readonly frameId: WidgetId;
  readonly os: NativeSkiaWindow;
  readonly placement: NativeWindowPlacement;
  /** The mouse held in place in it. */
  readonly pointerLock: NativePointerLock;
  /** Where the pointer was last, in it. */
  pointerAt: { readonly x: number; readonly y: number };
  readonly target: SkiaTarget;
  readonly layoutEnvironment: LayoutEnvironment;
  /** A target like `target`, for a root with room of its own. */
  targetIn(this: void, room: LayoutEnvironment): SkiaTarget;
  /** The rooms of the roots that fill the window. */
  readonly filled: Set<LayoutEnvironment>;
  status: NativeSkiaStatus;
  readonly frame: FrameState;
  /** Roots drawn over the window (a modal's backdrop), in stack order. */
  readonly overlays: SkiaTree[];
  /** Floating roots in the window's coordinates that popup windows show:
   *  hit like the window's own roots, drawn in their own windows. */
  readonly popups: SkiaTree[];
  /** The text input its roots last asked for (`editingHost.textInput`). */
  textInput: { rect: TextInputRect | null; active: boolean };
  /** The OS window that text input is on: the window, or the popup that
   *  holds its keyboard. */
  textInputOn: NativeSkiaWindow | null;
  /** The window's frame tree, once mounted. */
  tree: SkiaTree | undefined;
  pointerOwner: SkiaTree | undefined;
  /** The mouse buttons held in it (`NativeInputWindow.buttons`). */
  buttons: number;
  /** Where the OS window was when the pointer held down in it was pressed,
   *  on the desktop: a frame drag or resize from that press is measured
   *  from there (null: no press held). */
  press: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  } | null;
  /** The window system's clamp on a dragged frame's place, in desktop
   *  points (`set-drag-clamp`). */
  clamp: WindowFramePositionClamp | null;
  dirty: boolean;
  /** Its OS window was hidden when it last had something to draw: it waits
   *  to be shown (an OS event), not for a run loop's next turn. */
  hidden: boolean;
  /** Its last present found no drawable: like `hidden`, it waits for an OS
   *  event, not for the run loop's next turn (`wantsDraw`). */
  refused: boolean;
  /** The OS is about to change the window's size step by step (`stepping`):
   *  the `poll()` revision the wait began at, and when it gives up. */
  stepping: { readonly revision: number; readonly until: number } | null;
  /** The OS window changed size since the last frame was laid out. */
  sized: boolean;
  /** What VoiceOver reads of the window, and of the field it edits. */
  readonly accessibility: ReturnType<typeof createNativeAccessibilityTree>;
  readonly text: ReturnType<typeof createNativeTextAccessibility>;
  /** Files dragged onto the window from Finder. */
  readonly drop: NativeFileDrop;
}

/** The room a root is laid out in. */
interface LayoutEnvironment {
  metrics: ReturnType<typeof metrics>;
  typography: typeof WINDOW_TYPOGRAPHY;
}

/** A floating root a popup OS window shows. */
interface PopupView {
  /** The window whose coordinates it lies in. */
  readonly base: WindowView;
  readonly target: SkiaTarget;
  tree: SkiaTree | undefined;
  /** Its popup window, once the host has made one. */
  os: NativeSkiaWindow | null;
  /** Where the popup window's top-left corner is, in `base`'s coordinates. */
  origin: NativePopupBounds;
  scale: number;
  readonly frame: FrameState;
  /** The popup window's `poll()` revision its scale was read at. */
  revision: number;
  /** It holds its base window's keyboard while it is open (a menu). */
  readonly takesKeyboard: boolean;
  readonly panel: PanelPopup | undefined;
  dirty: boolean;
  /** As `WindowView.hidden`. */
  hidden: boolean;
  /** As `WindowView.refused`. */
  refused: boolean;
  /** What VoiceOver reads of it, once it has a window; none over AT-SPI. */
  accessibility: ReturnType<typeof createNativeAccessibilityTree> | null;
}

/** Where text is being edited, for the IME (`editingHost.textInput`). */
type TextInputRect = { left: number; top: number; width: number; height: number };

/** A frame's size at its place on the desktop. */
function placed(
  frame: { readonly width: number; readonly height: number },
  at: { readonly left: number; readonly top: number },
) {
  return { left: at.left, top: at.top, width: frame.width, height: frame.height };
}

function metrics(desktop: { readonly width: number; readonly height: number }) {
  return {
    viewportWidth: desktop.width,
    viewportHeight: desktop.height,
    containingWidth: desktop.width,
    containingHeight: desktop.height,
    fontSize: 14,
    characterWidth: 7,
    safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
  };
}

/** How long a window waits for the first step of a size change the OS
 *  animates (`stepping`) before it draws anyway: the OS may take it there
 *  in no steps at all (reduced motion, a window on no display). */
const STEP_WAIT_MS = 250;

/** One Skia renderer drawing many OS windows. */
export function createSkiaWindowRenderer(options: SkiaWindowRendererOptions) {
  const views = new Map<Window, WindowView>();
  // Draws left for later under presentation backpressure (`backpressure`).
  let backpressure = 0;
  const byRoot = new Map<WidgetId, WindowView>();
  /** The window an overlay was mounted over, by its tree's root. */
  const overlayViews = new Map<WidgetId, WindowView>();
  /** Popup roots, by their tree's root. */
  const popupViews = new Map<WidgetId, PopupView>();

  function placementOf(tree: SkiaTree): WindowView | undefined {
    return byRoot.get(tree.scene.rootId);
  }

  class WindowRenderer extends SkiaWidgetRenderer {
    override apply(...args: Parameters<SkiaWidgetRenderer["apply"]>) {
      const changed = super.apply(...args);
      if (changed) {
        const [tree] = args;
        const view = byRoot.get(tree.scene.rootId) ?? overlayViews.get(tree.scene.rootId);
        if (view) view.dirty = true;
        const popup = popupViews.get(tree.scene.rootId);
        if (popup) popup.dirty = true;
      }
      return changed;
    }

    /** Puts the frame tree at (left, top) in its own window's points,
     *  leaving the OS window where it is. */
    placeTree(tree: SkiaTree, left: number, top: number) {
      super.command(tree, {
        type: "window-frame",
        id: tree.scene.rootId,
        command: { type: "set-geometry", geometry: { left, top } },
      });
    }

    override command(tree: SkiaTree, command: RenderCommand): RenderResult {
      const view = command.type === "window-frame" ? placementOf(tree) : undefined;
      if (!view || command.type !== "window-frame") return super.command(tree, command);
      const frame = command.command;
      const desktop = options.desktop();
      switch (frame.type) {
        case "set-drag-clamp": {
          // The clamp is in desktop points; the frame's drag is measured in
          // its window's, from where the window was when it was pressed.
          view.clamp = frame.clamp;
          const clamp = frame.clamp;
          return super.command(tree, {
            ...command,
            command: {
              type: "set-drag-clamp",
              clamp:
                clamp &&
                ((left, top) => {
                  const base = view.press ?? view.placement.screenPosition();
                  const placed = clamp(left + base.left, top + base.top);
                  return { left: placed.left - base.left, top: placed.top - base.top };
                }),
            },
          });
        }
        case "set-geometry": {
          const geometry = normalizeWindowFrameGeometry(frame.geometry);
          const moves = "left" in geometry || "top" in geometry;
          if (moves) {
            const at = view.placement.position();
            const left = resolveWindowFrameLength(geometry.left, desktop.width);
            const top = resolveWindowFrameLength(geometry.top, desktop.height);
            view.placement.moveTo(left ?? at.left, top ?? at.top);
          }
          const sized: WindowFrameGeometry = {
            ...geometry,
            ...(moves ? { left: 0, top: 0 } : {}),
          };
          return super.command(tree, {
            ...command,
            command: { type: "set-geometry", geometry: sized },
          });
        }
        case "move-to":
          view.placement.moveTo(frame.left, frame.top);
          return {
            type: "window-frame",
            result: { type: "completion", completion: Promise.resolve() },
          };
        case "read-frame": {
          const result = super.command(tree, command);
          if (result.type !== "window-frame" || result.result.type !== "frame") return result;
          const at = view.placement.position();
          return {
            type: "window-frame",
            result: {
              type: "frame",
              frame: placed(result.result.frame, at),
            },
          };
        }
        case "read-authored-geometry": {
          const result = super.command(tree, command);
          if (result.type !== "window-frame" || result.result.type !== "authored-geometry")
            return result;
          const at = view.placement.position();
          return {
            type: "window-frame",
            result: {
              type: "authored-geometry",
              geometry: { ...result.result.geometry, left: at.left, top: at.top },
            },
          };
        }
        default:
          return super.command(tree, command);
      }
    }
  }
  /** The window whose input (or file drag) was handled last: a file drag
   *  inside a window, or from Finder onto it, lands in its roots. */
  let inputView: WindowView | null = null;
  /** The window whose field holds the editing session (its text input is
   *  on): VoiceOver reads that field there. */
  let editingView: WindowView | null = null;
  /** Where the pointer last was, in its window's coordinates. */
  let pointer: { view: WindowView; x: number; y: number } | null = null;
  // A file dragged (or dropped from Finder) lands on the window under the
  // pointer: the window its points arrive in first, then every other
  // window, newest first, each hit at the point in its own coordinates.
  const renderer = new WindowRenderer(options.layout, "broker", () => {
    if (!inputView) return [];
    const others = [...views.values()].reverse().filter((view) => view !== inputView);
    return [inputView, ...others].flatMap((view) => topmostFirst(inputTreesOf(view)));
  });
  renderer.fileDragPoint = (tree, x, y) => {
    const root = tree.scene.rootId;
    const target = byRoot.get(root) ?? overlayViews.get(root) ?? popupViews.get(root)?.base;
    if (!inputView || !target || target === inputView) return { x, y };
    const from = inputView.placement.screenPosition();
    const to = target.placement.screenPosition();
    return { x: x + from.left - to.left, y: y + from.top - to.top };
  };

  const { dragPaths } = options;
  if (dragPaths)
    renderer.dragPaths = (paths, x, y) => {
      if (!inputView) return false;
      const { width, height } = inputView.os.poll().geometry.geometry;
      if (x >= 0 && y >= 0 && x < width && y < height) return false;
      return dragPaths(inputView.os, paths);
    };

  function viewOf(win: Window): WindowView {
    const view = views.get(win);
    if (!view) throw new Error("Window has no OS window");
    return view;
  }

  /** The window's live frame tree, or undefined before its mount or after. */
  function frameTree(view: WindowView): SkiaTree | undefined {
    return view.tree && !view.tree.stopped ? view.tree : undefined;
  }

  /** What the window's surface draws: its frame, then its overlays. */
  function treesOf(view: WindowView): SkiaTree[] {
    const tree = frameTree(view);
    return tree ? [tree, ...view.overlays] : [...view.overlays];
  }

  /** What input in the window's coordinates may hit: its popups too. */
  function inputTreesOf(view: WindowView): SkiaTree[] {
    return [...treesOf(view), ...view.popups];
  }

  /** `trees` (bottom first) topmost first, as hit testing walks them. */
  function topmostFirst(trees: readonly SkiaTree[]): SkiaTree[] {
    return [...trees].reverse();
  }

  /** What VoiceOver is told of `trees`, a window's or a popup's, whose
   *  points are `origin` away from its OS window's. */
  function accessibleSource(
    trees: () => readonly SkiaTree[],
    role: (tree: SkiaTree) => "window" | "surface",
    origin: () => { readonly left: number; readonly top: number },
  ): NativeAccessibleSource {
    const find = (root: number) => trees().find((tree) => tree.scene.rootId === root);
    return {
      roots: () =>
        topmostFirst(trees()).flatMap((tree) => skiaAccessibleRoot(tree, role(tree)) ?? []),
      revision: () =>
        topmostFirst(trees())
          .map((tree) => `${role(tree)},${skiaAccessibleRevision(tree)}`)
          .join(";"),
      frame(root, widget) {
        const tree = find(root);
        const id = widget as WidgetId;
        if (!tree || tree.stopped || !tree.visible || !tree.scene.has(id)) return null;
        const rect = tree.visualRect(id);
        const at = origin();
        return { ...rect, left: rect.left - at.left, top: rect.top - at.top };
      },
      action(root, widget, action) {
        const tree = find(root);
        if (tree) renderer.assistiveAction(tree.scene.rootId, widget as WidgetId, action);
      },
    };
  }

  /** The OS shows the cursor `pointer` is over. */
  function updateCursor() {
    if (!options.cursor || !pointer || views.get(pointer.view.win) !== pointer.view) return;
    const { view, x, y } = pointer;
    let value: PaintState["cursor"] | null = null;
    for (const tree of topmostFirst(inputTreesOf(view))) {
      if (tree.stopped || !renderer.pointerHit(tree, x, y)) continue;
      value = renderer.pointerCursor(tree);
      break;
    }
    options.cursor(value);
  }

  /** Prints with `os`'s print panel, a sheet on that window. */
  function printWithPanel(os: NativeSkiaWindow): PrintDocument {
    return async (layOut, print) => {
      const pages = await layOut(print);
      const pdf = await pages.pdf().finally(() => {
        pages.release();
      });
      os.printPdf(pdf, {
        title: print.title ?? "",
        landscape: print.orientation === "landscape",
        ...(options.printDestination ? { destination: options.printDestination } : {}),
      });
      while (os.printStatus() === "pending")
        await new Promise<void>((done) => setTimeout(done, 50));
    };
  }

  /** A target drawing into `backing`'s frame at its scale; changes mark it
   *  dirty. Clipboard and text input are `os`'s. */
  function makeTarget(
    backing: {
      frame(): FrameState;
      scale(): number;
      invalidate(): void;
      textInput(rect: TextInputRect | null, active: boolean): void;
    },
    win: Window,
    os: NativeSkiaWindow,
    layoutEnvironment: LayoutEnvironment,
    pointerLockHost?: NativePointerLock,
  ): SkiaTarget {
    return {
      ...(pointerLockHost ? { pointerLockHost } : {}),
      assets: options.assets,
      workerSurfaces: options.workerSurfaces,
      audioMedia: options.audioMedia,
      videoMedia: options.videoMedia,
      editingHost: {
        keyboardPlatform: options.keyboardPlatform ?? "mac",
        // The window's, and its popups' with it.
        place: win,
        readClipboard: () => os.readClipboardText(),
        writeClipboard: (value) => os.writeClipboardText(value),
        textInput: (rect, active = rect !== null) => {
          backing.textInput(rect, active);
        },
      },
      kit: options.kit,
      // Only while a frame is drawn, as the desktop's (the renderer reads it
      // while painting): no surface is kept between frames.
      get surface() {
        const surface = backing.frame().surface;
        if (!surface) throw new Error("A native window's surface is only available while it draws");
        return surface;
      },
      pictureContext: options.kit,
      printDocument: options.print?.(win) ?? printWithPanel(os),
      text: options.text,
      get palette() {
        return options.palette();
      },
      get colorScheme() {
        return options.colorScheme();
      },
      clock: options.clock,
      get reducedMotion() {
        return options.reducedMotion();
      },
      get scale() {
        return backing.scale();
      },
      left: 0,
      top: 0,
      environment: layoutEnvironment,
      invalidate() {
        backing.invalidate();
        options.invalidated?.();
      },
    };
  }

  function mount(
    win: Window,
    frameId: WidgetId,
    os: NativeSkiaWindow,
    placement: NativeWindowPlacement,
    seeThrough = false,
  ): UiMount {
    const status = os.poll();
    const layoutEnvironment: LayoutEnvironment = {
      metrics: metrics(options.desktop()),
      typography: WINDOW_TYPOGRAPHY,
    };
    let view: WindowView | undefined;
    const current = () => {
      if (!view) throw new Error("Window view is not ready");
      return view;
    };
    const pointerLock = createNativePointerLock({
      relativeMouse: (on) => {
        os.relativeMouse(on);
      },
      position: () => current().pointerAt,
    });
    const targetIn = (room: LayoutEnvironment) =>
      makeTarget(
        {
          frame: () => current().frame,
          scale: () => current().status.geometry.geometry.scale,
          invalidate: () => {
            current().dirty = true;
          },
          textInput: (rect, active) => {
            const window = current();
            window.textInput = { rect, active };
            applyTextInput(window);
          },
        },
        win,
        os,
        room,
        pointerLock,
      );
    const created: WindowView = {
      win,
      frameId,
      os,
      placement,
      pointerLock,
      pointerAt: { x: 0, y: 0 },
      target: targetIn(layoutEnvironment),
      targetIn,
      layoutEnvironment,
      filled: new Set(),
      status,
      frame: frameState(seeThrough),
      overlays: [],
      popups: [],
      textInput: { rect: null, active: false },
      textInputOn: null,
      tree: undefined,
      pointerOwner: undefined,
      buttons: 0,
      press: null,
      clamp: null,
      dirty: true,
      hidden: false,
      refused: false,
      stepping: null,
      sized: false,
      accessibility: createNativeAccessibilityTree(
        accessibleSource(
          () => (options.atSpi ? inputTreesOf(current()) : treesOf(current())),
          (tree) => (tree === current().tree ? "window" : "surface"),
          () => ({ left: 0, top: 0 }),
        ),
        os,
        options.atSpi ? AT_SPI_ACCESSIBILITY : {},
      ),
      text: createNativeTextAccessibility(renderer, os),
      drop: options.fileDrop({
        over: (x, y) => renderer.externalFileOver(x, y),
        hold: (x, y) => renderer.holdFileDrop(x, y),
        cancel: () => {
          renderer.cancelExternalFileDrag();
        },
        onError: options.onError,
      }),
    };
    view = created;
    views.set(win, created);
    byRoot.set(frameId, created);
    const environment = options.environment();
    try {
      const native = win._mountAsRoot(renderer, created.target, environment);
      created.tree = renderer.tree(frameId);
      // The OS window is borderless with no resize regions of its own: the
      // frame's edges resize it, as its grip does.
      created.tree.edgeResize = true;
      const owned = environment.ownMount(win, native);
      win.own(() => {
        forget(created);
      });
      return owned;
    } catch (error) {
      forget(created);
      throw error;
    }
  }

  function forget(view: WindowView) {
    if (views.get(view.win) !== view) return;
    views.delete(view.win);
    byRoot.delete(view.frameId);
    for (const [root, owner] of overlayViews) if (owner === view) overlayViews.delete(root);
    if (inputView === view) inputView = null;
    if (editingView === view) editingView = null;
    if (pointer?.view === view) pointer = null;
    view.frame.shown = null;
    const failures: unknown[] = [];
    for (const release of [
      () => {
        view.pointerLock.release();
      },
      () => {
        view.accessibility.dispose();
      },
      () => {
        view.text.dispose();
      },
    ])
      try {
        release();
      } catch (error) {
        failures.push(error);
      }
    void view.drop.dispose().catch(options.onError);
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Native window peers failed to close");
  }

  function release(win: Window) {
    const view = views.get(win);
    if (view) forget(view);
  }

  function releasePopup(root: WidgetNode) {
    const popup = popupViews.get(root.id);
    const accessibility = popup?.accessibility;
    if (!popup || !accessibility) return;
    popup.accessibility = null;
    accessibility.dispose();
  }

  function popupOf(root: WidgetNode): PopupView {
    const popup = popupViews.get(root.id);
    if (!popup) throw new Error("Root is not a popup");
    return popup;
  }

  function mountPopup(
    widget: WidgetNode,
    environment: UiEnvironment,
    mountOptions: WidgetMountOptions | undefined,
    base: Window,
    takesKeyboard: boolean,
    panel?: PanelPopup,
  ) {
    const view = viewOf(base);
    let popup: PopupView | undefined;
    const current = () => {
      if (!popup) throw new Error("Popup view is not ready");
      return popup;
    };
    // Clipboard and text input stay the base window's: a popup menu holds
    // the keyboard only for as long as it is open.
    const target = makeTarget(
      {
        frame: () => current().frame,
        scale: () => current().scale,
        invalidate: () => {
          current().dirty = true;
        },
        textInput: (rect, active) => {
          view.textInput = { rect, active };
          applyTextInput(view);
        },
      },
      base,
      view.os,
      view.layoutEnvironment,
    );
    const created: PopupView = {
      base: view,
      target,
      tree: undefined,
      os: null,
      origin: { left: 0, top: 0, width: 0, height: 0 },
      // Until it has a window: the base window's scale, a placeholder pixel.
      scale: view.target.scale,
      frame: frameState(panel?.seeThrough),
      revision: -1,
      takesKeyboard,
      panel,
      dirty: true,
      hidden: false,
      refused: false,
      accessibility: null,
    };
    popup = created;
    const mounted = widget._mountAsRoot(renderer, target, environment, mountOptions);
    const tree = renderer.tree(widget.id);
    created.tree = tree;
    popupViews.set(widget.id, created);
    view.popups.push(tree);
    widget.own(() => {
      releasePopup(widget);
      popupViews.delete(widget.id);
      const index = view.popups.indexOf(tree);
      if (index >= 0) view.popups.splice(index, 1);
      if (view.pointerOwner === tree) view.pointerOwner = undefined;
      created.frame.shown = null;
      // The keyboard goes back to the window, and its text input with it.
      applyTextInput(view);
    });
    return mounted;
  }

  /** An overlay covers the desktop, and its base window with it (a press
   *  there is its backdrop's), but only what it holds is shown: that goes to
   *  the middle of the window, as far as `area` lets it. */
  function panelBounds(
    tree: SkiaTree,
    base: WindowView,
    panel: PanelPopup,
  ): NativePopupBounds | null {
    const frame = frameTree(base);
    const held = tree.scene
      .get(tree.scene.rootId)
      .children.map((id) => ({ rect: tree.rect(id), paint: tree.scene.get(id).state.paint }))
      .filter(({ rect }) => rect.width > 0 && rect.height > 0);
    if (!frame || !held.length) return null;
    const left = Math.min(...held.map(({ rect }) => rect.left));
    const top = Math.min(...held.map(({ rect }) => rect.top));
    const width = Math.max(...held.map(({ rect }) => rect.right)) - left;
    const height = Math.max(...held.map(({ rect }) => rect.bottom)) - top;
    const around = frame.rect(frame.scene.rootId);
    const area = panel.area();
    const middle = (length: number, size: number, start?: number, room?: number) => {
      const at = Math.round((length - size) / 2);
      if (start === undefined || room === undefined) return at;
      return Math.max(Math.ceil(start), Math.min(at, Math.floor(start + room - size)));
    };
    const x = middle(around.width, width, area?.left, area?.width);
    const y = middle(around.height, height, area?.top, area?.height);
    tree.moveTo(tree.left + x - left, tree.top + y - top);
    // How far the shadows reach past each side.
    const reach = (side: (shadow: ShadowState) => number) =>
      panel.seeThrough
        ? Math.max(
            0,
            ...held.flatMap(({ paint }) =>
              (paint.shadows ?? [])
                .filter(({ inset }) => !inset)
                .map((shadow) => Math.ceil(shadow.blur + shadow.spread + side(shadow))),
            ),
          )
        : 0;
    const west = reach(({ offsetX }) => -offsetX);
    const north = reach(({ offsetY }) => -offsetY);
    return {
      left: x - west,
      top: y - north,
      width: width + west + reach(({ offsetX }) => offsetX),
      height: height + north + reach(({ offsetY }) => offsetY),
    };
  }

  function popupBounds(root: WidgetNode): NativePopupBounds | null {
    const { tree, base, panel } = popupOf(root);
    if (!tree || tree.stopped) return null;
    root.flush();
    tree.flush();
    if (panel) return panelBounds(tree, base, panel);
    const rect = tree.rect(tree.scene.rootId);
    if (!(rect.width > 0 && rect.height > 0)) return null;
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  }

  function showPopup(root: WidgetNode, os: NativeSkiaWindow, origin: NativePopupBounds) {
    const popup = popupOf(root);
    popup.os = os;
    popup.origin = origin;
    popup.dirty = true;
    popup.refused = false;
    // The mouse is needed there: a window that holds it would keep it out.
    if (popup.takesKeyboard) popup.base.pointerLock.release();
    if (!options.atSpi)
      popup.accessibility ??= createNativeAccessibilityTree(
        accessibleSource(
          () => (popup.tree && !popup.tree.stopped ? [popup.tree] : []),
          () => "surface",
          () => popup.origin,
        ),
        os,
      );
    applyTextInput(popup.base);
  }

  /** Where `view`'s keyboard is: its newest popup that takes the keyboard
   *  (a menu or popover), else the window. Typed text arrives there only. */
  function keyboardHolder(view: WindowView): {
    readonly os: NativeSkiaWindow;
    readonly origin: { readonly left: number; readonly top: number };
  } {
    for (let i = view.popups.length - 1; i >= 0; i--) {
      const tree = view.popups[i];
      const popup = tree && popupViews.get(tree.scene.rootId);
      if (popup?.takesKeyboard && popup.os) return { os: popup.os, origin: popup.origin };
    }
    return { os: view.os, origin: { left: 0, top: 0 } };
  }

  /** Puts `view`'s text input on the OS window that holds its keyboard, in
   *  that window's coordinates, and off the one that held it before. */
  function applyTextInput(view: WindowView) {
    if (views.get(view.win) !== view) return;
    if (view.textInput.active) editingView = view;
    else if (editingView === view) editingView = null;
    const holder = keyboardHolder(view);
    const { rect, active } = view.textInput;
    const previous = view.textInputOn;
    if (previous && previous !== holder.os && popupLive(previous)) previous.textInput(null, false);
    if (!active && previous !== holder.os) {
      view.textInputOn = null;
      return;
    }
    holder.os.textInput(
      rect && {
        ...rect,
        left: rect.left - holder.origin.left,
        top: rect.top - holder.origin.top,
      },
      active,
    );
    view.textInputOn = active ? holder.os : null;
  }

  /** Tells the input method where the caret is once a frame shows it moved:
   *  its candidates open there. */
  function followCaret(view: WindowView) {
    if (editingView !== view || !view.textInput.active) return;
    const caret = renderer.editingTarget()?.caret;
    const { rect } = view.textInput;
    if (
      !caret ||
      (rect?.left === caret.left &&
        rect.top === caret.top &&
        rect.width === caret.width &&
        rect.height === caret.height)
    )
      return;
    view.textInput = { rect: caret, active: true };
    applyTextInput(view);
  }

  /** Whether `os` is still a window this renderer draws into. */
  function popupLive(os: NativeSkiaWindow): boolean {
    for (const view of views.values()) if (view.os === os) return true;
    for (const popup of popupViews.values()) if (popup.os === os) return true;
    return false;
  }

  function popupInput(root: WidgetNode, event: NativeSkiaAppEvent) {
    const popup = popupOf(root);
    if (!popup.os) return;
    popup.refused = false;
    const kind = event.values[0];
    if (kind === 20 || kind === 21) {
      popup.accessibility?.event(kind, event.values[1] ?? 0, event.values[2] ?? 0);
      return;
    }
    // Pointer positions come in the popup window's coordinates: the base
    // window's are where the popup's corner lies, plus them.
    if (kind === 2 || kind === 3 || kind === 4 || kind === 5) {
      const values = Float64Array.from(event.values);
      values[2] = (values[2] ?? 0) + popup.origin.left;
      values[3] = (values[3] ?? 0) + popup.origin.top;
      dispatch(popup.base, { ...event, values }, popup.os);
    } else if (kind !== 10 && kind !== 11) dispatch(popup.base, event, popup.os);
  }

  function drawPopup(root: WidgetNode): boolean {
    const popup = popupOf(root);
    const { os, tree } = popup;
    if (!os || !tree || tree.stopped) return false;
    root.flush();
    tree.flush();
    const status = os.poll();
    if (status.revision !== popup.revision) {
      popup.revision = status.revision;
      popup.scale = status.geometry.geometry.scale;
      popup.dirty = true;
    }
    popup.accessibility?.update();
    popup.hidden = status.hidden || status.unseen === true;
    if (!popup.dirty || popup.hidden) return false;
    if (status.inFlight >= 2) {
      backpressure++;
      return true;
    }
    popup.dirty = false;
    return present(popup, os, status, [tree], { left: popup.origin.left, top: popup.origin.top });
  }

  /** Mounts a root that is not an app window (a menu, a popover) over
   *  `over`'s window. */
  function mountOverlay(
    widget: WidgetNode,
    environment: UiEnvironment,
    mountOptions: WidgetMountOptions | undefined,
    over: Window | null,
    fills = false,
  ) {
    const view = over ? views.get(over) : [...views.values()].at(-1);
    if (!view) throw new Error("A root opened with no window to show it on");
    let { target } = view;
    if (fills) {
      const room = {
        metrics: metrics(view.status.geometry.geometry),
        typography: WINDOW_TYPOGRAPHY,
      };
      target = view.targetIn(room);
      view.filled.add(room);
      widget.own(() => view.filled.delete(room));
    }
    const mounted = widget._mountAsRoot(renderer, target, environment, mountOptions);
    const tree = renderer.tree(widget.id);
    view.overlays.push(tree);
    overlayViews.set(widget.id, view);
    widget.own(() => {
      const index = view.overlays.indexOf(tree);
      if (index >= 0) view.overlays.splice(index, 1);
      overlayViews.delete(widget.id);
      if (view.pointerOwner === tree) view.pointerOwner = undefined;
      view.dirty = true;
    });
    view.dirty = true;
    return mounted;
  }

  function input(win: Window, event: NativeSkiaAppEvent) {
    const view = views.get(win);
    if (!view) return;
    view.refused = false;
    const v = event.values;
    const kind = v[0];
    // Files from Finder: SDL's drop (13 begin, 14 over, 15 a path, 16
    // dropped, 43 its files follow) and a file promise (26 accepted, 27 its
    // files), at points in this window.
    if (
      kind !== undefined &&
      ((kind >= 13 && kind <= 16) || kind === 26 || kind === 27 || kind === 43)
    ) {
      inputView = view;
      view.drop.event(kind, v[2] ?? 0, v[3] ?? 0, event.text, v[4] ?? 0, v[5] ?? 0);
      return;
    }
    // VoiceOver: an edit in the field it reads (17–19), a press or focus
    // (20, 21).
    if (kind === 17 || kind === 18 || kind === 19) {
      if (editingView === view) view.text.event(v, event.text);
      return;
    }
    if (kind === 20 || kind === 21) {
      view.accessibility.event(kind, v[1] ?? 0, v[2] ?? 0);
      return;
    }
    // The keyboard left the window: a drag from Finder over it ended, and
    // the mouse is the desktop's again.
    if (kind === 10) {
      view.drop.cancel();
      view.pointerLock.release();
    }
    // Escape gives a held mouse back, as in a browser, and is nobody's key.
    if (kind === 6 && v[7] === SDL_SCANCODE_ESCAPE && view.pointerLock.release()) return;
    dispatch(view, event, view.os);
  }

  /** Carries a frame the renderer moved (a titlebar drag, a left or top edge
   *  resize: the tree left (0, 0)) to its OS window, measured from where the
   *  window was at the press, and puts the tree back at (0, 0). */
  function carry(view: WindowView): boolean {
    const tree = frameTree(view);
    if (!tree || (tree.left === 0 && tree.top === 0)) return false;
    const base = view.press ?? view.placement.screenPosition();
    view.placement.dragTo(base.left + tree.left, base.top + tree.top);
    renderer.placeTree(tree, 0, 0);
    view.dirty = true;
    return true;
  }

  /** Input in `view`'s coordinates, from `source` (its window or a popup's). */
  function dispatch(view: WindowView, event: NativeSkiaAppEvent, source: NativeSkiaWindow) {
    const tree = frameTree(view);
    if (!tree) return;
    view.dirty = true;
    const kind = event.values[0];
    if (kind !== 44) inputView = view;
    // A press held in the window: Yore moves and resizes the frame (no
    // AppKit tracking loop runs), so the OS window moves under the pointer.
    // Its positions are taken from where the window was at the press: the
    // pointer's place on the screen, which the frame's drag measures.
    if (source === view.os && (kind === 2 || kind === 3 || kind === 4)) {
      if (kind === 3 && !view.press) {
        const rect = tree.rect(tree.scene.rootId);
        view.press = { ...view.placement.screenPosition(), width: rect.width, height: rect.height };
      }
      const press = view.press;
      if (press) {
        const at = view.placement.screenPosition();
        const dx = at.left - press.left;
        const dy = at.top - press.top;
        if (dx !== 0 || dy !== 0) {
          const values = Float64Array.from(event.values);
          values[2] = (values[2] ?? 0) + dx;
          values[3] = (values[3] ?? 0) + dy;
          event = { ...event, values };
          // The release settles the frame (its snap) at the whole travel.
          if (kind === 4) renderer.placeTree(tree, tree.left + dx, tree.top + dy);
        }
      }
    }
    const { held } = view.pointerLock;
    if (kind === 2 || kind === 3 || kind === 4 || kind === 5) {
      if (held) {
        // The records' own place runs on with the mouse.
        const values = Float64Array.from(event.values);
        values[2] = held.x;
        values[3] = held.y;
        event = { ...event, values };
      } else view.pointerAt = { x: event.values[2] ?? 0, y: event.values[3] ?? 0 };
    }
    dispatchNativeInput(
      renderer,
      options.keyboard,
      {
        relative: held !== null,
        root: tree,
        trees: () => inputTreesOf(view),
        hit: (each, x, y) => renderer.pointerHit(each, x, y),
        get pointerOwner() {
          return view.pointerOwner;
        },
        set pointerOwner(owner) {
          view.pointerOwner = owner;
        },
        get buttons() {
          return view.buttons;
        },
        set buttons(value) {
          view.buttons = value;
        },
        capture: (value) => {
          source.capture(value);
        },
      },
      event,
    );
    // The press is over (released, or the window lost the keyboard and the
    // pointer with it): the frame lands where its gesture left it.
    const press = view.press;
    if (press && (kind === 10 || (kind === 4 && source === view.os))) {
      carry(view);
      view.press = null;
      // A frame gesture (not a click) ends: the window's place and size are
      // settled where it is on the desktop.
      const at = view.placement.screenPosition();
      const rect = frameTree(view)?.rect(tree.scene.rootId);
      if (
        at.left !== press.left ||
        at.top !== press.top ||
        (rect && (rect.width !== press.width || rect.height !== press.height))
      )
        settle(view);
    }
    const x = event.values[2];
    const y = event.values[3];
    if ((kind === 2 || kind === 3 || kind === 4) && x !== undefined && y !== undefined) {
      pointer = { view, x, y };
      updateCursor();
    }
    // The cursor is whatever the pointer is over now.
    if (kind === 44 && pointer?.view === view && !view.pointerOwner) pointer = null;
  }

  function resized(win: Window, status: NativeSkiaStatus) {
    const view = views.get(win);
    if (!view) return;
    view.refused = false;
    view.status = status;
    for (const room of view.filled) room.metrics = metrics(status.geometry.geometry);
    view.dirty = true;
    view.sized = true;
  }

  function settle(view: WindowView) {
    const tree = frameTree(view);
    if (!tree) return;
    const at = view.placement.position();
    const rect = tree.rect(tree.scene.rootId);
    tree.events({
      type: "window-frame",
      id: tree.scene.rootId,
      event: { type: "geometry-settled", frame: placed(rect, at) },
    });
  }

  function edgeResize(win: Window, on: boolean) {
    const tree = views.get(win)?.tree;
    if (tree) tree.edgeResize = on;
  }

  function moved(win: Window) {
    const view = views.get(win);
    if (!view) return;
    view.refused = false;
    settle(view);
  }

  function exposed(win: Window) {
    const view = views.get(win);
    if (view) view.refused = false;
  }

  function awaited(win: Window) {
    const view = views.get(win);
    if (!view) return;
    view.refused = false;
    view.dirty = true;
    view.frame.owed = true;
  }

  function stepping(win: Window) {
    const view = views.get(win);
    if (view)
      view.stepping = {
        revision: view.status.revision,
        until: performance.now() + STEP_WAIT_MS,
      };
  }

  function holdsFirstFrame(win: Window): boolean {
    const view = views.get(win);
    if (!view || !frameTree(view)) return false;
    // The frame's projection (its tree shown, the hold armed) lands with the
    // window's flush.
    win.flush();
    const tree = frameTree(view);
    if (!tree?.firstPaintHeld) return false;
    tree.updateFirstPaintHold();
    return tree.firstPaintHeld;
  }

  function draw(win: Window, leaveOut?: () => boolean): boolean {
    const view = views.get(win);
    const tree = view && frameTree(view);
    if (!view || !tree) return false;
    // The renderer's frame drag or edge resize moved the tree: the OS window
    // moves instead. Its place settles when the press ends.
    if (carry(view) && !view.press) settle(view);
    nativePhase("winFlush", () => {
      win.flush();
    });
    const trees = treesOf(view);
    nativePhase("treeFlush", () => {
      for (const each of trees) each.flush();
    });
    if (view.sized) {
      view.sized = false;
      // The first frame of a new size: what the layout reported (each
      // watched widget's size) is answered now and laid out again, so
      // content that follows its size (a windowed grid's rows) is in this
      // frame. Left to the end of the job, it is in the next frame, which
      // during the OS's animated zoom is the next step's: every step would
      // show the step before's content. Twice, for an answer that changes
      // a size in turn. A handler that throws is reported by the tree
      // (`reportSizes`); one that closes its own window ends this draw.
      const closed = nativePhase("settle", () => {
        for (let pass = 0; pass < 2; pass++) {
          for (const each of trees) {
            each.reportSizes();
            if (views.get(win) !== view || each.stopped) return true;
          }
          win.flush();
          for (const each of trees) each.flush();
        }
        return false;
      });
      if (closed || frameTree(view) !== tree) return false;
    }
    nativePhase("accessibility", () => {
      view.accessibility.update();
    });
    nativePhase("textInput", () => {
      view.text.update(editingView === view);
    });
    if (!view.dirty) return false;
    // A window that is not shown (minimized, hidden, closed) keeps the frame
    // it last presented: its tree draws nothing, and presenting that would
    // blank the OS window while the OS still shows it. A minimize's
    // animation shrinks the window's own pixels and starts after the frame
    // is told (measured: the blank frame went out 3 ms after the minimize
    // was asked, 630 ms before the OS reported it done). It draws again
    // when it is shown, still dirty (and, like a hidden OS window, does not
    // keep the run loop turning meanwhile).
    if (!tree.visible) {
      view.hidden = true;
      return false;
    }
    // Off screen (hidden, minimized) the window has no drawable to present
    // into: it draws when it shows again, not every pump meanwhile. Two
    // frames already waiting on the GPU: draw on a later pump (the native
    // host refuses a third, "presentation backpressure").
    const status = view.os.poll();
    // One whose last frame nobody has seen yet draws when that is shown.
    view.hidden = status.hidden || status.unseen === true;
    if (view.hidden) return false;
    if (view.stepping) {
      if (status.revision === view.stepping.revision && performance.now() < view.stepping.until)
        return true;
      view.stepping = null;
    }
    if (status.inFlight >= 2) {
      backpressure++;
      noteNativePump((sample) => sample.inFlightSkips++);
      return true;
    }
    if (leaveOut?.()) return true;
    view.dirty = false;
    noteNativePump((sample) => {
      const pixels = status.geometry.surfacePixels;
      sample.surfacePixels = pixels.width * pixels.height;
      sample.gpuLatencyMs = status.gpuLatencyMs ?? 0;
      sample.presentedAt = status.presentedAt;
      sample.gpuFrameMs = status.gpuFrameMs ?? 0;
      for (const each of trees) sample.nodes += each.scene.size;
    });
    const shown = present(view, view.os, view.status, trees, null);
    if (debugFlag("yore.native.windowDebug"))
      console.log(
        `[native-window] present shown=${String(shown)} treeVisible=${String(tree.visible)} at=${performance.now().toFixed(1)}`,
      );
    // Content (a link's hover, a busy cursor) may change the cursor with no
    // motion.
    if (pointer?.view === view) updateCursor();
    followCaret(view);
    return shown;
  }

  /** Composes `trees` straight into a frame of `os` and presents it;
   *  `into` stays dirty when the frame did not reach the screen. With the
   *  host's output texture (buffer age 1) only what changed since the last
   *  completed frame is recomposed and presented; a popup, whose roots lie
   *  at `origin` in its base window's coordinates, composes whole. False
   *  when the present found no drawable (the frame waits on the surface). */
  function present(
    into: {
      readonly target: SkiaTarget;
      readonly frame: FrameState;
      dirty: boolean;
      refused: boolean;
    },
    os: NativeSkiaWindow,
    status: NativeSkiaStatus,
    trees: readonly SkiaTree[],
    origin: { readonly left: number; readonly top: number } | null,
  ): boolean {
    const state = into.frame;
    const generation = state.generation;
    const fonts = options.text.fontRevision;
    // Whether this frame touched the surface without completing: the next
    // one must then be whole. A frame that drew nothing leaves it alone.
    let touched = false;
    let complete = false;
    let refused = false;
    try {
      const frame = nativePhase("acquire", () => os.acquireFrame(status.geometry));
      try {
        // The surface holds the last frame drawn on it when the host says so
        // and no frame since left it half drawn (or drew with other fonts).
        const age: 0 | 1 =
          frame.bufferAge === 1 &&
          state.completed === generation &&
          state.completedFonts === fonts &&
          !outputDamageDisabled()
            ? 1
            : 0;
        state.surface = frame.surface;
        const result = nativePhase("drawSurface", () =>
          renderer.drawSurface(into.target, trees, undefined, {
            seeThrough: state.seeThrough,
            ...(origin ? { bufferAge: 0, origin } : { bufferAge: age }),
          }),
        );
        touched = result.drawn || !isEmpty(result.damage);
        if (!result.drawn) {
          into.dirty = true;
        } else {
          const damage: OutputDamage = state.owed || origin ? FULL_DAMAGE : result.damage;
          noteNativePump((sample) => {
            sample.damageFraction = damageFraction(damage, frame.surface);
            if (age === 1) sample.agedFrames++;
          });
          // Nothing changed: the screen already shows this frame.
          if (isEmpty(damage)) complete = true;
          else if (nativePhase("present", () => frame.present(damage))) {
            noteNativePump((sample) => sample.presented++);
            state.owed = false;
            into.refused = false;
            complete = true;
          } else {
            // No drawable: the frame stays on the surface, whole, and the
            // next present shows it.
            noteNativePump((sample) => sample.presentRefused++);
            refused = true;
            state.owed = true;
            into.dirty = true;
            into.refused = true;
            complete = true;
          }
        }
        if (complete)
          state.shown = frame.retained
            ? { surface: frame.surface, revision: status.revision }
            : null;
      } finally {
        state.surface = null;
        frame.release();
      }
    } catch (error) {
      complete = false;
      if (touched) {
        state.generation++;
        state.shown = null;
      }
      if (!(error instanceof NativeSkiaGeometryChanged)) throw error;
      noteNativePump((sample) => sample.geometryChanged++);
      into.dirty = true;
      return true;
    }
    if (complete) {
      state.completed = generation;
      state.completedFonts = fonts;
    } else if (touched) {
      state.generation++;
      state.shown = null;
    }
    // What moves is drawn until it has arrived, the frame it arrives in
    // included, and no event comes for that.
    if (trees.some((tree) => !tree.stopped && (tree.painter.animating || tree.motionActive)))
      into.dirty = true;
    return !refused;
  }

  /** The share of `surface` that `damage` covers. */
  function damageFraction(damage: OutputDamage, surface: Surface): number {
    if (damage.kind === "full") return 1;
    const total = surface.width() * surface.height();
    let covered = 0;
    for (const rect of damage.rects) covered += rect.width * rect.height;
    return total > 0 ? Math.min(1, covered / total) : 0;
  }

  function desktopChanged() {
    for (const view of views.values()) {
      view.layoutEnvironment.metrics = metrics(options.desktop());
      view.dirty = true;
    }
  }

  function appearanceChanged() {
    const reduced = options.reducedMotion();
    const repaint = (tree: SkiaTree | undefined) => {
      if (!tree || tree.stopped) return;
      tree.invalidate();
      renderer.observeProgressMotion(tree, reduced);
    };
    for (const view of views.values()) {
      for (const tree of [...treesOf(view), ...view.popups]) repaint(tree);
      view.dirty = true;
    }
    for (const popup of popupViews.values()) popup.dirty = true;
  }

  return {
    renderer,
    mount,
    release,
    releasePopup,
    appearanceChanged,
    backpressure: () => backpressure,
    wantsDraw: () => {
      for (const view of views.values())
        if (view.dirty && !view.hidden && !view.refused) return true;
      for (const popup of popupViews.values())
        if (popup.dirty && !popup.hidden && !popup.refused) return true;
      return false;
    },
    releasePointer: (win: Window) => {
      views.get(win)?.pointerLock.release();
    },
    mountOverlay,
    mountPopup,
    popupBounds,
    showPopup,
    popupInput,
    drawPopup,
    input,
    resized,
    moved,
    exposed,
    awaited,
    stepping,
    edgeResize,
    holdsFirstFrame,
    draw,
    desktopChanged,
    /** The surface `win`'s OS window last presented, which its host keeps
     *  (its output texture): a screenshot of what is on screen. Throws when
     *  the host keeps none (the direct path, `YORE_METAL_OUTPUT_TEXTURE=0`)
     *  or the window has not presented at its current size. */
    surfaceOf: (win: Window): Surface => {
      const view = viewOf(win);
      const shown = view.frame.shown;
      if (!shown || shown.revision !== view.os.poll().revision)
        throw new Error("The window has no presented frame its host keeps");
      return shown.surface;
    },
  } satisfies NativeWindowRenderer & Record<string, unknown>;
}
