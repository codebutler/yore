import { expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import init from "../../../../vendor/canvaskit/canvaskit.cjs";
import type { WidgetId } from "../../../platform/renderer/types.ts";
import { UiKeyboard } from "../../../platform/ui-keyboard.ts";
import type { UiScheduler } from "../../../platform/ui-environment.ts";
import { ManualUiScheduler } from "../../../platform/ui-scheduler.ts";
import {
  CORE_FONT_ASSETS,
  CORE_FONT_FACES,
  requireNativeFontRoles,
} from "../../../platform/font-assets.ts";
import {
  DESKTOP_KEYBOARD_INGRESS_UNAVAILABLE,
  type DesktopPointerSample,
} from "../../../platform/desktop-input-routing.ts";
import { createSkiaDesktopEnvironment } from "../../../platform/renderer/skia-desktop-environment.ts";
import { SkiaText } from "../../../platform/renderer/skia-text.ts";
import { themePalette } from "../../../platform/theme-palette.ts";
import { APP_TABLE as APPS } from "../../../../shell/app-table.ts";
import type { AppRuntimeScheduling } from "./app-runtime.ts";
import { createDesktopAppRuntime } from "./desktop-runtime-composition.ts";
import {
  createSemanticWindowMounts,
  environmentDesktopWindowComposition,
} from "../../windows/internal/semantic-window-mounts.ts";
import type { WindowClosedSettlement } from "../../windows/internal/window-close-events.ts";
import { DesktopInputRouter } from "../../windows/internal/desktop-input-router.ts";
import { DesktopWindowSystem } from "../../windows/internal/desktop-window-system.ts";
import type { Window } from "../../../gui/toolkit.ts";
import type { AppVfs } from "../../files/internal/vfs-instance.ts";

type RuntimeTimer = ReturnType<typeof setTimeout>;
const unusedVfs = Object.freeze({}) as AppVfs;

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
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
});

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

test("the full catalog drives Reversi through CPU pointer, timer, and recreation lifecycles", async () => {
  const width = 720;
  const height = 520;
  const assetRoot = resolve(import.meta.dir, "../../../..");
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
  const closed = new Set<(settlement: WindowClosedSettlement) => void>();
  const beforeClose = new Map<Window, Set<() => void>>();
  const windowSystem = new DesktopWindowSystem(scheduler, {
    windowsChanged: () => {},
    windowOpened: () => {},
    windowClosing: () => {},
    windowClosed: (settlement) => {
      for (const callback of closed) callback(settlement);
    },
  });
  const mounts = createSemanticWindowMounts(
    environmentDesktopWindowComposition(host.environment),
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
    vfs: unusedVfs,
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
  const output = process.env.YORE_SKIA_DESKTOP_REVERSI_CAPTURE;
  if (output) await mkdir(output, { recursive: true });
  const capture = async (name: string) => {
    host.drawNow();
    const image = surface.makeImageSnapshot();
    try {
      const pixels = new Uint8Array(
        image.readPixels(0, 0, {
          width,
          height,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        })!,
      );
      if (output) await writeFile(join(output, `${name}.png`), image.encodeToBytes()!);
      return Buffer.from(pixels);
    } finally {
      image.delete();
    }
  };
  const sceneNodes = (window: Window) => {
    const nodes: Array<ReturnType<ReturnType<typeof host.renderer.tree>["scene"]["get"]>> = [];
    host.renderer.tree(window.frameId()).scene.walk((node) => nodes.push(node));
    return nodes;
  };
  const labels = (window: Window) =>
    sceneNodes(window)
      .map((node) => node.state.content.text)
      .filter((text): text is string => text !== undefined);
  const findSemantic = (window: Window, label: string): WidgetId => {
    const node = sceneNodes(window).find((candidate) => candidate.state.semantics.label === label);
    if (!node) throw new Error(`Missing semantic node ${label}`);
    return node.id;
  };
  const click = (window: Window, id: WidgetId, pointerId: number) => {
    host.drawNow();
    const rect = host.renderer.tree(window.frameId()).visualRect(id);
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const admitted = { current: () => true };
    const pointer = (
      type: DesktopPointerSample["type"],
      buttons: number,
    ): DesktopPointerSample => ({
      type,
      x,
      y,
      pointerId,
      button: 0,
      buttons,
      pointerType: "mouse",
      primary: true,
    });
    router.pointer(pointer("down", 1), admitted);
    router.pointer(pointer("up", 0), admitted);
    scheduler.advance(0);
    host.drawNow();
  };
  const expectInitialBoard = (window: Window) => {
    expect(
      sceneNodes(window).filter((node) => node.state.semantics.role === "gridcell"),
    ).toHaveLength(64);
    expect(labels(window)).toContain("Black to move");
    expect(labels(window).filter((text) => text === "2")).toHaveLength(2);
    expect(
      sceneNodes(window).some(
        (node) => node.kind === "button" && node.state.content.text === "New Game",
      ),
    ).toBe(true);
  };

  try {
    expect(Object.keys(runtime.APPS)).toEqual(Object.keys(APPS));
    const instance = await runtime.loadAppModule("reversi");
    await runtime.openApp("reversi");
    expect(windowSystem.windows()).toHaveLength(1);
    const window = windowSystem.windows()[0]!;
    expect(window.frameState()).toMatchObject({ closed: false, minimized: false, visible: true });
    expect(window.lifecycle).toBe("mounted");
    expectInitialBoard(window);
    const initial = await capture("reversi-initial");

    click(window, findSemantic(window, "Square 20"), 1);
    expect(labels(window)).toContain("White thinking…");
    expect(labels(window)).toContain("4");
    expect(labels(window)).toContain("1");
    const thinking = await capture("reversi-white-thinking");
    expect(thinking.equals(initial)).toBe(false);

    await sleep(425);
    scheduler.advance(0);
    expect(labels(window)).toContain("Black to move");
    expect(labels(window).filter((text) => text === "3")).toHaveLength(2);
    const afterAi = await capture("reversi-after-ai");
    expect(afterAi.equals(thinking)).toBe(false);

    const newGame = sceneNodes(window).find(
      (node) => node.kind === "button" && node.state.content.text === "New Game",
    );
    expect(newGame).toBeDefined();
    click(window, newGame!.id, 2);
    expectInitialBoard(window);
    const reset = await capture("reversi-new-game");
    expect(reset.equals(afterAi)).toBe(false);

    instance.hide?.();
    expect(window.frameState()).toMatchObject({ closed: true, visible: false });
    expect(host.rootCount).toBe(1);
    const hidden = await capture("reversi-hidden");
    const background = hidden.subarray(0, 4);
    let uniform = true;
    for (let offset = 4; offset < hidden.length; offset += 4) {
      if (!hidden.subarray(offset, offset + 4).equals(background)) {
        uniform = false;
        break;
      }
    }
    expect(uniform).toBe(true);

    await instance.show?.();
    expect(windowSystem.windows()).toHaveLength(1);
    expect(windowSystem.windows()[0] === window).toBe(true);
    expect(window.frameState()).toMatchObject({ closed: false, minimized: false, visible: true });
    expectInitialBoard(window);
    await capture("reversi-restored");

    click(window, findSemantic(window, "Square 20"), 3);
    expect(labels(window)).toContain("White thinking…");
    {
      const quit = runtime.quitApp("reversi");
      await new Promise<void>((resolve) => setImmediate(resolve));
      scheduler.advance(500);
      await quit;
    }
    await sleep(425);
    expect(window.lifecycle).toBe("disposed");
    expect(host.environment.mountedRoots).toBe(0);
    expect(host.rootCount).toBe(0);
    expect(windowSystem.windows()).toEqual([]);
    expect(runtime.listRunningProcesses().some((process) => process.id === "reversi")).toBe(false);

    await runtime.openApp("reversi");
    const recreated = windowSystem.windows()[0]!;
    expect(recreated).not.toBe(window);
    expectInitialBoard(recreated);
    await capture("reversi-recreated");

    {
      const quit = runtime.quitApp("reversi");
      await new Promise<void>((resolve) => setImmediate(resolve));
      scheduler.advance(500);
      await quit;
    }
    expect(recreated.lifecycle).toBe("disposed");
    expect(host.environment.mountedRoots).toBe(0);
    expect(host.rootCount).toBe(0);
    expect(windowSystem.windows()).toEqual([]);
    expect(beforeClose.size).toBe(0);
    expect(runtimeScheduler.pending).toBe(0);
    expect(scheduler.pending).toBe(0);
  } finally {
    router.dispose();
    await runtime.dispose();
    mounts.dispose();
    windowSystem.dispose();
    host.dispose();
  }
  expect(text.resourceCount).toBe(0);
}, 15_000);
