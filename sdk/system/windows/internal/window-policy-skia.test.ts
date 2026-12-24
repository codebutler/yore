import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
// Window policy on the native (Skia) renderer, with no DOM in the process:
// minimize and restore, the unsaved close mark, semantic close actions, a
// progress dialog's cancel, virtual-desktop membership, a carried group
// member, and focus restore. Before #1501 each of these went through the DOM
// WindowHandle and silently did nothing here (or threw).

import { environmentRootHost } from "./semantic-window-mounts.ts";
import { expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import init from "../../../../vendor/canvaskit/canvaskit.cjs";
import { UiKeyboard } from "../../../platform/ui-keyboard.ts";
import { ManualUiScheduler } from "../../../platform/ui-scheduler.ts";
import {
  CORE_FONT_ASSETS,
  CORE_FONT_FACES,
  requireNativeFontRoles,
} from "../../../platform/font-assets.ts";
import { createSkiaDesktopEnvironment } from "../../../platform/renderer/skia-desktop-environment.ts";
import { SkiaText } from "../../../platform/renderer/skia-text.ts";
import { canvasKitEffectMeshBackend } from "../../../platform/renderer/canvaskit-effect-mesh.ts";
import type { SkiaEffectMeshBackend } from "../../../platform/renderer/skia-effect-mesh.ts";
import { themePalette } from "../../../platform/theme-palette.ts";
import { FRAME_UNSAVED_CLOSE } from "../../../platform/renderer/frame-defaults.ts";
import { Box, Input, Text, type Window } from "../../../gui/toolkit.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import { captureFocus, restoreFocus } from "../../../gui/internal/focus-restore.ts";
import { inputRoutingScopeFor } from "../../../gui/internal/input-routing-scope.ts";
import { installDesktopEnvironment } from "../../environment/internal/ui-environment.ts";
import { attachHostServices } from "../../../gui/internal/host-services.ts";
import { createMountedWindowHost } from "./mounted-window-host.ts";
import { bindDesktopWindowSystem, createDesktopWindowSystem } from "./desktop-window-binding.ts";
import { createDesktopWindowMounts } from "./browser-window-mounts.ts";
import { bindWindowMounts } from "../mount.ts";
import { bindAppRuntime } from "../../apps.ts";
import type { AppRuntime } from "../../apps/internal/app-runtime.ts";
import { setWindowCloseAction } from "./window-policy-state.ts";
import { publishWindowAnchor } from "./minimize-anchors.ts";
import {
  closeWindow,
  hideWindowGroup,
  minimizeAllWindows,
  minimizeWindow,
  restoreWindow,
  setWindowCollapsed,
  setWindowDirty,
  showWindowGroup,
} from "../../windows.ts";
import { progressDialog } from "../../dialog.ts";
import { bindInactiveWindowHost } from "../../../platform/inactive-windows.ts";
import { on } from "../../bus.ts";
import { TOPIC_WINDOW_OPENED, TOPIC_WINDOWS_CHANGED } from "./window-system-events.ts";
import { isOnCurrentWorkspace, moveWindowToDesktop, windowDesktop } from "../../desktops.ts";
import { familyActive, follow, goesWith, hiddenWithOwner } from "./owned-windows.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
});

async function desktop(options: { effects?: SkiaEffectMeshBackend } = {}) {
  const width = 800;
  const height = 600;
  const assetRoot = resolve(import.meta.dir, "../../../..");
  const faces: Record<string, ArrayBuffer> = {};
  for (const asset of Object.values(CORE_FONT_FACES)) {
    faces[asset.id] = new Uint8Array(await readFile(resolve(assetRoot, asset.path))).buffer;
  }
  const stacks: Record<string, string[]> = {};
  for (const [role, stack] of Object.entries(CORE_FONT_ASSETS)) {
    stacks[role] = stack.map(({ id }) => id);
  }
  const fonts = {
    faces,
    stacks,
  };
  const surface = requireFixture(
    kit.MakeSurface(width, height),
    "window-policy-skia.test.ts:70: expected kit.MakeSurface(width, height)",
  );
  const text = new SkiaText(kit, fonts);
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  const palette = themePalette("light");
  const host = await createSkiaDesktopEnvironment({
    kit,
    ...(options.effects ? { effects: options.effects } : {}),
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
          read: () => {
            return fixturePromise(() => {
              throw new Error("No assets in this test");
            });
          },
        },
      },
      dispose: () => {
        scheduler.dispose();
        keyboard.dispose();
      },
    },
  });
  const environment = host.environment;
  attachHostServices(environment, {
    windows: createMountedWindowHost({ defaultApp: "dialog", logPrefix: "[skia-test]" }),
  });
  const uninstallEnvironment = installDesktopEnvironment(environment);
  const system = createDesktopWindowSystem(scheduler);
  const unbindSystem = bindDesktopWindowSystem(system);
  const geometry = new Map<string, { left: number; top: number; width: number; height: number }>();
  const mounts = createDesktopWindowMounts({
    environment,
    windowSystem: system,
    geometry: { load: (key) => geometry.get(key) ?? null, save: (k, g) => geometry.set(k, g) },
    root: environmentRootHost(environment),
  });
  const unbindMounts = bindWindowMounts(mounts);
  // Dialogs ask the app runtime which process owns them; none does here.
  const unbindApps = bindAppRuntime({ captureProcessScope: () => null } as unknown as AppRuntime);
  /** Let the policy's scheduled completions run. */
  const settle = async (milliseconds = 0) => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
    scheduler.advance(milliseconds);
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  /** Write the desktop as a PNG when YORE_SKIA_WINDOW_POLICY_CAPTURE names a directory. */
  const capture = async (name: string) => {
    const output = process.env.YORE_SKIA_WINDOW_POLICY_CAPTURE;
    if (!output) return;
    host.drawNow();
    const image = surface.makeImageSnapshot();
    try {
      await mkdir(output, { recursive: true });
      await writeFile(
        join(output, `${name}.png`),
        requireFixture(
          image.encodeToBytes(),
          "window-policy-skia.test.ts:133: expected image.encodeToBytes()",
        ),
      );
    } finally {
      image.delete();
    }
  };
  return {
    host,
    capture,
    system,
    environment,
    settle,
    mount: (title: string, extra: Record<string, unknown> = {}) =>
      mounts.mountWindow(
        { app: "probe", title, width: 240, height: 140, body: new Text(title), ...extra },
        null,
      ),
    dispose: () => {
      unbindApps();
      unbindMounts();
      mounts.dispose();
      unbindSystem();
      system.dispose();
      uninstallEnvironment();
      host.dispose();
    },
  };
}

function closeButtonBackground(host: Awaited<ReturnType<typeof desktop>>["host"], win: Window) {
  const tree = host.renderer.tree(windowSystem(win).frameId());
  tree.flush();
  let found: unknown = undefined;
  tree.scene.walk((node) => {
    if (node.kind === "window-close") found = tree.layout.get(node.id).paint.background;
  });
  return found;
}

test("native window policy: unsaved mark, close actions, minimize, workspaces and carry", async () => {
  const d = await desktop();
  try {
    const a = await d.mount("Alpha", { minId: "probe-alpha" });
    const b = await d.mount("Beta");
    const c = await d.mount("Gamma");
    await d.settle();

    // The unsaved mark is accepted frame state the Skia painter draws.
    expect(closeButtonBackground(d.host, a)).not.toEqual(FRAME_UNSAVED_CLOSE.background);
    setWindowDirty(a, true);
    expect(windowSystem(a).frameState().unsaved).toBe(true);
    expect(closeButtonBackground(d.host, a)).toEqual(FRAME_UNSAVED_CLOSE.background);
    await d.capture("skia-unsaved-close");
    setWindowDirty(a, false);
    expect(closeButtonBackground(d.host, a)).not.toEqual(FRAME_UNSAVED_CLOSE.background);

    // Minimize and restore, by the Window and by its mount id.
    minimizeWindow(a);
    await d.settle(600);
    expect(windowSystem(a).frameState().minimized).toBe(true);
    restoreWindow("probe-alpha");
    await d.settle(600);
    expect(windowSystem(a).frameState()).toMatchObject({ minimized: false, visible: true });

    // A close action stored on the semantic Window replaces the default close.
    let actions = 0;
    setWindowCloseAction(b, () => {
      actions++;
    });
    expect(await closeWindow(b)).toBe(true);
    await d.settle(300);
    expect(actions).toBe(1);
    expect(b.lifecycle).toBe("mounted");
    setWindowCloseAction(b, null);
    const roots = d.host.rootCount;
    expect(await closeWindow(b)).toBe(true);
    await d.settle(300);
    expect(b.lifecycle).toBe("disposed");
    expect(d.host.rootCount).toBe(roots - 1);

    // Virtual-desktop membership is semantic and parks the Skia frame.
    moveWindowToDesktop(c, 1);
    expect(isOnCurrentWorkspace(c)).toBe(false);
    expect(windowSystem(c).frameState().offDesktop).toBe(true);
    moveWindowToDesktop(c, 0);
    expect(windowSystem(c).frameState().offDesktop).toBe(false);

    // A carried group member and its settle are closed frame commands Skia
    // accepts; the settle is a semantic geometry event.
    const settled: unknown[] = [];
    c.onGeometryChange((frame) => settled.push(frame));
    windowSystem(c).setCarried("carried");
    windowSystem(c).setCarried("settling");
    windowSystem(c).setCarried(null);
    windowSystem(c).settleGeometry();
    expect(settled).toEqual([c.frame()]);

    showWindowGroup(a);
    await d.settle(600);

    // Hidden as a group and wanted again: it is shown, and has the keyboard.
    hideWindowGroup(a);
    await d.settle(600);
    expect(windowSystem(a).frameState()).toMatchObject({ closed: true, active: false });
    restoreWindow(a);
    await d.settle(600);
    expect(windowSystem(a).frameState()).toMatchObject({
      closed: false,
      visible: true,
      active: true,
    });
    expect(d.system.activeWindow()).toBe(a);
  } finally {
    d.dispose();
  }
});

test("software desktop minimizes without effects and keeps drawing", async () => {
  // A CPU surface (the browser's software fallback, #2250): the effect
  // meshes cannot draw, so a minimize goes straight to its end state.
  const d = await desktop({ effects: canvasKitEffectMeshBackend(kit, () => false) });
  const button = new Box().w(40).h(20);
  const anchor = d.environment.mount(button);
  try {
    const win = await d.mount("Alpha", { minId: "software-alpha" });
    const stopAnchor = publishWindowAnchor(win, button);
    await d.settle(16);
    d.host.drawNow();

    minimizeWindow(win);
    await d.settle(16);
    expect(() => {
      d.host.drawNow();
    }).not.toThrow();
    expect(windowSystem(win).frameState().minimized).toBe(true);

    restoreWindow("software-alpha");
    await d.settle(16);
    expect(() => {
      d.host.drawNow();
    }).not.toThrow();
    expect(windowSystem(win).frameState()).toMatchObject({ minimized: false, visible: true });

    expect(await closeWindow(win)).toBe(true);
    await d.settle(300);
    expect(() => {
      d.host.drawNow();
    }).not.toThrow();
    expect(win.lifecycle).toBe("disposed");
    stopAnchor();
  } finally {
    anchor.dispose();
    d.dispose();
  }
});

test("Skia focus changes notify taskbar and guest listeners through the empty desktop", async () => {
  const d = await desktop();
  const leads: Array<Window | null> = [];
  const stop = on(TOPIC_WINDOWS_CHANGED, () => leads.push(d.system.activeWindow()));
  try {
    const wine = await d.mount("Wine", { group: "wine-focus", minId: "wine-focus" });
    const buzz = await d.mount("Buzz", { group: "buzz-focus", minId: "buzz-focus" });
    await d.settle();
    leads.length = 0;

    wine.activate();
    await d.settle();
    expect(leads.at(-1)).toBe(wine);
    buzz.activate();
    await d.settle();
    expect(leads.at(-1)).toBe(buzz);
    wine.activate();
    await d.settle();
    expect(leads.at(-1)).toBe(wine);

    minimizeWindow(wine);
    await d.settle(600);
    expect(leads.at(-1)).toBe(buzz);
    minimizeWindow(buzz);
    await d.settle(600);
    expect(d.system.activeWindow()).toBeNull();
    expect(leads.at(-1)).toBeNull();

    restoreWindow("wine-focus");
    await d.settle(600);
    expect(leads.at(-1)).toBe(wine);
  } finally {
    stop();
    d.dispose();
  }
});

test("a Skia window's owner command updates shared desktop ownership", async () => {
  const d = await desktop();
  try {
    const parent = await d.mount("Parent");
    const child = await d.mount("Child");
    child.owner(parent);
    expect(d.system.ownerOf(child)).toBe(parent);
    child.owner(null);
    expect(d.system.ownerOf(child)).toBeNull();
  } finally {
    d.dispose();
  }
});

test("only a tool window (a dock panel's float) has a tool owner", async () => {
  const d = await desktop();
  try {
    const parent = await d.mount("Parent");
    const owned = await d.mount("Owned");
    const float = await d.mount("Float");
    d.system.setOwner(owned, parent);
    d.system.setOwner(float, parent, { tool: true });
    expect(d.system.ownerOf(owned)).toBe(parent);
    expect(d.system.toolOwnerOf(owned)).toBeNull();
    expect(d.system.toolOwnerOf(float)).toBe(parent);
    expect(d.system.toolOwnerOf(parent)).toBeNull();
  } finally {
    d.dispose();
  }
});

/** A window, two that belong to it, one that belongs to the second of those,
 *  and one of its own. */
async function family(d: Awaited<ReturnType<typeof desktop>>) {
  const main = await d.mount("Main");
  const palette = await d.mount("Palette");
  const dialog = await d.mount("Dialog");
  const question = await d.mount("Question");
  const other = await d.mount("Other");
  await d.settle(600);
  const belong = (win: Window, owner: Window | null) => {
    win.owner(owner);
    follow(win, owner);
  };
  belong(palette, main);
  belong(dialog, main);
  belong(question, dialog);
  return { main, palette, dialog, question, other, belong, owned: [palette, dialog, question] };
}
const stateOf = (win: Window) => windowSystem(win).frameState();
const inSight = (win: Window) => {
  const { visible, minimized, offDesktop } = stateOf(win);
  return visible && !minimized && !offDesktop;
};

test("what belongs to a window is minimized and rolled up with it, and back in its place", async () => {
  const d = await desktop();
  try {
    const { main, owned, dialog, question, other } = await family(d);
    dialog.setGeometry({ left: 333, top: 111 });
    const places = owned.map((win) => win.frame());
    expect(owned.map((win) => stateOf(win).taskButtonHidden)).toEqual([true, true, true]);
    expect(stateOf(main).taskButtonHidden).toBe(false);

    question.activate();
    await d.settle();
    expect(familyActive(main, d.system.windows())).toBe(true);
    expect(familyActive(other, d.system.windows())).toBe(false);
    minimizeWindow(main);
    await d.settle(600);
    expect(owned.map(inSight)).toEqual([false, false, false]);
    expect(owned.map((win) => stateOf(win).minimized)).toEqual([false, false, false]);
    // The keys go to a window that is there.
    expect(d.system.activeWindow()).toBe(other);
    restoreWindow(main);
    await d.settle(600);
    expect(owned.map(inSight)).toEqual([true, true, true]);

    question.activate();
    setWindowCollapsed(main, true);
    await d.settle(600);
    expect(owned.map(inSight)).toEqual([false, false, false]);
    expect(d.system.activeWindow()).toBe(main);
    setWindowCollapsed(main, false);
    await d.settle(600);
    expect(owned.map(inSight)).toEqual([true, true, true]);
    expect(owned.map((win) => win.frame())).toEqual(places);
  } finally {
    d.dispose();
  }
});

test("what belongs to a window is on its desktop, and raised with it", async () => {
  const d = await desktop();
  try {
    const { main, palette, dialog, question, owned, other } = await family(d);
    moveWindowToDesktop(question, 2);
    expect([main, ...owned].map(windowDesktop)).toEqual([2, 2, 2, 2]);
    expect([main, ...owned].map((win) => stateOf(win).offDesktop)).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(windowDesktop(other)).toBe(0);
    moveWindowToDesktop(main, 0);
    expect(owned.map(inSight)).toEqual([true, true, true]);

    const order = () =>
      [main, ...owned, other]
        .sort(
          (a, b) =>
            (windowSystem(a).authoredGeometry().zIndex ?? 0) -
            (windowSystem(b).authoredGeometry().zIndex ?? 0),
        )
        .map((win) => win.name());
    other.activate();
    main.activate();
    expect(order()).toEqual(["Other", "Main", "Palette", "Dialog", "Question"]);
    // One of several: the others stay above their window too.
    other.activate();
    palette.activate();
    expect(order()).toEqual(["Other", "Main", "Dialog", "Question", "Palette"]);
    other.activate();
    dialog.activate();
    expect(order()).toEqual(["Other", "Main", "Palette", "Dialog", "Question"]);
  } finally {
    d.dispose();
  }
});

test("a window that belonged to another is never lost", async () => {
  const d = await desktop();
  try {
    const { main, palette, dialog, question, owned, other, belong } = await family(d);
    // Minimized by itself it has a button; brought back, its window is too.
    minimizeWindow(palette);
    await d.settle(600);
    expect(stateOf(palette).taskButtonHidden).toBe(false);
    minimizeAllWindows();
    await d.settle(600);
    expect([main, other, dialog].map((win) => stateOf(win).minimized)).toEqual([true, true, false]);
    restoreWindow(palette);
    await d.settle(600);
    expect([main, ...owned].map(inSight)).toEqual([true, true, true, true]);
    expect(stateOf(palette).taskButtonHidden).toBe(true);

    // Shown while its window is away, it waits with it.
    minimizeWindow(main);
    await d.settle(600);
    windowSystem(palette).applyFrameState({ visible: true });
    expect(hiddenWithOwner(palette)).toBe(true);
    expect(inSight(palette)).toBe(false);
    // Its own window again, it shows.
    belong(palette, null);
    expect(inSight(palette)).toBe(true);
    expect(stateOf(palette).minimized).toBe(false);
    // In a circle it stays that.
    belong(main, question);
    expect(goesWith(main)).toBeNull();
    // Its window gone while it is out of sight.
    expect(inSight(dialog)).toBe(false);
    belong(dialog, null);
    expect(await closeWindow(main)).toBe(true);
    await d.settle(300);
    expect([dialog, question].map(inSight)).toEqual([true, true]);
  } finally {
    d.dispose();
  }
});

test("a progress dialog's titlebar close cancels it on the native renderer", async () => {
  const d = await desktop();
  try {
    let cancelled = 0;
    progressDialog({ title: "Copying", message: "Working" }, () => {
      cancelled++;
    });
    let dialog: Window | undefined;
    for (let i = 0; i < 50 && !dialog; i++) {
      await d.settle(10);
      dialog = d.system.windows().find((win) => win.app() === "dialog");
    }
    expect(dialog).toBeDefined();
    expect(
      await closeWindow(requireFixture(dialog, "window-policy-skia.test.ts:300: expected dialog")),
    ).toBe(true);
    await d.settle(300);
    expect(cancelled).toBe(1);
    expect(
      requireFixture(dialog, "window-policy-skia.test.ts:303: expected dialog").lifecycle,
    ).toBe("disposed");
  } finally {
    d.dispose();
  }
});

test("a progress dialog whose cancel loses something is cancelled by its button alone", async () => {
  const d = await desktop();
  try {
    let cancelled = 0;
    const shown = progressDialog(
      { title: "Machines", message: "Still saving", onlyButton: true },
      () => cancelled++,
    );
    let found: Window | undefined;
    for (let i = 0; i < 50 && !found; i++) {
      await d.settle(10);
      found = d.system.windows().find((win) => win.app() === "dialog");
    }
    const dialog = requireFixture(found, "window-policy-skia.test.ts: expected dialog");
    await d.settle(300);
    expect(dialog.pressWindowAction("cancel")).toBe(false);
    await closeWindow(dialog);
    await d.settle(300);
    expect(cancelled).toBe(0);
    expect(dialog.lifecycle).not.toBe("disposed");
    // The work is done.
    shown.close();
    await d.settle(300);
    expect(cancelled).toBe(0);
    expect(dialog.lifecycle).toBe("disposed");
  } finally {
    d.dispose();
  }
});

test("a progress dialog that opens by itself is in front without the keyboard", async () => {
  const d = await desktop();
  const announced: string[] = [];
  const release = bindInactiveWindowHost({
    announce(title) {
      announced.push(`${title}, with ${String(d.system.windows().length)} windows`);
      return Promise.resolve();
    },
  });
  try {
    let cancelled = 0;
    const main = await d.mount("Files");
    main.activate();
    await d.settle();
    progressDialog({ title: "Copying", message: "Working", opensInactive: true }, () => {
      cancelled++;
    });
    let found: Window | undefined;
    for (let i = 0; i < 50 && !found; i++) {
      await d.settle(10);
      found = d.system.windows().find((win) => win.app() === "dialog");
    }
    const dialog = requireFixture(found, "window-policy-skia.test.ts: expected dialog");
    await d.settle(300);
    // Its desktop was told before it was there.
    expect(announced).toEqual(["Copying, with 1 windows"]);
    expect([main.isActive(), dialog.isActive()]).toEqual([true, false]);
    const [front, behind] = [dialog, main].map(
      (win) => windowSystem(win).authoredGeometry().zIndex ?? 0,
    );
    expect(front).toBeGreaterThan(behind ?? 0);
    // Once the user goes to it, its keys are its own.
    dialog.activate();
    await d.settle();
    expect(dialog.isActive()).toBe(true);
    expect(dialog.pressWindowAction("cancel")).toBe(true);
    await d.settle(300);
    expect(cancelled).toBe(1);
  } finally {
    release();
    d.dispose();
  }
});

test("a progress dialog closed while its mount is still finishing cancels too", async () => {
  const d = await desktop();
  const closes: Promise<boolean>[] = [];
  // The desktop lists a window (and announces it) before its mount resolves.
  const stop = on<Window>(TOPIC_WINDOW_OPENED, (win) => {
    if (win.app() === "dialog") closes.push(closeWindow(win));
  });
  try {
    let cancelled = 0;
    progressDialog({ title: "Copying", message: "Working" }, () => {
      cancelled++;
    });
    for (let i = 0; i < 50 && !closes.length; i++) await d.settle(10);
    expect(closes).toHaveLength(1);
    expect(await closes[0]).toBe(true);
    for (let i = 0; i < 50 && d.system.windows().length; i++) await d.settle(50);
    expect(cancelled).toBe(1);
    expect(d.system.windows()).toEqual([]);
  } finally {
    stop();
    d.dispose();
  }
});

test("focus restore after a takeover reaches the Skia renderer", async () => {
  const d = await desktop();
  try {
    const field = new Input();
    const other = new Input();
    const win = await d.mount("Fields", { body: [field, other] });
    await d.settle();
    const focused = () => inputRoutingScopeFor(d.environment).focus.current()?.id ?? null;
    field.focus();
    await d.settle();
    expect(focused()).toBe(field.id);
    const token = captureFocus(d.environment);
    other.focus();
    await d.settle();
    expect(focused()).toBe(other.id);
    restoreFocus(token);
    await d.settle();
    expect(focused()).toBe(field.id);
    expect(win.lifecycle).toBe("mounted");
  } finally {
    d.dispose();
  }
});

test("pressing a window's focused field takes the desktop's focus back from another window", async () => {
  // The tree keeps its own focus while another window holds the desktop's
  // (Page's editor under its YoreLink dialog): a press there must report it.
  const d = await desktop();
  try {
    const first = new Input();
    const second = new Input();
    await d.mount("First", { body: [first] });
    await d.mount("Second", { body: [second] });
    await d.settle();
    const focused = () => inputRoutingScopeFor(d.environment).focus.current()?.id ?? null;
    first.focus();
    await d.settle();
    second.focus();
    await d.settle();
    expect(focused()).toBe(second.id);
    const renderer = d.host.renderer;
    const tree = requireFixture(
      d.host.inputRoots
        .snapshot()
        .roots.map((root) => renderer.tree(root.rootId))
        .find((candidate) => candidate.focus === first.id),
      "window-policy-skia.test.ts:374: expected d.host.inputRoots .snapshot() .roots.map((root) => renderer.tree(root.rootId)) .find((candidate) => candidate.focus === first.id)",
    );
    expect(tree).toBeDefined();
    const box = tree.visualRect(first.id);
    const at = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    for (const type of ["down", "up"] as const)
      renderer.pointer(tree, {
        type,
        ...at,
        pointerId: 1,
        pointerType: "mouse",
        primary: true,
        button: 0,
        buttons: type === "down" ? 1 : 0,
      });
    await d.settle();
    expect(focused()).toBe(first.id);
  } finally {
    d.dispose();
  }
});

test("a press released on a text field leaves the window's next press capturable", async () => {
  // Surf's address bar, then its Gecko canvas: the editor took the first
  // press, and its release must end that pointer's lifetime or the canvas's
  // capture on the next press finds the pointer inactive.
  const d = await desktop();
  try {
    const { Canvas } = await import("../../../gui/toolkit.ts");
    const field = new Input().value("file:///Home/Documents/page.html");
    const canvas = new Canvas().w(200).h(60);
    const captured: number[] = [];
    canvas.onPointer((sample) => {
      if (sample.phase !== "down") return;
      canvas.capturePointer(sample.pointerId);
      captured.push(sample.pointerId);
    });
    const win = await d.mount("Browser", { body: [field, canvas] });
    await d.settle();
    const renderer = d.host.renderer;
    const tree = renderer.tree(windowSystem(win).frameId());
    const press = (id: string) => {
      const box = tree.visualRect(id);
      const at = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      for (const type of ["down", "up"] as const)
        renderer.pointer(tree, {
          type,
          ...at,
          pointerId: 1,
          pointerType: "mouse",
          primary: true,
          button: 0,
          buttons: type === "down" ? 1 : 0,
        });
    };
    press(field.id);
    await d.settle();
    press(canvas.id);
    await d.settle();
    expect(captured).toEqual([1]);
  } finally {
    d.dispose();
  }
});

test("the native desktop's accessibility tree names a window and its controls", async () => {
  const d = await desktop();
  try {
    const { skiaAccessibleDesktop } =
      await import("../../../platform/renderer/skia-desktop-queries.ts");
    const { Button, Checkbox } = await import("../../../gui/toolkit.ts");
    const name = new Input().placeholder("Your name");
    name.value("Ada");
    await d.mount("Form", {
      body: [
        new Text("Hello there"),
        new Button("Save"),
        new Checkbox("Agree").checked(true),
        name,
      ],
    });
    await d.settle();
    name.focus();
    await d.settle();
    const roots = skiaAccessibleDesktop(d.host, { frames: true });
    const window = roots.flatMap((root) => root.nodes).find((node) => node.role === "window");
    expect(window?.name).toBe("Form");
    const flat: {
      role: string;
      name: string;
      value?: string;
      checked?: boolean;
      focused?: boolean;
    }[] = [];
    const walk = (nodes: readonly (typeof window & {})[]) => {
      for (const node of nodes) {
        flat.push({
          role: node.role,
          name: node.name,
          ...(node.value !== undefined ? { value: node.value } : {}),
          ...(node.checked !== undefined ? { checked: node.checked } : {}),
          ...(node.focused ? { focused: true } : {}),
        });
        walk(node.children);
      }
    };
    walk(requireFixture(window, "window-policy-skia.test.ts:482: expected window").children);
    expect(flat).toContainEqual({ role: "statictext", name: "Hello there" });
    expect(flat).toContainEqual({ role: "button", name: "Save" });
    expect(flat).toContainEqual({ role: "checkbox", name: "Agree", checked: true });
    expect(flat).toContainEqual({
      role: "textbox",
      name: "Your name",
      value: "Ada",
      focused: true,
    });
    expect(flat).toContainEqual({ role: "button", name: "Close" });
    // Frames are where the widgets are drawn.
    const save = requireFixture(
      window,
      "window-policy-skia.test.ts:494: expected window",
    ).children.find((node) => node.name === "Save");
    expect(save?.frame?.width).toBeGreaterThan(0);
  } finally {
    d.dispose();
  }
});
