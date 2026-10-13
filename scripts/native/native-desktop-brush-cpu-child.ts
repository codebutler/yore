#!/opt/homebrew/bin/bun

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import initCanvasKit from "../../vendor/canvaskit/canvaskit.cjs";
import type { WidgetId } from "../../sdk/platform/renderer/types.ts";
import { UiKeyboard } from "../../sdk/platform/ui-keyboard.ts";
import { ManualUiScheduler } from "../../sdk/platform/ui-scheduler.ts";
import {
  CORE_FONT_ASSETS,
  CORE_FONT_FACES,
  requireNativeFontRoles,
} from "../../sdk/platform/font-assets.ts";
import {
  DESKTOP_KEYBOARD_INGRESS_UNAVAILABLE,
  type DesktopPointerSample,
} from "../../sdk/platform/desktop-input-routing.ts";
import { createSkiaDesktopEnvironment } from "../../sdk/platform/renderer/skia-desktop-environment.ts";
import { SkiaText } from "../../sdk/platform/renderer/skia-text.ts";
import { themePalette } from "../../sdk/platform/theme-palette.ts";
import { APP_TABLE as APPS } from "../../shell/app-table.ts";
import type { AppRuntimeScheduling } from "../../sdk/system/apps/internal/app-runtime.ts";
import { createDesktopAppRuntime } from "../../sdk/system/apps/internal/desktop-runtime-composition.ts";
import { installSemanticDocumentPolicy } from "../../sdk/system/documents/model.ts";
import {
  createSemanticWindowMounts,
  environmentDesktopWindowComposition,
} from "../../sdk/system/windows/internal/semantic-window-mounts.ts";
import { applicationVfs } from "../../sdk/system/files/internal/vfs-instance.ts";
import { createNativeVfs } from "../../sdk/system/apps/internal/native-app-vfs.ts";
import type { WindowClosedSettlement } from "../../sdk/system/windows/internal/window-close-events.ts";
import { DesktopInputRouter } from "../../sdk/system/windows/internal/desktop-input-router.ts";
import { DesktopWindowSystem } from "../../sdk/system/windows/internal/desktop-window-system.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";

interface Configuration {
  readonly mode: "draw" | "reopen";
  readonly rootDirectory: string;
}

type RuntimeTimer = ReturnType<typeof setTimeout>;

class RuntimeScheduler {
  readonly #timers = new Map<number, () => void>();
  readonly #frames = new Set<() => void>();
  #next = 0;

  constructor(readonly scheduler: ManualUiScheduler) {}

  readonly scheduling: AppRuntimeScheduling = {
    setTimeout: (callback, milliseconds) => {
      const id = ++this.#next;
      const cancel = this.scheduler.delay(milliseconds, () => {
        this.#timers.delete(id);
        callback();
      });
      this.#timers.set(id, cancel);
      return id as RuntimeTimer;
    },
    clearTimeout: (timer) => this.#cancel(timer),
    setInterval: (callback, milliseconds) => {
      const id = ++this.#next;
      const tick = () => {
        if (!this.#timers.has(id)) return;
        callback();
        if (this.#timers.has(id)) this.#timers.set(id, this.scheduler.delay(milliseconds, tick));
      };
      this.#timers.set(id, this.scheduler.delay(milliseconds, tick));
      return id as RuntimeTimer;
    },
    clearInterval: (timer) => this.#cancel(timer),
    scheduleFrame: (callback) => {
      let active = true;
      let cancelNative = () => {};
      const cancel = () => {
        if (!active) return;
        active = false;
        this.#frames.delete(cancel);
        cancelNative();
      };
      cancelNative = this.scheduler.frame((time) => {
        if (!active) return;
        active = false;
        this.#frames.delete(cancel);
        callback(time);
      });
      this.#frames.add(cancel);
      return cancel;
    },
  };

  #cancel(timer: RuntimeTimer): void {
    const id = timer as number;
    this.#timers.get(id)?.();
    this.#timers.delete(id);
  }
}

function configuration(): Configuration {
  const parsed = JSON.parse(process.argv[2] ?? "null") as Partial<Configuration> | null;
  if (
    !parsed ||
    (parsed.mode !== "draw" && parsed.mode !== "reopen") ||
    typeof parsed.rootDirectory !== "string" ||
    !isAbsolute(parsed.rootDirectory)
  ) {
    throw new TypeError("Brush CPU child requires an absolute root and draw/reopen mode");
  }
  return { mode: parsed.mode, rootDirectory: parsed.rootDirectory };
}

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function debug(stage: string): void {
  if (process.env.YORE_NATIVE_BRUSH_CPU_DEBUG === "1")
    process.stderr.write(`[brush-cpu] ${stage}\n`);
}

async function waitFor<T>(read: () => T | null, label: string): Promise<T> {
  const deadline = performance.now() + 10_000;
  while (true) {
    const value = read();
    if (value !== null) return value;
    if (performance.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

async function main(): Promise<void> {
  const options = configuration();
  const repository = resolve(fileURLToPath(new URL("../..", import.meta.url)));
  const width = 760;
  const height = 560;
  const kit = await initCanvasKit({
    locateFile: (name) => fileURLToPath(new URL(`../../vendor/canvaskit/${name}`, import.meta.url)),
  });
  const fontFaces = Object.fromEntries(
    await Promise.all(
      Object.values(CORE_FONT_FACES).map(async (asset) => [
        asset.id,
        new Uint8Array(await readFile(resolve(repository, asset.path))).buffer,
      ]),
    ),
  );
  const fonts = {
    faces: fontFaces,
    stacks: Object.fromEntries(
      Object.entries(CORE_FONT_ASSETS).map(([role, stack]) => [role, stack.map(({ id }) => id)]),
    ),
  };
  const nativeVfs = createNativeVfs({ rootDirectory: options.rootDirectory, catalog: APPS });
  await nativeVfs.init();
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  const surface = kit.MakeSurface(width, height);
  if (!surface) throw new Error("Brush CPU child could not allocate its desktop surface");
  const text = new SkiaText(kit, fonts);
  const host = await createSkiaDesktopEnvironment({
    kit,
    frame: {
      surface: { ownership: "owned", value: surface, dispose: () => surface.dispose() },
      surfacePixels: { width, height },
      geometry: { width, height, scale: 1 },
    },
    text: { ownership: "owned", value: text, dispose: () => text.dispose() },
    services: {
      ownership: "owned",
      value: {
        preferences: {
          read: () => ({
            palette: themePalette("light"),
            colorScheme: "light" as const,
            reducedMotion: true,
          }),
          subscribe: () => () => {},
        },
        scheduler,
        keyboard,
        fonts: { ready: async (roles) => requireNativeFontRoles(fonts, roles) },
        assets: {
          read: async (path, signal) => {
            const absolute = resolve(repository, path);
            const local = relative(repository, absolute);
            if (isAbsolute(local) || local === ".." || local.startsWith("../"))
              throw new Error("Asset is outside the repository root");
            return new Uint8Array(await readFile(absolute, { signal }));
          },
        },
      },
      dispose: () => {
        scheduler.dispose();
        keyboard.dispose();
      },
    },
  });
  const runtimeScheduler = new RuntimeScheduler(scheduler);
  const closed = new Set<(settlement: WindowClosedSettlement) => void>();
  const beforeClose = new Map<Window, Set<() => void>>();
  const windowSystem = new DesktopWindowSystem(scheduler, {
    windowsChanged: () => {},
    windowOpened: () => {},
    windowClosing: (window) => {
      const callbacks = beforeClose.get(window);
      beforeClose.delete(window);
      for (const callback of callbacks ?? []) callback();
    },
    windowClosed: (settlement) => {
      for (const callback of closed) callback(settlement);
    },
  });
  const mounts = createSemanticWindowMounts(
    environmentDesktopWindowComposition(host.environment, {
      install: (window, config) =>
        installSemanticDocumentPolicy(window, config, {
          confirmDeleteDraft: async () => "unavailable",
          reportError: (error) => {
            throw error;
          },
        }),
    }),
    windowSystem,
    (error) => {
      throw error;
    },
  );
  const runtime = createDesktopAppRuntime({
    catalog: APPS,
    vfs: applicationVfs(nativeVfs),
    events: {
      processesChanged: () => {},
      servicesChanged: () => {},
      onWindowClosed: (callback) => {
        closed.add(callback);
        return () => closed.delete(callback);
      },
    },
    scheduling: runtimeScheduler.scheduling,
    windows: { showHideMilliseconds: 500, close: (window) => windowSystem.close(window) },
    appContext: {
      assets: host.environment.services.assets,
      openHttp: async () =>
        Object.freeze({
          disposition: "unavailable" as const,
          reason: "web-content-unavailable" as const,
        }),
    },
    appWindows: {
      mounts,
      windowSystem,
      show: (window) => windowSystem.show(window),
      hide: (window) => windowSystem.hide(window),
      close: (window) => windowSystem.close(window),
      onBeforeClose: (window, callback) => {
        let callbacks = beforeClose.get(window);
        if (!callbacks) beforeClose.set(window, (callbacks = new Set()));
        callbacks.add(callback);
        return () => {
          callbacks?.delete(callback);
          if (callbacks?.size === 0) beforeClose.delete(window);
        };
      },
    },
    loadDevelopmentHost: async () => {
      throw new Error("Brush CPU acceptance does not load the browser development host");
    },
  });
  const router = new DesktopInputRouter(
    host.inputRoots,
    windowSystem,
    DESKTOP_KEYBOARD_INGRESS_UNAVAILABLE,
  );
  let runtimeDisposed = false;
  let routerDisposed = false;
  const primaryFailures: unknown[] = [];
  try {
    if (JSON.stringify(Object.keys(runtime.APPS)) !== JSON.stringify(Object.keys(APPS)))
      throw new Error("Full app catalog was not loaded");
    const before = (await nativeVfs.list("/Home/Library/Brush/Drafts").catch(() => [])) as Array<{
      id?: string;
      path?: string;
    }>;
    await runtime.openApp("brush");
    debug("runtime-opened");
    const window = await waitFor(() => windowSystem.windows()[0] ?? null, "Brush window");
    await waitFor(() => {
      const tree = host.renderer.tree(window.frameId());
      let canvas: WidgetId | null = null;
      tree.scene.walk((node) => {
        if (
          canvas === null &&
          node.kind === "canvas" &&
          node.state.content.canvasSurface?.profile === "skia"
        ) {
          canvas = node.id;
        }
      });
      return canvas;
    }, "Brush CanvasKit surface");
    host.drawNow();
    const tree = host.renderer.tree(window.frameId());
    let baseCanvas: WidgetId | null = null;
    tree.scene.walk((node) => {
      if (
        baseCanvas === null &&
        node.kind === "canvas" &&
        node.state.content.canvasSurface?.profile === "skia"
      ) {
        baseCanvas = node.id;
      }
    });
    if (baseCanvas === null) throw new Error("Brush base canvas is absent");
    const canvasId = baseCanvas as WidgetId;
    const surfaceHash = () => {
      const image = tree.canvasSurface(canvasId).receipt().surface.makeImageSnapshot();
      try {
        const encoded = image.encodeToBytes();
        if (!encoded) throw new Error("Brush surface PNG encoding failed");
        return sha256(encoded);
      } finally {
        image.delete();
      }
    };
    const beforePixels = surfaceHash();
    if (options.mode === "draw") {
      const rect = tree.visualRect(canvasId);
      debug(`window=${JSON.stringify(window.rect())} canvas=${JSON.stringify(rect)}`);
      const admission = { current: () => true };
      const sample = (
        type: DesktopPointerSample["type"],
        x: number,
        y: number,
        buttons: number,
      ): DesktopPointerSample => ({
        type,
        x,
        y,
        pointerId: 41,
        button: 0,
        buttons,
        pointerType: "mouse",
        primary: true,
      });
      const startX = rect.left + Math.min(30, rect.width / 4);
      const startY = rect.top + Math.min(30, rect.height / 4);
      const endX = rect.left + Math.min(100, rect.width / 2);
      const endY = rect.top + Math.min(70, rect.height / 2);
      // Generic Canvas stream callbacks may intentionally return an ignored
      // event response after mutating their owned surface. Pixel state below,
      // not the router's native-default boolean, is the route acceptance proof.
      router.pointer(sample("down", startX, startY, 1), admission);
      debug("pointer-down");
      router.pointer(sample("move", endX, endY, 1), admission);
      debug("pointer-move");
      router.pointer(sample("up", endX, endY, 0), admission);
      debug("pointer-up");
      host.drawNow();
    }
    const pixels = surfaceHash();
    if (options.mode === "draw" && pixels === beforePixels)
      throw new Error("Brush routed stroke did not change its CanvasKit surface");

    debug("router-dispose-start");
    router.dispose();
    routerDisposed = true;
    debug("router-dispose-finished");
    debug("runtime-dispose-start");
    await runtime.dispose();
    runtimeDisposed = true;
    debug("runtime-dispose-finished");
    const drafts = (await nativeVfs.list("/Home/Library/Brush/Drafts")) as Array<{
      id?: string;
      path?: string;
      type?: string;
    }>;
    if (drafts.length !== 1 || !drafts[0]?.id || !drafts[0]?.path)
      throw new Error("Brush durable draft roster is not exactly one inode");
    const record = (await nativeVfs.readById(drafts[0].id)) as {
      id?: string;
      path?: string;
      type?: string;
      body?: unknown;
    };
    if (typeof record.body !== "string" || !record.body.startsWith("data:image/png;base64,"))
      throw new Error("Brush shutdown did not persist a PNG body");
    process.stdout.write(
      `${JSON.stringify({
        type: "brush-cpu-result",
        pid: process.pid,
        mode: options.mode,
        rootDirectory: options.rootDirectory,
        catalogApps: Object.keys(runtime.APPS).length,
        windows: 1,
        canvasProfile: "skia",
        pointerClassification: options.mode === "draw" ? "synthetic-router" : "none",
        initialDraftCount: before.length,
        inode: record.id,
        path: record.path,
        recordType: record.type,
        bodySha256: sha256(record.body),
        pixelSha256: pixels,
      })}\n`,
    );
  } catch (error) {
    primaryFailures.push(error);
  }
  const failures: unknown[] = [];
  if (!runtimeDisposed)
    try {
      await runtime.dispose();
    } catch (error) {
      failures.push(error);
    }
  for (const dispose of [
    () => {
      if (!routerDisposed) router.dispose();
    },
    () => mounts.dispose(),
    () => windowSystem.dispose(),
    () => host.dispose(),
    () => nativeVfs.dispose(),
  ]) {
    try {
      await dispose();
    } catch (error) {
      failures.push(error);
    }
  }
  const allFailures = [...primaryFailures, ...failures];
  if (allFailures.length === 1) throw allFailures[0];
  if (allFailures.length > 1)
    throw new AggregateError(allFailures, "Brush CPU child execution and cleanup failed");
}

await main();
