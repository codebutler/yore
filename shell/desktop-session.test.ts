import { screensaverActive } from "../sdk/system/screensaver/internal/active.ts";
import { expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import init from "../vendor/canvaskit/canvaskit.cjs";
import type { WidgetId } from "../sdk/platform/renderer/types.ts";
import { UiKeyboard } from "../sdk/platform/ui-keyboard.ts";
import type { UiScheduler } from "../sdk/platform/ui-environment.ts";
import { ManualUiScheduler } from "../sdk/platform/ui-scheduler.ts";
import {
  CORE_FONT_ASSETS,
  CORE_FONT_FACES,
  requireNativeFontRoles,
} from "../sdk/platform/font-assets.ts";
import {
  DESKTOP_KEYBOARD_INGRESS_UNAVAILABLE,
  type DesktopPointerSample,
} from "../sdk/platform/desktop-input-routing.ts";
import { createSkiaDesktopEnvironment } from "../sdk/platform/renderer/skia-desktop-environment.ts";
import { SkiaText } from "../sdk/platform/renderer/skia-text.ts";
import { themePalette } from "../sdk/platform/theme-palette.ts";
import { APP_TABLE as APPS } from "./app-table.ts";
import type { AppRuntimeScheduling } from "../sdk/system/apps/internal/app-runtime.ts";
import { createDesktopAppRuntime } from "../sdk/system/apps/internal/desktop-runtime-composition.ts";
import {
  createSemanticWindowMounts,
  environmentDesktopWindowComposition,
} from "../sdk/system/windows/internal/semantic-window-mounts.ts";
import type { WindowClosedSettlement } from "../sdk/system/windows/internal/window-close-events.ts";
import { DesktopInputRouter } from "../sdk/system/windows/internal/desktop-input-router.ts";
import { DesktopWindowSystem } from "../sdk/system/windows/internal/desktop-window-system.ts";
import type { Window } from "../sdk/gui/toolkit.ts";
import { applicationVfs } from "../sdk/system/files/internal/vfs-instance.ts";
import { createNativeVfs } from "../sdk/system/files/internal/native-vfs.ts";
import { installSemanticDocumentPolicy } from "../sdk/system/documents/model.ts";
import { desktopSessionFixture } from "./desktop-session-fixture.test.ts";

type RuntimeTimer = ReturnType<typeof setTimeout>;

class RuntimeScheduler {
  readonly #timers = new Map<number, () => void>();
  readonly #frames = new Set<() => void>();
  #next = 0;

  constructor(readonly scheduler: UiScheduler) {}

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

  get pending(): number {
    return this.#timers.size + this.#frames.size;
  }

  #cancel(timer: RuntimeTimer): void {
    const id = timer as number;
    this.#timers.get(id)?.();
    this.#timers.delete(id);
  }
}

const kit = await init({
  locateFile: (name) => fileURLToPath(new URL(`../vendor/canvaskit/${name}`, import.meta.url)),
});

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

// This CPU-rendered catalog pass exceeded 60 seconds on the xs CI runner, even on main.
test("desktop menu launches the full catalog and taskbar switches, hides and restores real windows", async () => {
  const width = 1024;
  const height = 720;
  const assetRoot = resolve(import.meta.dir, "..");
  const fontFaces = Object.fromEntries(
    await Promise.all(
      Object.values(CORE_FONT_FACES).map(async (asset) => [
        asset.id,
        new Uint8Array(await readFile(resolve(assetRoot, asset.path))).buffer,
      ]),
    ),
  );
  const fonts = {
    faces: fontFaces,
    stacks: Object.fromEntries(
      Object.entries(CORE_FONT_ASSETS).map(([role, stack]) => [role, stack.map(({ id }) => id)]),
    ),
  };
  const surface = kit.MakeSurface(width, height)!;
  const text = new SkiaText(kit, fonts);
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  const palette = themePalette("light");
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
          read: () => ({ palette, colorScheme: "light", reducedMotion: true }),
          subscribe: () => () => {},
        },
        scheduler,
        keyboard,
        fonts: { ready: async (roles) => requireNativeFontRoles(fonts, roles) },
        assets: {
          read: async (path, signal) => {
            const absolute = resolve(assetRoot, path);
            const local = relative(assetRoot, absolute);
            if (isAbsolute(local) || local === ".." || local.startsWith("../"))
              throw new Error("Asset is outside the host root");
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
  const vfs = createNativeVfs({
    rootDirectory: await mkdtemp(join(tmpdir(), "yore-shell-test-")),
    catalog: APPS,
  });
  await vfs.init();
  let shell: ReturnType<typeof desktopSessionFixture> | null = null;
  const closed = new Set<(settlement: WindowClosedSettlement) => void>();
  const beforeClose = new Map<Window, Set<() => void>>();
  const windowSystem = new DesktopWindowSystem(scheduler, {
    windowsChanged: () => shell?.refresh(),
    windowOpened: () => {},
    windowClosing: () => {},
    windowClosed: (settlement) => {
      for (const callback of closed) callback(settlement);
    },
  });
  const mounts = createSemanticWindowMounts(
    environmentDesktopWindowComposition(host.environment, {
      install: (win, cfg) =>
        installSemanticDocumentPolicy(win, cfg, {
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
  const close = async (window: Window) => {
    const callbacks = beforeClose.get(window);
    beforeClose.delete(window);
    for (const callback of callbacks ?? []) callback();
    return windowSystem.close(window);
  };
  const runtime = createDesktopAppRuntime({
    catalog: APPS,
    vfs: applicationVfs(vfs),
    events: {
      processesChanged: () => {},
      servicesChanged: () => {},
      onWindowClosed: (callback) => {
        closed.add(callback);
        return () => closed.delete(callback);
      },
    },
    scheduling: runtimeScheduler.scheduling,
    windows: { showHideMilliseconds: 500, close },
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
      close,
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
      throw new Error("The production Reversi lifecycle does not load the HMR host");
    },
  });
  const router = new DesktopInputRouter(
    host.inputRoots,
    windowSystem,
    DESKTOP_KEYBOARD_INGRESS_UNAVAILABLE,
  );
  shell = desktopSessionFixture({
    environment: host.environment,
    runtime,
    windows: windowSystem,
    vfs: applicationVfs(vfs),
  });
  const output = join(tmpdir(), "yore-desktop-shell-cpu");
  await mkdir(output, { recursive: true });
  const capture = async (name: string) => {
    host.drawNow();
    const image = surface.makeImageSnapshot();
    try {
      await writeFile(join(output, `${name}.png`), image.encodeToBytes()!);
    } finally {
      image.delete();
    }
  };
  function find(controlId: string) {
    for (const root of host.inputRoots.snapshot().roots) {
      const tree = host.renderer.tree(root.rootId);
      let found: WidgetId | undefined;
      tree.scene.walk((node) => {
        if (
          node.state.content.elementId === controlId ||
          (controlId.startsWith("text:") && node.state.content.text === controlId.slice(5))
        )
          found = node.id;
      });
      if (found !== undefined) return { tree, id: found };
    }
    throw new Error(`Missing control ${controlId}`);
  }
  function hasControl(controlId: string) {
    try {
      find(controlId);
      return true;
    } catch {
      return false;
    }
  }
  function click(controlId: string, pointerType: "mouse" | "touch" = "mouse", button = 0) {
    host.drawNow();
    const { tree, id } = find(controlId);
    const bounds = tree.visualRect(id);
    const x = bounds.left + bounds.width / 2;
    const y = bounds.top + bounds.height / 2;
    expect(y).toBeGreaterThanOrEqual(0);
    expect(y).toBeLessThan(height);
    for (const type of ["down", "up"] as const) {
      const sample: DesktopPointerSample = {
        type,
        x,
        y,
        pointerId: 1,
        button,
        buttons: type === "down" ? (button === 2 ? 2 : 1) : 0,
        pointerType,
        primary: true,
      };
      router.pointer(sample, { current: () => true });
    }
    scheduler.advance(0);
  }
  async function settle(predicate: () => boolean) {
    for (let i = 0; i < 200 && !predicate(); i++) {
      await sleep(10);
      scheduler.advance(10);
    }
    expect(predicate()).toBe(true);
  }
  function hover(controlId: string) {
    host.drawNow();
    const { tree, id } = find(controlId);
    const bounds = tree.visualRect(id);
    router.pointer(
      {
        type: "move",
        x: bounds.left + bounds.width / 2,
        y: bounds.top + bounds.height / 2,
        pointerId: 1,
        button: 0,
        buttons: 0,
        pointerType: "mouse",
        primary: true,
      },
      { current: () => true },
    );
  }
  async function selectApp(id: string) {
    click("yore-start-button");
    await settle(() => hasControl("yore-start-menu"));
    const path = runtime.appPath(id)!;
    const parts = path.split("/").filter(Boolean);
    for (let depth = 2; depth < parts.length; depth++) {
      hover(`start-menu-entry-/` + parts.slice(0, depth).join("/"));
      scheduler.advance(400);
      await settle(() => hasControl(`start-menu-entry-/` + parts.slice(0, depth + 1).join("/")));
    }
    click(`start-menu-entry-${path}`);
    await settle(() => !hasControl("yore-start-menu"));
  }
  async function launch(id: string) {
    await selectApp(id);
    try {
      await settle(() => {
        return windowSystem.windows().some((win) => win.app() === id);
      });
    } catch (error) {
      await capture(`failed-${id}`);

      throw error;
    }
  }
  try {
    expect(Object.keys(runtime.APPS)).toEqual(Object.keys(APPS));
    await capture("desktop");
    click("yore-start-button");
    await settle(() => hasControl("yore-start-menu"));
    for (const entry of await vfs.list("/Apps"))
      expect(find(`start-menu-entry-${entry.path}`)).toBeDefined();
    hover("start-menu-entry-/Apps/Games");
    scheduler.advance(400);
    await settle(() => hasControl("yore-start-submenu-0"));
    await capture("menu");
    click("yore-start-button");
    await settle(() => !hasControl("yore-start-menu"));
    for (const id of ["calc", "reversi", "brush"]) await launch(id);
    await capture("apps");
    expect(windowSystem.windows()).toHaveLength(3);
    const calc = windowSystem.windows().find((win) => win.app() === "calc")!;
    const taskId = `yore-task-button-${calc.frameId()}`;
    click(taskId);
    expect(calc.frameState().active).toBe(true);
    click(taskId);
    expect(calc.frameState().minimized).toBe(true);
    scheduler.advance(500);
    click(taskId);
    expect(calc.frameState().visible).toBe(true);
    expect(calc.frameState().active).toBe(true);
    await capture("restored");
    // Pin through the real task menu. Quick Launch preserves show() semantics:
    // Calc is multi-window, so each click creates a fresh window.
    const calcPin = "quick-launch-pin-/Home/Library/Launcher/Calc";
    click(taskId, "mouse", 2);
    await settle(() => hasControl("text:Pin to Taskbar"));
    await capture("quick-launch-pin-menu");
    const pinLabel = find("text:Pin to Taskbar");
    const pinLabelNode = pinLabel.tree.scene.get(pinLabel.id);
    const pinRow = pinLabelNode.parent!;
    await writeFile(
      join(output, "quick-launch-pin-menu.json"),
      JSON.stringify(
        {
          row: pinLabel.tree.visualRect(pinRow),
          label: pinLabel.tree.visualRect(pinLabel.id),
          typography: pinLabelNode.state.paint.typography,
        },
        null,
        2,
      ),
    );

    click("text:Pin to Taskbar");
    await settle(() => hasControl(calcPin));
    scheduler.advance(500);
    click(calcPin);
    await settle(() => windowSystem.windows().filter((win) => win.app() === "calc").length === 2);
    expect(calc.frameState().minimized).toBe(false);
    click(taskId);
    click(taskId);
    expect(calc.frameState().minimized).toBe(true);
    scheduler.advance(500);
    click(calcPin);
    await settle(() => windowSystem.windows().filter((win) => win.app() === "calc").length === 3);
    expect(calc.frameState().minimized).toBe(true);
    click(calcPin, "mouse", 2);
    await settle(() => hasControl("text:Unpin from Taskbar"));
    click("text:Unpin from Taskbar");
    await settle(() => !hasControl(calcPin));
    expect(await vfs.stat("/Home/Library/Launcher/Calc")).toBeNull();

    // Pinning from the categorized Start menu reaches that same strip.
    click("yore-start-button");
    await settle(() => hasControl("yore-start-menu"));
    hover("start-menu-entry-/Apps/Accessories");
    scheduler.advance(400);
    await settle(() => hasControl(`start-menu-entry-${runtime.appPath("calc")}`));
    click(`start-menu-entry-${runtime.appPath("calc")}`, "mouse", 2);
    await settle(() => hasControl("text:Pin to Taskbar"));
    click("text:Pin to Taskbar");
    await settle(() => hasControl(calcPin));
    click("yore-start-button");
    await settle(() => !hasControl("yore-start-menu"));
    await capture("quick-launch");

    // A real folder pin remains visible and reports the unavailable opener.
    await vfs.mkAlias("/Home/Library/Launcher/Home", "/Home", { ordinal: 200 });
    await settle(() => hasControl("quick-launch-pin-/Home/Library/Launcher/Home"));
    scheduler.advance(500);
    click("quick-launch-pin-/Home/Library/Launcher/Home");
    await settle(() => shell!.errors.length === 1);
    expect(shell.errors[0]).toBeInstanceOf(Error);
    await selectApp("help");
    await settle(() => shell!.errors.length === 2);
    expect(shell.errors[1]).toBeInstanceOf(Error);
    expect(windowSystem.windows()).toHaveLength(5);
    const quit = runtime.quitApp("reversi");
    await sleep(0);
    scheduler.advance(500);
    await quit;
    expect(windowSystem.windows().some((win) => win.app() === "reversi")).toBe(false);
    await launch("reversi");
    expect(windowSystem.windows()).toHaveLength(5);
    screensaverActive.set(true);
    scheduler.advance(16);
    host.drawNow();
    const hiddenBar = find("yore-taskbar");
    expect(hiddenBar.tree.layout.get(hiddenBar.id).layout.hidden).toBe(true);
    screensaverActive.set(false);
    scheduler.advance(16);
    host.drawNow();
    expect(hiddenBar.tree.layout.get(hiddenBar.id).layout.hidden).toBe(false);
  } finally {
    screensaverActive.set(false);
    shell.dispose();
    await runtime.dispose();
    mounts.dispose();
    router.dispose();
    windowSystem.dispose();
    expect(host.rootCount).toBe(0);
    host.dispose();
    await vfs.dispose();
  }
}, 120000);
