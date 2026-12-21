import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { Button, Input, Window } from "../../../gui/toolkit.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import { deferKeyDefault, type KeyDeferral } from "../../../gui/internal/key-hold.ts";
import { shellViewport } from "../../../platform/viewport.ts";
import { registerWindowEffects, windowEffects } from "../../../platform/renderer/window-effects.ts";
import { recordingEnvironment, recordingWindowEnvironment } from "../../../gui/test-environment.ts";
import { on } from "../../bus.ts";
import { TOPIC_BEFORE_CLOSE } from "./window-system-events.ts";
import {
  bindDesktopWindowSystem,
  createDesktopWindowSystem,
  desktopWindowSystem,
  hasOpenTransientWindow,
} from "./desktop-window-binding.ts";

import {
  bringToFront,
  clampToViewport,
  windowRegistration,
  removeFromActiveStack,
} from "./index.ts";
import { setWindowCloseAction } from "./window-policy-state.ts";

test("a held Enter replays its parent's Default while a sheet covers that form", () => {
  const host = recordingWindowEnvironment();
  const system = createDesktopWindowSystem(host.scheduler);
  const field = new Input();
  const pressed: number[] = [];
  let answer: KeyDeferral | null = null;
  field.onKeyDown(() => (answer = deferKeyDefault()));
  const parent = new Window().children([
    field,
    new Button("OK").defaultButton(true).onClick(() => void pressed.push(performance.now())),
  ]);
  const sheet = new Window().child(new Input());
  const parentMount = parent.mount(host.renderer, "desktop");
  const sheetMount = sheet.mount(host.renderer, "desktop");
  const parentRegistration = system.register(parent);
  const sheetRegistration = system.register(sheet);
  let releaseSheet = () => {};
  try {
    windowSystem(parent).reveal(false);
    parentMount.selectInputLead(true);
    const inputs = host.renderer.mounts[0].inputs;
    inputs.observeFocus({ id: field.id, focused: true });
    const result = inputs.key({
      kind: "down",
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      location: 0,
      repeat: false,
      shift: false,
      ctrl: false,
      alt: false,
      meta: false,
      inText: true,
      composing: false,
      preventDefault() {},
      consume() {},
    });
    expect(result.held).toBe(true);
    releaseSheet = system.presentTransient(sheet, parent);
    expect(system.inputWindow(parent)).toBe(sheet);
    const answeredAt = performance.now();
    const deferral = requireFixture<KeyDeferral>(
      answer,
      "desktop-window-binding.test.ts:67: expected answer",
    );
    deferral.answer("default");
    expect(pressed).toHaveLength(1);
    expect(pressed[0] - answeredAt).toBeLessThan(20);
  } finally {
    releaseSheet();
    sheetRegistration.unregister();
    parentRegistration.unregister();
    sheetMount.dispose();
    parentMount.dispose();
    system.dispose();
    host.environment.dispose();
  }
});

test("transient presence follows semantic sheets and modals without a renderer", () => {
  expect(hasOpenTransientWindow()).toBe(false);
  const host = recordingWindowEnvironment();
  const system = createDesktopWindowSystem(host.scheduler);
  const windows = [new Window(), new Window(), new Window()];
  const mounts = windows.map((win) => host.environment.mount(win));
  const registrations = windows.map((win) => system.register(win));
  const unbind = bindDesktopWindowSystem(system);
  let releaseSheet = () => {};
  let releaseModal = () => {};
  try {
    expect(hasOpenTransientWindow()).toBe(false);
    releaseSheet = system.presentTransient(windows[1], windows[0]);
    expect(hasOpenTransientWindow()).toBe(true);
    releaseSheet();
    expect(hasOpenTransientWindow()).toBe(false);
    releaseModal = system.presentTransient(windows[2], null);
    expect(hasOpenTransientWindow()).toBe(true);
    releaseModal();
    expect(hasOpenTransientWindow()).toBe(false);
  } finally {
    releaseModal();
    releaseSheet();
    unbind();
    for (const registration of registrations) registration.unregister();
    for (const mount of mounts) mount.dispose();
    system.dispose();
    host.environment.dispose();
  }
  expect(hasOpenTransientWindow()).toBe(false);
});

test("desktop window binding is exclusive and stale release cannot unbind a later lifetime", () => {
  const host = recordingEnvironment();
  const system = createDesktopWindowSystem(host.scheduler);
  const release = bindDesktopWindowSystem(system);
  try {
    expect(desktopWindowSystem()).toBe(system);
    expect(() => bindDesktopWindowSystem(system)).toThrow("already initialized");
    release();
    const releaseAgain = bindDesktopWindowSystem(system);
    try {
      release();
      expect(desktopWindowSystem()).toBe(system);
    } finally {
      releaseAgain();
    }
    expect(() => desktopWindowSystem()).toThrow("not initialized");
    system.dispose();
    expect(() => bindDesktopWindowSystem(system)).toThrow("disposed");
  } finally {
    release();
    system.dispose();
    host.environment.dispose();
  }
});

test("public activation and accepted close notification use the actual semantic window without a frame handle", async () => {
  const host = recordingEnvironment();
  const system = createDesktopWindowSystem(host.scheduler);
  const release = bindDesktopWindowSystem(system);
  const window = new Window();
  const mount = host.environment.mount(window);
  const registration = system.register(window);
  window.own(registration.unregister);
  const closing: unknown[] = [];
  const stop = on(TOPIC_BEFORE_CLOSE, (value) => closing.push(value));
  try {
    expect(windowRegistration(window)?.current()).toBe(true);
    expect(bringToFront(window)?.current()).toBe(true);
    expect(system.activeWindow()).toBe(window);
    removeFromActiveStack(window);
    expect(system.activeWindow()).toBeNull();
    expect(await system.close(window)).toBe(true);
    expect(closing).toEqual([window]);
    expect(window.lifecycle).toBe("disposed");
  } finally {
    stop();
    mount.dispose();
    system.dispose();
    release();
    host.environment.dispose();
  }
});

test("the same public minimize, restore and delayed close actions work without browser frame handles", async () => {
  const { minimizeWindow, restoreWindow, closeWindow } = await import("../../windows.ts");
  const host = recordingEnvironment();
  const system = createDesktopWindowSystem(host.scheduler);
  const release = bindDesktopWindowSystem(system);
  const appWindow = new Window();
  const mount = host.environment.mount(appWindow);
  const registration = system.register(appWindow);
  appWindow.own(registration.unregister);
  try {
    bringToFront(appWindow);
    minimizeWindow(appWindow);
    expect(appWindow.frameState().minimized).toBe(true);
    restoreWindow(appWindow);
    expect(appWindow.frameState().minimized).toBe(false);
    expect(appWindow.frameState().active).toBe(true);
    expect(await closeWindow(appWindow)).toBe(true);
    expect(appWindow.frameState().closed).toBe(true);
    expect(appWindow.lifecycle).toBe("mounted");
    host.scheduler.advance(250);
    expect(appWindow.lifecycle).toBe("disposed");
    expect(system.windows()).toEqual([]);
  } finally {
    mount.dispose();
    system.dispose();
    release();
    host.environment.dispose();
  }
});

test("a semantic close action handles a retained window without a browser frame", async () => {
  const { closeWindow, hideWindowGroup, showWindowGroup } = await import("../../windows.ts");
  const host = recordingEnvironment();
  const system = createDesktopWindowSystem(host.scheduler);
  const release = bindDesktopWindowSystem(system);
  const appWindow = new Window();
  const mount = host.environment.mount(appWindow);
  appWindow.own(system.register(appWindow).unregister);
  let closes = 0;
  setWindowCloseAction(appWindow, () => {
    closes++;
    hideWindowGroup(appWindow);
  });
  try {
    showWindowGroup(appWindow);
    expect(await closeWindow(appWindow)).toBe(true);
    expect(closes).toBe(1);
    expect(appWindow.lifecycle).toBe("mounted");
    host.scheduler.advance(500);
    expect(appWindow.frameState().minimized).toBe(true);
    showWindowGroup(appWindow);
    expect(appWindow.frameState().minimized).toBe(false);
    expect(await closeWindow(appWindow)).toBe(true);
    expect(closes).toBe(2);
  } finally {
    mount.dispose();
    system.dispose();
    release();
    host.environment.dispose();
  }
});

test("a close whose action already retired the window reports it closed", async () => {
  // A document's close removes its draft file, and the file's watcher
  // retires the window before the action answers "continue-default". The
  // close happened: it must not read as refused (an app quit then aborts
  // and leaves the app running with no window — Atlas's stale relaunch).
  const host = recordingEnvironment();
  const system = createDesktopWindowSystem(host.scheduler);
  const release = bindDesktopWindowSystem(system);
  const appWindow = new Window();
  const mount = host.environment.mount(appWindow);
  appWindow.own(system.register(appWindow).unregister);
  setWindowCloseAction(appWindow, () => {
    appWindow.dispose();
    return Promise.resolve("continue-default" as const);
  });
  try {
    expect(await system.close(appWindow)).toBe(true);
    expect(appWindow.lifecycle).toBe("disposed");
    expect(system.windows()).toEqual([]);
  } finally {
    mount.dispose();
    system.dispose();
    release();
    host.environment.dispose();
  }
});

test("close effects capture live content before the app's close action", async () => {
  const { closeWindow } = await import("../../windows.ts");
  const host = recordingEnvironment();
  const system = createDesktopWindowSystem(host.scheduler);
  const releaseSystem = bindDesktopWindowSystem(system);
  const appWindow = new Window();
  const mount = host.environment.mount(appWindow);
  appWindow.own(system.register(appWindow).unregister);
  const events: string[] = [];
  const releaseEffects = registerWindowEffects({
    ...windowEffects(),
    hostsEnabled: () => true,
    prepareCloseCapture: () => {
      return fixturePromise(() => {
        events.push("capture");
        return () => events.push("release");
      });
    },
    dissolve: () => events.push("dissolve"),
  });
  setWindowCloseAction(appWindow, () => {
    events.push("app close");
    return "continue-default";
  });
  try {
    expect(await closeWindow(appWindow)).toBe(true);
    expect(events).toEqual(["capture", "app close", "dissolve", "release"]);
  } finally {
    releaseEffects();
    mount.dispose();
    system.dispose();
    releaseSystem();
    host.environment.dispose();
  }
});

test("script geometry clamps from the semantic window frame and the shared working area", () => {
  const host = recordingWindowEnvironment(800, 600);
  const stopViewport = shellViewport.install({
    read: () => ({ width: 800, height: 600 }),
    scrollY: () => 0,
    subscribe: () => () => {},
  });
  const win = new Window();
  const mount = host.environment.mount(win);
  try {
    win.setGeometry({ width: 300, height: 200 });
    expect(clampToViewport(win, -1000, -1000)).toEqual({ left: -250, top: 0 });
    expect(clampToViewport(win, 1000, 1000)).toEqual({ left: 750, top: 586 });
  } finally {
    mount.dispose();
    stopViewport();
    host.environment.dispose();
  }
});

test("modality follows nested semantic transient lifetimes and restores input focus", () => {
  const host = recordingWindowEnvironment();
  const system = createDesktopWindowSystem(host.scheduler);
  const base = new Window();
  const modal = new Window();
  const sheet = new Window();
  const nestedModal = new Window();
  const windows = [base, modal, sheet, nestedModal];
  const mounts = windows.map((win) => host.environment.mount(win));
  for (const win of windows) win.own(system.register(win).unregister);
  let releaseModal = () => {};
  let releaseSheet = () => {};
  let releaseNested = () => {};
  try {
    system.bringToFront(base);
    releaseModal = system.presentTransient(modal, null);
    releaseSheet = system.presentTransient(sheet, modal);
    expect(system.modalityState()).toEqual({
      modalOpen: true,
      sheetOpen: true,
      modalPolicyCount: 1,
      sheetPolicyCount: 1,
    });
    expect(system.inputWindow(base)).toBe(sheet);
    releaseNested = system.presentTransient(nestedModal, null);
    expect(system.modalityState().modalPolicyCount).toBe(2);
    expect(system.inputWindow(base)).toBe(nestedModal);
    releaseNested();
    expect(system.inputWindow(base)).toBe(sheet);
    releaseSheet();
    expect(system.inputWindow(base)).toBe(modal);
    releaseModal();
    expect(system.modalityState()).toEqual({
      modalOpen: false,
      sheetOpen: false,
      modalPolicyCount: 0,
      sheetPolicyCount: 0,
    });
    expect(system.inputWindow(base)).toBe(base);
    expect(system.activeWindow()).toBe(base);
  } finally {
    releaseNested();
    releaseSheet();
    releaseModal();
    for (const mount of mounts) mount.dispose();
    system.dispose();
    host.environment.dispose();
  }
});

test("a retired transient registration cannot keep modality open", () => {
  const host = recordingWindowEnvironment();
  const system = createDesktopWindowSystem(host.scheduler);
  const modal = new Window();
  const mount = host.environment.mount(modal);
  const registration = system.register(modal);
  const release = system.presentTransient(modal, null);
  try {
    expect(system.modalityState().modalOpen).toBe(true);
    registration.unregister();
    expect(system.modalityState().modalOpen).toBe(false);
    release();
    release();
    expect(system.modalityState().modalPolicyCount).toBe(0);
  } finally {
    release();
    mount.dispose();
    system.dispose();
    host.environment.dispose();
  }
});

test("startup activation and taskbar strut changes apply original layout policy to windows without DOM peers", async () => {
  const { init, reserveStrut } = await import("./index.ts");
  const { shellViewport } = await import("../../../platform/viewport.ts");
  const host = recordingEnvironment();
  const system = createDesktopWindowSystem(host.scheduler);
  const release = bindDesktopWindowSystem(system);
  const stopViewport = shellViewport.install({
    read: () => ({ width: 800, height: 600 }),
    scrollY: () => 0,
    subscribe: () => () => {},
  });
  const commands: Array<{ left?: number; top?: number; width?: number; height?: number }> = [];
  const original = host.renderer.command.bind(host.renderer);
  host.renderer.command = (tree, command) => {
    if (command.type === "window-frame") {
      if (command.command.type === "read-frame")
        return {
          type: "window-frame",
          result: { type: "frame", frame: { left: 900, top: 700, width: 200, height: 100 } },
        };
      if (command.command.type === "set-geometry") commands.push(command.command.geometry);
    }
    return original(tree, command);
  };
  const first = new Window();
  const second = new Window();
  const mounts = [host.environment.mount(first), host.environment.mount(second)];
  first.own(system.register(first).unregister);
  second.own(system.register(second).unregister);
  let stop = () => {};
  let stopStrut = () => {};
  try {
    stop = init();
    expect(system.activeWindow()).toBe(first);
    second.applyFrameState({ maximized: true });
    stopStrut = reserveStrut({ edge: "bottom", size: 28 });
    expect(commands).toContainEqual({ left: 600, top: 472 });
    // A maximized frame hangs its 1px edge just past the working area.
    expect(commands).toContainEqual({ left: -1, top: -1, width: 802, height: 574 });
    stopStrut();
    expect(commands).toContainEqual({ left: -1, top: -1, width: 802, height: 602 });
  } finally {
    stopStrut();
    stop();
    for (const mount of mounts) mount.dispose();
    system.dispose();
    release();
    stopViewport();
    host.environment.dispose();
  }
});

// #2888: a taskbar measured before its first layout reports the whole
// screen, so its strut left no work area and every window opened during
// boot was clamped to y 0. A work area with no room is no screen to clamp
// to; the windows stay put until the struts change again.
test("a strut that leaves no work area moves no window, and a later change does", async () => {
  const { init, reserveStrut, strutsChanged } = await import("./index.ts");
  const host = recordingEnvironment();
  const system = createDesktopWindowSystem(host.scheduler);
  const release = bindDesktopWindowSystem(system);
  const stopViewport = shellViewport.install({
    read: () => ({ width: 800, height: 600 }),
    scrollY: () => 0,
    subscribe: () => () => {},
  });
  const commands: Array<{ left?: number; top?: number; width?: number; height?: number }> = [];
  const original = host.renderer.command.bind(host.renderer);
  host.renderer.command = (tree, command) => {
    if (command.type === "window-frame") {
      if (command.command.type === "read-frame")
        return {
          type: "window-frame",
          result: { type: "frame", frame: { left: 120, top: 80, width: 300, height: 500 } },
        };
      if (command.command.type === "set-geometry") commands.push(command.command.geometry);
    }
    return original(tree, command);
  };
  const placed = new Window();
  const maximized = new Window();
  const mounts = [host.environment.mount(placed), host.environment.mount(maximized)];
  placed.own(system.register(placed).unregister);
  maximized.own(system.register(maximized).unregister);
  let barHeight = 600;
  let stopStrut = () => {};
  let stop = () => {};
  try {
    stop = init();
    maximized.applyFrameState({ maximized: true });
    commands.length = 0;
    stopStrut = reserveStrut({ edge: "bottom", size: () => barHeight });
    expect(commands).toEqual([]);
    barHeight = 28;
    strutsChanged();
    // 80 + 500 is past the 572px work area: slid up to fit, not to 0.
    expect(commands).toContainEqual({ left: 120, top: 72 });
    expect(commands).toContainEqual({ left: -1, top: -1, width: 802, height: 574 });
  } finally {
    stopStrut();
    stop();
    for (const mount of mounts) mount.dispose();
    system.dispose();
    release();
    stopViewport();
    host.environment.dispose();
  }
});

test("closeWindow returns false safely for missing or non-object handles", async () => {
  const { closeWindow } = await import("../../windows.ts");
  const host = recordingEnvironment();
  const system = createDesktopWindowSystem(host.scheduler);
  const release = bindDesktopWindowSystem(system);
  try {
    expect(await closeWindow(undefined as unknown as Window)).toBe(false);
    expect(await closeWindow(null as unknown as Window)).toBe(false);
  } finally {
    system.dispose();
    release();
    host.environment.dispose();
  }
});
