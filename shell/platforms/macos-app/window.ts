import { promiseFrom } from "../../../sdk/std/promise.ts";
import { Window } from "../../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../../sdk/gui/internal/window-system.ts";
import {
  loadCoreFontAssets,
  requireNativeFontRoles,
  WINDOW_TYPOGRAPHY,
} from "../../../sdk/platform/font-assets.ts";
import {
  NativeSkiaGeometryChanged,
  type createNativeSkiaFromBindings,
} from "../../../sdk/platform/native/skia/objects.ts";
import {
  mapSdlShortcutKey,
  nativeShortcutModifiers,
} from "../../../sdk/platform/native/native-sdl-shortcut-key.ts";
import {
  SkiaWidgetRenderer,
  type SkiaLayoutProvider,
  type SkiaTarget,
  type SkiaTree,
} from "../../../sdk/platform/renderer/skia-renderer-core.ts";
import { SkiaText } from "../../../sdk/platform/renderer/skia-text.ts";
import { themePalette } from "../../../sdk/platform/theme-palette.ts";
import { UiEnvironment } from "../../../sdk/platform/ui-environment.ts";
import { UiKeyboard } from "../../../sdk/platform/ui-keyboard.ts";
import { ManualUiScheduler } from "../../../sdk/platform/ui-scheduler.ts";
import { createSkiaWindowRenderer } from "../../../sdk/platform/native/window-host/skia-window-renderer.ts";
import {
  createNativeWindowHost,
  type NativeWindowHost,
  type NativeWindowPolicy,
} from "../../../sdk/system/windows/internal/native-window-host.ts";

function metrics(width: number, height: number) {
  return {
    viewportWidth: width,
    viewportHeight: height,
    containingWidth: width,
    containingHeight: height,
    fontSize: 14,
    characterWidth: 7,
    safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
  };
}

function eventValue(values: Float64Array, index: number): number {
  const value = values[index];
  if (value === undefined || !Number.isFinite(value)) throw new Error("Invalid native event field");
  return value;
}

export interface StandaloneWindow {
  readonly root: Window | null;
  closed(): boolean;
  requestClose(): Promise<boolean>;
  activate(active: boolean): void;
  resize?(width: number, height: number): void;
  restoreInputLead(): void;
  dispose(): Promise<void> | void;
}

export interface StandaloneApp {
  width: number;
  height: number;
  inset: number;
  fitInitialWindow?: boolean;
  openLink(url: string): void;
  mount(environment: UiEnvironment): Promise<StandaloneWindow>;
}

export async function runStandaloneWindow(
  native: ReturnType<typeof createNativeSkiaFromBindings>,
  layout: SkiaLayoutProvider,
  readAsset: (path: string) => Promise<ArrayBuffer>,
  app: StandaloneApp,
) {
  const fonts = await loadCoreFontAssets(readAsset);
  const text = new SkiaText(native.kit, fonts);
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  let dirty = true;
  // An app worker can commit a widget update between native input events.
  class WindowRenderer extends SkiaWidgetRenderer {
    override apply(...args: Parameters<SkiaWidgetRenderer["apply"]>) {
      const changed = super.apply(...args);
      if (changed) dirty = true;
      return changed;
    }
  }
  const renderer = new WindowRenderer(layout, "broker");
  const palette = themePalette("light", "blue");
  const peer = native.createWindow(app.width, app.height);
  let status = peer.poll();
  function newSurface() {
    const pixels = status.geometry.surfacePixels;
    const surface = native.kit.MakeSurface(pixels.width, pixels.height);
    if (!surface) throw new Error("Could not allocate the native backing surface");
    return surface;
  }
  const assets = {
    async read(path: string, signal?: AbortSignal) {
      signal?.throwIfAborted();
      const bytes = await readAsset(path);
      signal?.throwIfAborted();
      return new Uint8Array(bytes);
    },
  };
  let surface = newSurface();
  const layoutEnvironment = {
    metrics: metrics(status.geometry.geometry.width, status.geometry.geometry.height),
    typography: WINDOW_TYPOGRAPHY,
  };
  const target: SkiaTarget = {
    assets,
    editingHost: {
      keyboardPlatform: "mac",
      readClipboard: () => peer.readClipboardText(),
      writeClipboard: (value) => peer.writeClipboardText(value),
      textInput: (rect, active) => {
        peer.textInput(rect, active);
      },
    },
    kit: native.kit,
    get surface() {
      return surface;
    },
    pictureContext: native.kit,
    text,
    palette,
    colorScheme: "light" as const,
    clock: scheduler,
    reducedMotion: true,
    get scale() {
      return status.geometry.geometry.scale;
    },
    left: app.inset,
    top: app.inset,
    environment: layoutEnvironment,
    invalidate() {
      dirty = true;
    },
  };
  const trees: SkiaTree[] = [];
  function hitTree(x: number, y: number) {
    for (let i = trees.length - 1; i >= 0; i--) {
      const tree = trees[i];
      if (tree && renderer.pointerHit(tree, x, y)) return tree;
    }
    return undefined;
  }
  let pointerOwner: SkiaTree | undefined;
  let standalone: StandaloneWindow | undefined;
  const geometryListeners = new Set<() => void>();
  const environment = new UiEnvironment(
    {
      scheduler,
      keyboard,
      textInput: true,
      geometry: {
        read: () => status.geometry.geometry,
        subscribe(listener) {
          geometryListeners.add(listener);
          return () => {
            geometryListeners.delete(listener);
          };
        },
      },
      assets,
      fonts: {
        ready(roles) {
          return promiseFrom(() => {
            requireNativeFontRoles<string>(fonts, roles);
          });
        },
      },
      preferences: {
        read: () => ({ palette, colorScheme: "light", reducedMotion: true }),
        subscribe: () => () => {},
      },
      links: {
        open(url) {
          app.openLink(url);
        },
      },
    },
    (widget, owner, options) => {
      // The window and its popovers are separate roots on the same native surface.
      const mount = widget._mountAsRoot(renderer, target, owner, options);
      const mounted = renderer.tree(
        widget instanceof Window ? windowSystem(widget).frameId() : widget.id,
      );
      trees.push(mounted);
      widget.own(() => {
        const index = trees.indexOf(mounted);
        if (index >= 0) trees.splice(index, 1);
        if (pointerOwner === mounted) pointerOwner = undefined;
        if (trees.length === 1) standalone?.restoreInputLead();
        dirty = true;
      });
      dirty = true;
      return mount;
    },
  );
  // Desktop lifecycle calls can await frames during both launch and shutdown.
  let previousTime = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    scheduler.advance(Math.min(250, Math.max(0, now - previousTime)));
    previousTime = now;
  }, 8);
  try {
    standalone = await app.mount(environment);

    let fitInitial = app.fitInitialWindow;
    let fitted: Window | undefined;
    let closeState: "idle" | "pending" | "closed" = "idle";
    let closeFailure: { cause: unknown } | undefined;
    function requestClose(owner: StandaloneWindow) {
      if (closeState !== "idle") return;
      closeState = "pending";
      void owner.requestClose().then(
        (closed) => {
          closeState = closed ? "closed" : "idle";
        },
        (cause: unknown) => {
          closeFailure = { cause };
        },
      );
    }
    function closed() {
      return closeState === "closed";
    }
    for (;;) {
      if (closeFailure) throw closeFailure.cause;
      if (closed() || standalone.closed()) break;
      const root = standalone.root;
      if (fitInitial && root) {
        // Adopt the lead window's declared geometry once. Later windows keep
        // their desktop positions, and the OS owns user-initiated resizes.
        root.flush();
        const rect = root.rect();
        if (rect.width > 0 && rect.height > 0) {
          fitted = root;
          root.move(0, 0);
          peer.resize(Math.ceil(rect.width), Math.ceil(rect.height));
          fitInitial = false;
        }
      }
      const next = peer.poll();
      if (next.revision !== status.revision) {
        status = next;
        const { width, height } = status.geometry.geometry;
        if (fitted && windowSystem(fitted).frameMounted() && width > 0 && height > 0) {
          fitted.setGeometry({ left: 0, top: 0, width, height });
        }
        standalone.resize?.(width, height);
        const replacement = newSurface();
        const previous = surface;
        surface = replacement;
        layoutEnvironment.metrics = metrics(
          status.geometry.geometry.width,
          status.geometry.geometry.height,
        );
        previous.dispose();
        for (const listener of geometryListeners) listener();
        dirty = true;
      }

      for (const e of peer.events()) {
        const v = e.values;
        const kind = v[0];
        dirty = true;
        if (kind === 1) {
          requestClose(standalone);
          continue;
        }
        const root = standalone.root;
        const tree = root && renderer.tree(windowSystem(root).frameId());
        if (!tree) continue;
        if (kind === 2 || kind === 3 || kind === 4) {
          const button = v[4] === 3 ? 2 : v[4] === 2 ? 1 : 0;
          let capture: "confirmed" | "refused" | undefined;
          if (kind === 3) {
            try {
              peer.capture(true);
              capture = "confirmed";
            } catch {
              capture = "refused";
            }
          }
          const x = eventValue(v, 2);
          const y = eventValue(v, 3);
          const destination = pointerOwner ?? hitTree(x, y) ?? tree;
          if (kind === 3) pointerOwner = destination;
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
            pointerOwner = undefined;
            peer.capture(false);
          }
        } else if (kind === 5) {
          const x = eventValue(v, 2);
          const y = eventValue(v, 3);
          const destination = hitTree(x, y) ?? tree;
          renderer.wheel(destination, {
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
            keyboard.dispatch({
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
          renderer.textInput({ type: "text", text: e.text });
        } else if (kind === 9) {
          const offset = (count: number) =>
            Array.from(e.text).slice(0, Math.max(0, count)).join("").length;
          const start = eventValue(v, 13);
          renderer.textInput({
            type: "preedit",
            text: e.text,
            start: offset(start),
            length: offset(start + Math.max(0, eventValue(v, 14))) - offset(start),
          });
        } else if (kind === 10 || kind === 11) {
          renderer.textInput({ type: "focus", focused: kind === 11 });
          if (kind === 10) {
            renderer.pointer(pointerOwner ?? tree, {
              type: "cancel",
              x: 0,
              y: 0,
              pointerId: 1,
              pointerType: "mouse",
              primary: true,
            });
            pointerOwner = undefined;
            keyboard.captureCancellation().finish();
            for (const mounted of trees) renderer.observeHostBlur(mounted);
          }
          standalone.activate(kind === 11);
        }
      }
      if (standalone.closed()) break;
      standalone.root?.flush();
      for (const tree of trees) tree.flush();
      if (dirty) {
        dirty = false;
        try {
          const frame = peer.acquireFrame(status.geometry);
          try {
            if (renderer.drawSurface(target, trees).drawn) {
              const image = surface.makeImageSnapshot();
              try {
                frame.surface.getCanvas().drawImage(image, 0, 0);
              } finally {
                image.delete();
              }
              if (!frame.present()) dirty = true;
            } else {
              dirty = true;
            }
          } finally {
            frame.release();
          }
        } catch (error) {
          if (!(error instanceof NativeSkiaGeometryChanged)) throw error;
          dirty = true;
        }
      }
      await new Promise<void>((done) => setTimeout(done, 8));
    }
  } finally {
    try {
      await standalone?.dispose();
    } finally {
      try {
        try {
          environment.dispose();
        } finally {
          await environment.retirement.settled();
        }
      } finally {
        clearInterval(timer);
        surface.dispose();
        peer.dispose();
        scheduler.dispose();
        keyboard.dispose();
        try {
          await text.layoutsSettled();
        } finally {
          text.dispose();
        }
      }
    }
  }
}

/** A standalone app of many windows, each one an OS window of its own. */
export interface StandaloneSession {
  /** Whether the app has ended (its last window closed, or a restart). */
  closed(): boolean;
  dispose(): Promise<void> | void;
}

export interface StandaloneAppSpec {
  /** What the window system answers the OS with (`desktopNativeWindowPolicy`). */
  readonly policy: NativeWindowPolicy;
  openLink(url: string): void;
  /** Starts the app's session: its windows mount through `root`. */
  mount(environment: UiEnvironment, root: NativeWindowHost): Promise<StandaloneSession>;
  /** Hears the host and renderer once they exist (a probe's screenshots). */
  observe?(view: {
    readonly host: NativeWindowHost;
    readonly surfaceOf: (win: Window) => ReturnType<SkiaTarget["kit"]["MakeSurface"]>;
  }): void;
}

/** Runs a standalone app whose every Yore window is a borderless OS window
 *  (`createNativeWindowHost`): one Skia renderer, text engine and clock,
 *  a target per OS window. */
export async function runStandaloneApp(
  native: ReturnType<typeof createNativeSkiaFromBindings>,
  layout: SkiaLayoutProvider,
  readAsset: (path: string) => Promise<ArrayBuffer>,
  spec: StandaloneAppSpec,
) {
  const fonts = await loadCoreFontAssets(readAsset);
  const text = new SkiaText(native.kit, fonts);
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  const palette = themePalette("light", "blue");
  const assets = {
    async read(path: string, signal?: AbortSignal) {
      signal?.throwIfAborted();
      const bytes = await readAsset(path);
      signal?.throwIfAborted();
      return new Uint8Array(bytes);
    },
  };
  const app = native.createApp();
  let environment: UiEnvironment | undefined;
  const render = createSkiaWindowRenderer({
    kit: native.kit,
    text,
    layout,
    keyboard,
    clock: scheduler,
    assets,
    palette: () => palette,
    colorScheme: () => "light",
    reducedMotion: () => true,
    desktop: () => host.desktop(),
    environment: () => {
      if (!environment) throw new Error("The standalone environment is not ready");
      return environment;
    },
  });
  const fontsReady = (roles: Parameters<UiEnvironment["services"]["fonts"]["ready"]>[0]) =>
    promiseFrom(() => {
      requireNativeFontRoles<string>(fonts, roles);
    });
  const host = createNativeWindowHost(app, render, spec.policy, {
    revealReady: () => fontsReady(["ui", "mono", "display"]),
  });
  environment = new UiEnvironment(
    {
      scheduler,
      keyboard,
      textInput: true,
      geometry: {
        read: () => host.desktop(),
        subscribe: (listener) => host.onDesktopChange(listener),
      },
      assets,
      fonts: { ready: fontsReady },
      preferences: {
        read: () => ({ palette, colorScheme: "light", reducedMotion: true }),
        subscribe: () => () => {},
      },
      links: {
        open(url) {
          spec.openLink(url);
        },
      },
    },
    // A root that is not an app window (a menu, a popover) is drawn over
    // the key window until it gets an OS window of its own.
    (widget, owner, options) => render.mountOverlay(widget, owner, options, host.keyWindow()),
  );
  spec.observe?.({ host, surfaceOf: render.surfaceOf });
  // Desktop lifecycle calls can await frames during both launch and shutdown.
  let previousTime = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    scheduler.advance(Math.min(250, Math.max(0, now - previousTime)));
    previousTime = now;
  }, 8);
  let session: StandaloneSession | undefined;
  try {
    session = await spec.mount(environment, host);
    while (!session.closed()) {
      host.pump();
      await new Promise<void>((done) => setTimeout(done, 8));
    }
  } finally {
    try {
      await session?.dispose();
    } finally {
      try {
        try {
          environment.dispose();
        } finally {
          await environment.retirement.settled();
        }
      } finally {
        clearInterval(timer);
        host.dispose();
        app.dispose();
        scheduler.dispose();
        keyboard.dispose();
        try {
          await text.layoutsSettled();
        } finally {
          text.dispose();
        }
      }
    }
  }
}
