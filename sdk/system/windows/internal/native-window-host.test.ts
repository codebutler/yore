// A standalone app's windows as real OS windows: each Yore window gets one
// borderless OS window, and the two stay in step both ways. The OS side is a
// recording fake of the native app; the window system and the Skia renderer
// are the real ones.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import init from "../../../../vendor/canvaskit/canvaskit.cjs";
import { fixturePromise } from "../../../std/testing/promise.ts";
import {
  recordingNativeApp,
  USABLE,
  type FakeOsWindow,
} from "../../../platform/native/window-host/recording-native-app.ts";
import {
  createSkiaWindowRenderer,
  type NativeWindowRenderer,
} from "../../../platform/native/window-host/skia-window-renderer.ts";
import { createExternalFileDrop } from "../../../platform/native/external-file-drop.ts";
import type { PaintState } from "../../../platform/renderer/types.ts";
import { wasmYogaEngine } from "../../../platform/renderer/yoga-wasm-engine.ts";
import { SkiaText } from "../../../platform/renderer/skia-text.ts";
import { themePalette } from "../../../platform/theme-palette.ts";
import { UiEnvironment } from "../../../platform/ui-environment.ts";
import { shellViewport } from "../../../platform/viewport.ts";
import { UiKeyboard } from "../../../platform/ui-keyboard.ts";
import { ManualUiScheduler } from "../../../platform/ui-scheduler.ts";
import { bindLifecycleHost } from "../../../platform/lifecycle.ts";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";
import {
  Box,
  Button,
  Canvas,
  Input,
  Menu,
  Overlay,
  rgbColor,
  Surface,
  Text,
  type Window,
} from "../../../gui/toolkit.ts";
import { closeAllMenus, openContextMenu } from "../../../gui/menu.ts";
import { displayScale } from "../../../gui/internal/display-scale.ts";
import { openListbox } from "../../../gui/internal/widgets/listbox.ts";
import { openPopover } from "../../../gui/internal/widgets/popover.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import { frameHitRegions } from "../../../gui/internal/window-frame/hit-regions.ts";
import { windowTitlebarHeight } from "../../../gui/internal/window-frame/application-window.ts";
import { windowFrameNode } from "../../../gui/internal/window-frame/frame-node.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { installDesktopEnvironment } from "../../environment/internal/ui-environment.ts";
import { attachHostServices } from "../../../gui/internal/host-services.ts";
import { createMountedWindowHost } from "./mounted-window-host.ts";
import { bindAppRuntime } from "../../apps.ts";
import type { AppRuntime } from "../../apps/internal/app-runtime.ts";
import { bindWindowMounts } from "../mount.ts";
import { hideSingleWindow, minimizeWindow, snapWindow, toggleMaximize } from "../../windows.ts";
import { floatDockPanel } from "../toolkit-app.ts";
import { alertDialog, customDialog, promptDialog } from "../../dialog.ts";
import { setWindowCloseAction } from "./window-policy-state.ts";
import { createDesktopWindowMounts } from "./browser-window-mounts.ts";
import { bindDesktopWindowSystem, createDesktopWindowSystem } from "./desktop-window-binding.ts";
import {
  createNativeWindowHost,
  desktopNativeWindowPolicy,
  type NativeOpenRequest,
} from "./native-window-host.ts";

/** A window whose frames have not been shown yet (`NativeShownFrame`). */
const NO_SHOWN = { committed: 0, vsync: 0, at: 0, before: 0 };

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

function standalone(
  options: {
    /** What the app's quit does (the runtime's `quitApp`). */
    readonly quit?: () => Promise<boolean>;
    /** Hears what macOS asks the app to open. */
    readonly open?: (request: NativeOpenRequest) => void;
    /** The OS moves and resizes windows from their hit regions (the debug
     *  measurement mode) instead of Yore. */
    readonly osFrameGestures?: boolean;
    /** Windows show what is behind them, and popups have no shadow (Linux). */
    readonly seeThroughPopups?: boolean;
    /** Hears the menu bar items chosen (app event 38). */
    readonly menuCommand?: (id: string) => void;
    /** The largest a popup may be (Wayland). */
    readonly popupRoom?: () => { readonly width: number; readonly height: number } | null;
    /** Reads the windows' assets (their masks and images). */
    readonly read?: (path: string) => Promise<Uint8Array>;
    /** Whether things move (default: reduced motion). */
    readonly motion?: boolean;
    /** Stands between the host and the real renderer (a test watching
     *  what the host asks of it). */
    readonly wrapRender?: (render: NativeWindowRenderer) => NativeWindowRenderer;
  } = {},
) {
  const native = recordingNativeApp(kit);
  /** Every place and size the window system saved for a window to reopen at. */
  const saved: { left: number; top: number; width: number; height: number }[] = [];
  /** The cursors the OS was asked to show, and the failures reported. */
  const cursors: (PaintState["cursor"] | null)[] = [];
  const errors: unknown[] = [];
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  const text = new SkiaText(kit, { ui: face, mono: face, display: face });
  /** The appearance the renderer draws in (a test switches it). */
  const appearance = { palette: themePalette("light"), scheme: "light" as "light" | "dark" };
  let host: ReturnType<typeof createNativeWindowHost>;
  let environment: UiEnvironment;
  const render = createSkiaWindowRenderer({
    kit,
    text,
    layout: { engine: wasmYogaEngine, threaded: false },
    keyboard,
    clock: scheduler,
    assets: { read: options.read ?? (() => fixturePromise(() => new Uint8Array())) },
    palette: () => appearance.palette,
    colorScheme: () => appearance.scheme,
    reducedMotion: () => !options.motion,
    desktop: () => host.desktop(),
    environment: () => environment,
    cursor: (value) => {
      cursors.push(value);
    },
    fileDrop: (drop) => createExternalFileDrop({ ...drop, mimeOf: () => "text/plain" }),
    onError: (error) => {
      errors.push(error);
    },
  });
  const system = createDesktopWindowSystem(scheduler);
  host = createNativeWindowHost(
    native.app,
    options.wrapRender?.(render) ?? render,
    desktopNativeWindowPolicy(
      () => system,
      options.quit ??
        (() => {
          throw new Error("This test does not quit the app");
        }),
      options.open ??
        (() => {
          throw new Error("This test opens nothing");
        }),
    ),
    {
      osFrameGestures: options.osFrameGestures === true,
      seeThroughPopups: options.seeThroughPopups === true,
      ...(options.menuCommand ? { menuCommand: options.menuCommand } : {}),
      ...(options.popupRoom ? { popupRoom: options.popupRoom } : {}),
    },
  );
  environment = new UiEnvironment(
    {
      scheduler,
      keyboard,
      geometry: {
        read: () => host.desktop(),
        subscribe: (listener) => host.onDesktopChange(listener),
        floatingArea: (root) => host.floatingArea(root),
        scaleOf: (root) => host.scaleOf(root),
      },
      fonts: { ready: () => Promise.resolve() },
      preferences: {
        read: () => ({
          palette: appearance.palette,
          colorScheme: appearance.scheme,
          reducedMotion: true,
        }),
        subscribe: () => () => {},
      },
      assets: { read: () => fixturePromise(() => new Uint8Array()) },
    },
    (widget, owner, options) => host.mountRoot(widget, owner, options),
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
    geometry: {
      load: () => null,
      save: (
        _key: string | number,
        geometry: { left: number; top: number; width: number; height: number },
      ) => {
        saved.push({ ...geometry });
      },
    },
    root: host,
  });
  const unbindMounts = bindWindowMounts(mounts);
  attachHostServices(environment, {
    windows: createMountedWindowHost({ defaultApp: "dialog", logPrefix: "[native-test]" }),
  });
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
    saved,
    scheduler,
    host,
    render,
    appearance,
    cursors,
    errors,
    system,
    environment,
    settle,
    mount: (title: string, extra: Record<string, unknown> = {}) =>
      mounts.mountWindow(
        { app: "probe", title, width: 240, height: 140, body: new Text(title), ...extra },
        null,
      ),
    dispose(quitting?: boolean) {
      unbindApps();
      unbindMounts();
      mounts.dispose();
      unbindSystem();
      system.dispose();
      host.dispose(quitting);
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
  const s = standalone({ osFrameGestures: true });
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

test("⌘Q and the Dock's Quit quit the app through its runtime, not by closing each window", async () => {
  let quits = 0;
  const s = standalone({
    quit: () => {
      quits++;
      return Promise.resolve(true);
    },
  });
  try {
    // A tray app's window only hides when it is closed.
    let hidden = 0;
    const tray = await s.mount("Tray", {
      onClose: () => {
        hidden++;
      },
    });
    const b = await s.mount("Beta");
    await s.settle();
    let bAsked = 0;
    setWindowCloseAction(b, () => {
      bAsked++;
    });
    // The app's own quit (⌘Q, the Dock's Quit): no window's close request.
    s.native.push(null, 1);
    await s.settle(300);
    expect(quits).toBe(1);
    expect(hidden).toBe(0);
    expect(bAsked).toBe(0);
    setWindowCloseAction(b, null);
    expect(tray.lifecycle).toBe("mounted");

    // With no window open, the quit still quits.
    tray.dispose();
    b.dispose();
    await s.settle();
    s.native.push(null, 1);
    await s.settle();
    expect(quits).toBe(2);
  } finally {
    s.dispose();
  }
});

test("a terminate request (the Dock's Quit, a logout) is answered by the app's quit", async () => {
  const answers: Array<(allowed: boolean) => void> = [];
  let quits = 0;
  const s = standalone({
    quit: () => {
      quits++;
      return new Promise<boolean>((done) => answers.push(done));
    },
  });
  try {
    await s.mount("Alpha");
    await s.settle();
    // A logout: the quit runs (its prompts), and the logout waits for it.
    s.native.push(null, 37);
    await s.settle();
    expect(quits).toBe(1);
    expect(s.native.terminateReplies).toEqual([]);
    // The user cancels a prompt: the logout is cancelled.
    answers.shift()?.(false);
    await s.settle();
    expect(s.native.terminateReplies).toEqual([false]);
    // Asked again, the quit goes through: the logout goes on.
    s.native.push(null, 37);
    await s.settle();
    answers.shift()?.(true);
    await s.settle();
    expect(s.native.terminateReplies).toEqual([false, true]);
    expect(quits).toBe(2);
  } finally {
    s.dispose();
  }
});

test("a quit still waiting when the host goes (a session restart) is answered: cancelled", async () => {
  const s = standalone({
    // The quit's prompt is up when the session is torn down.
    quit: () => new Promise<boolean>(() => {}),
  });
  let disposed = false;
  try {
    await s.mount("Alpha");
    await s.settle();
    s.native.push(null, 37);
    await s.settle();
    expect(s.native.terminateReplies).toEqual([]);
    s.dispose();
    disposed = true;
    // A restart is not a quit: the logout is told no, never left waiting.
    expect(s.native.terminateReplies).toEqual([false]);
  } finally {
    if (!disposed) s.dispose();
  }
});

test("a quit still waiting when the host goes because the app quit is answered: allowed", async () => {
  const s = standalone({
    // The app has quit; its last teardowns are still settling as it goes.
    quit: () => new Promise<boolean>(() => {}),
  });
  let disposed = false;
  try {
    await s.mount("Alpha");
    await s.settle();
    s.native.push(null, 37);
    await s.settle();
    s.dispose(true);
    disposed = true;
    expect(s.native.terminateReplies).toEqual([true]);
  } finally {
    if (!disposed) s.dispose();
  }
});

test("a file or URL macOS opens with the app reaches its open, in order", async () => {
  const opened: NativeOpenRequest[] = [];
  const s = standalone({
    open: (request) => {
      opened.push(request);
    },
  });
  try {
    await s.mount("Alpha");
    await s.settle();
    s.native.push(null, 35, {}, "/Users/someone/one.txt");
    s.native.push(null, 36, {}, "text:new");
    s.native.push(null, 35, {}, "/Users/someone/two.md");
    await s.settle();
    expect(opened).toEqual([
      { kind: "file", value: "/Users/someone/one.txt" },
      { kind: "url", value: "text:new" },
      { kind: "file", value: "/Users/someone/two.md" },
    ]);
  } finally {
    s.dispose();
  }
});

test("a menu bar item chosen reaches the menu bar's command, once each, in order", async () => {
  const chosen: string[] = [];
  const s = standalone({
    menuCommand: (id) => {
      chosen.push(id);
    },
  });
  try {
    await s.mount("Alpha");
    await s.settle();
    s.native.push(null, 38, {}, "edit.undo");
    s.native.push(null, 38, {}, "doc.save");
    await s.settle();
    expect(chosen).toEqual(["edit.undo", "doc.save"]);
  } finally {
    s.dispose();
  }
});

// ── Move and resize: Yore drives them, never AppKit's tracking loops ──

/** The pointer at screen point (x, y), sent as SDL does: in the points of
 *  `os` where it is now (a captured pointer may be outside it). */
function pointerAt(
  s: ReturnType<typeof standalone>,
  os: FakeOsWindow,
  kind: 2 | 3 | 4,
  x: number,
  y: number,
) {
  s.native.push(os, kind, { 2: x - os.rect.x, 3: y - os.rect.y, 4: kind === 2 ? 0 : 1, 8: 0 });
}

/** A press at screen (x, y), moved by (dx, dy) in steps, then released, a
 *  pump after each step (the OS window moves between events). */
async function dragBy(
  s: ReturnType<typeof standalone>,
  os: FakeOsWindow,
  x: number,
  y: number,
  dx: number,
  dy: number,
) {
  pointerAt(s, os, 2, x, y);
  pointerAt(s, os, 3, x, y);
  await s.settle();
  const steps = 6;
  for (let i = 1; i <= steps; i++) {
    pointerAt(s, os, 2, x + (dx * i) / steps, y + (dy * i) / steps);
    await s.settle();
  }
  pointerAt(s, os, 4, x + dx, y + dy);
  await s.settle();
}

/** A screen point on `win`'s titlebar that drags: not a caption button or
 *  the title. */
function titlebarPoint(win: Window, os: FakeOsWindow) {
  const regions = frameHitRegions(win);
  const band = regions.find((region) => region.kind === "drag");
  if (!band) throw new Error("no titlebar");
  // Not a caption button or the title, nor a resizing edge over the band.
  const pressable = regions.filter((region) => region.kind !== "drag");
  for (let x = band.x + 2; x < band.x + band.width; x += 2) {
    const y = band.y + band.height / 2;
    const covered = pressable.some(
      (region) =>
        x >= region.x &&
        x < region.x + region.width &&
        y >= region.y &&
        y < region.y + region.height,
    );
    if (!covered) return { x: os.rect.x + x, y: os.rect.y + y };
  }
  throw new Error("no free titlebar point");
}

test("a titlebar drag moves the OS window by the pointer's travel, with no OS drag region", async () => {
  const s = standalone();
  try {
    const { win: a, os: osA } = await placedAt(s, "Alpha", 300, 200, { width: 240, height: 140 });
    // AppKit is given nothing to move or resize the window with.
    expect(osA.options.resizable).toBe(false);
    expect(osA.regions.every((region) => region.kind === "normal")).toBe(true);
    const start = { ...osA.rect };
    const at = titlebarPoint(a, osA);
    // Up and left: the window system's clamp is in desktop points.
    await dragBy(s, osA, at.x, at.y, -60, -40);
    expect(osA.rect).toMatchObject({ x: start.x - 60, y: start.y - 40, width: start.width });
    expect(a.frame()).toMatchObject({
      left: start.x - 60 - USABLE.x,
      top: start.y - 40 - USABLE.y,
    });
    // And right and down.
    const again = titlebarPoint(a, osA);
    await dragBy(s, osA, again.x, again.y, 80, 50);
    expect(osA.rect).toMatchObject({ x: start.x + 20, y: start.y + 10 });
    // The clamp keeps the titlebar on the display: no higher than its top.
    const top = titlebarPoint(a, osA);
    await dragBy(s, osA, top.x, top.y, 0, -1000);
    expect(osA.rect.y).toBe(USABLE.y);
    expect(a.frame().top).toBe(0);
  } finally {
    s.dispose();
  }
});

test("an edge drag resizes the window within its minimum size", async () => {
  const s = standalone();
  try {
    const { win: a, os: osA } = await placedAt(s, "Alpha", 300, 200, { width: 400, height: 300 });
    const start = { ...osA.rect };
    // The right edge: wider, the left edge stays.
    await dragBy(s, osA, start.x + start.width - 1, start.y + 150, 40, 0);
    expect(osA.rect).toMatchObject({ x: start.x, width: start.width + 40, height: start.height });
    expect(a.frame().width).toBe(start.width + 40);
    // The left edge: the window grows leftward, its right edge stays.
    const wide = { ...osA.rect };
    await dragBy(s, osA, wide.x + 1, wide.y + 150, -30, 0);
    expect(osA.rect).toMatchObject({ x: wide.x - 30, width: wide.width + 30 });
    // Dragged far right, the left edge stops at the minimum width.
    const before = { ...osA.rect };
    await dragBy(s, osA, before.x + 1, before.y + 150, 1000, 0);
    expect(osA.rect.width).toBeGreaterThan(100);
    expect(osA.rect.width).toBeLessThan(before.width);
    expect(osA.rect.x + osA.rect.width).toBe(before.x + before.width);
    // The bottom edge.
    const low = { ...osA.rect };
    await dragBy(s, osA, low.x + 100, low.y + low.height - 1, 0, 25);
    expect(osA.rect).toMatchObject({ y: low.y, height: low.height + 25, width: low.width });
  } finally {
    s.dispose();
  }
});

test("a window Yore resizes draws at its new size in the same pump, and keeps it", async () => {
  const s = standalone();
  try {
    const { win: a, os: osA } = await placedAt(s, "Alpha", 300, 200, { width: 400, height: 300 });
    for (let step = 1; step <= 4; step++) {
      const presents = osA.presents;
      const frame = a.frame();
      a.setGeometry({ width: frame.width + 16, height: frame.height + 12 });
      s.host.pump();
      // One pump: the OS window took the size, and the frame was drawn at it
      // (a frame drawn against the old geometry is refused, not presented).
      expect(osA.rect).toMatchObject({ width: 400 + 16 * step, height: 300 + 12 * step });
      expect(osA.presents).toBe(presents + 1);
      expect(a.frame()).toMatchObject({ width: 400 + 16 * step, height: 300 + 12 * step });
    }
  } finally {
    s.dispose();
  }
});

test("a pump says whether it had something to do, so the run loop knows when to wait", async () => {
  const s = standalone();
  try {
    const { win: a, os: osA } = await placedAt(s, "Alpha", 300, 200, { width: 400, height: 300 });
    await s.settle();
    // Nothing changed and no input: the loop may wait for input.
    expect(s.host.pump()).toBe(false);
    // An OS event is something to do, and so is a frame to draw.
    pointerAt(s, osA, 2, 350, 260);
    expect(s.host.pump()).toBe(true);
    await s.settle();
    expect(s.host.pump()).toBe(false);
    const presents = osA.presents;
    a.setGeometry({ width: 420 });
    expect(s.host.pump()).toBe(true);
    expect(osA.presents).toBe(presents + 1);
    expect(s.host.pump()).toBe(false);
    // A window off screen draws nothing, however much changed: nothing to
    // hurry for.
    osA.onScreen = false;
    a.setGeometry({ width: 440 });
    expect(s.host.pump()).toBe(false);
    expect(osA.presents).toBe(presents + 1);
  } finally {
    s.dispose();
  }
});

/** A 4×4 opaque PNG: a mask that draws. */
function maskPng(): Uint8Array {
  const surface = kit.MakeSurface(4, 4);
  if (!surface) throw new Error("no surface");
  surface.getCanvas().clear(kit.BLACK);
  const image = surface.makeImageSnapshot();
  const bytes = image.encodeToBytes();
  image.delete();
  surface.dispose();
  if (!bytes) throw new Error("no PNG");
  return bytes;
}

test("a window shows once its first frame is complete: hidden while its masks load", async () => {
  const reads = new Map<string, (bytes: Uint8Array) => void>();
  const s = standalone({
    read: (path) =>
      new Promise((resolve) => {
        reads.set(path, resolve);
      }),
  });
  try {
    await s.mount("Masks", { body: new Box().w(24).h(24).flexNone().mask("probe.png") });
    await s.settle();
    const os = s.native.windows.find((each) => each.title === "Masks");
    if (!os) throw new Error("no OS window");
    // Shown by Yore, held back by the renderer: the OS window waits, and
    // the run loop keeps taking turns for it.
    expect(os.onScreen).toBe(false);
    expect(os.presents).toBe(0);
    expect(s.host.pending()).toBe(true);
    // The read starts from the mask jobs' queue.
    for (let i = 0; i < 10 && !reads.size; i++) await Bun.sleep(0);
    expect(reads.size).toBe(1);
    for (const resolve of reads.values()) resolve(maskPng());
    reads.clear();
    await s.settle();
    expect(os.onScreen).toBe(true);
    expect(os.presents).toBeGreaterThan(0);
  } finally {
    s.dispose();
  }
});

test("a window hidden while its first frame is held leaves the run loop idle", async () => {
  const s = standalone({ read: () => new Promise(() => {}) });
  try {
    const win = await s.mount("Masks", {
      body: new Box().w(24).h(24).flexNone().mask("probe.png"),
    });
    await s.settle();
    expect(s.host.pending()).toBe(true);
    win.visible(false);
    await s.settle();
    s.host.pump();
    expect(s.host.pending()).toBe(false);
    const os = s.native.windows.find((each) => each.title === "Masks");
    expect(os?.onScreen).toBe(false);
  } finally {
    s.dispose();
  }
});

test("pending says, cheaply, whether a pump would have something to do", async () => {
  const s = standalone();
  try {
    const { win: a, os: osA } = await placedAt(s, "Alpha", 300, 200, { width: 400, height: 300 });
    await s.settle();
    s.host.pump();
    expect(s.host.pending()).toBe(false);
    // An OS event waiting is.
    pointerAt(s, osA, 2, 350, 260);
    expect(s.host.pending()).toBe(true);
    expect(s.host.pump()).toBe(true);
    await s.settle();
    s.host.pump();
    expect(s.host.pending()).toBe(false);
    // So is a window invalidated outside a pump (an image landed).
    const tree = s.render.renderer.tree(windowSystem(a).frameId());
    tree.invalidate();
    expect(s.host.pending()).toBe(true);
    expect(s.host.pump()).toBe(true);
    expect(s.host.pending()).toBe(false);
    // A window off screen waits to be shown, not for a pump.
    osA.onScreen = false;
    tree.invalidate();
    expect(s.host.pump()).toBe(false);
    expect(s.host.pending()).toBe(false);
  } finally {
    s.dispose();
  }
});

test("a window whose present found no drawable waits for the OS, not the run loop", async () => {
  const s = standalone();
  try {
    const { win: a, os: osA } = await placedAt(s, "Alpha", 300, 200, { width: 400, height: 300 });
    await s.settle();
    s.host.pump();
    const tree = s.render.renderer.tree(windowSystem(a).frameId());
    const refuse = () => {
      tree.invalidate();
      s.host.pump();
      expect(s.render.wantsDraw()).toBe(false);
    };
    // On screen with no drawable: the present is refused and the frame owed.
    osA.noDrawable = true;
    const presents = osA.presents;
    refuse();
    expect(osA.presents).toBe(presents + 1);
    // The run loop has nothing to hurry for; a pump of its own still tries.
    expect(s.host.pending()).toBe(false);
    s.host.pump();
    expect(osA.presents).toBe(presents + 2);
    // Any OS event for the window wants the owed frame again.
    const events: (() => void)[] = [
      () => {
        const values = new Float64Array(16);
        values.set([2, 0, 50, 60]);
        s.render.input(a, { values, text: "", window: null });
      },
      () => {
        s.render.resized(a, osA.status());
      },
      () => {
        s.render.moved(a);
      },
      () => {
        s.render.exposed(a);
      },
    ];
    for (const event of events) {
      refuse();
      event();
      expect(s.render.wantsDraw()).toBe(true);
    }
    // The host calls `exposed` when the OS shows or restores the window.
    const exposed: Window[] = [];
    const real = s.render.exposed;
    s.render.exposed = (win) => {
      exposed.push(win);
      real(win);
    };
    for (const kind of [31, 32, 33]) s.native.push(osA, kind);
    s.host.pump();
    expect(exposed).toEqual([a, a]);
    // Once the OS has a drawable the owed frame is shown and nothing waits.
    osA.noDrawable = false;
    s.native.push(osA, 32);
    const before = osA.presents;
    s.host.pump();
    expect(osA.presents).toBe(before + 1);
    expect(s.render.wantsDraw()).toBe(false);
    expect(s.host.pending()).toBe(false);
  } finally {
    s.dispose();
  }
});

test("a window presents a frame the OS waits for, though nothing in it changed", async () => {
  const s = standalone();
  try {
    const { os } = await placedAt(s, "Alpha", 300, 200, { width: 400, height: 300 });
    await s.settle();
    s.host.pump();
    s.host.pump();
    const before = os.presents;
    s.host.pump();
    expect(os.presents).toBe(before);
    // Wayland gives a window its next size with the frame after this one.
    s.native.push(os, 40);
    s.host.pump();
    expect(os.presents).toBe(before + 1);
    s.host.pump();
    expect(os.presents).toBe(before + 1);
  } finally {
    s.dispose();
  }
});

test("a window in motion draws until it has arrived, with no event to wake it", async () => {
  const s = standalone({ motion: true });
  try {
    const { win: a, os: osA } = await placedAt(s, "Alpha", 600, 300);
    a.motion(["opacity"], 100, "linear");
    s.host.pump();
    a.opacity(0.5);
    s.host.pump();
    // A slow frame: the next one is only drawn if the last one asked for it.
    s.scheduler.advance(40);
    expect(s.render.wantsDraw()).toBe(true);
    const moving = osA.presents;
    s.host.pump();
    expect(osA.presents).toBe(moving + 1);
    s.scheduler.advance(80);
    expect(s.render.wantsDraw()).toBe(true);
    s.host.pump();
    // The frame of where it ends is drawn, and then it rests.
    expect(osA.presents).toBe(moving + 2);
    expect(s.render.wantsDraw()).toBe(false);
    s.scheduler.advance(80);
    s.host.pump();
    expect(osA.presents).toBe(moving + 2);
  } finally {
    s.dispose();
  }
});

test("a popup whose present found no drawable waits for the OS, not the run loop", async () => {
  const s = standalone();
  try {
    const { os: osA } = await placedAt(s, "Alpha", 600, 300);
    s.native.push(osA, 2, { 2: 100, 3: 60, 8: 0 });
    await s.settle();
    openContextMenu(
      100,
      60,
      new Menu("Context").add(new Menu("First")).add(new Menu("Second")),
      s.environment,
    );
    await s.settle();
    const [menu] = popups(s, "menu");
    if (!menu) throw new Error("no menu window");
    s.host.pump();
    menu.noDrawable = true;
    // The pointer moving onto a row repaints the menu; its present is refused.
    const presents = menu.presents;
    s.native.push(menu, 2, { 2: menu.rect.width / 2, 3: 8, 4: 0, 8: 0 });
    s.host.pump();
    expect(menu.presents).toBeGreaterThan(presents);
    expect(s.render.wantsDraw()).toBe(false);
    expect(s.host.pending()).toBe(false);
  } finally {
    s.dispose();
  }
});

test("a frame gesture saves the place and size the window reopens at", async () => {
  const s = standalone();
  try {
    const { win: a, os: osA } = await placedAt(s, "Alpha", 300, 200, {
      width: 400,
      height: 300,
      instanceKey: "alpha",
    });
    const last = () => s.saved.at(-1);
    const at = titlebarPoint(a, osA);
    await dragBy(s, osA, at.x, at.y, 50, 30);
    expect(last()).toEqual({ left: 350, top: 230, width: 400, height: 300 });
    // Pushed against the display's top: it does not move, and what is saved
    // is still where it is.
    a.setGeometry({ top: 0 });
    await s.settle();
    const top = titlebarPoint(a, osA);
    await dragBy(s, osA, top.x, top.y, 0, -50);
    expect(osA.rect.y).toBe(USABLE.y);
    expect(last()).toMatchObject({ left: 350, top: 0 });
    // The right edge: the place stays, the size is saved.
    await dragBy(s, osA, osA.rect.x + osA.rect.width - 1, osA.rect.y + 150, 40, 0);
    expect(last()).toEqual({ left: 350, top: 0, width: 440, height: 300 });
  } finally {
    s.dispose();
  }
});

test("a window with a sheet open still drags, its sheet with it, and does not resize", async () => {
  const s = standalone();
  try {
    const { win: a, os: osA } = await placedAt(s, "Alpha", 300, 200, { width: 400, height: 300 });
    const answered = alertDialog("Save changes?", { title: "Sheet", parent: a });
    for (let i = 0; i < 6; i++) await s.settle(100);
    const osSheet = s.native.windows.find((each) => each.title === "Sheet");
    if (!osSheet) throw new Error("no sheet window");
    const start = { ...osA.rect };
    // Its edges do not resize it: the right one (under the sheet's dim), and
    // the top one, which is its titlebar's edge, drags it instead.
    await dragBy(s, osA, start.x + start.width - 1, start.y + 250, 40, 0);
    expect(osA.rect).toEqual(start);
    await dragBy(s, osA, start.x + 200, start.y + 1, 0, -40);
    expect(osA.rect).toEqual({ ...start, y: start.y - 40 });
    // Its titlebar moves it, the sheet still hung under the titlebar.
    const at = titlebarPoint(a, osA);
    await dragBy(s, osA, at.x, at.y, 60, 30);
    expect(osA.rect).toMatchObject({ x: start.x + 60, y: start.y - 10, width: start.width });
    expect(osA.rect.height).toBe(start.height);
    for (let i = 0; i < 3; i++) await s.settle(50);
    expect(osSheet.rect.y).toBe(osA.rect.y + windowTitlebarHeight(requiredFrame(a)));
    s.native.push(osSheet, 6, { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 });
    s.native.push(osSheet, 7, { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 });
    for (let i = 0; i < 8; i++) await s.settle(100);
    await answered;
  } finally {
    s.dispose();
  }
});

test("a window that cannot resize refuses an edge drag, and still moves", async () => {
  const s = standalone();
  try {
    const { win: a, os: osA } = await placedAt(s, "Fixed", 300, 200, { noResize: true });
    const start = { ...osA.rect };
    await dragBy(s, osA, start.x + start.width - 1, start.y + start.height / 2, 40, 0);
    await dragBy(s, osA, start.x + 1, start.y + start.height / 2, -40, 0);
    expect(osA.rect).toEqual(start);
    const at = titlebarPoint(a, osA);
    await dragBy(s, osA, at.x, at.y, 30, 20);
    expect(osA.rect).toMatchObject({ x: start.x + 30, y: start.y + 20, width: start.width });
  } finally {
    s.dispose();
  }
});

test("the OS's hit regions are read again when the frame changes, not every pump", async () => {
  const s = standalone({ osFrameGestures: true });
  try {
    const a = await s.mount("Alpha");
    await s.settle();
    const [osA] = s.native.windows;
    if (!osA) throw new Error("no OS window");
    // Each reading of the regions measures the frame.
    const frame = windowFrameNode(a);
    const measure = frame.measureLayout.bind(frame);
    let reads = 0;
    frame.measureLayout = () => {
      reads++;
      return measure();
    };
    for (let i = 0; i < 10; i++) s.host.pump();
    expect(reads).toBe(0);
    // A resize changes them.
    a.setGeometry({ width: 300 });
    await s.settle();
    expect(reads).toBeGreaterThan(0);
    expect(osA.regions).toEqual(frameHitRegions(a));
  } finally {
    s.dispose();
  }
});

test("a window the OS zooms draws at the size it has until the OS gives it another", async () => {
  const s = standalone({ osFrameGestures: true });
  try {
    const a = await s.mount("Alpha");
    await s.settle();
    const [os] = s.native.windows;
    if (!os) throw new Error("no OS window");
    const small = { width: a.frame().width, height: a.frame().height };
    const size = () => ({ width: a.frame().width, height: a.frame().height });
    const zoomed = { width: 1200, height: 700 };
    const resized = async (next: typeof small) => {
      os.rect = { ...os.rect, ...next };
      os.revision++;
      await s.settle();
    };
    // Its own Maximize button: the OS has not answered.
    toggleMaximize(a);
    await s.settle();
    expect(windowSystem(a).frameState().maximized).toBe(true);
    expect({ frame: size(), os: os.rect }).toMatchObject({ frame: small, os: small });
    await resized(zoomed);
    expect(size()).toEqual(zoomed);
    // And back: not at the size it remembers before the window has it.
    toggleMaximize(a);
    await s.settle();
    expect(windowSystem(a).frameState().maximized).toBe(false);
    expect({ frame: size(), os: os.rect }).toMatchObject({ frame: zoomed, os: zoomed });
    await resized(small);
    expect(size()).toEqual(small);
  } finally {
    s.dispose();
  }
});

test("a window that cannot resize gets a fixed OS window with no resize regions", async () => {
  const s = standalone({ osFrameGestures: true });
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

test("windows of a group go inactive together, whichever of them had the keyboard", async () => {
  const s = standalone();
  try {
    const lead = await s.mount("Lead", { group: "band" });
    const other = await s.mount("Other", { group: "band" });
    await s.settle();
    const [osLead, osOther] = s.native.windows;
    if (!osLead || !osOther) throw new Error("no OS windows");
    const active = () => [lead, other].map((win) => windowSystem(win).frameState().active);
    s.native.focus(null);
    await s.settle();
    expect(active()).toEqual([false, false]);
    osLead.ops.length = 0;
    osOther.ops.length = 0;
    s.native.focus(osLead);
    await s.settle();
    expect(active()).toEqual([true, true]);
    // The other one only looks active: the keyboard stays where it is.
    expect([...osLead.ops, ...osOther.ops]).not.toContain("focus");
    s.native.focus(null);
    await s.settle();
    expect(active()).toEqual([false, false]);
  } finally {
    s.dispose();
  }
});

test("maximize: Yore's zoom gives the OS window the usable area, and a restore puts it back", async () => {
  const s = standalone();
  try {
    const a = await s.mount("Alpha");
    await s.settle();
    const [osA] = s.native.windows;
    if (!osA) throw new Error("no OS window");
    const before = { ...osA.rect };
    toggleMaximize(a);
    await s.settle(400);
    expect(windowSystem(a).frameState().maximized).toBe(true);
    // A window that is not resizable is not zoomed by the OS.
    expect(osA.ops).not.toContain("maximize");
    expect(osA.rect).toEqual(USABLE);
    expect(a.frame()).toMatchObject({ width: USABLE.width, height: USABLE.height });
    toggleMaximize(a);
    await s.settle(400);
    expect(windowSystem(a).frameState().maximized).toBe(false);
    expect(osA.ops).not.toContain("restore");
    expect(osA.rect).toEqual(before);
  } finally {
    s.dispose();
  }
});

test("maximize: the OS animates Yore's zoom, and each step is drawn at the size it gives the window", async () => {
  const s = standalone();
  try {
    const a = await s.mount("Alpha");
    await s.settle();
    const [osA] = s.native.windows;
    if (!osA) throw new Error("no OS window");
    const before = { ...osA.rect };
    osA.rectAnimates = true;
    const rects = () => osA.ops.filter((op) => op.startsWith("rect ")).length;
    const placed = rects();

    toggleMaximize(a);
    await s.settle(60);
    expect(osA.ops).toContain(
      `animate rect ${String(USABLE.x)},${String(USABLE.y)} ${String(USABLE.width)}x${String(USABLE.height)}`,
    );
    // Nothing is drawn into the window before the OS moves it: Yore's frame
    // is already the zoomed one, and the window is not.
    const asked = osA.presents;
    await s.settle(60);
    expect(osA.presents).toBe(asked);
    expect(osA.rect).toEqual(before);

    // Each step: the frame takes the step's size and one frame is drawn.
    osA.osStep(before, 0.5);
    s.native.push(osA, 28, { 2: osA.rect.x, 3: osA.rect.y });
    s.native.push(osA, 12);
    await s.settle(60);
    expect(a.frame()).toMatchObject({ width: osA.rect.width, height: osA.rect.height });
    expect(osA.presents).toBeGreaterThan(asked);
    osA.osStep(before, 1);
    s.native.push(osA, 28, { 2: osA.rect.x, 3: osA.rect.y });
    s.native.push(osA, 12);
    await s.settle(60);
    expect(osA.rect).toEqual(USABLE);
    expect(a.frame()).toMatchObject({ width: USABLE.width, height: USABLE.height });
    // The window is there: Yore asks for nothing more.
    expect(osA.ops.filter((op) => op.startsWith("animate rect"))).toHaveLength(1);
    expect(rects()).toBe(placed);

    // The way back: Yore's frame stays the window's until the OS shrinks it.
    toggleMaximize(a);
    await s.settle(60);
    expect(osA.ops.at(-1)).toBe(
      `animate rect ${String(before.x)},${String(before.y)} ${String(before.width)}x${String(before.height)}`,
    );
    expect(a.frame()).toMatchObject({ width: USABLE.width, height: USABLE.height });
    osA.osStep(USABLE, 1);
    s.native.push(osA, 28, { 2: osA.rect.x, 3: osA.rect.y });
    s.native.push(osA, 12);
    await s.settle(60);
    expect(osA.rect).toEqual(before);
    expect(a.frame()).toMatchObject({ width: before.width, height: before.height });
    expect(rects()).toBe(placed);
  } finally {
    s.dispose();
  }
});

test("a resize: content that follows its size hears the new size before the frame of that size is drawn", async () => {
  const s = standalone();
  try {
    const a = await s.mount("Alpha");
    const widths: number[] = [];
    const probe = new Box().fill();
    probe.onResize((event) => {
      if (event.id === probe.id) widths.push(event.width);
    });
    a.child(probe);
    await s.settle();
    const [osA] = s.native.windows;
    if (!osA) throw new Error("no OS window");
    const heard = widths.length;
    const frames = osA.presents;

    osA.osResize(osA.rect.width + 120, osA.rect.height);
    s.native.push(osA, 12);
    // One pump, and no JavaScript job boundary: the report is not left to a
    // microtask, where it would reach the content after this frame.
    s.host.pump();
    expect(osA.presents).toBe(frames + 1);
    expect(widths.length).toBe(heard + 1);
    expect(widths.at(-1)).toBe((widths[heard - 1] ?? 0) + 120);
  } finally {
    s.dispose();
  }
});

test("a window the desktop shows nowhere is suspended until it is drawn again", async () => {
  const s = standalone();
  try {
    const win = await s.mount("Alpha");
    await s.settle();
    const [os] = s.native.windows;
    if (!os) throw new Error("no OS window");
    expect(win.isSuspended()).toBe(false);
    s.native.push(os, 41);
    await s.settle();
    // What it is stays the desktop's: nothing is asked of the OS window.
    expect([win.isSuspended(), windowSystem(win).frameState().minimized]).toEqual([true, false]);
    expect(os.ops).not.toContain("minimize");
    s.native.push(os, 40);
    await s.settle();
    expect(win.isSuspended()).toBe(false);
  } finally {
    s.dispose();
  }
});

test("minimize: the window keeps its last frame while the OS shrinks it into the Dock", async () => {
  const s = standalone();
  try {
    const a = await s.mount("Alpha");
    await s.settle();
    const [osA] = s.native.windows;
    if (!osA) throw new Error("no OS window");
    osA.minimizeAnimates = true;
    const shown = osA.presents;

    minimizeWindow(a);
    await s.settle(120);
    expect(osA.ops.filter((op) => op === "minimize")).toHaveLength(1);
    // Still on screen, and nothing was drawn over what it showed: a frame
    // of the minimized window is an empty one.
    expect(osA.onScreen).toBe(true);
    expect(osA.presents).toBe(shown);

    // In the Dock, then back: it draws again.
    osA.onScreen = false;
    s.native.push(osA, 29);
    await s.settle(60);
    osA.onScreen = true;
    s.native.push(osA, 31);
    await s.settle(120);
    expect(windowSystem(a).frameState()).toMatchObject({ minimized: false, visible: true });
    expect(osA.presents).toBeGreaterThan(shown);
  } finally {
    s.dispose();
  }
});

test("maximize: maximized again on its animated way back, it unzooms to where it was, not to the step it had reached", async () => {
  const s = standalone();
  try {
    const a = await s.mount("Alpha");
    await s.settle();
    const [osA] = s.native.windows;
    if (!osA) throw new Error("no OS window");
    const before = { ...osA.rect };
    osA.rectAnimates = true;
    const step = async (from: typeof before, part: number) => {
      osA.osStep(from, part);
      s.native.push(osA, 28, { 2: osA.rect.x, 3: osA.rect.y });
      s.native.push(osA, 12);
      await s.settle(60);
    };

    toggleMaximize(a);
    await s.settle(60);
    await step(before, 1);
    expect(osA.rect).toEqual(USABLE);
    // Half-way back, maximized again.
    toggleMaximize(a);
    await s.settle(60);
    await step(USABLE, 0.5);
    const midway = { ...osA.rect };
    expect(midway.width).toBeGreaterThan(before.width);
    toggleMaximize(a);
    await s.settle(60);
    expect(osA.ops.at(-1)).toBe(
      `animate rect ${String(USABLE.x)},${String(USABLE.y)} ${String(USABLE.width)}x${String(USABLE.height)}`,
    );
    await step(midway, 1);
    expect(osA.rect).toEqual(USABLE);

    // Unmaximized, it goes back to the rect it had before the first zoom.
    toggleMaximize(a);
    await s.settle(60);
    expect(osA.ops.at(-1)).toBe(
      `animate rect ${String(before.x)},${String(before.y)} ${String(before.width)}x${String(before.height)}`,
    );
    await step(USABLE, 1);
    expect(osA.rect).toEqual(before);
    expect(a.frame()).toMatchObject({ width: before.width, height: before.height });
  } finally {
    s.dispose();
  }
});

test("maximize: a size asked for while the OS animates the zoom ends the animation there", async () => {
  const s = standalone();
  try {
    const a = await s.mount("Alpha");
    await s.settle();
    const [osA] = s.native.windows;
    if (!osA) throw new Error("no OS window");
    const before = { ...osA.rect };
    osA.rectAnimates = true;
    const step = async (from: typeof before, part: number) => {
      osA.osStep(from, part);
      s.native.push(osA, 28, { 2: osA.rect.x, 3: osA.rect.y });
      s.native.push(osA, 12);
      await s.settle(60);
    };

    toggleMaximize(a);
    await s.settle(60);
    await step(before, 1);
    toggleMaximize(a);
    await s.settle(60);
    await step(USABLE, 0.5);
    // The frame is given a size of its own on the way back: the OS window
    // takes it at once, and the animation is over.
    a.setGeometry({ width: 300, height: 200 });
    await s.settle(60);
    expect(osA.ops.at(-1)).toMatch(/^rect .* 300x200$/);
    expect(osA.animatingTo).toBeNull();
    expect(osA.rect).toMatchObject({ width: 300, height: 200 });
    // Maximized and back again, that size is the one it returns to.
    const asked = { ...osA.rect };
    toggleMaximize(a);
    await s.settle(60);
    await step(asked, 1);
    toggleMaximize(a);
    await s.settle(60);
    await step(USABLE, 1);
    expect(osA.rect).toEqual(asked);
    expect(a.frame()).toMatchObject({ width: 300, height: 200 });
  } finally {
    s.dispose();
  }
});

test("maximize: a zoom that only moves the window draws at once, with no step to wait for", async () => {
  const s = standalone();
  try {
    const a = await s.mount("Alpha");
    await s.settle();
    const [osA] = s.native.windows;
    if (!osA) throw new Error("no OS window");
    // Already the usable area's size, somewhere else.
    a.setGeometry({ width: USABLE.width, height: USABLE.height });
    await s.settle(60);
    expect(osA.rect).toMatchObject({ width: USABLE.width, height: USABLE.height });
    osA.rectAnimates = true;
    const frames = osA.presents;
    const asked = osA.ops.length;
    toggleMaximize(a);
    await s.settle(60);
    expect(osA.ops.slice(asked).some((op) => op.startsWith("animate rect "))).toBe(true);
    // The maximized frame is drawn before any step: the OS only moves it.
    expect(osA.presents).toBeGreaterThan(frames);
  } finally {
    s.dispose();
  }
});

test("a resize: a size handler that throws is reported, and the other windows and handlers go on", async () => {
  const s = standalone();
  const reported: unknown[] = [];
  const report = globalThis.reportError;
  globalThis.reportError = (error: unknown) => {
    reported.push(error);
  };
  try {
    const a = await s.mount("Alpha");
    await s.mount("Beta");
    const widths: number[] = [];
    const thrower = new Box().fill();
    thrower.onResize((event) => {
      if (event.id === thrower.id) throw new Error("size handler failed");
    });
    const probe = new Box().fill();
    probe.onResize((event) => {
      if (event.id === probe.id) widths.push(event.width);
    });
    a.child(thrower).child(probe);
    await s.settle();
    const [osA, osB] = s.native.windows;
    if (!osA || !osB) throw new Error("no OS windows");
    const heard = widths.length;
    const failures = reported.length;
    const framesB = osB.presents;

    osA.osResize(osA.rect.width + 120, osA.rect.height);
    osB.osResize(osB.rect.width + 40, osB.rect.height);
    s.native.push(osA, 12);
    s.native.push(osB, 12);
    expect(() => s.host.pump()).not.toThrow();
    expect(reported.length).toBeGreaterThan(failures);
    expect(String(reported.at(-1))).toContain("size handler failed");
    // The handler after it heard its size, and the other window drew.
    expect(widths.length).toBe(heard + 1);
    expect(osB.presents).toBeGreaterThan(framesB);
  } finally {
    globalThis.reportError = report;
    s.dispose();
  }
});

test("a resize: a size handler that closes its own window ends that window's draw", async () => {
  const s = standalone();
  try {
    const a = await s.mount("Alpha");
    await s.mount("Beta");
    const probe = new Box().fill();
    let closing = false;
    probe.onResize((event) => {
      if (closing && event.id === probe.id) a.dispose();
    });
    a.child(probe);
    await s.settle();
    const [osA, osB] = s.native.windows;
    if (!osA || !osB) throw new Error("no OS windows");
    const framesB = osB.presents;
    closing = true;
    osA.osResize(osA.rect.width + 120, osA.rect.height);
    osB.osResize(osB.rect.width + 40, osB.rect.height);
    s.native.push(osA, 12);
    s.native.push(osB, 12);
    expect(() => s.host.pump()).not.toThrow();
    expect(osB.presents).toBeGreaterThan(framesB);
  } finally {
    s.dispose();
  }
});

test("maximize and Tile when the OS resizes: Yore's zoom is the OS window's, and the OS's is Yore's", async () => {
  const s = standalone({ osFrameGestures: true });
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
    // Yore's restore: the OS unzooms its window back where it was.
    toggleMaximize(a);
    await s.settle(400);
    expect(windowSystem(a).frameState().maximized).toBe(false);
    expect(osA.ops.filter((op) => op === "restore")).toHaveLength(1);
    // Its size is the OS's to change: Yore asks for none and keeps the frame.
    expect(osA.rect).toEqual(USABLE);
    expect(a.frame()).toMatchObject({ width: USABLE.width, height: USABLE.height });
    osA.rect = { ...before };
    osA.osResize(before.width, before.height);
    s.native.push(osA, 28, { 2: before.x, 3: before.y });
    await s.settle(400);
    expect(a.frame()).toMatchObject({ width: before.width, height: before.height });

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
    // From the whole screen too: the half is Yore's own size, not the OS's.
    toggleMaximize(a);
    await s.settle(400);
    zoom();
    await s.settle(400);
    snapWindow(a, "right");
    await s.settle(400);
    expect(windowSystem(a).frameState().maximized).toBe(false);
    expect(Math.abs(a.frame().width - USABLE.width / 2)).toBeLessThanOrEqual(2);
    expect(Math.abs(osA.rect.x - USABLE.width / 2)).toBeLessThanOrEqual(2);
  } finally {
    s.dispose();
  }
});

test("what fills the screen takes the whole of it, and the window is as before after", async () => {
  const s = standalone({ osFrameGestures: true });
  try {
    const { win: a, os: osA } = await placedAt(s, "Alpha", 600, 300);
    const frame = a.frame();
    const before = { ...osA.rect };
    const menu = openPopover(
      {
        anchor: { left: 20, right: 60, top: 40, bottom: 50 },
        content: new Text("Open"),
        band: "menu",
      },
      s.environment,
    );
    await s.settle();
    const [popup] = popups(s, "menu");
    if (!popup) throw new Error("no popover window");
    const asked = () => osA.ops.filter((op) => op.endsWith("full screen"));

    const sizes: number[] = [];
    const show = new Surface({ layer: "presentation" }).fixed();
    show.onResize(({ width }) => {
      sizes.push(width);
    });
    show.open(s.environment);
    await s.settle();
    expect(asked()).toEqual(["full screen"]);
    osA.osResize(1920, 1080);
    await s.settle();
    expect(sizes.at(-1)).toBe(1920);
    expect(popup.onScreen).toBe(false);
    // Nothing of the frame under it takes a press.
    expect(osA.regions).toEqual([]);
    // The window keeps its size, and so what is saved of it.
    expect(a.frame()).toEqual(frame);

    show.close();
    await s.settle();
    expect(asked()).toEqual(["full screen", "no full screen"]);
    osA.osResize(before.width, before.height);
    await s.settle();
    expect(a.frame()).toEqual(frame);
    expect(osA.rect).toMatchObject({ width: before.width, height: before.height });
    expect(osA.regions).toEqual(frameHitRegions(a));
    expect(popup.onScreen).toBe(true);
    menu.close();
    // It is resized again as ever.
    osA.osResize(400, 300);
    await s.settle();
    expect(a.frame()).toMatchObject({ width: 400, height: 300 });
  } finally {
    s.dispose();
  }
});

test("a palette left open closes when the app goes to the background", async () => {
  const s = standalone();
  try {
    const win = await s.mount("Alpha");
    await s.settle();
    const [os] = s.native.windows;
    if (!os) throw new Error("no OS window");
    s.native.focus(os);
    await s.settle();
    win.openCommandPalette();
    await s.settle();
    expect(s.native.windows.length).toBe(2);
    Object.assign(s.native.appStatus, { active: false });
    s.native.push(os, 10);
    await s.settle(400);
    expect(s.native.windows.filter((each) => !each.disposed)).toHaveLength(1);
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

test("a dialog the host makes the key window takes typed text", async () => {
  const s = standalone();
  try {
    const a = await s.mount("Alpha");
    s.system.bringToFront(a);
    await s.settle();
    const answer = promptDialog("Name?", { title: "Prompt" });
    for (let i = 0; i < 6; i++) await s.settle(100);
    const osPrompt = s.native.windows.find((each) => each.title === "Prompt");
    if (!osPrompt) throw new Error("no prompt window");
    expect(osPrompt.ops).toContain("focus");
    // Typed text reaches the dialog's field (its window holds the focus).
    s.native.push(osPrompt, 8, {}, "Ada");
    await s.settle();
    s.native.push(osPrompt, 6, { 6: 13, 7: 40, 8: 0, 9: 0, 13: 0, 14: 0 });
    s.native.push(osPrompt, 7, { 6: 13, 7: 40, 8: 0, 9: 0, 13: 0, 14: 0 });
    for (let i = 0; i < 6; i++) await s.settle(100);
    expect(await answer).toBe("Ada");
  } finally {
    s.dispose();
  }
});

test("a canvas holds the mouse in place and reads its travel, until the window or the user lets it go", async () => {
  const s = standalone();
  try {
    const { win, os } = await placedAt(s, "Guest", 100, 100, { width: 400, height: 300 });
    const screen = new Canvas(200, 100).width(200).height(100);
    win.child(screen);
    const locks: boolean[] = [];
    const moves: Array<readonly number[]> = [];
    screen.onPointerLockChange((locked) => {
      locks.push(locked);
    });
    screen.onPointer((p) => {
      if (p.phase === "move") moves.push([p.clientX, p.clientY, p.movementX, p.movementY]);
    });
    await s.settle();
    const at = screen.measure();
    const x = at.left + 50;
    const y = at.top + 40;
    const move = (dx: number, dy: number) => {
      s.native.push(os, 2, { 2: x + dx, 3: y + dy, 6: dx, 7: dy, 8: 0 });
    };
    move(0, 0);
    await s.settle();
    screen.requestPointerLock();
    await s.settle();
    expect(locks).toEqual([true]);
    expect(os.ops.filter((op) => op.startsWith("relative"))).toEqual(["relative true"]);
    moves.length = 0;
    // Further than the window is wide: still the canvas's.
    move(900, -700);
    move(900, 3);
    await s.settle();
    expect(moves).toEqual([
      [x, y, 900, -700],
      [x, y, 900, 3],
    ]);

    // Escape is the way out, and not the guest's key.
    const escape = { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 };
    let keys = 0;
    win.onKey(() => {
      keys++;
      return false;
    });
    s.native.push(os, 6, escape);
    await s.settle();
    expect(locks).toEqual([true, false]);
    expect(keys).toBe(0);
    s.native.push(os, 6, escape);
    await s.settle();
    expect(keys).toBe(1);

    // The keyboard goes to another window.
    screen.requestPointerLock();
    await s.settle();
    s.native.push(os, 10);
    await s.settle();
    expect(locks).toEqual([true, false, true, false]);

    screen.requestPointerLock();
    await s.settle();
    void win.close();
    await s.settle();
    expect(os.ops.filter((op) => op.startsWith("relative")).at(-1)).toBe("relative false");
  } finally {
    s.dispose();
  }
});

test("a held mouse is let go when a menu opens over it, and when its window is minimized or hidden", async () => {
  const s = standalone();
  try {
    const { win, os } = await placedAt(s, "Guest", 100, 100, { width: 400, height: 300 });
    const screen = new Canvas(200, 100).width(200).height(100);
    win.child(screen);
    const locks: boolean[] = [];
    screen.onPointerLockChange((locked) => {
      locks.push(locked);
    });
    const take = async () => {
      locks.length = 0;
      screen.requestPointerLock();
      await s.settle();
      expect(locks).toEqual([true]);
    };
    const relative = () => os.ops.filter((op) => op.startsWith("relative")).at(-1);
    await s.settle();

    // Its window system need not say that the menu took the keyboard.
    await take();
    s.native.push(os, 2, { 2: 100, 3: 60, 8: 0 });
    openContextMenu(100, 60, new Menu("Context").add(new Menu("First")), s.environment);
    await s.settle();
    expect(popups(s, "menu")).toHaveLength(1);
    expect(locks).toEqual([true, false]);
    expect(relative()).toBe("relative false");
    closeAllMenus(s.environment);
    await s.settle();

    await take();
    minimizeWindow(win);
    await s.settle(600);
    expect(locks).toEqual([true, false]);
    // Let go before the window goes, not after.
    expect(os.ops.lastIndexOf("relative false")).toBeLessThan(os.ops.lastIndexOf("minimize"));
    s.native.push(os, 31);
    await s.settle(600);

    // The OS minimizes it.
    await take();
    s.native.push(os, 29);
    await s.settle(600);
    expect(locks).toEqual([true, false]);
    s.native.push(os, 31);
    await s.settle(600);

    await take();
    hideSingleWindow(win);
    await s.settle(600);
    expect(locks).toEqual([true, false]);
    expect(relative()).toBe("relative false");
  } finally {
    s.dispose();
  }
});

// ── Menus, popovers and tooltips: popup windows of their own ──

/** `win`'s frame options (its titlebar's height, for one). */
function requiredFrame(win: Window) {
  const frame = widgetKernel(windowFrameNode(win)).state.content.windowFrame;
  if (!frame) throw new Error("no window frame");
  return frame;
}

/** The live popup OS windows of `kind`. */
function popups(s: ReturnType<typeof standalone>, kind: "menu" | "tooltip") {
  return s.native.windows.filter((each) => each.options.kind === kind && !each.disposed);
}

/** `win` placed at (left, top) on the desktop, and made the key window. */
async function placedAt(
  s: ReturnType<typeof standalone>,
  title: string,
  left: number,
  top: number,
  extra: Record<string, unknown> = {},
) {
  const win = await s.mount(title, extra);
  await s.settle();
  win.setGeometry({ left, top });
  s.system.bringToFront(win);
  await s.settle();
  const os = s.native.windows.find((each) => each.title === title);
  if (!os) throw new Error("no OS window");
  return { win, os };
}

test("a context menu opens in a popup window of the window it was opened from", async () => {
  const s = standalone();
  try {
    await placedAt(s, "Beta", 100, 100);
    const { win: a, os: osA } = await placedAt(s, "Alpha", 600, 300);
    // The pointer that opens it is over Alpha: the menu is Alpha's.
    s.native.push(osA, 2, { 2: 100, 3: 60, 8: 0 });
    await s.settle();
    let picked = 0;
    openContextMenu(
      100,
      60,
      new Menu("Context").add(
        new Menu("First").onClick(() => {
          picked++;
        }),
      ),
      s.environment,
    );
    await s.settle();
    const [menu] = popups(s, "menu");
    if (!menu) throw new Error("no menu window");
    expect(menu.options).toMatchObject({
      kind: "menu",
      borderless: true,
      parent: s.native.handleOf(osA),
      offset: { x: 100, y: 60 },
    });
    expect(menu.ops).toContain("show");
    // The popup took the keyboard (the OS's focus moves to a popup menu);
    // its owner keeps the active look, and the menu stays open.
    expect(windowSystem(a).frameState().active).toBe(true);
    expect(menu.disposed).toBe(false);
    // The menu is drawn in its own window, not over Alpha.
    expect(menu.presents).toBeGreaterThan(0);
    // A click in the popup window, in its own coordinates, lands on its row.
    const { width, height } = menu.rect;
    expect(width / 2).toBeLessThan(100);
    s.native.push(menu, 3, { 2: width / 2, 3: height / 2, 4: 1, 8: 0 });
    s.native.push(menu, 4, { 2: width / 2, 3: height / 2, 4: 1, 8: 0 });
    await s.settle(300);
    expect(picked).toBe(1);
    expect(menu.disposed).toBe(true);
  } finally {
    s.dispose();
  }
});

test("a press outside the menu, or Escape, dismisses it and its window", async () => {
  const s = standalone();
  try {
    const { os: osA } = await placedAt(s, "Alpha", 600, 300);
    s.native.push(osA, 2, { 2: 10, 3: 10, 8: 0 });
    await s.settle();
    openContextMenu(20, 20, new Menu("Context").add(new Menu("First")), s.environment);
    await s.settle();
    const [first] = popups(s, "menu");
    if (!first) throw new Error("no menu window");
    s.native.push(osA, 3, { 2: 200, 3: 100, 4: 1, 8: 0 });
    s.native.push(osA, 4, { 2: 200, 3: 100, 4: 1, 8: 0 });
    await s.settle(300);
    expect(first.disposed).toBe(true);

    openContextMenu(20, 20, new Menu("Context").add(new Menu("First")), s.environment);
    await s.settle();
    const [second] = popups(s, "menu");
    if (!second) throw new Error("no menu window");
    // The popup holds the keyboard: Escape arrives there.
    s.native.push(second, 6, { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 });
    s.native.push(second, 7, { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 });
    await s.settle(300);
    expect(second.disposed).toBe(true);
  } finally {
    s.dispose();
  }
});

test("a menu past its window's edge stays there while the display has room", async () => {
  const s = standalone();
  try {
    const { os: osA } = await placedAt(s, "Alpha", 600, 300);
    s.native.push(osA, 2, { 2: 230, 3: 10, 8: 0 });
    await s.settle();
    openContextMenu(230, 10, new Menu("Context").add(new Menu("A longer item")), s.environment);
    await s.settle();
    const [menu] = popups(s, "menu");
    if (!menu) throw new Error("no menu window");
    // Wider than the 10 px left of a 240 px window: it runs past the
    // window's edge, not flipped back inside it.
    expect(menu.rect.width).toBeGreaterThan(10);
    expect(menu.options.offset).toEqual({ x: 230, y: 10 });
  } finally {
    s.dispose();
  }
});

test("a menu that would leave the display flips onto it, whatever the window", async () => {
  const s = standalone();
  try {
    // Alpha's right edge is the display's.
    const { os: osA } = await placedAt(s, "Alpha", USABLE.width - 240, 300);
    s.native.push(osA, 2, { 2: 230, 3: 10, 8: 0 });
    await s.settle();
    openContextMenu(230, 10, new Menu("Context").add(new Menu("A longer item")), s.environment);
    await s.settle();
    const [menu] = popups(s, "menu");
    if (!menu) throw new Error("no menu window");
    const width = menu.rect.width;
    // Flipped to the left of the point, on the display.
    expect(menu.options.offset).toEqual({ x: 230 - width, y: 10 });
    expect(osA.rect.x + 230 - width + width).toBeLessThanOrEqual(USABLE.x + USABLE.width);
  } finally {
    s.dispose();
  }
});

test("a menu is no longer than the desktop leaves room for, and scrolls", async () => {
  let room: { width: number; height: number } | null = null;
  const s = standalone({ popupRoom: () => room });
  try {
    const { os } = await placedAt(s, "Alpha", 0, 0);
    s.native.push(os, 2, { 2: 20, 3: 10, 8: 0 });
    await s.settle();
    const heightIn = async (given: typeof room) => {
      room = given;
      const menu = new Menu("Context");
      for (let i = 0; i < 60; i++) menu.add(new Menu(`Item ${String(i)}`));
      openContextMenu(20, 10, menu, s.environment);
      await s.settle();
      const [shown] = popups(s, "menu");
      if (!shown) throw new Error("no menu window");
      const { height } = shown.rect;
      closeAllMenus(s.environment);
      await s.settle(300);
      return height;
    };
    // Unknown (another desktop): as the OS says.
    expect(await heightIn(null)).toBeGreaterThan(400);
    expect(await heightIn({ width: 1440, height: 400 })).toBeLessThanOrEqual(400);
  } finally {
    s.dispose();
  }
});

test("the room for a menu says how long it may be, not where it opens", async () => {
  const s = standalone({ popupRoom: () => ({ width: 1440, height: 400 }) });
  try {
    const { os } = await placedAt(s, "Alpha", 0, 0);
    os.display = {
      bounds: { x: 0, y: 0, width: 4000, height: 1440 },
      usable: { x: 0, y: 0, width: 4000, height: 1440 },
      scale: 1,
    };
    s.native.push(os, 2, { 2: 20, 3: 10, 8: 0 });
    await s.settle();
    // A larger monitor than the one the room is of.
    openContextMenu(2200, 1000, new Menu("Context").add(new Menu("First")), s.environment);
    await s.settle();
    const [menu] = popups(s, "menu");
    expect(menu?.options.offset).toEqual({ x: 2200, y: 1000 });
  } finally {
    s.dispose();
  }
});

test("a submenu opens beside its row where the desktop moved the menu", async () => {
  const s = standalone({ osFrameGestures: true });
  try {
    const { os } = await placedAt(s, "Alpha", 100, 100);
    s.native.push(os, 2, { 2: 20, 3: 10, 8: 0 });
    await s.settle();
    const submenuAt = async (moved: number) => {
      openContextMenu(
        20,
        110,
        new Menu("Context").add(new Menu("New").add(new Menu("Folder"))),
        s.environment,
      );
      await s.settle();
      const [menu] = popups(s, "menu");
      if (!menu) throw new Error("no menu window");
      if (moved) s.native.push(menu, 28, { 2: 20, 3: 110 - moved });
      await s.settle();
      // Into the submenu by its row.
      s.native.push(menu, 6, { 6: 0x40000051, 7: 81, 8: 0, 9: 0, 13: 0, 14: 0 });
      s.native.push(menu, 6, { 6: 0x4000004f, 7: 79, 8: 0, 9: 0, 13: 0, 14: 0 });
      await s.settle(300);
      const offset = popups(s, "menu")[1]?.options.offset;
      if (!offset) throw new Error("no submenu window");
      closeAllMenus(s.environment);
      await s.settle(300);
      return offset;
    };
    const { x, y } = await submenuAt(0);
    expect(await submenuAt(60)).toEqual({ x, y: y - 60 });
  } finally {
    s.dispose();
  }
});

test("a popover past the display's left edge is kept on the display", async () => {
  const s = standalone();
  try {
    // Alpha hangs 100 px off the display's left edge.
    const { os: osA } = await placedAt(s, "Alpha", -100, 300);
    expect(osA.rect.x).toBe(USABLE.x - 100);
    s.native.push(osA, 2, { 2: 50, 3: 30, 8: 0 });
    await s.settle();
    openPopover(
      { anchor: { left: 50, right: 90, top: 30, bottom: 40 }, content: new Text("Popover") },
      s.environment,
    );
    await s.settle();
    const [popover] = popups(s, "menu");
    if (!popover) throw new Error("no popover window");
    // Not at the anchor's x (50, off the display), but inside the display.
    const offset = popover.options.offset ?? { x: 0, y: 0 };
    expect(osA.rect.x + offset.x).toBeGreaterThanOrEqual(USABLE.x);
    expect(offset.y).toBe(40);
  } finally {
    s.dispose();
  }
});

test("a tooltip opens above its window when the display has room there", async () => {
  const s = standalone();
  try {
    const hint = new Text("Hover me").tooltip("A hint");
    const { os: osA } = await placedAt(s, "Alpha", 600, 300, { body: hint });
    const at = hint.measure();
    s.native.push(osA, 2, { 2: at.left + 4, 3: at.top + 4, 8: 0 });
    for (let i = 0; i < 4; i++) await s.settle(200);
    const [tip] = popups(s, "tooltip");
    if (!tip) throw new Error("no tooltip window");
    expect(tip.options.parent).toBe(s.native.handleOf(osA));
    // Above the anchor, which is near the window's top: above the window.
    const offset = tip.options.offset ?? { x: 0, y: 0 };
    expect(offset.y + tip.rect.height).toBeLessThanOrEqual(at.top);
    expect(offset.y).toBeLessThan(0);
    // The owner keeps its look; a tooltip takes no keyboard.
    expect(tip.ops).not.toContain("focus");
  } finally {
    s.dispose();
  }
});

test("a tooltip at the display's top edge opens below its anchor", async () => {
  const s = standalone();
  try {
    const hint = new Text("Hover me").tooltip("A hint");
    const { os: osA } = await placedAt(s, "Alpha", 600, 0, { body: hint });
    const at = hint.measure();
    s.native.push(osA, 2, { 2: at.left + 4, 3: at.top + 4, 8: 0 });
    for (let i = 0; i < 4; i++) await s.settle(200);
    const [tip] = popups(s, "tooltip");
    if (!tip) throw new Error("no tooltip window");
    const offset = tip.options.offset ?? { x: 0, y: 0 };
    expect(offset.y).toBeGreaterThanOrEqual(at.bottom);
  } finally {
    s.dispose();
  }
});

test("a tooltip lends no keyboard: the key window leaving and coming back is real", async () => {
  const s = standalone();
  try {
    const { os: osB } = await placedAt(s, "Beta", 100, 100);
    const hint = new Text("Hover me").tooltip("A hint");
    const { win: a, os: osA } = await placedAt(s, "Alpha", 600, 300, { body: hint });
    s.native.focus(osA);
    await s.settle();
    const at = hint.measure();
    s.native.push(osA, 2, { 2: at.left + 4, 3: at.top + 4, 8: 0 });
    for (let i = 0; i < 4; i++) await s.settle(200);
    expect(popups(s, "tooltip")).toHaveLength(1);
    // The key window goes to Beta and comes back to Alpha.
    s.native.focus(osB);
    await s.settle();
    s.native.focus(osA);
    await s.settle();
    expect(windowSystem(a).frameState().active).toBe(true);
  } finally {
    s.dispose();
  }
});

test("text input follows the keyboard into a popup menu and back", async () => {
  const s = standalone();
  try {
    const field = new Input();
    const { os: osA } = await placedAt(s, "Alpha", 600, 300, { body: field });
    s.native.focus(osA);
    field.focus();
    await s.settle();
    expect(osA.textInputActive).toBe(true);
    // A popover takes the keyboard (SDL gives a popup menu the keyboard
    // focus): typed text reaches the field only if text input is on there.
    s.native.push(osA, 2, { 2: 20, 3: 40, 8: 0 });
    await s.settle();
    const popover = openPopover(
      { anchor: { left: 20, right: 60, top: 40, bottom: 50 }, content: new Text("Popover") },
      s.environment,
    );
    await s.settle();
    const [window] = popups(s, "menu");
    if (!window) throw new Error("no popover window");
    expect(window.textInputActive).toBe(true);
    expect(osA.textInputActive).toBe(false);
    popover.close();
    await s.settle(300);
    expect(window.disposed).toBe(true);
    expect(osA.textInputActive).toBe(true);
  } finally {
    s.dispose();
  }
});

test("a window's field takes text again once a popup with a field of its own closes", async () => {
  // The Command Palette gives the focus back at once and fades away after it:
  // its own field then loses the focus, and must not turn off the text input
  // the window's field has again.
  const s = standalone();
  try {
    const field = new Input();
    const { win, os } = await placedAt(s, "Alpha", 600, 300, { body: field });
    s.native.focus(os);
    field.focus();
    await s.settle();
    win.openCommandPalette();
    await s.settle();
    const [palette] = popups(s, "menu");
    if (!palette) throw new Error("no palette window");
    expect([os.textInputActive, palette.textInputActive]).toEqual([false, true]);
    s.native.push(palette, 6, { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 });
    s.native.push(palette, 7, { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 });
    await s.settle(300);
    expect(palette.disposed).toBe(true);
    expect(os.textInputActive).toBe(true);
    s.native.push(os, 8, {}, "b");
    await s.settle();
    expect(field.getValue()).toBe("b");
  } finally {
    s.dispose();
  }
});

test("what is typed before the OS hears that a popup closed goes to its window", async () => {
  const s = standalone();
  try {
    const field = new Input();
    const { win, os } = await placedAt(s, "Alpha", 600, 300, { body: field });
    s.native.focus(os);
    field.focus();
    await s.settle();
    win.openCommandPalette();
    await s.settle();
    const [palette] = popups(s, "menu");
    if (!palette) throw new Error("no palette window");
    // Escape and the B key, all sent to the palette's window in one turn.
    s.native.push(palette, 6, { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 });
    s.native.push(palette, 7, { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 });
    s.native.push(palette, 6, { 6: 98, 7: 5, 8: 0, 9: 0, 13: 0, 14: 0 });
    s.native.push(palette, 8, {}, "b");
    s.native.push(palette, 7, { 6: 98, 7: 5, 8: 0, 9: 0, 13: 0, 14: 0 });
    await s.settle(300);
    expect(palette.disposed).toBe(true);
    expect(field.getValue()).toBe("b");
  } finally {
    s.dispose();
  }
});

test("what is typed while the key that closes a popup is handled goes to its window", async () => {
  const escape = { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 };
  const b = { 6: 98, 7: 5, 8: 0, 9: 0, 13: 0, 14: 0 };
  // The B key; and text that has no key of its own, after Escape's release.
  for (const [sent, text] of [
    [
      [
        [7, escape],
        [6, b],
        [8, {}],
        [7, b],
      ],
      "b",
    ],
    [
      [
        [7, escape],
        [8, {}],
      ],
      "é",
    ],
  ] as const) {
    const s = standalone();
    try {
      const field = new Input();
      const { win, os } = await placedAt(s, "Alpha", 600, 300, { body: field });
      s.native.focus(os);
      field.focus();
      await s.settle();
      win.openCommandPalette();
      await s.settle();
      const [palette] = popups(s, "menu");
      if (!palette) throw new Error("no palette window");
      // The palette is still open when these come, and the app reads them after
      // it has closed.
      let pressed = false;
      s.environment.services.keyboard.push(
        "typist",
        (event) => {
          if (event.key === "Escape" && !pressed) {
            pressed = true;
            for (const [kind, fields] of sent)
              s.native.push(palette, kind, fields, kind === 8 ? text : "");
          }
          return false;
        },
        { tier: "first" },
      );
      s.native.push(palette, 6, escape);
      await s.settle(300);
      expect(pressed).toBe(true);
      expect(palette.disposed).toBe(true);
      expect(field.getValue()).toBe(text);
    } finally {
      s.dispose();
    }
  }
});

test("what is typed as a dialog closes goes to the window under it", async () => {
  const escape = { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 };
  const b = { 6: 98, 7: 5, 8: 0, 9: 0, 13: 0, 14: 0 };
  type Sent = readonly (readonly [kind: number, fields: Record<number, number>, text?: string])[];
  const typedB: Sent = [
    [7, escape],
    [6, b],
    [8, {}, "b"],
    [7, b],
  ];
  // While the dialog leaves; just before its window closes, after the app read
  // what waited for it last; and text without a key, once Escape's release went
  // with the window.
  for (const [leaving, late, after, text] of [
    [typedB, [], [], "b"],
    [[], typedB, [], "b"],
    [[], [], [[8, {}, "é"]], "é"],
  ] as readonly (readonly [Sent, Sent, Sent, string])[]) {
    let modal: FakeOsWindow | undefined;
    const s = standalone({
      wrapRender: (render) => ({
        ...render,
        release(win) {
          if (modal && win.label() === "Modal")
            for (const [kind, fields, typed] of late) s.native.push(modal, kind, fields, typed);
          render.release(win);
        },
      }),
    });
    try {
      const field = new Input();
      const { os } = await placedAt(s, "Alpha", 600, 300, { body: field });
      s.native.focus(os);
      field.focus();
      await s.settle();
      const answered = alertDialog("Wait.", { title: "Modal" });
      for (let i = 0; i < 6; i++) await s.settle(100);
      modal = s.native.windows.find((each) => each.title === "Modal");
      if (!modal) throw new Error("no modal window");
      const win = s.host.windows().find((each) => each.label() === "Modal");
      if (!win) throw new Error("no modal");
      s.native.push(modal, 6, escape);
      s.host.pump();
      for (let i = 0; i < 200 && !s.system.isTransientLeaving(win); i++) await Promise.resolve();
      expect(s.system.isTransientLeaving(win)).toBe(true);
      for (const [kind, fields, typed] of leaving) s.native.push(modal, kind, fields, typed);
      s.host.pump();
      for (let i = 0; i < 8; i++) await s.settle(100);
      await answered;
      expect(modal.disposed).toBe(true);
      for (const [kind, fields, typed] of after) s.native.push(os, kind, fields, typed);
      await s.settle(100);
      expect(field.getValue()).toBe(text);
    } finally {
      s.dispose();
    }
  }
});

test("suggestions for a field take the pointer and leave it the keyboard", async () => {
  const s = standalone();
  try {
    const field = new Input();
    const { os } = await placedAt(s, "Alpha", 600, 300, { body: field });
    s.native.focus(os);
    const focus: boolean[] = [];
    field.onFocusChange((focused) => {
      focus.push(focused);
    });
    field.focus();
    await s.settle();
    const type = async (text: string) => {
      s.native.push(os, 8, {}, text);
      await s.settle();
    };
    await type("a");
    expect(field.getValue()).toBe("a");
    const anchor = { left: 20, right: 60, top: 40, bottom: 50 };
    const open = [
      () => openListbox({ anchor: field }, s.environment).rows([new Text("apple")]),
      () => openPopover({ anchor, content: new Text("Hint"), keyboard: "opener" }, s.environment),
    ];
    for (const [index, opened] of open.entries()) {
      s.native.push(os, 2, { 2: 20, 3: 40, 8: 0 });
      const list = opened();
      await s.settle();
      const [window] = popups(s, "menu");
      if (!window) throw new Error("no window for the suggestions");
      expect(window.options.takesKeyboard).toBe(false);
      expect(s.native.key()).toBe(os);
      expect(focus).toEqual([true]);
      expect([os.textInputActive, window.textInputActive]).toEqual([true, false]);
      // Another program has the keyboard: the field does not keep it for the
      // list, as a window does for its menu.
      if (index === open.length - 1) {
        s.native.push(os, 10);
        await s.settle();
        expect(focus).toEqual([true, false]);
      } else await type("b");
      list.close();
      await s.settle(300);
    }
    expect(field.getValue()).toBe("ab");
  } finally {
    s.dispose();
  }
});

// ── An overlay over the whole desktop ──

/** An overlay holding a `width` by `height` panel, as Quick Look's. */
function panelOver(s: ReturnType<typeof standalone>, width: number, height: number) {
  let dismissed = 0;
  const panel = new Box()
    .w(width)
    .h(height)
    .flexNone()
    .shadows([
      { color: rgbColor(0, 0, 0, 0.25), offsetX: 0, offsetY: 24, blur: 64, spread: 0 },
      { color: rgbColor(0, 0, 0, 1), offsetX: 8, offsetY: 8, blur: 0, spread: 0 },
    ]);
  const overlay = new Overlay()
    .backdrop(0.2, 0.4)
    .flexCol()
    .items("center")
    .justify("center")
    .onDismiss(() => {
      dismissed++;
    })
    .child(panel)
    .open(s.environment);
  return { overlay, panel, dismissed: () => dismissed };
}

test("an overlay's panel is a window over the one it was opened from, larger than it", async () => {
  const s = standalone();
  try {
    const { os: osA } = await placedAt(s, "Alpha", 600, 300);
    s.native.focus(osA);
    s.native.push(osA, 2, { 2: 10, 3: 60, 8: 0 });
    await s.settle();
    const { overlay, panel } = panelOver(s, 700, 500);
    await s.settle();
    const [window] = popups(s, "menu");
    if (!window) throw new Error("the panel has no window");
    // In the middle of Alpha (240 by 140), past every edge of it.
    expect(window.rect).toEqual({ x: -230, y: -180, width: 700, height: 500 });
    expect(window.options).toMatchObject({ borderless: true, parent: s.native.handleOf(osA) });
    expect(window.options.seeThrough).toBeUndefined();
    expect(window.presents).toBeGreaterThan(0);
    // What it holds grows: it is in the middle still.
    panel.h(600);
    await s.settle();
    expect(window.rect).toEqual({ x: -230, y: -230, width: 700, height: 600 });
    overlay.close();
    await s.settle();
    expect(window.disposed).toBe(true);
  } finally {
    s.dispose();
  }
});

test("a panel stays on the display, but where the window system sees to that", async () => {
  for (const osFrameGestures of [false, true]) {
    const s = standalone({ osFrameGestures });
    try {
      const { os: osA } = await placedAt(s, "Alpha", 40, 20);
      s.native.push(osA, 2, { 2: 10, 3: 60, 8: 0 });
      await s.settle();
      panelOver(s, 700, 500);
      await s.settle();
      const [window] = popups(s, "menu");
      if (!window) throw new Error("the panel has no window");
      expect({ x: window.rect.x, y: window.rect.y }).toEqual(
        osFrameGestures ? { x: -230, y: -180 } : { x: -40, y: -20 },
      );
    } finally {
      s.dispose();
    }
  }
});

test("a panel's window has its shadow in it where the OS gives it none", async () => {
  const s = standalone({ seeThroughPopups: true });
  try {
    const { os: osA } = await placedAt(s, "Alpha", 600, 300);
    s.native.push(osA, 2, { 2: 10, 3: 60, 8: 0 });
    await s.settle();
    panelOver(s, 700, 500);
    await s.settle();
    const [window] = popups(s, "menu");
    if (!window) throw new Error("the panel has no window");
    expect(window.options.seeThrough).toBe(true);
    expect(window.rect).toEqual({ x: -294, y: -220, width: 828, height: 628 });
  } finally {
    s.dispose();
  }
});

test("a panel's keys are its window's, and a press on that window is on its backdrop", async () => {
  const s = standalone();
  try {
    let clicks = 0;
    const body = new Box().fill().onClick(() => {
      clicks++;
    });
    const { win: a, os: osA } = await placedAt(s, "Alpha", 600, 300, { body });
    s.native.focus(osA);
    s.native.push(osA, 2, { 2: 10, 3: 60, 8: 0 });
    await s.settle();
    const heard: string[] = [];
    a.onKey((key) => {
      heard.push(key.key);
      key.consume();
    });
    const { panel, dismissed } = panelOver(s, 60, 40);
    let pressed = 0;
    panel.onClick(() => {
      pressed++;
    });
    await s.settle();
    const [window] = popups(s, "menu");
    if (!window) throw new Error("the panel has no window");
    // SDL gives a popup menu the keyboard: the arrow arrives there.
    s.native.push(window, 6, { 6: 0x40000051, 7: 81, 8: 0, 9: 0, 13: 0, 14: 0 });
    s.native.push(window, 7, { 6: 0x40000051, 7: 81, 8: 0, 9: 0, 13: 0, 14: 0 });
    await s.settle();
    expect(heard).toEqual(["ArrowDown"]);
    expect(windowSystem(a).frameState().active).toBe(true);
    // A press in the panel is the panel's.
    s.native.push(window, 3, { 2: 20, 3: 20, 4: 1, 8: 0 });
    s.native.push(window, 4, { 2: 20, 3: 20, 4: 1, 8: 0 });
    await s.settle();
    expect([pressed, dismissed(), clicks]).toEqual([1, 0, 0]);
    s.native.push(osA, 3, { 2: 10, 3: 60, 4: 1, 8: 0 });
    s.native.push(osA, 4, { 2: 10, 3: 60, 4: 1, 8: 0 });
    await s.settle();
    expect([pressed, dismissed(), clicks]).toEqual([1, 1, 0]);
  } finally {
    s.dispose();
  }
});

test("another window coming to the front dismisses a panel, its own does not", async () => {
  const s = standalone();
  try {
    const { os: osB } = await placedAt(s, "Beta", 100, 100);
    const { os: osA } = await placedAt(s, "Alpha", 600, 300);
    s.native.focus(osA);
    s.native.push(osA, 2, { 2: 10, 3: 60, 8: 0 });
    await s.settle();
    const { dismissed } = panelOver(s, 300, 200);
    await s.settle();
    s.native.focus(osA);
    await s.settle();
    expect(dismissed()).toBe(0);
    s.native.focus(osB);
    await s.settle();
    expect(dismissed()).toBe(1);
  } finally {
    s.dispose();
  }
});

test("another program coming to the front, or the window system, dismisses a panel", async () => {
  const s = standalone();
  try {
    const { os: osA } = await placedAt(s, "Alpha", 600, 300);
    s.native.focus(osA);
    s.native.push(osA, 2, { 2: 10, 3: 60, 8: 0 });
    await s.settle();
    const { dismissed } = panelOver(s, 300, 200);
    await s.settle();
    const [window] = popups(s, "menu");
    if (!window) throw new Error("the panel has no window");
    s.native.push(window, 1);
    await s.settle();
    expect(dismissed()).toBe(1);
    Object.assign(s.native.appStatus, { active: false });
    s.native.push(window, 10);
    await s.settle();
    expect(dismissed()).toBe(2);
  } finally {
    s.dispose();
  }
});

test("a window whose popup lost the keyboard to another program has it again after", async () => {
  const s = standalone();
  try {
    const { win, os } = await placedAt(s, "Alpha", 600, 300);
    s.native.focus(os);
    s.native.push(os, 2, { 2: 10, 3: 60, 8: 0 });
    await s.settle();
    panelOver(s, 300, 200);
    await s.settle();
    const [popup] = popups(s, "menu");
    if (!popup) throw new Error("the panel has no window");
    // The popup menu takes the keyboard from its window, and another
    // program's window from the popup.
    s.native.push(os, 10);
    s.native.push(popup, 11);
    await s.settle();
    expect(windowSystem(win).frameState().active).toBe(true);
    Object.assign(s.native.appStatus, { active: false });
    s.native.push(popup, 10);
    await s.settle();
    expect(windowSystem(win).frameState().active).toBe(false);
    Object.assign(s.native.appStatus, { active: true });
    s.native.push(os, 11);
    await s.settle();
    expect(windowSystem(win).frameState().active).toBe(true);
  } finally {
    s.dispose();
  }
});

// ── Sheets, modals and utility windows ──

test("a sheet is a modal child of its window, under its titlebar, moving with it", async () => {
  const s = standalone({ osFrameGestures: true });
  try {
    const { win: a, os: osA } = await placedAt(s, "Alpha", 300, 200, { width: 400, height: 300 });
    const resizable = (os: FakeOsWindow) =>
      os.regions.filter((region) => region.kind !== "normal" && region.kind !== "drag");
    expect(resizable(osA).length).toBeGreaterThan(0);
    const answered = alertDialog("Save changes?", { title: "Sheet", parent: a });
    for (let i = 0; i < 6; i++) await s.settle(100);
    const osSheet = s.native.windows.find((each) => each.title === "Sheet");
    if (!osSheet) throw new Error("no sheet window");
    expect(osSheet.options).toMatchObject({ borderless: true });
    expect(osSheet.parented).toEqual({ parent: s.native.handleOf(osA), modal: true });
    // Hung from the parent's titlebar, centred on it.
    const title = windowTitlebarHeight(requiredFrame(a));
    expect(osSheet.rect.y).toBe(osA.rect.y + title);
    expect(
      Math.abs(osSheet.rect.x + osSheet.rect.width / 2 - (osA.rect.x + osA.rect.width / 2)),
    ).toBeLessThanOrEqual(1);
    // While it is open the parent only drags: no edge resizes it.
    expect(resizable(osA)).toEqual([]);
    expect(osA.regions.some((region) => region.kind === "drag")).toBe(true);
    // The sheet keeps its parent painted active beside it.
    expect(windowSystem(a).frameState().active).toBe(true);

    // The parent moves (a titlebar drag): the sheet goes with it.
    osA.rect = { ...osA.rect, x: osA.rect.x + 50, y: osA.rect.y + 30 };
    s.native.push(osA, 28, { 2: osA.rect.x, 3: osA.rect.y });
    for (let i = 0; i < 3; i++) await s.settle(50);
    expect(osSheet.rect.y).toBe(osA.rect.y + title);
    expect(
      Math.abs(osSheet.rect.x + osSheet.rect.width / 2 - (osA.rect.x + osA.rect.width / 2)),
    ).toBeLessThanOrEqual(1);

    // Dismissed: the sheet's window goes, the parent resizes again.
    s.native.push(osSheet, 6, { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 });
    s.native.push(osSheet, 7, { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 });
    for (let i = 0; i < 8; i++) await s.settle(100);
    await answered;
    expect(osSheet.disposed).toBe(true);
    expect(resizable(osA).length).toBeGreaterThan(0);
  } finally {
    s.dispose();
  }
});

test("a modal with no parent is app-modal, centred on its opener's display", async () => {
  const s = standalone({ osFrameGestures: true });
  try {
    const { os: osB } = await placedAt(s, "Beta", 40, 40);
    const { os: osA } = await placedAt(s, "Alpha", 600, 300);
    // Alpha is on a second display, right of the first.
    const second = {
      bounds: { x: 1440, y: 0, width: 1920, height: 1080 },
      usable: { x: 1440, y: 25, width: 1920, height: 1055 },
      scale: 2,
    };
    osA.display = second;
    osA.rect = { ...osA.rect, x: 2000, y: 300 };
    s.native.push(osA, 28, { 2: 2000, 3: 300 });
    s.native.push(osA, 2, { 2: 10, 3: 10, 8: 0 });
    await s.settle();
    const resizable = (os: FakeOsWindow) =>
      os.regions.filter((region) => region.kind !== "normal" && region.kind !== "drag");
    expect(resizable(osB).length).toBeGreaterThan(0);
    const answered = alertDialog("Something happened.", { title: "Modal" });
    for (let i = 0; i < 6; i++) await s.settle(100);
    const osModal = s.native.windows.find((each) => each.title === "Modal");
    if (!osModal) throw new Error("no modal window");
    expect(osModal.parented).toBe(null);
    // Centred on the display of the window it was opened from.
    const centre = {
      x: osModal.rect.x + osModal.rect.width / 2,
      y: osModal.rect.y + osModal.rect.height / 2,
    };
    expect(Math.abs(centre.x - (second.usable.x + second.usable.width / 2))).toBeLessThanOrEqual(1);
    expect(Math.abs(centre.y - (second.usable.y + second.usable.height / 2))).toBeLessThanOrEqual(
      1,
    );
    // App-modal: while it is up, no other window of the app resizes (their
    // content already takes no input).
    expect(resizable(osA)).toEqual([]);
    expect(resizable(osB)).toEqual([]);
    expect(osA.regions.some((region) => region.kind === "drag")).toBe(true);
    s.native.push(osModal, 6, { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 });
    s.native.push(osModal, 7, { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 });
    for (let i = 0; i < 8; i++) await s.settle(100);
    await answered;
    expect(osModal.disposed).toBe(true);
    expect(resizable(osB).length).toBeGreaterThan(0);
  } finally {
    s.dispose();
  }
});

/** A left click at `widget`'s centre, through `os`. */
function clickOn(
  s: ReturnType<typeof standalone>,
  os: FakeOsWindow,
  widget: { measure(): { left: number; top: number; width: number; height: number } },
) {
  const at = widget.measure();
  const x = at.left + at.width / 2;
  const y = at.top + at.height / 2;
  s.native.push(os, 2, { 2: x, 3: y, 8: 0 });
  s.native.push(os, 3, { 2: x, 3: y, 4: 1, 8: 0 });
  s.native.push(os, 4, { 2: x, 3: y, 4: 1, 8: 0 });
}

test("an app-modal dialog takes the app's other windows' presses and keys", async () => {
  const s = standalone();
  try {
    let pressed = 0;
    const button = new Button("Go").onClick(() => {
      pressed++;
    });
    const field = new Input();
    const { win: a, os: osA } = await placedAt(s, "Alpha", 100, 100, {
      width: 300,
      height: 200,
      body: new Box().flexCol().child(button).child(field),
    });
    clickOn(s, osA, button);
    await s.settle(100);
    expect(pressed).toBe(1);

    const answered = alertDialog("Wait.", { title: "Modal" });
    for (let i = 0; i < 6; i++) await s.settle(100);
    const osModal = s.native.windows.find((each) => each.title === "Modal");
    if (!osModal) throw new Error("no modal window");
    // A press in Alpha while the modal is up reaches nothing in Alpha.
    clickOn(s, osA, button);
    await s.settle(100);
    expect(pressed).toBe(1);
    // Nor do keys typed while the OS holds Alpha key: Escape does not answer
    // the modal from there, and text does not reach Alpha's field.
    s.native.push(osA, 6, { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 });
    s.native.push(osA, 7, { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 });
    s.native.push(osA, 8, {}, "x");
    for (let i = 0; i < 4; i++) await s.settle(100);
    expect(osModal.disposed).toBe(false);
    expect(field.getValue()).toBe("");
    expect(a.lifecycle).toBe("mounted");

    // Dismissed: Alpha takes presses again.
    s.native.push(osModal, 6, { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 });
    s.native.push(osModal, 7, { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 });
    for (let i = 0; i < 8; i++) await s.settle(100);
    await answered;
    clickOn(s, osA, button);
    await s.settle(100);
    expect(pressed).toBe(2);
  } finally {
    s.dispose();
  }
});

test("keys follow the OS key window between a window and its tool window", async () => {
  const s = standalone();
  try {
    const { win: owner, os: osOwner } = await placedAt(s, "Burst", 100, 100);
    const float = await s.mount("Tools", { utility: true, toolWindow: true });
    s.system.setOwner(float, owner, { tool: true });
    await s.settle();
    const osFloat = s.native.windows.find((each) => each.title === "Tools");
    if (!osFloat) throw new Error("no float window");
    const heard: string[] = [];
    owner.onKey((key) => {
      heard.push(`Burst ${key.key}`);
    });
    float.onKey((key) => {
      heard.push(`Tools ${key.key}`);
    });
    /** Presses "a" (SDL keycode 97, scancode 4) in `os`. */
    const typeA = (os: FakeOsWindow) => {
      s.native.push(os, 6, { 6: 97, 7: 4, 8: 0, 9: 0, 13: 0, 14: 0 });
      s.native.push(os, 7, { 6: 97, 7: 4, 8: 0, 9: 0, 13: 0, 14: 0 });
    };
    s.native.focus(osOwner);
    await s.settle();
    // Both are painted active: the float shares its owner's look.
    expect(windowSystem(owner).frameState().active).toBe(true);
    expect(windowSystem(float).frameState().active).toBe(true);

    // The OS makes the float key (nothing else, as ⌘\` would): keys go there.
    s.native.focus(osFloat);
    await s.settle();
    typeA(osFloat);
    await s.settle();
    expect(heard).toEqual(["Tools a"]);

    // And back to the owner.
    s.native.focus(osOwner);
    await s.settle();
    typeA(osOwner);
    await s.settle();
    expect(heard).toEqual(["Tools a", "Burst a"]);
  } finally {
    s.dispose();
  }
});

test("an app's own utility window (a compact frame) is a normal OS window", async () => {
  const s = standalone();
  try {
    await s.mount("Tips", { utility: true });
    await s.settle();
    const os = s.native.windows.find((each) => each.title === "Tips");
    if (!os) throw new Error("no OS window");
    expect(os.options.kind ?? "normal").toBe("normal");
    expect(os.parented).toBe(null);
  } finally {
    s.dispose();
  }
});

test("an owned tool window (a dock float) is a utility window parented to its owner", async () => {
  const s = standalone();
  try {
    const { win: owner, os: osOwner } = await placedAt(s, "Burst", 100, 100);
    // As floatDockPanel makes one: a tool window, owned once it mounts.
    const float = await s.mount("Tools", { utility: true, toolWindow: true });
    s.system.setOwner(float, owner, { tool: true });
    await s.settle();
    const osFloat = s.native.windows.find((each) => each.title === "Tools");
    if (!osFloat) throw new Error("no float window");
    expect(osFloat.options.kind).toBe("utility");
    expect(osFloat.parented).toEqual({ parent: s.native.handleOf(osOwner), modal: false });
    // The OS makes it the key window (a click in it): its owner keeps the
    // active look, as it does beside a sheet.
    s.native.focus(osFloat);
    await s.settle();
    expect(windowSystem(owner).frameState().active).toBe(true);
    expect(windowSystem(float).frameState().active).toBe(true);
  } finally {
    s.dispose();
  }
});

test("a floating panel keeps its place when the desktop puts its owner out of sight", async () => {
  const s = standalone();
  try {
    const { win: owner, os: osOwner } = await placedAt(s, "Burst", 100, 100);
    const opening = floatDockPanel.open({
      owner,
      panel: "tools",
      title: "Tools",
      rect: { x: 400, y: 120, width: 200, height: 200 },
      onClose: () => {},
    });
    await s.settle();
    const float = await opening;
    await s.settle(600);
    const osFloat = s.native.windows.find((each) => each.title === "Tools");
    if (!osFloat) throw new Error("no float window");
    const [before, asked] = [osFloat.ops.length, osOwner.ops.length];
    s.native.push(osOwner, 41);
    await s.settle(600);
    expect(owner.isSuspended()).toBe(true);
    s.native.push(osOwner, 40);
    await s.settle(600);
    const none = (ops: readonly string[]) =>
      ops.filter((op) => ["hide", "show", "minimize", "restore", "focus"].includes(op));
    expect(none(osFloat.ops.slice(before))).toEqual([]);
    expect(none(osOwner.ops.slice(asked))).toEqual([]);

    // Minimized by the app itself, it takes the panel along.
    minimizeWindow(owner);
    await s.settle(600);
    expect(windowSystem(float).frameState().visible).toBe(false);
    floatDockPanel.close(float);
  } finally {
    s.dispose();
  }
});

// ── Children of a window that goes ──

test("a tool window outlives its owner's OS window instead of breaking the pump", async () => {
  const s = standalone();
  try {
    const { win: owner } = await placedAt(s, "Burst", 100, 100);
    const float = await s.mount("Tools", { utility: true, toolWindow: true });
    s.system.setOwner(float, owner, { tool: true });
    await s.settle();
    const osFloat = s.native.windows.find((each) => each.title === "Tools");
    if (!osFloat) throw new Error("no float window");
    expect(osFloat.parented?.parent).not.toBe(null);
    // The owner goes by a path that does not take its float with it first.
    owner.dispose();
    await s.settle();
    expect(osFloat.disposed).toBe(false);
    expect(osFloat.parented?.parent ?? null).toBe(null);
    expect(s.host.windows()).toEqual([float]);
  } finally {
    s.dispose();
  }
});

test("no popup shows while a question about permission is asked, and it is back after", async () => {
  const stopLifecycle = bindLifecycleHost({
    onUnhandledRejection: () => () => {},
    isPageHidden: () => false,
    onPageHide: () => () => {},
    onVisibilityChange: () => () => {},
  });
  const s = standalone();
  try {
    const { win: a, os: osA } = await placedAt(s, "Alpha", 600, 300);
    s.native.push(osA, 2, { 2: 20, 3: 40, 8: 0 });
    await s.settle();
    const open = (left: number) =>
      openPopover(
        {
          anchor: { left, right: left + 40, top: 40, bottom: 50 },
          content: new Text("Press Allow"),
          band: "menu",
        },
        s.environment,
      );
    open(20);
    await s.settle();
    const [before] = popups(s, "menu");
    if (!before) throw new Error("no popover window");
    expect(before.onScreen).toBe(true);
    const lifetime = new AbortController();
    const inside = new Text("Allow Alpha to run?");
    customDialog({
      body: inside,
      okLabel: "Allow",
      agree: ["Allow"],
      title: "Question",
      parent: a,
      signal: lifetime.signal,
    });
    for (let i = 0; i < 6; i++) await s.settle(100);
    expect(before.onScreen).toBe(false);
    open(80);
    await s.settle();
    expect(popups(s, "menu").map((each) => each.onScreen)).toEqual([false, false]);
    // One that the question opened itself shows.
    const own = openPopover(
      {
        anchor: { left: 20, right: 60, top: 40, bottom: 50 },
        content: new Text("Relay"),
        band: "menu",
        trigger: inside,
      },
      s.environment,
    );
    await s.settle();
    expect(popups(s, "menu").map((each) => each.onScreen)).toEqual([false, false, true]);
    own.close();
    for (let i = 0; i < 4; i++) await s.settle(100);
    // Nothing waits to be drawn: the app sleeps while the question is open.
    expect(s.render.wantsDraw()).toBe(false);
    lifetime.abort();
    for (let i = 0; i < 8; i++) await s.settle(100);
    expect(popups(s, "menu").map((each) => each.onScreen)).toEqual([true, true]);
  } finally {
    s.dispose();
    stopLifecycle();
  }
});

test("a window's menus and popovers close with it", async () => {
  const s = standalone();
  try {
    const { win: a, os: osA } = await placedAt(s, "Alpha", 600, 300);
    s.native.push(osA, 2, { 2: 20, 3: 40, 8: 0 });
    await s.settle();
    const popover = openPopover(
      { anchor: { left: 20, right: 60, top: 40, bottom: 50 }, content: new Text("Popover") },
      s.environment,
    );
    await s.settle();
    const [window] = popups(s, "menu");
    if (!window) throw new Error("no popover window");
    a.dispose();
    await s.settle();
    expect(window.disposed).toBe(true);
    expect(popover.lifecycle).toBe("disposed");
  } finally {
    s.dispose();
  }
});

// ── Per-window platform features ──

/** The RGBA pixel at (x, y) of `surface`. */
function pixel(
  surface: ReturnType<ReturnType<typeof standalone>["render"]["surfaceOf"]>,
  x: number,
  y: number,
) {
  const image = surface.makeImageSnapshot();
  try {
    const data = image.readPixels(x, y, {
      width: 1,
      height: 1,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    });
    if (!(data instanceof Uint8Array)) throw new Error("no pixels");
    return [...data];
  } finally {
    image.delete();
  }
}

test("a window moved to a display of another scale redraws at that scale, its hit regions unchanged", async () => {
  const s = standalone({ osFrameGestures: true });
  try {
    const a = await s.mount("Probe", { body: new Text("") });
    const b = await s.mount("Probe", { body: new Text("") });
    await s.settle();
    const [osA, osB] = s.native.windows;
    if (!osA || !osB) throw new Error("no OS windows");
    const regions = osB.regions;
    const presents = osB.presents;
    // B moves to a Retina display, in the same pump as A stays at 1x.
    osB.osRescale(2);
    s.native.push(osB, 34);
    await s.settle();
    const surfaceA = s.render.surfaceOf(a);
    const surfaceB = s.render.surfaceOf(b);
    expect(surfaceA.width()).toBe(osA.rect.width);
    expect(surfaceB.width()).toBe(osB.rect.width * 2);
    expect(surfaceB.height()).toBe(osB.rect.height * 2);
    expect(osB.presents).toBeGreaterThan(presents);
    // Drawn at 2x, not at 1x in a corner: each point of A's 1x picture is
    // the 2x2 block of B's at twice the place (the two windows show the
    // same frame and body).
    const { width, height } = osA.rect;
    for (const [x, y] of [
      [width - 1, height - 1],
      [width - 1, Math.floor(height / 2)],
      [Math.floor(width / 2), height - 1],
      [Math.floor(width / 2), Math.floor(height / 2)],
      [2, 2],
    ] as const) {
      expect(pixel(surfaceB, 2 * x + 1, 2 * y + 1)).toEqual(pixel(surfaceA, x, y));
    }
    // Hit regions are in points: the same frame answers the same.
    expect(osB.regions).toEqual(regions);
    expect(osB.regions).toEqual(frameHitRegions(b));
  } finally {
    s.dispose();
  }
});

test("text input in a window puts the IME's area in that window, in its own points", async () => {
  const s = standalone();
  try {
    const fieldA = new Input();
    const fieldB = new Input();
    const { os: osA } = await placedAt(s, "Alpha", 100, 100, { body: fieldA });
    const { os: osB } = await placedAt(s, "Beta", 500, 300, { body: fieldB });
    s.native.focus(osB);
    fieldB.focus();
    await s.settle();
    expect(osB.textInputActive).toBe(true);
    expect(osA.textInputActive).toBe(false);
    const rect = osB.textInputRect;
    if (!rect) throw new Error("no IME area in Beta");
    // Window-local: inside Beta's own surface, not at its desktop place.
    expect(rect.left).toBeGreaterThanOrEqual(0);
    expect(rect.left).toBeLessThan(osB.rect.width);
    expect(rect.top).toBeGreaterThanOrEqual(0);
    expect(rect.top).toBeLessThan(osB.rect.height);

    // The keyboard moves to Alpha: so does the IME.
    s.native.focus(osA);
    fieldA.focus();
    await s.settle();
    expect(osA.textInputActive).toBe(true);
    expect(osB.textInputActive).toBe(false);
  } finally {
    s.dispose();
  }
});

/** A body that takes files from Finder and keeps what it was given. */
function dropZone(label: string) {
  const received: { names: string[]; point: { x: number; y: number } }[] = [];
  const zone = new Box().grow().child(new Text(label));
  widgetKernel(zone).fileDropTarget({
    accepts: () => true,
    onDrop: () => {},
    onExternalDrop: (files, point) => {
      received.push({ names: files.map((file) => file.name), point: { x: point.x, y: point.y } });
    },
  });
  return { zone, received };
}

test("a file dropped from Finder goes to the window it was dropped on, at its points", async () => {
  const s = standalone();
  const directory = mkdtempSync(join(tmpdir(), "yore-native-drop-"));
  try {
    const file = join(directory, "notes.txt");
    writeFileSync(file, "hello");
    const a = dropZone("Alpha");
    const b = dropZone("Beta");
    const { os: osA } = await placedAt(s, "Alpha", 100, 100, { body: a.zone });
    const { os: osB } = await placedAt(s, "Beta", 500, 300, { body: b.zone });
    void osA;
    // SDL's drop on Beta: begin, over, the path, dropped — in Beta's points.
    s.native.push(osB, 13, { 2: 120, 3: 80 });
    s.native.push(osB, 14, { 2: 120, 3: 80 });
    s.native.push(osB, 15, { 2: 120, 3: 80 }, file);
    s.native.push(osB, 16, { 2: 120, 3: 80 });
    for (let i = 0; i < 20 && b.received.length === 0; i++) {
      await s.settle();
      await new Promise((done) => setTimeout(done, 10));
    }
    expect(s.errors).toEqual([]);
    expect(b.received).toEqual([{ names: ["notes.txt"], point: { x: 120, y: 80 } }]);
    expect(a.received).toEqual([]);
  } finally {
    s.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a file dragged from one window drops on the window under the pointer, at its points", async () => {
  const s = standalone();
  try {
    const source = new Box().w(80).h(40).child(new Text("notes.txt"));
    widgetKernel(source).fileDragSource({ paths: () => ["/Home/notes.txt"] });
    const dropped: { paths: readonly string[]; x: number; y: number }[] = [];
    const zone = new Box().grow().child(new Text("Drop here"));
    widgetKernel(zone).fileDropTarget({
      accepts: () => true,
      onDrop: (paths, point) => {
        dropped.push({ paths, x: point.x, y: point.y });
      },
    });
    const { os: osA } = await placedAt(s, "Alpha", 100, 100, { body: source });
    const { os: osB } = await placedAt(s, "Beta", 600, 300, { body: zone });
    // Pressed in Alpha (the pointer captured there), released over Beta.
    const at = source.measure();
    const from = { x: osA.rect.x + at.left + 20, y: osA.rect.y + at.top + 20 };
    const to = { x: osB.rect.x + 120, y: osB.rect.y + 80 };
    pointerAt(s, osA, 2, from.x, from.y);
    pointerAt(s, osA, 3, from.x, from.y);
    await s.settle();
    for (let i = 1; i <= 6; i++) {
      pointerAt(s, osA, 2, from.x + ((to.x - from.x) * i) / 6, from.y + ((to.y - from.y) * i) / 6);
      await s.settle();
    }
    pointerAt(s, osA, 4, to.x, to.y);
    await s.settle();
    expect(dropped).toEqual([{ paths: ["/Home/notes.txt"], x: 120, y: 80 }]);
  } finally {
    s.dispose();
  }
});

test("a file dropped from Finder goes to the window under the drop point, whichever window reports it", async () => {
  const s = standalone();
  const directory = mkdtempSync(join(tmpdir(), "yore-native-drop-"));
  try {
    const file = join(directory, "notes.txt");
    writeFileSync(file, "hello");
    const a = dropZone("Alpha");
    const b = dropZone("Beta");
    const { os: osA } = await placedAt(s, "Alpha", 100, 100, { body: a.zone });
    const { os: osB } = await placedAt(s, "Beta", 600, 300, { body: b.zone });
    // The last input was Alpha's; the drop's points are reported in
    // Alpha's window but lie over Beta.
    s.native.push(osA, 2, { 2: 30, 3: 60, 8: 0 });
    await s.settle();
    const x = osB.rect.x + 120 - osA.rect.x;
    const y = osB.rect.y + 80 - osA.rect.y;
    s.native.push(osA, 13, { 2: x, 3: y });
    s.native.push(osA, 14, { 2: x, 3: y });
    s.native.push(osA, 15, { 2: x, 3: y }, file);
    s.native.push(osA, 16, { 2: x, 3: y });
    for (let i = 0; i < 20 && b.received.length === 0; i++) {
      await s.settle();
      await new Promise((done) => setTimeout(done, 10));
    }
    expect(s.errors).toEqual([]);
    expect(b.received).toEqual([{ names: ["notes.txt"], point: { x: 120, y: 80 } }]);
    expect(a.received).toEqual([]);
  } finally {
    s.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});

/** The node named `name` in an accessibility tree publication, with its root. */
function accessible(json: string, name: string): { root: number; id: number } | null {
  const roots = JSON.parse(json || "[]") as { root: number; nodes: AccessibleWire[] }[];
  const find = (nodes: AccessibleWire[]): number | null => {
    for (const node of nodes) {
      if (node.name === name) return node.id;
      const inner = find(node.children);
      if (inner !== null) return inner;
    }
    return null;
  };
  for (const { root, nodes } of roots) {
    const id = find(nodes);
    if (id !== null) return { root, id };
  }
  return null;
}
interface AccessibleWire {
  id: number;
  name: string;
  children: AccessibleWire[];
}

test("each window tells VoiceOver its own controls, framed in its own points", async () => {
  const s = standalone();
  try {
    let pressed = 0;
    const { os: osA } = await placedAt(s, "Alpha", 100, 100, { body: new Button("Alpha OK") });
    const { os: osB } = await placedAt(s, "Beta", 500, 300, {
      body: new Button("Beta OK").onClick(() => {
        pressed++;
      }),
    });
    expect(accessible(osA.accessibility, "Alpha OK")).not.toBeNull();
    expect(accessible(osA.accessibility, "Beta OK")).toBeNull();
    const button = accessible(osB.accessibility, "Beta OK");
    if (!button) throw new Error("Beta's button is not published to Beta");
    expect(accessible(osB.accessibility, "Alpha OK")).toBeNull();
    // Its frame is in Beta's own points, inside Beta.
    const frame = osB.accessibleFrame?.(button.root, button.id);
    if (!frame) throw new Error("no frame");
    expect(frame.left).toBeGreaterThanOrEqual(0);
    expect(frame.left + frame.width).toBeLessThanOrEqual(osB.rect.width);
    expect(frame.top).toBeGreaterThan(0);
    expect(frame.top + frame.height).toBeLessThanOrEqual(osB.rect.height);
    // VoiceOver presses it in Beta.
    s.native.push(osB, 20, { 1: button.root, 2: button.id });
    await s.settle();
    expect(pressed).toBe(1);
  } finally {
    s.dispose();
  }
});

test("VoiceOver reads and presses a popover's controls in the popover's own window", async () => {
  const s = standalone();
  try {
    const { os: osA } = await placedAt(s, "Alpha", 600, 300);
    s.native.push(osA, 2, { 2: 20, 3: 40, 8: 0 });
    await s.settle();
    let pressed = 0;
    const popover = openPopover(
      {
        anchor: { left: 20, right: 60, top: 40, bottom: 50 },
        content: new Button("Go").onClick(() => {
          pressed++;
        }),
      },
      s.environment,
    );
    // Past its opening animation (when motion is on), where it rests.
    await s.settle(300);
    const [window] = popups(s, "menu");
    if (!window) throw new Error("no popover window");
    const button = accessible(window.accessibility, "Go");
    if (!button) throw new Error("the popover's button is not published to its window");
    expect(accessible(osA.accessibility, "Go")).toBeNull();
    // Framed in the popover window's points, not its opener's.
    const frame = window.accessibleFrame?.(button.root, button.id);
    if (!frame) throw new Error("no frame");
    expect(frame.left).toBeGreaterThanOrEqual(0);
    expect(frame.left + frame.width).toBeLessThanOrEqual(window.rect.width);
    expect(frame.top).toBeGreaterThanOrEqual(0);
    expect(frame.top + frame.height).toBeLessThanOrEqual(window.rect.height);
    s.native.push(window, 20, { 1: button.root, 2: button.id });
    await s.settle();
    expect(pressed).toBe(1);
    popover.close();
    await s.settle(300);
    expect(window.disposed).toBe(true);
    expect(window.accessibility).toBe("");
  } finally {
    s.dispose();
  }
});

test("a closing window's accessibility lets go of its OS window first", async () => {
  const s = standalone();
  try {
    const { win, os } = await placedAt(s, "Alpha", 100, 100, { body: new Button("OK") });
    expect(os.accessibility).not.toBe("");
    win.dispose();
    await s.settle();
    expect(os.disposed).toBe(true);
    expect(os.accessibility).toBe("");
    expect(os.accessibleFrame).toBeNull();
  } finally {
    s.dispose();
  }
});

test("a closing window's tree lets go of its OS window before the window closes", async () => {
  // The tree's resources drawn on the window's GPU target (a painter
  // canvas's surface and image) are the host's: the real host refuses to
  // close a window while any is alive (`host has live GPU resources`), so
  // the tree unmounts first. Disk Usage's chart failed every quit that way.
  const unmounted: string[] = [];
  const s = standalone({
    wrapRender: (render) => ({
      ...render,
      mount(win, frameId, os, placement) {
        const mounted = render.mount(win, frameId, os, placement);
        const unmount = mounted.unmount.bind(mounted);
        mounted.unmount = () => {
          let open = true;
          try {
            os.poll();
          } catch {
            open = false;
          }
          unmounted.push(open ? "while open" : "after the window closed");
          unmount();
        };
        return mounted;
      },
    }),
  });
  try {
    const { win, os } = await placedAt(s, "Alpha", 100, 100, { body: new Button("OK") });
    win.dispose();
    await s.settle();
    expect(os.disposed).toBe(true);
    expect(unmounted).toEqual(["while open"]);
  } finally {
    s.dispose();
  }
});

test("an environment disposed with a window open unmounts its tree before the window closes", async () => {
  // The app's teardown disposes the UI environment, which disposes every
  // mount it still holds (`UiEnvironment.dispose`), not only the windows the
  // app closed itself. That path too must leave the OS window open until the
  // tree has let go of what it drew on the window's GPU target.
  const closing: string[] = [];
  const s = standalone({
    wrapRender: (render) => ({
      ...render,
      mount(win, frameId, os, placement) {
        const mounted = render.mount(win, frameId, os, placement);
        const close = os.dispose.bind(os);
        os.dispose = () => {
          closing.push(windowFrameNode(win)._root ? "tree mounted" : "tree gone");
          close();
        };
        return mounted;
      },
    }),
  });
  try {
    const { os } = await placedAt(s, "Alpha", 100, 100, { body: new Button("OK") });
    s.environment.dispose();
    expect(os.disposed).toBe(true);
    expect(closing).toEqual(["tree gone"]);
  } finally {
    // The rest of the teardown (the environment's own is done).
    s.dispose();
  }
});

test("a closing popup's tree lets go of its OS window before the popup closes", async () => {
  // As a window's: a popover's tree may draw on its popup's GPU target,
  // which the real host refuses to close while that is alive. The popup
  // closes by itself, and with the window it was opened from.
  const unmounted: string[] = [];
  let live: () => boolean = () => false;
  const s = standalone({
    wrapRender: (render) => ({
      ...render,
      mountPopup(widget, environment, options, base, takesKeyboard) {
        const mounted = render.mountPopup(widget, environment, options, base, takesKeyboard);
        // A popup's tree goes by unmounting, or by disposing its mount (a
        // popover's close, which unmounts it among the root's cleanups):
        // either way, its popup window must still be open once the tree
        // has gone. Heard once, where the tree went.
        let heard = false;
        for (const operation of ["unmount", "dispose"] as const) {
          const run = mounted[operation].bind(mounted);
          mounted[operation] = () => {
            run();
            if (heard || widget._root) return;
            heard = true;
            unmounted.push(live() ? "while open" : "after the popup closed");
          };
        }
        return mounted;
      },
    }),
  });
  live = () => popups(s, "menu").length > 0;
  try {
    const { win, os } = await placedAt(s, "Alpha", 100, 100);
    const open = async () => {
      s.native.push(os, 2, { 2: 20, 3: 40, 8: 0 });
      await s.settle();
      const popover = openPopover(
        { anchor: { left: 20, right: 60, top: 40, bottom: 50 }, content: new Text("Popover") },
        s.environment,
      );
      await s.settle();
      expect(popups(s, "menu")).toHaveLength(1);
      return popover;
    };
    (await open()).close();
    await s.settle(300);
    await open();
    win.dispose();
    await s.settle(300);
    expect(popups(s, "menu")).toHaveLength(0);
    expect(unmounted).toEqual(["while open", "while open"]);
  } finally {
    s.dispose();
  }
});

test("the cursor is the one under the pointer, in the window it is over", async () => {
  const s = standalone();
  try {
    const { os: osA } = await placedAt(s, "Alpha", 100, 100, {
      body: new Box().grow().cursor("crosshair"),
    });
    const { os: osB } = await placedAt(s, "Beta", 500, 300, {
      body: new Box().grow().cursor("text"),
    });
    s.native.push(osB, 2, { 2: 120, 3: 80, 8: 0 });
    await s.settle();
    expect(s.cursors.at(-1)).toBe("text");
    s.native.push(osA, 2, { 2: 120, 3: 80, 8: 0 });
    await s.settle();
    expect(s.cursors.at(-1)).toBe("crosshair");
  } finally {
    s.dispose();
  }
});

test("VoiceOver reads the field being edited in the window that edits it", async () => {
  const s = standalone();
  try {
    const fieldA = new Input();
    const fieldB = new Input().placeholder("Name");
    const { os: osA } = await placedAt(s, "Alpha", 100, 100, { body: fieldA });
    const { os: osB } = await placedAt(s, "Beta", 500, 300, { body: fieldB });
    s.native.focus(osB);
    fieldB.focus();
    await s.settle();
    expect(osB.textAccessibility).not.toBeNull();
    expect(osA.textAccessibility).toBeNull();

    s.native.focus(osA);
    fieldA.focus();
    await s.settle();
    expect(osA.textAccessibility).not.toBeNull();
    expect(osB.textAccessibility).toBeNull();
  } finally {
    s.dispose();
  }
});

test("each window reports its own display's scale, and a move to another display updates it", async () => {
  const s = standalone();
  try {
    const bodyA = new Text("Alpha");
    const bodyB = new Text("Beta");
    const a = await s.mount("Alpha", { body: bodyA });
    void a;
    await s.mount("Beta", { body: bodyB });
    await s.settle();
    const [osA, osB] = s.native.windows;
    if (!osA || !osB) throw new Error("no OS windows");
    let heard = 0;
    const stop = s.environment.services.geometry.subscribe(() => {
      heard++;
    });
    // Beta is on a Retina display, Alpha on a 1x one.
    osB.osRescale(2);
    s.native.push(osB, 34);
    await s.settle();
    expect(displayScale(bodyB)).toBe(2);
    expect(displayScale(bodyA)).toBe(1);
    expect(heard).toBeGreaterThan(0);
    // Alpha moves to the Retina display too.
    osA.osRescale(2);
    s.native.push(osA, 34);
    await s.settle();
    expect(displayScale(bodyA)).toBe(2);
    // And Beta back to the 1x one.
    osB.osRescale(1);
    s.native.push(osB, 34);
    await s.settle();
    expect(displayScale(bodyB)).toBe(1);
    stop();
  } finally {
    s.dispose();
  }
});

test("a window prints with its own OS window's print panel, and a popup with its window's", async () => {
  const s = standalone();
  try {
    const { win: a, os: osA } = await placedAt(s, "Alpha", 100, 100);
    const { win: b, os: osB } = await placedAt(s, "Beta", 500, 300);
    void a;
    const document = new Uint8Array([37, 80, 68, 70]);
    const layOut = () =>
      Promise.resolve({
        count: 1,
        width: 612,
        height: 792,
        picture: () => ({ width: 1, height: 1, data: new Uint8ClampedArray(4) }),
        pdf: () => Promise.resolve(document),
        release: () => {},
      });
    const printOf = (win: Window) => {
      const print = s.render.renderer.tree(windowSystem(win).frameId()).target.printDocument;
      if (!print) throw new Error("the window's target cannot print");
      return print;
    };
    await printOf(b)(layOut, { title: "Report", orientation: "landscape" });
    expect(osB.prints).toEqual([{ pdf: document, title: "Report", landscape: true }]);
    expect(osA.prints).toEqual([]);

    // A popover opened from Beta prints with Beta's panel.
    s.native.push(osB, 2, { 2: 20, 3: 40, 8: 0 });
    await s.settle();
    const content = new Text("Popover");
    const popover = openPopover(
      { anchor: { left: 20, right: 60, top: 40, bottom: 50 }, content },
      s.environment,
    );
    await s.settle();
    const print = s.render.renderer.tree(content._root?.node?.id ?? content.id).target
      .printDocument;
    if (!print) throw new Error("the popover's target cannot print");
    await print(layOut, { title: "From the popover" });
    expect(osB.prints.map((each) => each.title)).toEqual(["Report", "From the popover"]);
    expect(osA.prints).toEqual([]);
    expect(popups(s, "menu")[0]?.prints).toEqual([]);
    popover.close();
  } finally {
    s.dispose();
  }
});

test("a new appearance repaints every window, though no widget changed", async () => {
  const s = standalone();
  try {
    const { win } = await placedAt(s, "Alpha", 100, 100, { body: new Box().grow() });
    const surface = () => s.render.surfaceOf(win);
    const before = pixel(surface(), 120, 100);
    // The host's preferences change (macOS went dark): the environment's
    // subscribers are not told here, only the renderer.
    s.appearance.palette = themePalette("dark");
    s.appearance.scheme = "dark";
    s.render.appearanceChanged();
    await s.settle();
    const after = pixel(surface(), 120, 100);
    expect(after).not.toEqual(before);
    const luminance = ([r = 0, g = 0, b = 0]: number[]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
    expect(luminance(after)).toBeLessThan(luminance(before) - 40);
  } finally {
    s.dispose();
  }
});

test("the display links are asked only when a window's rate changes, and say whether one runs", async () => {
  const s = standalone();
  try {
    await s.mount("Alpha");
    await s.settle();
    const os = s.native.windows[0];
    if (!os) throw new Error("no OS window");
    // An OS without view display links: nothing to pace by.
    expect(s.host.frameRate("running")).toEqual({ linked: false, onScreen: true });
    os.linkable = true;
    // Already asked to run: not asked again, so it still reads as linkless.
    expect(s.host.frameRate("running").linked).toBe(false);
    expect(s.host.frameRate("paused").linked).toBe(false);
    expect(s.host.frameRate("running").linked).toBe(true);
    expect(s.host.frameRate("running").linked).toBe(true);
    expect(os.frameRates).toEqual(["running", "paused", "running"]);
  } finally {
    s.dispose();
  }
});

test("a window's link runs only while it is on screen, so nothing waits on a link that cannot tick", async () => {
  const s = standalone();
  try {
    // No window yet (launch): nothing on screen, nothing linked.
    expect(s.host.frameRate("running")).toEqual({ linked: false, onScreen: false });
    const a = await s.mount("Alpha");
    await s.settle();
    const [osA] = s.native.windows;
    if (!osA) throw new Error("no OS window");
    osA.linkable = true;
    expect(s.host.frameRate("running")).toEqual({ linked: true, onScreen: true });
    // Minimized: its link is paused, and no other window is on screen.
    minimizeWindow(a);
    await s.settle(600);
    expect(s.host.frameRate("running")).toEqual({ linked: false, onScreen: false });
    expect(osA.frameRates).toEqual(["running", "paused"]);
    // Back on screen: running again.
    s.native.push(osA, 31);
    await s.settle(600);
    expect(s.host.frameRate("running")).toEqual({ linked: true, onScreen: true });
    expect(osA.frameRates).toEqual(["running", "paused", "running"]);
  } finally {
    s.dispose();
  }
});

test("under display links, a window is drawn once per vsync of its own screen, whichever tick woke the turn", async () => {
  const s = standalone();
  try {
    const { win: a, os: osA } = await placedAt(s, "Alpha", 100, 100, { width: 400, height: 300 });
    const { win: b, os: osB } = await placedAt(s, "Beta", 600, 100, { width: 400, height: 300 });
    await s.settle();
    osA.linkable = true;
    osB.linkable = true;
    expect(s.host.frameRate("running").linked).toBe(true);
    const now = performance.now();
    // A's screen ticked 2 ms ago and A committed after it; B's screen is out
    // of phase (its vsync 8 ms ago) and B has not committed since.
    osA.tick = {
      vsync: now - 2,
      target: now + 14.667,
      committed: now - 1,
      held: false,
      shown: NO_SHOWN,
    };
    osB.tick = {
      vsync: now - 8,
      target: now + 8.667,
      committed: now - 20,
      held: false,
      shown: NO_SHOWN,
    };
    const before = { a: osA.presents, b: osB.presents };
    a.setGeometry({ width: 420 });
    b.setGeometry({ width: 420 });
    // A has something to draw, so the turn says so, and the links keep running.
    expect(s.host.pump()).toBe(true);
    expect(osA.presents).toBe(before.a);
    expect(osB.presents).toBe(before.b + 1);
    // A resize hold draws A all the same: the OS waits on that frame.
    osA.tick = { ...osA.tick, held: true };
    s.host.pump();
    expect(osA.presents).toBe(before.a + 1);
    // Links paused: no gate.
    s.host.frameRate("paused");
    osA.tick = { ...osA.tick, held: false };
    a.setGeometry({ width: 440 });
    s.host.pump();
    expect(osA.presents).toBe(before.a + 2);
  } finally {
    s.dispose();
  }
});

test("under display links, a frame shown a refresh deeper than the window's least is drained by leaving one tick out", async () => {
  const s = standalone();
  try {
    const { win, os } = await placedAt(s, "Alpha", 100, 100, { width: 400, height: 300 });
    await s.settle();
    os.linkable = true;
    expect(s.host.frameRate("running").linked).toBe(true);
    const period = 16.667;
    // The link's ticks: the vsync of tick `n`, the window having drawn on
    // the one before.
    const t0 = performance.now() - 60;
    const tick = (n: number, shown: typeof NO_SHOWN) => {
      const vsync = t0 + n * period;
      os.tick = { vsync, target: vsync + period, committed: vsync - 2, held: false, shown };
    };
    // A frame shown three refreshes after its tick: the window's least.
    tick(0, { committed: 1000, vsync: 998, at: 998 + 3 * period, before: 998 + 2 * period });
    const before = os.presents;
    win.setGeometry({ width: 420 });
    s.host.pump();
    expect(os.presents).toBe(before + 1);
    expect(s.host.drained()).toEqual({ skips: 0, gaps: 0 });
    // The next two show four after, each on the refresh after the one
    // before: a frame queued. One deep frame is drawn after as usual; after
    // the second, the window having drawn on its last tick, this tick is
    // left out (the turn is still busy) and the queued frame covers it.
    const at = 1015 + 4 * period;
    tick(1, { committed: 1017, vsync: 1015, at, before: at - period });
    win.setGeometry({ width: 430 });
    s.host.pump();
    expect(os.presents).toBe(before + 2);
    const deep = { committed: 1034, vsync: 1015 + period, at: at + period, before: at };
    tick(2, deep);
    win.setGeometry({ width: 440 });
    expect(s.host.pump()).toBe(true);
    expect(os.presents).toBe(before + 2);
    expect(s.host.drained().skips).toBe(1);
    // A second turn in that vsync (input, another screen's tick) leaves it
    // out too, and counts no second skip.
    expect(s.host.pump()).toBe(true);
    expect(os.presents).toBe(before + 2);
    expect(s.host.drained().skips).toBe(1);
    // The next tick draws: one tick is left out until a frame drawn after it
    // has shown.
    tick(3, deep);
    s.host.pump();
    expect(os.presents).toBe(before + 3);
    // A held frame (a resize the OS waits on) is never left out.
    tick(4, { committed: 1060, vsync: 1048, at: 1048 + 5 * period, before: 1048 + 4 * period });
    os.tick = { ...os.tick, held: true };
    win.setGeometry({ width: 460 });
    s.host.pump();
    expect(os.presents).toBe(before + 4);
    expect(s.host.drained().skips).toBe(1);
  } finally {
    s.dispose();
  }
});

test("the windows' commit time is each one's own native stamp, the oldest of those whose links run", async () => {
  const s = standalone();
  try {
    await placedAt(s, "Alpha", 100, 100, { width: 400, height: 300 });
    await placedAt(s, "Beta", 600, 100, { width: 400, height: 300 });
    await s.settle();
    const [osA, osB] = s.native.windows;
    if (!osA || !osB) throw new Error("no OS windows");
    expect(s.host.committed().oldest).toBe(-Infinity);
    osA.linkable = true;
    osB.linkable = true;
    s.host.frameRate("running");
    osA.tick = { vsync: 990, target: 1006.7, committed: 1001, held: false, shown: NO_SHOWN };
    osB.tick = { vsync: 990, target: 1006.7, committed: 995, held: false, shown: NO_SHOWN };
    // A tick for 998 is owed to B, which has not drawn since 995.
    expect(s.host.committed()).toEqual({ oldest: 995, newest: 1001 });
    osB.tick = { ...osB.tick, committed: 0 };
    expect(s.host.committed()).toEqual({ oldest: -Infinity, newest: 1001 });
    s.host.frameRate("paused");
    expect(s.host.committed()).toEqual({ oldest: -Infinity, newest: 1001 });
  } finally {
    s.dispose();
  }
});

test("a draw left for later because two frames are in flight is counted", async () => {
  const s = standalone();
  try {
    const { win: a, os: osA } = await placedAt(s, "Alpha", 100, 100, { width: 400, height: 300 });
    await s.settle();
    const before = s.render.backpressure();
    osA.inFlight = 2;
    a.setGeometry({ width: 420 });
    // Still something to draw: the run loop keeps going, and the draw is
    // counted as left for later, not presented.
    const presents = osA.presents;
    expect(s.host.pump()).toBe(true);
    expect(osA.presents).toBe(presents);
    expect(s.render.backpressure()).toBe(before + 1);
    osA.inFlight = 0;
    s.host.pump();
    expect(osA.presents).toBe(presents + 1);
    expect(s.render.backpressure()).toBe(before + 1);
  } finally {
    s.dispose();
  }
});

test("under display links, a popup is drawn once per vsync of its window's screen", async () => {
  const s = standalone();
  try {
    const { os: osA } = await placedAt(s, "Alpha", 600, 300);
    s.native.push(osA, 2, { 2: 10, 3: 10, 8: 0 });
    await s.settle();
    openContextMenu(
      20,
      20,
      new Menu("Context").add(new Menu("First")).add(new Menu("Second")),
      s.environment,
    );
    await s.settle();
    const [menu] = popups(s, "menu");
    if (!menu) throw new Error("no menu window");
    osA.linkable = true;
    s.host.frameRate("running");
    const now = performance.now();
    // Its window's screen ticked 2 ms ago; the popup has committed since
    // (stamped ahead, so it stays committed for the whole test).
    osA.tick = {
      vsync: now - 2,
      target: now + 14.667,
      committed: now + 1e6,
      held: false,
      shown: NO_SHOWN,
    };
    menu.tick = { vsync: 0, target: 0, committed: now + 1e6, held: false, shown: NO_SHOWN };
    const presents = menu.presents;
    // The pointer moves over its rows: something to draw, left for its vsync.
    const { width, height } = menu.rect;
    s.native.push(menu, 2, { 2: width / 2, 3: height / 4, 8: 0 });
    s.native.push(menu, 2, { 2: width / 2, 3: (height * 3) / 4, 8: 0 });
    expect(s.host.pump()).toBe(true);
    expect(menu.presents).toBe(presents);
    // Not committed since its screen's vsync: drawn.
    menu.tick = { ...menu.tick, committed: now - 20 };
    s.host.pump();
    expect(menu.presents).toBeGreaterThan(presents);
    // Its commit counts among the windows' newest.
    menu.tick = { ...menu.tick, committed: now + 2e6 };
    expect(s.host.committed().newest).toBe(now + 2e6);
  } finally {
    s.dispose();
  }
});
