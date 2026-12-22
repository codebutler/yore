import { expect, test } from "bun:test";
import { shellViewport } from "../../sdk/platform/viewport.ts";
import { bindStorageHost, type KeyValueStorage } from "../../sdk/platform/storage-host.ts";
import { workingArea } from "../../sdk/system/windows/internal/index.ts";
import {
  bindDesktopWindowSystem,
  createDesktopWindowSystem,
} from "../../sdk/system/windows/internal/desktop-window-binding.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { on } from "../../sdk/system/bus.ts";
import { initEdge, TOPIC_EDGE } from "./edge.ts";

function memory(): KeyValueStorage {
  const values = new Map<string, string>();
  return {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => void values.set(key, value),
    delete: (key) => void values.delete(key),
    clear: () => {
      values.clear();
    },
    entries: (prefix = "") => [...values].filter(([key]) => key.startsWith(prefix)),
  };
}

// #2888: the taskbar's box before its first layout is the whole screen. Its
// strut read that box, left no work area, and every window open by then was
// clamped to y 0. The strut reserves nothing until the bar has a laid-out
// size, and the work area follows each size it reports.
test("the taskbar strut reserves nothing until the bar is laid out, then follows it", () => {
  const unbindStorage = bindStorageHost({
    local: memory(),
    session: memory(),
    onLocalChange: () => () => {},
  });
  const host = recordingEnvironment();
  const system = createDesktopWindowSystem(host.scheduler);
  const unbindSystem = bindDesktopWindowSystem(system);
  const stopViewport = shellViewport.install({
    read: () => ({ width: 800, height: 600 }),
    scrollY: () => 0,
    subscribe: () => () => {},
  });
  const edges: unknown[] = [];
  const stopEdges = on(TOPIC_EDGE, (edge: unknown) => void edges.push(edge));
  let rect = { width: 800, height: 600 };
  const resized: Array<() => void> = [];
  const dispose = initEdge({
    rect: () => rect,
    onOwnResize(handler) {
      resized.push(handler);
    },
  });
  try {
    expect(workingArea().height).toBe(600);
    edges.length = 0;
    rect = { width: 800, height: 28 };
    for (const handler of resized) handler();
    expect(workingArea()).toMatchObject({ top: 0, bottom: 572, height: 572 });
    // The desktop's icons and the floaters re-anchor to the new work area.
    expect(edges).toEqual(["bottom"]);
    rect = { width: 800, height: 40 };
    for (const handler of resized) handler();
    expect(workingArea().height).toBe(560);
  } finally {
    dispose();
    stopEdges();
  }
  expect(workingArea().height).toBe(600);
  stopViewport();
  system.dispose();
  unbindSystem();
  host.environment.dispose();
  unbindStorage();
});

// #2930: iOS reports its status bar and home indicator as the viewport's safe
// area. The work area leaves it out, and the taskbar, which pads itself into
// the safe area on its edge (its face runs under the home indicator), counts
// only the rest of its thickness — not the inset twice, and not under the
// status bar.
test("the work area leaves out the safe area, and the taskbar strut counts only its own part", () => {
  const unbindStorage = bindStorageHost({
    local: memory(),
    session: memory(),
    onLocalChange: () => () => {},
  });
  const host = recordingEnvironment();
  const system = createDesktopWindowSystem(host.scheduler);
  const unbindSystem = bindDesktopWindowSystem(system);
  let safeArea = { top: 32, right: 0, bottom: 20, left: 0 };
  const stopViewport = shellViewport.install({
    read: () => ({ width: 834, height: 1210, safeArea }),
    scrollY: () => 0,
    subscribe: () => () => {},
  });
  // Bottom edge: 28 of bar plus the 20 it pads into the home indicator.
  let rect = { width: 834, height: 48 };
  const resized: Array<() => void> = [];
  const dispose = initEdge({
    rect: () => rect,
    onOwnResize(handler) {
      resized.push(handler);
    },
  });
  try {
    for (const handler of resized) handler();
    expect(workingArea()).toMatchObject({ top: 32, bottom: 1162, left: 0, right: 834 });
    // A rotation moves the safe area alone; the work area follows it.
    safeArea = { top: 24, right: 0, bottom: 20, left: 0 };
    expect(workingArea()).toMatchObject({ top: 24, bottom: 1162 });
    // A safe area on the sides (a landscape notch) narrows the work area too.
    safeArea = { top: 0, right: 47, bottom: 21, left: 47 };
    rect = { width: 834, height: 49 };
    for (const handler of resized) handler();
    expect(workingArea()).toMatchObject({ top: 0, left: 47, right: 787, bottom: 1161 });
  } finally {
    dispose();
  }
  stopViewport();
  system.dispose();
  unbindSystem();
  host.environment.dispose();
  unbindStorage();
});
