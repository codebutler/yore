// A standalone app's windows as real OS windows: each Yore window gets one
// borderless OS window, and the two stay in step both ways. The OS side is a
// recording fake of the native app; the window system and the Skia renderer
// are the real ones.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../../vendor/canvaskit/canvaskit.cjs";
import { fixturePromise } from "../../../std/testing/promise.ts";
import {
  recordingNativeApp,
  USABLE,
} from "../../../platform/native/window-host/recording-native-app.ts";
import { createSkiaWindowRenderer } from "../../../platform/native/window-host/skia-window-renderer.ts";
import { wasmYogaEngine } from "../../../platform/renderer/yoga-wasm-engine.ts";
import { SkiaText } from "../../../platform/renderer/skia-text.ts";
import { themePalette } from "../../../platform/theme-palette.ts";
import { UiEnvironment } from "../../../platform/ui-environment.ts";
import { shellViewport } from "../../../platform/viewport.ts";
import { UiKeyboard } from "../../../platform/ui-keyboard.ts";
import { ManualUiScheduler } from "../../../platform/ui-scheduler.ts";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";
import { Text } from "../../../gui/toolkit.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import { frameHitRegions } from "../../../gui/internal/window-frame/hit-regions.ts";
import { installDesktopEnvironment } from "../../environment/internal/ui-environment.ts";
import { bindAppRuntime } from "../../apps.ts";
import type { AppRuntime } from "../../apps/internal/app-runtime.ts";
import { bindWindowMounts } from "../mount.ts";
import { minimizeWindow, snapWindow, toggleMaximize } from "../../windows.ts";
import { alertDialog } from "../../dialog.ts";
import { setWindowCloseAction } from "./window-policy-state.ts";
import { createDesktopWindowMounts } from "./browser-window-mounts.ts";
import { bindDesktopWindowSystem, createDesktopWindowSystem } from "./desktop-window-binding.ts";
import { createNativeWindowHost, desktopNativeWindowPolicy } from "./native-window-host.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

let releaseStorage: () => void;
beforeEach(() => {
  releaseStorage = bindTestStorage(new Map());
});
afterEach(() => {
  releaseStorage();
});

function standalone() {
  const native = recordingNativeApp(kit);
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  const text = new SkiaText(kit, { ui: face, mono: face, display: face });
  const palette = themePalette("light");
  let host: ReturnType<typeof createNativeWindowHost>;
  let environment: UiEnvironment;
  const render = createSkiaWindowRenderer({
    kit,
    text,
    layout: { engine: wasmYogaEngine, threaded: false },
    keyboard,
    clock: scheduler,
    assets: { read: () => fixturePromise(() => new Uint8Array()) },
    palette: () => palette,
    colorScheme: () => "light",
    reducedMotion: () => true,
    desktop: () => host.desktop(),
    environment: () => environment,
  });
  const system = createDesktopWindowSystem(scheduler);
  host = createNativeWindowHost(
    native.app,
    render,
    desktopNativeWindowPolicy(() => system),
  );
  environment = new UiEnvironment(
    {
      scheduler,
      keyboard,
      geometry: {
        read: () => host.desktop(),
        subscribe: (listener) => host.onDesktopChange(listener),
      },
      fonts: { ready: () => Promise.resolve() },
      preferences: {
        read: () => ({ palette, colorScheme: "light", reducedMotion: true }),
        subscribe: () => () => {},
      },
      assets: { read: () => fixturePromise(() => new Uint8Array()) },
    },
    (widget, owner, options) => render.mountOverlay(widget, owner, options, host.keyWindow()),
  );
  const uninstall = installDesktopEnvironment(environment);
  // The desktop runtime's viewport (Tile and maximize read it): the display.
  const releaseViewport = shellViewport.install({
    read: () => host.desktop(),
    subscribe: (listener) => host.onDesktopChange(listener),
    scrollY: () => 0,
  });
  const unbindSystem = bindDesktopWindowSystem(system);
  const mounts = createDesktopWindowMounts({
    environment,
    windowSystem: system,
    geometry: { load: () => null, save: () => {} },
    root: host,
  });
  const unbindMounts = bindWindowMounts(mounts);
  const unbindApps = bindAppRuntime({ captureProcessScope: () => null } as unknown as AppRuntime);
  const settle = async (milliseconds = 0) => {
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 5; i++) await Promise.resolve();
      scheduler.advance(milliseconds);
      host.pump();
    }
  };
  return {
    native,
    host,
    system,
    settle,
    mount: (title: string, extra: Record<string, unknown> = {}) =>
      mounts.mountWindow(
        { app: "probe", title, width: 240, height: 140, body: new Text(title), ...extra },
        null,
      ),
    dispose() {
      unbindApps();
      unbindMounts();
      mounts.dispose();
      unbindSystem();
      system.dispose();
      host.dispose();
      releaseViewport();
      uninstall();
      environment.dispose();
      text.dispose();
      scheduler.dispose();
      keyboard.dispose();
    },
  };
}

test("each Yore window is one borderless OS window, sized and placed as its frame", async () => {
  const s = standalone();
  try {
    const a = await s.mount("Alpha");
    await s.settle();
    expect(s.native.windows).toHaveLength(1);
    const osA = s.native.windows[0];
    if (!osA) throw new Error("no OS window");
    expect(osA.options).toMatchObject({ borderless: true, hidden: true, resizable: true });
    const frame = a.frame();
    expect(osA.rect.width).toBe(Math.ceil(frame.width));
    expect(osA.rect.height).toBe(Math.ceil(frame.height));
    expect(frame.width).toBe(240);
    // The frame's place on the desktop is the OS window's, from the usable
    // area's origin.
    expect(frame.left).toBe(osA.rect.x - USABLE.x);
    expect(frame.top).toBe(osA.rect.y - USABLE.y);
    expect(osA.ops).toContain("show");
    expect(osA.title).toBe("Alpha");
    expect(osA.regions).toEqual(frameHitRegions(a));
    expect(osA.regions.some((region) => region.kind === "drag")).toBe(true);

    const b = await s.mount("Beta");
    await s.settle();
    expect(s.native.windows).toHaveLength(2);
    expect(s.native.windows[1]?.title).toBe("Beta");
    expect(b.frame().width).toBe(240);

    // Moving the frame (Tile, a program's setGeometry) moves the OS window.
    a.setGeometry({ left: 100, top: 40 });
    expect(osA.rect).toMatchObject({ x: USABLE.x + 100, y: USABLE.y + 40 });
    expect(a.frame()).toMatchObject({ left: 100, top: 40, width: 240 });
    // The OS moving it (a titlebar drag) moves the frame.
    s.native.push(osA, 28, { 2: 300, 3: 225 });
    osA.rect = { ...osA.rect, x: 300, y: 225 };
    await s.settle();
    expect(a.frame()).toMatchObject({ left: 300, top: 200 });
    // The OS resizing it resizes the frame.
    osA.osResize(400, 300);
    await s.settle();
    expect(a.frame()).toMatchObject({ width: 400, height: 300 });
  } finally {
    s.dispose();
  }
});

test("minimize: from Yore to the Dock, and from the Dock to Yore", async () => {
  const s = standalone();
  try {
    const a = await s.mount("Alpha");
    const b = await s.mount("Beta");
    await s.settle();
    const [osA, osB] = s.native.windows;
    if (!osA || !osB) throw new Error("no OS windows");

    minimizeWindow(a);
    await s.settle(600);
    expect(windowSystem(a).frameState().minimized).toBe(true);
    expect(osA.ops.filter((op) => op === "minimize")).toHaveLength(1);

    // The Dock (or ⌘M) minimizes B: Yore follows, and asks nothing back.
    s.native.push(osB, 29);
    await s.settle(600);
    expect(windowSystem(b).frameState().minimized).toBe(true);
    expect(osB.ops).not.toContain("minimize");

    // A Dock click restores it.
    s.native.push(osB, 31);
    await s.settle(600);
    expect(windowSystem(b).frameState()).toMatchObject({ minimized: false, visible: true });
    expect(osB.ops).not.toContain("restore");
  } finally {
    s.dispose();
  }
});

test("the active look follows the OS key window and the app's activation", async () => {
  const s = standalone();
  try {
    const a = await s.mount("Alpha");
    const b = await s.mount("Beta");
    await s.settle();
    const [osA, osB] = s.native.windows;
    if (!osA || !osB) throw new Error("no OS windows");

    s.native.push(osA, 11);
    await s.settle();
    expect(windowSystem(a).frameState().active).toBe(true);
    expect(windowSystem(b).frameState().active).toBe(false);

    // The key window moves to B within the app.
    s.native.push(osA, 10);
    s.native.push(osB, 11);
    await s.settle();
    expect(windowSystem(b).frameState().active).toBe(true);
    expect(windowSystem(a).frameState().active).toBe(false);

    // Another Mac app comes to the front: the app keeps no key window.
    s.native.push(osB, 10);
    await s.settle();
    expect(windowSystem(a).frameState().active).toBe(false);
    expect(windowSystem(b).frameState().active).toBe(false);
  } finally {
    s.dispose();
  }
});

test("an OS close request closes the window through the window system", async () => {
  const s = standalone();
  try {
    const a = await s.mount("Alpha");
    const b = await s.mount("Beta");
    await s.settle();
    const [osA, osB] = s.native.windows;
    if (!osA || !osB) throw new Error("no OS windows");

    // The window system's close: a close action the window holds answers it.
    let asked = 0;
    setWindowCloseAction(a, () => {
      asked++;
    });
    s.native.push(osA, 1);
    await s.settle(300);
    expect(asked).toBe(1);
    expect(a.lifecycle).toBe("mounted");
    setWindowCloseAction(a, null);

    // The quit SDL posts after a window's close request is that request's,
    // not a second close of every window.
    let bAsked = 0;
    setWindowCloseAction(b, () => {
      bAsked++;
    });
    s.native.push(osA, 1);
    s.native.push(null, 1);
    await s.settle(300);
    expect(bAsked).toBe(0);
    setWindowCloseAction(b, null);
    expect(a.lifecycle).toBe("disposed");
    expect(osA.disposed).toBe(true);
    expect(b.lifecycle).toBe("mounted");
    expect(osB.disposed).toBe(false);
    expect(s.host.windows()).toEqual([b]);
  } finally {
    s.dispose();
  }
});

test("a window that cannot resize gets a fixed OS window with no resize regions", async () => {
  const s = standalone();
  try {
    await s.mount("Fixed", { noResize: true });
    await s.settle();
    const os = s.native.windows[0];
    if (!os) throw new Error("no OS window");
    expect(os.options.resizable).toBe(false);
    expect(os.regions.every((region) => region.kind === "drag" || region.kind === "normal")).toBe(
      true,
    );
  } finally {
    s.dispose();
  }
});

test("a dialog over its window asks for the key window once, with no tug of war", async () => {
  const s = standalone();
  try {
    const a = await s.mount("Alpha");
    s.system.bringToFront(a);
    await s.settle();
    const [osA] = s.native.windows;
    if (!osA) throw new Error("no OS window");
    // An alert keeps its owner painted active beside it: two active windows.
    void alertDialog("Second window", { title: "Probe" });
    for (let i = 0; i < 10; i++) await s.settle(100);
    const osDialog = s.native.windows[1];
    const dialog = s.host.windows()[1];
    if (!osDialog || !dialog) throw new Error("no dialog OS window");
    expect(windowSystem(dialog).frameState().active).toBe(true);
    expect(windowSystem(a).frameState().active).toBe(true);
    // Each OS window was asked to become key once: the OS's answer (focus
    // lost on the other) does not make the host ask again.
    expect(osA.ops.filter((op) => op === "focus")).toHaveLength(1);
    expect(osDialog.ops.filter((op) => op === "focus")).toHaveLength(1);
  } finally {
    s.dispose();
  }
});

test("maximize and Tile: Yore's zoom is the OS window's, and the OS's is Yore's", async () => {
  const s = standalone();
  try {
    const a = await s.mount("Alpha");
    await s.settle();
    const [osA] = s.native.windows;
    if (!osA) throw new Error("no OS window");

    const before = { ...osA.rect };
    const zoom = () => {
      osA.rect = { ...USABLE };
      osA.osResize(USABLE.width, USABLE.height);
      s.native.push(osA, 28, { 2: USABLE.x, 3: USABLE.y });
      s.native.push(osA, 30);
    };
    toggleMaximize(a);
    await s.settle(400);
    expect(windowSystem(a).frameState().maximized).toBe(true);
    expect(osA.ops.filter((op) => op === "maximize")).toHaveLength(1);
    // The OS zoomed it to the usable area: the frame takes that size.
    zoom();
    await s.settle(400);
    expect(a.frame()).toMatchObject({ width: USABLE.width, height: USABLE.height });
    // Yore's restore: the OS window unzooms back where it was.
    toggleMaximize(a);
    await s.settle(400);
    expect(windowSystem(a).frameState().maximized).toBe(false);
    expect(osA.ops.filter((op) => op === "restore")).toHaveLength(1);
    expect(osA.rect).toEqual(before);

    // The OS zooms it (the green button, a titlebar double-click): Yore
    // follows, and asks nothing back.
    zoom();
    await s.settle(400);
    expect(windowSystem(a).frameState().maximized).toBe(true);
    expect(osA.ops.filter((op) => op === "maximize")).toHaveLength(1);
    // The OS restores it: Yore follows.
    s.native.push(osA, 31);
    await s.settle(400);
    expect(windowSystem(a).frameState().maximized).toBe(false);
    expect(osA.ops.filter((op) => op === "restore")).toHaveLength(1);

    // Tile left: the left half of the display's usable area.
    snapWindow(a, "left");
    await s.settle(400);
    const tiled = a.frame();
    expect(tiled.left).toBeLessThanOrEqual(0);
    expect(Math.abs(tiled.width - USABLE.width / 2)).toBeLessThanOrEqual(2);
    expect(osA.rect).toMatchObject({
      x: USABLE.x + Math.round(tiled.left),
      y: USABLE.y + Math.round(tiled.top),
      width: Math.ceil(tiled.width),
    });
  } finally {
    s.dispose();
  }
});

test("closing the key window is not the app going to the background", async () => {
  const s = standalone();
  try {
    const a = await s.mount("Alpha");
    const b = await s.mount("Beta");
    await s.settle();
    const [osA, osB] = s.native.windows;
    if (!osA || !osB) throw new Error("no OS windows");
    s.native.focus(osA);
    await s.settle();
    expect(windowSystem(a).frameState().active).toBe(true);
    const focusesOfB = osB.ops.filter((op) => op === "focus").length;

    // The window's close goes at once, inside the pump that read the OS's
    // close request, as a program's own close does: the window behind it is
    // activated and the window goes.
    setWindowCloseAction(a, () => {
      s.system.bringToFront(b);
      a.dispose();
    });
    s.native.push(osA, 1);
    await s.settle(300);
    expect(a.lifecycle).toBe("disposed");
    expect(windowSystem(b).frameState().active).toBe(true);
    // ...and the OS is asked to make it the key window, once.
    expect(osB.ops.filter((op) => op === "focus").length).toBe(focusesOfB + 1);
  } finally {
    s.dispose();
  }
});

test("a window off screen is not redrawn every pump", async () => {
  const s = standalone();
  try {
    const a = await s.mount("Alpha");
    await s.settle();
    const [osA] = s.native.windows;
    if (!osA) throw new Error("no OS window");
    minimizeWindow(a);
    await s.settle(600);
    expect(osA.onScreen).toBe(false);
    // Minimized, it has no drawable: nothing is drawn while it stays so,
    // however often the host pumps.
    const presents = osA.presents;
    for (let i = 0; i < 10; i++) s.host.pump();
    expect(osA.presents).toBe(presents);
  } finally {
    s.dispose();
  }
});
