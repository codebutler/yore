import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import init from "../../../../vendor/canvaskit/canvaskit.cjs";
import type { WidgetNode } from "../../../gui/widget-kernel.ts";
import { UiKeyboard } from "../../../platform/ui-keyboard.ts";
import type { UiScheduler } from "../../../platform/ui-environment.ts";
import { ManualUiScheduler } from "../../../platform/ui-scheduler.ts";
import {
  CORE_FONT_ASSETS,
  CORE_FONT_FACES,
  requireNativeFontRoles,
} from "../../../platform/font-assets.ts";
import { createSkiaDesktopEnvironment } from "../../../platform/renderer/skia-desktop-environment.ts";
import { SkiaText } from "../../../platform/renderer/skia-text.ts";
import { themePalette } from "../../../platform/theme-palette.ts";
import { APP_TABLE } from "../../../../shell/app-table.ts";
import { manifest as nativeCalcReference } from "../../../../apps/calc/manifest.ts";
const APPS = { ...APP_TABLE, calc: nativeCalcReference };
import type { AppRuntimeScheduling } from "./app-runtime.ts";
import { createDesktopAppRuntime } from "./desktop-runtime-composition.ts";
import {
  createSemanticWindowMounts,
  environmentDesktopWindowComposition,
} from "../../windows/internal/semantic-window-mounts.ts";
import type { WindowClosedSettlement } from "../../windows/internal/window-close-events.ts";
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
    clearTimeout: (timer) => {
      this.#cancel(timer);
    },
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
    clearInterval: (timer) => {
      this.#cancel(timer);
    },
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

function countCurrentKind(node: WidgetNode, kind: WidgetNode["kind"]): number {
  let count = node.kind === kind ? 1 : 0;
  for (const child of node.childNodes) count += countCurrentKind(child, kind);
  return count;
}

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
});

test("the full catalog drives two Calculator roots through the CPU desktop lifecycle", async () => {
  const width = 700;
  const height = 500;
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
  const surface = requireFixture(
    kit.MakeSurface(width, height),
    "desktop-runtime-skia.test.ts:124: expected kit.MakeSurface(width, height)",
  );
  const text = new SkiaText(kit, fonts);
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  const palette = themePalette("light");
  const host = await createSkiaDesktopEnvironment({
    kit,
    frame: {
      surface: {
        ownership: "owned",
        value: surface,
        dispose: () => {
          surface.dispose();
        },
      },
      surfacePixels: { width, height },
      geometry: { width, height, scale: 1 },
    },
    text: {
      ownership: "owned",
      value: text,
      dispose: () => {
        text.dispose();
      },
    },
    services: {
      ownership: "owned",
      value: {
        preferences: {
          read: () => ({ palette, colorScheme: "light", reducedMotion: true }),
          subscribe: () => () => {},
        },
        scheduler,
        keyboard,
        fonts: {
          ready: (roles) => {
            return fixturePromise(() => {
              requireNativeFontRoles(fonts, roles);
            });
          },
        },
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
      openHttp: () =>
        fixturePromise(() =>
          Object.freeze({
            disposition: "unavailable" as const,
            reason: "web-content-unavailable" as const,
          }),
        ),
    },
    appWindows: {
      mounts,
      windowSystem,
      show: (window) => windowSystem.show(window),
      hide: (window) => {
        windowSystem.hide(window);
      },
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
    loadDevelopmentHost: () => {
      return fixturePromise(() => {
        throw new Error("The production Calculator lifecycle does not load the HMR host");
      });
    },
  });
  const output = process.env.YORE_SKIA_DESKTOP_CALC_CAPTURE;
  if (output) await mkdir(output, { recursive: true });
  const capture = async (name: string) => {
    host.drawNow();
    const image = surface.makeImageSnapshot();
    try {
      const pixels = new Uint8Array(
        requireFixture(
          image.readPixels(0, 0, {
            width,
            height,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "desktop-runtime-skia.test.ts:235: expected image.readPixels(0, 0, { width, height, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, })",
        ),
      );
      if (output)
        await writeFile(
          join(output, `${name}.png`),
          requireFixture(
            image.encodeToBytes(),
            "desktop-runtime-skia.test.ts:243: expected image.encodeToBytes()",
          ),
        );
      return Buffer.from(pixels);
    } finally {
      image.delete();
    }
  };
  const buttonCount = (window: Window) => {
    let count = 0;
    host.renderer.tree(window.frameId()).scene.walk((node) => {
      if (node.kind === "button") count++;
    });
    return count;
  };

  try {
    expect(Object.keys(runtime.APPS)).toEqual(Object.keys(APPS));
    const instance = await runtime.loadAppModule("calc");
    await runtime.openApp("calc");
    await runtime.openApp("calc");
    const windows = windowSystem.windows();
    expect(windows).toHaveLength(2);
    expect(host.environment.mountedRoots).toBe(2);
    expect(host.rootCount).toBe(2);
    for (const window of windows) {
      expect(window.lifecycle).toBe("mounted");
      expect(window.frameState()).toMatchObject({ closed: false, minimized: false, visible: true });
      expect(countCurrentKind(window, "button")).toBe(19);
      expect(buttonCount(window)).toBe(19);
    }
    expect(runtime.listRunningProcesses()).toContainEqual(
      expect.objectContaining({ id: "calc", windowCount: 2 }),
    );

    windows[0].setGeometry({ left: 30, top: 30 });
    windows[1].setGeometry({ left: 350, top: 30 });
    const sideBySide = await capture("two-calc-side-by-side");
    const firstFrame = windows[0].rect();
    const secondFrame = windows[1].rect();
    expect(firstFrame.right).toBeLessThan(secondFrame.left);
    expect(firstFrame.right).toBeLessThanOrEqual(width);
    expect(secondFrame.right).toBeLessThanOrEqual(width);
    expect(firstFrame.bottom).toBeLessThanOrEqual(height);
    expect(secondFrame.bottom).toBeLessThanOrEqual(height);

    windows[1].setGeometry({ left: 130, top: 70 });
    const secondFront = await capture("two-calc-overlap-second-front");
    const secondZ = requireFixture(
      windows[1].authoredGeometry().zIndex,
      "desktop-runtime-skia.test.ts:289: expected windows[1].authoredGeometry().zIndex",
    );
    windowSystem.bringToFront(windows[0]);
    const firstZ = requireFixture(
      windows[0].authoredGeometry().zIndex,
      "desktop-runtime-skia.test.ts:291: expected windows[0].authoredGeometry().zIndex",
    );
    expect(firstZ).toBeGreaterThan(secondZ);
    const firstFront = await capture("two-calc-overlap-first-front");
    expect(firstFront.equals(secondFront)).toBe(false);
    expect(sideBySide.equals(secondFront)).toBe(false);

    {
      expect(close(windows[1])).resolves.toBe(true);
      await Promise.resolve();
    }
    expect(windows[1].lifecycle).toBe("disposed");
    expect(host.environment.mountedRoots).toBe(1);
    expect(host.rootCount).toBe(1);
    scheduler.advance(0);
    await capture("one-calc-after-close");

    await runtime.openApp("calc");
    const hiddenWindows = windowSystem.windows();
    expect(hiddenWindows).toHaveLength(2);
    expect(hiddenWindows[0]).toBe(windows[0]);
    expect(hiddenWindows[1]).not.toBe(windows[1]);
    expect(countCurrentKind(hiddenWindows[1], "button")).toBe(19);
    expect(buttonCount(hiddenWindows[1])).toBe(19);
    hiddenWindows[1].setGeometry({ left: 350, top: 30 });

    instance.hide?.();
    expect(
      hiddenWindows.every((window) => {
        const state = window.frameState();
        return state.closed && !state.visible;
      }),
    ).toBe(true);
    expect(host.environment.mountedRoots).toBe(2);
    const hidden = await capture("two-calc-hidden");
    const background = hidden.subarray(0, 4);
    let uniform = true;
    for (let offset = 4; offset < hidden.length; offset += 4)
      if (!hidden.subarray(offset, offset + 4).equals(background)) {
        uniform = false;
        break;
      }
    expect(uniform).toBe(true);

    {
      const quit = runtime.quitApp("calc");
      await new Promise<void>((resolve) => setImmediate(resolve));
      scheduler.advance(500);
      await quit;
    }
    expect(hiddenWindows.every((window) => window.lifecycle === "disposed")).toBe(true);
    expect(host.environment.mountedRoots).toBe(0);
    expect(host.rootCount).toBe(0);
    expect(windowSystem.windows()).toEqual([]);
    expect(runtime.listRunningProcesses().some((process) => process.id === "calc")).toBe(false);

    await runtime.openApp("calc");
    const recreated = windowSystem.windows()[0];
    expect(recreated).not.toBe(windows[0]);
    expect(recreated).not.toBe(windows[1]);
    expect(recreated).not.toBe(hiddenWindows[1]);
    expect(countCurrentKind(recreated, "button")).toBe(19);
    expect(buttonCount(recreated)).toBe(19);
    recreated.setGeometry({ left: 240, top: 40 });
    await capture("calc-recreated");

    {
      const quit = runtime.quitApp("calc");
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
    await runtime.dispose();
    mounts.dispose();
    windowSystem.dispose();
    host.dispose();
  }
  expect(text.resourceCount).toBe(0);
});
