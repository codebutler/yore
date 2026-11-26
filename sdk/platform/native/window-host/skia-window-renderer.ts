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
import { mapSdlShortcutKey, nativeShortcutModifiers } from "../native-sdl-shortcut-key.ts";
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
}

function eventValue(values: Float64Array, index: number): number {
  const value = values[index];
  if (value === undefined || !Number.isFinite(value)) throw new Error("Invalid native event field");
  return value;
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
  /** Roots drawn over the window (menus and popovers until they get OS
   *  windows of their own), in stack order. */
  readonly overlays: SkiaTree[];
  /** The window's frame tree, once mounted. */
  tree: SkiaTree | undefined;
  pointerOwner: SkiaTree | undefined;
  dirty: boolean;
}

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

  function treesOf(view: WindowView): SkiaTree[] {
    const tree = frameTree(view);
    return tree ? [tree, ...view.overlays] : [...view.overlays];
  }

  function hitTree(view: WindowView, x: number, y: number) {
    const trees = treesOf(view);
    for (let i = trees.length - 1; i >= 0; i--) {
      const tree = trees[i];
      if (tree && renderer.pointerHit(tree, x, y)) return tree;
    }
    return undefined;
  }

  function makeTarget(
    view: () => WindowView,
    os: NativeSkiaWindow,
    layoutEnvironment: WindowView["layoutEnvironment"],
  ): SkiaTarget {
    return {
      assets: options.assets,
      editingHost: {
        keyboardPlatform: "mac",
        readClipboard: () => os.readClipboardText(),
        writeClipboard: (value) => os.writeClipboardText(value),
        textInput: (rect, active) => {
          os.textInput(rect, active);
        },
      },
      kit: options.kit,
      get surface() {
        return view().surface;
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
        return view().status.geometry.geometry.scale;
      },
      left: 0,
      top: 0,
      environment: layoutEnvironment,
      invalidate() {
        view().dirty = true;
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
      target: makeTarget(current, os, layoutEnvironment),
      layoutEnvironment,
      status,
      surface: newSurface(status),
      overlays: [],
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
    const tree = view && frameTree(view);
    if (!view || !tree) return;
    const v = event.values;
    const kind = v[0];
    view.dirty = true;
    if (kind === 2 || kind === 3 || kind === 4) {
      const button = v[4] === 3 ? 2 : v[4] === 2 ? 1 : 0;
      let capture: "confirmed" | "refused" | undefined;
      if (kind === 3) {
        try {
          view.os.capture(true);
          capture = "confirmed";
        } catch {
          capture = "refused";
        }
      }
      const x = eventValue(v, 2);
      const y = eventValue(v, 3);
      const destination = view.pointerOwner ?? hitTree(view, x, y) ?? tree;
      if (kind === 3) view.pointerOwner = destination;
      renderer.pointer(destination, {
        type: kind === 2 ? "move" : kind === 3 ? "down" : "up",
        x,
        y,
        pointerId: 1,
        pointerType: "mouse",
        primary: true,
        button,
        modifiers: nativeShortcutModifiers(eventValue(v, 8)),
        streamCapture: capture,
      });
      if (kind === 4) {
        view.pointerOwner = undefined;
        view.os.capture(false);
      }
    } else if (kind === 5) {
      const x = eventValue(v, 2);
      const y = eventValue(v, 3);
      renderer.wheel(hitTree(view, x, y) ?? tree, {
        x,
        y,
        deltaX: -eventValue(v, 10),
        deltaY: -eventValue(v, 11),
        unit: "line",
        lineStep: 16,
        modifiers: nativeShortcutModifiers(eventValue(v, 8)),
      });
    } else if (kind === 6 || kind === 7) {
      const location = v[14];
      if (location !== 0 && location !== 1 && location !== 2 && location !== 3)
        throw new Error("Invalid native key location");
      const key = mapSdlShortcutKey({
        phase: kind === 6 ? 1 : 2,
        location,
        scancode: eventValue(v, 7),
        keycode: eventValue(v, 6),
        raw: eventValue(v, 13),
        modifiers: eventValue(v, 8),
        repeat: v[9] !== 0,
      });
      if (key.status === "mapped") {
        const value = key.value;
        const editor = renderer.editingTarget();
        options.keyboard.dispatch({
          kind: value.kind,
          key: value.key,
          code: value.code,
          keyCode: value.keyCode,
          location: value.location,
          repeat: value.repeat,
          ...value.modifiers,
          inText: editor !== null,
          inMultilineText: editor?.multiline ?? false,
          composing: editor?.composing ?? false,
          consume() {},
          preventDefault() {},
        });
      }
    } else if (kind === 8) {
      renderer.textInput({ type: "text", text: event.text });
    } else if (kind === 9) {
      const offset = (count: number) =>
        Array.from(event.text).slice(0, Math.max(0, count)).join("").length;
      const start = eventValue(v, 13);
      renderer.textInput({
        type: "preedit",
        text: event.text,
        start: offset(start),
        length: offset(start + Math.max(0, eventValue(v, 14))) - offset(start),
      });
    } else if (kind === 10 || kind === 11) {
      renderer.textInput({ type: "focus", focused: kind === 11 });
      if (kind === 10) {
        renderer.pointer(view.pointerOwner ?? tree, {
          type: "cancel",
          x: 0,
          y: 0,
          pointerId: 1,
          pointerType: "mouse",
          primary: true,
        });
        view.pointerOwner = undefined;
        options.keyboard.captureCancellation().finish();
        for (const mounted of treesOf(view)) renderer.observeHostBlur(mounted);
      }
    }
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
    // Two frames already wait on the GPU: draw on a later pump (the native
    // host refuses a third, "presentation backpressure").
    if (view.os.poll().inFlight >= 2) return;
    view.dirty = false;
    try {
      const frame = view.os.acquireFrame(view.status.geometry);
      try {
        if (renderer.drawSurface(view.target, trees).drawn) {
          const image = view.surface.makeImageSnapshot();
          try {
            frame.surface.getCanvas().drawImage(image, 0, 0);
          } finally {
            image.delete();
          }
          if (!frame.present()) view.dirty = true;
        } else {
          view.dirty = true;
        }
      } finally {
        frame.release();
      }
    } catch (error) {
      if (!(error instanceof NativeSkiaGeometryChanged)) throw error;
      view.dirty = true;
    }
  }

  function desktopChanged() {
    for (const view of views.values()) {
      view.layoutEnvironment.metrics = metrics(options.desktop());
      view.dirty = true;
    }
  }

  return {
    renderer,
    mount,
    mountOverlay,
    input,
    resized,
    moved,
    draw,
    desktopChanged,
    /** The backing surface `win`'s OS window shows (a renderer screenshot). */
    surfaceOf: (win: Window) => viewOf(win).surface,
  } satisfies NativeWindowRenderer & Record<string, unknown>;
}
