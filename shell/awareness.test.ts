import { expect, test } from "bun:test";
import { Window } from "../sdk/gui/toolkit.ts";
import { recordingEnvironment } from "../sdk/gui/test-environment.ts";
import {
  bindInputObservers,
  onAwarenessActivity,
  type RawInputSample,
} from "../sdk/platform/input.ts";
import {
  bindDesktopWindowSystem,
  createDesktopWindowSystem,
} from "../sdk/system/windows/internal/desktop-window-binding.ts";
import { awarenessProp } from "../sdk/system/awareness/internal/awareness-state.ts";
import { installAwareness } from "./awareness.ts";

test("awareness observes actual semantic focus and host activity, and observer disposal", () => {
  const host = recordingEnvironment();
  const windows = createDesktopWindowSystem(host.scheduler);
  const releaseWindows = bindDesktopWindowSystem(windows);
  const win = new Window({ frame: { name: "notes", label: "My document" } });
  const mount = host.environment.mount(win);
  win.configure({ app: "notes", instanceKey: 7 });
  win.own(windows.register(win).unregister);
  windows.bringToFront(win);
  const activity = new Set<(sample: RawInputSample) => void>();
  const releaseInput = bindInputObservers({
    isAppInputCaptured: () => false,
    onInput(callback) {
      activity.add(callback);
      return () => {
        activity.delete(callback);
      };
    },
  });
  let stop = () => {};
  try {
    stop = installAwareness();
    expect(awarenessProp.get().focus).toEqual({
      appId: "notes",
      windowId: "7",
      title: "My document",
    });
    expect(activity.size).toBe(1);
    awarenessProp.set({ ...awarenessProp.get(), idleMs: 10000 });
    for (const fn of activity) fn({ type: "wheel" });
    expect(awarenessProp.get().idleMs).toBe(0);
    mount.dispose();
    expect(awarenessProp.get().focus).toBeNull();
    stop();
    awarenessProp.set({ ...awarenessProp.get(), idleMs: 123 });
    for (const fn of activity) fn({ type: "wheel" });
    expect(awarenessProp.get().idleMs).toBe(123);
    const stopProbe = onAwarenessActivity(() => {});
    expect(activity.size).toBe(1);
    stopProbe();
  } finally {
    stop();
    releaseInput();
    mount.dispose();
    windows.dispose();
    releaseWindows();
    host.environment.dispose();
  }
});
