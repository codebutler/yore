import { expect, test } from "bun:test";
import { Window } from "../../../gui/toolkit.ts";
import { recordingEnvironment } from "../../../gui/test-environment.ts";
import { on } from "../../bus.ts";
import { TOPIC_BEFORE_CLOSE } from "./window-system-events.ts";
import {
  bindDesktopWindowSystem,
  createDesktopWindowSystem,
  desktopWindowSystem,
} from "./desktop-window-binding.ts";
import { bringToFront, windowRegistration, removeFromActiveStack } from "./index.ts";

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
    expect(commands).toContainEqual({ left: 0, top: 0, width: 800, height: 572 });
    stopStrut();
    expect(commands).toContainEqual({ left: 0, top: 0, width: 800, height: 600 });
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
