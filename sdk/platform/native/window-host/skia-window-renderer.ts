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

import type { Window } from "../../../gui/toolkit.ts";
import type { WidgetMountOptions, WidgetNode } from "../../../gui/widget-kernel.ts";
import type { NativeSkiaAppEvent, NativeSkiaStatus, NativeSkiaWindow } from "../skia/objects.ts";
import { NativeSkiaGeometryChanged } from "../skia/objects.ts";
import { dispatchNativeInput } from "../native-input-dispatch.ts";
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
} from "../../renderer/window-frame-contract.ts";
import { WINDOW_TYPOGRAPHY } from "../../font-assets.ts";
import type { UiEnvironment, UiMount } from "../../ui-environment.ts";
import type { UiKeyboard } from "../../ui-keyboard.ts";

/** Where a window's frame is on the desktop: the place of its OS window. */
export interface NativeWindowPlacement {
  /** The frame's top-left corner on the desktop. */
  position(): { readonly left: number; readonly top: number };
  /** Moves the frame on the desktop, which moves its OS window. */
  moveTo(left: number, top: number): void;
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
  ): UiMount;
  /** A pointer, wheel, key, text or focus event for `win`'s OS window. */
  input(win: Window, event: NativeSkiaAppEvent): void;
  /** `win`'s OS window changed size or scale (its `poll()` revision moved). */
  resized(win: Window, status: NativeSkiaStatus): void;
  /** `win`'s OS window moved: the frame has settled there. */
  moved(win: Window): void;
  /** Draws `win`'s OS window if anything in it changed. */
  draw(win: Window): void;
  /** The desktop changed size: frame lengths in percent follow it. */
  desktopChanged(): void;
  /** The palette, colour scheme or motion setting changed: every window and
   *  popup repaints. */
  appearanceChanged(): void;
  /** Mounts a floating root (a menu, a popover, a tooltip) that a popup OS
   *  window shows: it lies in `base`'s coordinates, where it was opened. */
  mountPopup(
    widget: WidgetNode,
    environment: UiEnvironment,
    options: WidgetMountOptions | undefined,
    base: Window,
    takesKeyboard: boolean,
  ): UiMount;
  /** Mounts a root that is not an app window over `over`'s window, drawn
   *  in its surface (a modal's backdrop, the dock's drag guides). */
  mountOverlay(
    widget: WidgetNode,
    environment: UiEnvironment,
    options: WidgetMountOptions | undefined,
    over: Window | null,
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
  drawPopup(root: WidgetNode): void;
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
  readonly clock: NonNullable<SkiaTarget["clock"]>;
  readonly assets: NonNullable<SkiaTarget["assets"]>;
  readonly palette: () => SkiaTarget["palette"];
  readonly colorScheme: () => "light" | "dark";
  readonly reducedMotion: () => boolean;
  readonly desktop: () => NativeDesktopGeometry;
  /** The environment windows and overlays are owned by (built after this). */
  readonly environment: () => UiEnvironment;
}

interface WindowView {
  readonly win: Window;
  readonly frameId: WidgetId;
  readonly os: NativeSkiaWindow;
  readonly placement: NativeWindowPlacement;
  readonly target: SkiaTarget;
  readonly layoutEnvironment: {
    metrics: ReturnType<typeof metrics>;
    typography: typeof WINDOW_TYPOGRAPHY;
  };
  status: NativeSkiaStatus;
  surface: ReturnType<SkiaTarget["kit"]["MakeSurface"]> & object;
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
  dirty: boolean;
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
  surface: ReturnType<SkiaTarget["kit"]["MakeSurface"]> & object;
  /** The popup window's `poll()` revision its surface was made for. */
  revision: number;
  /** It holds its base window's keyboard while it is open (a menu). */
  readonly takesKeyboard: boolean;
  dirty: boolean;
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

function metrics(desktop: NativeDesktopGeometry) {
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

/** One Skia renderer drawing many OS windows. */
export function createSkiaWindowRenderer(options: SkiaWindowRendererOptions) {
  const views = new Map<Window, WindowView>();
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

    override command(tree: SkiaTree, command: RenderCommand): RenderResult {
      const view = command.type === "window-frame" ? placementOf(tree) : undefined;
      if (!view || command.type !== "window-frame") return super.command(tree, command);
      const frame = command.command;
      const desktop = options.desktop();
      switch (frame.type) {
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
  const renderer = new WindowRenderer(options.layout, "broker");

  function newSurface(status: NativeSkiaStatus) {
    const pixels = status.geometry.surfacePixels;
    const surface = options.kit.MakeSurface(pixels.width, pixels.height);
    if (!surface) throw new Error("Could not allocate the native backing surface");
    return surface;
  }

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

  /** A target drawing into `backing`'s surface at its scale; changes
   *  mark it dirty. Clipboard and text input are `os`'s. */
  function makeTarget(
    backing: {
      surface(): WindowView["surface"];
      scale(): number;
      invalidate(): void;
      textInput(rect: TextInputRect | null, active: boolean): void;
    },
    os: NativeSkiaWindow,
    layoutEnvironment: WindowView["layoutEnvironment"],
  ): SkiaTarget {
    return {
      assets: options.assets,
      editingHost: {
        keyboardPlatform: "mac",
        readClipboard: () => os.readClipboardText(),
        writeClipboard: (value) => os.writeClipboardText(value),
        textInput: (rect, active = rect !== null) => {
          backing.textInput(rect, active);
        },
      },
      kit: options.kit,
      get surface() {
        return backing.surface();
      },
      pictureContext: options.kit,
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
      },
    };
  }

  function mount(
    win: Window,
    frameId: WidgetId,
    os: NativeSkiaWindow,
    placement: NativeWindowPlacement,
  ): UiMount {
    const status = os.poll();
    const layoutEnvironment = {
      metrics: metrics(options.desktop()),
      typography: WINDOW_TYPOGRAPHY,
    };
    let view: WindowView | undefined;
    const current = () => {
      if (!view) throw new Error("Window view is not ready");
      return view;
    };
    const created: WindowView = {
      win,
      frameId,
      os,
      placement,
      target: makeTarget(
        {
          surface: () => current().surface,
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
        os,
        layoutEnvironment,
      ),
      layoutEnvironment,
      status,
      surface: newSurface(status),
      overlays: [],
      popups: [],
      textInput: { rect: null, active: false },
      textInputOn: null,
      tree: undefined,
      pointerOwner: undefined,
      dirty: true,
    };
    view = created;
    views.set(win, created);
    byRoot.set(frameId, created);
    const environment = options.environment();
    try {
      const native = win._mountAsRoot(renderer, created.target, environment);
      created.tree = renderer.tree(frameId);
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
    view.surface.dispose();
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
        surface: () => current().surface,
        scale: () => current().scale,
        invalidate: () => {
          current().dirty = true;
        },
        textInput: (rect, active) => {
          view.textInput = { rect, active };
          applyTextInput(view);
        },
      },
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
      surface: placeholderSurface(),
      revision: -1,
      takesKeyboard,
      dirty: true,
    };
    popup = created;
    const mounted = widget._mountAsRoot(renderer, target, environment, mountOptions);
    const tree = renderer.tree(widget.id);
    created.tree = tree;
    popupViews.set(widget.id, created);
    view.popups.push(tree);
    widget.own(() => {
      popupViews.delete(widget.id);
      const index = view.popups.indexOf(tree);
      if (index >= 0) view.popups.splice(index, 1);
      if (view.pointerOwner === tree) view.pointerOwner = undefined;
      created.surface.dispose();
      // The keyboard goes back to the window, and its text input with it.
      applyTextInput(view);
    });
    return mounted;
  }

  function placeholderSurface() {
    const surface = options.kit.MakeSurface(1, 1);
    if (!surface) throw new Error("Could not allocate a popup's backing surface");
    return surface;
  }

  function popupBounds(root: WidgetNode): NativePopupBounds | null {
    const tree = popupOf(root).tree;
    if (!tree || tree.stopped) return null;
    root.flush();
    tree.flush();
    const rect = tree.rect(tree.scene.rootId);
    if (!(rect.width > 0 && rect.height > 0)) return null;
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  }

  function showPopup(root: WidgetNode, os: NativeSkiaWindow, origin: NativePopupBounds) {
    const popup = popupOf(root);
    popup.os = os;
    popup.origin = origin;
    popup.dirty = true;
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

  /** Whether `os` is still a window this renderer draws into. */
  function popupLive(os: NativeSkiaWindow): boolean {
    for (const view of views.values()) if (view.os === os) return true;
    for (const popup of popupViews.values()) if (popup.os === os) return true;
    return false;
  }

  function popupInput(root: WidgetNode, event: NativeSkiaAppEvent) {
    const popup = popupOf(root);
    if (!popup.os) return;
    const kind = event.values[0];
    // Pointer positions come in the popup window's coordinates: the base
    // window's are where the popup's corner lies, plus them.
    if (kind === 2 || kind === 3 || kind === 4 || kind === 5) {
      const values = Float64Array.from(event.values);
      values[2] = (values[2] ?? 0) + popup.origin.left;
      values[3] = (values[3] ?? 0) + popup.origin.top;
      dispatch(popup.base, { ...event, values }, popup.os);
    } else if (kind !== 10 && kind !== 11) dispatch(popup.base, event, popup.os);
  }

  function drawPopup(root: WidgetNode) {
    const popup = popupOf(root);
    const { os, tree } = popup;
    if (!os || !tree || tree.stopped) return;
    root.flush();
    tree.flush();
    const status = os.poll();
    if (status.revision !== popup.revision) {
      popup.revision = status.revision;
      popup.scale = status.geometry.geometry.scale;
      const previous = popup.surface;
      popup.surface = newSurface(status);
      previous.dispose();
      popup.dirty = true;
    }
    if (!popup.dirty || status.hidden || status.inFlight >= 2) return;
    popup.dirty = false;
    present(popup, os, status, [tree], { left: popup.origin.left, top: popup.origin.top });
  }

  /** Mounts a root that is not an app window (a menu, a popover) over
   *  `over`'s window. */
  function mountOverlay(
    widget: WidgetNode,
    environment: UiEnvironment,
    mountOptions: WidgetMountOptions | undefined,
    over: Window | null,
  ) {
    const view = over ? views.get(over) : [...views.values()].at(-1);
    if (!view) throw new Error("A root opened with no window to show it on");
    const mounted = widget._mountAsRoot(renderer, view.target, environment, mountOptions);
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
    if (view) dispatch(view, event, view.os);
  }

  /** Input in `view`'s coordinates, from `source` (its window or a popup's). */
  function dispatch(view: WindowView, event: NativeSkiaAppEvent, source: NativeSkiaWindow) {
    const tree = frameTree(view);
    if (!tree) return;
    view.dirty = true;
    dispatchNativeInput(
      renderer,
      options.keyboard,
      {
        root: tree,
        trees: () => inputTreesOf(view),
        hit: (each, x, y) => renderer.pointerHit(each, x, y),
        get pointerOwner() {
          return view.pointerOwner;
        },
        set pointerOwner(owner) {
          view.pointerOwner = owner;
        },
        capture: (value) => {
          source.capture(value);
        },
      },
      event,
    );
  }

  function resized(win: Window, status: NativeSkiaStatus) {
    const view = views.get(win);
    if (!view) return;
    view.status = status;
    const previous = view.surface;
    view.surface = newSurface(status);
    previous.dispose();
    view.dirty = true;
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

  function moved(win: Window) {
    const view = views.get(win);
    if (view) settle(view);
  }

  function draw(win: Window) {
    const view = views.get(win);
    const tree = view && frameTree(view);
    if (!view || !tree) return;
    // The renderer's own frame drag (a press the OS left to the titlebar)
    // moves the tree: carry the move to the OS window instead.
    if (tree.left !== 0 || tree.top !== 0) {
      const at = view.placement.position();
      view.placement.moveTo(at.left + tree.left, at.top + tree.top);
      renderer.command(tree, {
        type: "window-frame",
        id: tree.scene.rootId,
        command: { type: "set-geometry", geometry: { left: 0, top: 0 } },
      });
      settle(view);
    }
    win.flush();
    const trees = treesOf(view);
    for (const each of trees) each.flush();
    if (!view.dirty) return;
    // Off screen (hidden, minimized) the window has no drawable to present
    // into: it draws when it shows again, not every pump meanwhile. Two
    // frames already waiting on the GPU: draw on a later pump (the native
    // host refuses a third, "presentation backpressure").
    const status = view.os.poll();
    if (status.hidden || status.inFlight >= 2) return;
    view.dirty = false;
    present(view, view.os, view.status, trees, null);
  }

  /** Composes `trees` on `into`'s backing surface and presents it in `os`;
   *  `into` stays dirty when the frame did not reach the screen. */
  function present(
    into: { readonly target: SkiaTarget; readonly surface: WindowView["surface"]; dirty: boolean },
    os: NativeSkiaWindow,
    status: NativeSkiaStatus,
    trees: readonly SkiaTree[],
    origin: { readonly left: number; readonly top: number } | null,
  ) {
    try {
      const frame = os.acquireFrame(status.geometry);
      try {
        const surfaceFrame = origin ? { bufferAge: 0 as const, origin } : undefined;
        if (renderer.drawSurface(into.target, trees, undefined, surfaceFrame).drawn) {
          const image = into.surface.makeImageSnapshot();
          try {
            frame.surface.getCanvas().drawImage(image, 0, 0);
          } finally {
            image.delete();
          }
          if (!frame.present()) into.dirty = true;
        } else {
          into.dirty = true;
        }
      } finally {
        frame.release();
      }
    } catch (error) {
      if (!(error instanceof NativeSkiaGeometryChanged)) throw error;
      into.dirty = true;
    }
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
    appearanceChanged,
    mountOverlay,
    mountPopup,
    popupBounds,
    showPopup,
    popupInput,
    drawPopup,
    input,
    resized,
    moved,
    draw,
    desktopChanged,
    /** The backing surface `win`'s OS window shows (a renderer screenshot). */
    surfaceOf: (win: Window) => viewOf(win).surface,
  } satisfies NativeWindowRenderer & Record<string, unknown>;
}
