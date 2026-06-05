import { test, expect, beforeEach } from "bun:test";
import {
  registerWindow,
  unregisterWindow,
  activate,
  activeWindow,
  setMinimized,
  pushModal,
  popModal,
  isBlockedByModal,
  registerReflowCluster,
  reflowCluster,
  _resetForTest,
} from "./index.ts";
import * as domWindowing from "/js/platform/dom/windowing/windows.ts";
import { setActivePlatform, type Platform } from "/js/platform/contract/index.ts";
import type { WindowHandle, Geometry, WindowRect } from "/js/platform/contract/windowing.ts";

// The WM routes the SHARED windowing ops (unregister / scrim / drag bridge /
// reset) through activePlatform().windowing; register the DOM windowing engine so
// they resolve headlessly. Per-window ops go through the WindowHandle instead, so
// only the shared service is needed here (double-cast — this is a test stub).
// oxlint-disable-next-line typescript/consistent-type-assertions
setActivePlatform({ windowing: domWindowing } as unknown as Platform);

// A headless WindowHandle stand-in: the WM drives every per-window DOM op through
// the handle now (z / active / display / geometry / minimize), so the fake just
// RECORDS what the orchestrator asks for — `z` and `active` are what the tests
// assert. No DOM needed; the per-window el is gone from the WM's reach entirely.
interface FakeHandle extends WindowHandle {
  z: string;
  active: boolean;
}
const testHandles = new Map<string, FakeHandle>();

function makeHandle(left = 0, top = 0): FakeHandle {
  const geo: Geometry = { left: `${left}px`, top: `${top}px`, width: "0px", height: "0px" };
  const rect: WindowRect = { left, top, width: 0, height: 0, right: left, bottom: top };
  const h: FakeHandle = {
    z: "",
    active: false,
    setZ(v) { this.z = String(v); },
    setActive(v) { this.active = v; },
    clearActive() { this.active = false; },
    hasAttention: () => false,
    setAttention() {},
    clearAttention() {},
    setDisplay() {},
    setOpacity() {},
    setBoxShadow() {},
    readGeometry: () => geo,
    measure: () => rect,
    applyGeometry() {},
    slideTo() {},
    setGripVisible() {},
    isConnected: () => true,
    offsetLeft: () => left,
    offsetTop: () => top,
    titlebarHeight: () => 20,
    setBodyInert() {},
    setReveal() {},
    isAnimating: () => false,
    minimizeToTaskbar: (onComplete) => onComplete(),
    restoreFromTaskbar() {},
    remove() {},
  };
  return h;
}

// Register a window with a fresh fake handle, tracking the handle so a test can
// assert the recorded z / active state (the WM holds handles in a private map).
function reg(entry: Parameters<typeof registerWindow>[0], left = 0, top = 0): FakeHandle {
  const h = makeHandle(left, top);
  testHandles.set(entry.instanceKey, h);
  registerWindow(entry, h);
  return h;
}
function handleOf(key: string): FakeHandle {
  const h = testHandles.get(key);
  if (!h) throw new Error(`window "${key}" has no test handle`);
  return h;
}

beforeEach(() => {
  _resetForTest();
  domWindowing._resetForTest();
  testHandles.clear();
});

test("activate raises a window and fires onActivate", () => {
  const acts: string[] = [];
  reg({ instanceKey: "a", onActivate: () => acts.push("a") });
  activate("a");
  expect(acts).toEqual(["a"]);
  expect(activeWindow()?.instanceKey).toBe("a");
});

test("activating a second window deactivates the first", () => {
  const log: string[] = [];
  reg({
    instanceKey: "a",
    onActivate: () => log.push("a:on"),
    onDeactivate: () => log.push("a:off"),
  });
  reg({
    instanceKey: "b",
    onActivate: () => log.push("b:on"),
    onDeactivate: () => log.push("b:off"),
  });
  activate("a");
  activate("b");
  expect(log).toEqual(["a:on", "a:off", "b:on"]);
  expect(activeWindow()?.instanceKey).toBe("b");
});

test("the [data-active] chrome state follows focus", () => {
  const a = reg({ instanceKey: "a" });
  const b = reg({ instanceKey: "b" });
  activate("a");
  expect(a.active).toBe(true);
  expect(b.active).toBe(false);
  // Focus moves: the old active window dims, the new one lights up.
  activate("b");
  expect(a.active).toBe(false);
  expect(b.active).toBe(true);
  // Minimizing the active window clears its active chrome.
  setMinimized("b", true);
  expect(b.active).toBe(false);
  // Closing clears it on the way out (and a still re-gains focus).
  unregisterWindow("a");
  expect(a.active).toBe(false);
});

test("a whole group co-lights [data-active] when any member activates", () => {
  reg({ instanceKey: "amp", group: "amp" });
  reg({ instanceKey: "viz", group: "amp" });
  reg({ instanceKey: "calc" });
  activate("calc");
  activate("amp");
  expect(handleOf("amp").active).toBe(true);
  expect(handleOf("viz").active).toBe(true);
  expect(handleOf("calc").active).toBe(false);
});

test("re-activating the already-active window does not re-fire hooks", () => {
  const log: string[] = [];
  reg({
    instanceKey: "a",
    onActivate: () => log.push("on"),
    onDeactivate: () => log.push("off"),
  });
  activate("a");
  activate("a");
  expect(log).toEqual(["on"]);
});

test("activate assigns a z-index in the window band", () => {
  const a = reg({ instanceKey: "a" });
  activate("a");
  const z = Number(a.z);
  expect(z).toBeGreaterThan(100);
  expect(z).toBeLessThan(700);
});

test("sticky windows are never the active window", () => {
  reg({ instanceKey: "note", sticky: true });
  reg({ instanceKey: "calc" });
  activate("calc");
  activate("note"); // raises z but is not eligible to be "active"
  expect(activeWindow()?.instanceKey).toBe("calc");
});

test("unregistering the active window hands focus to the previous one", () => {
  const log: string[] = [];
  reg({ instanceKey: "a", onActivate: () => log.push("a") });
  reg({ instanceKey: "b", onActivate: () => log.push("b") });
  activate("a");
  activate("b");
  unregisterWindow("b");
  expect(activeWindow()?.instanceKey).toBe("a");
  expect(log).toEqual(["a", "b", "a"]); // a re-activated after b closed
});

test("minimizing the active window moves focus to the previous one", () => {
  reg({ instanceKey: "a" });
  reg({ instanceKey: "b" });
  activate("a");
  activate("b");
  setMinimized("b", true);
  expect(activeWindow()?.instanceKey).toBe("a");
});

test("group members co-activate (whole group raised together)", () => {
  reg({ instanceKey: "amp", group: "amp" });
  reg({ instanceKey: "viz", group: "amp" });
  reg({ instanceKey: "calc" });
  activate("calc");
  activate("viz"); // clicking a group member raises the whole amp group
  // Both amp members get a fresh z (non-empty), calc keeps its older one.
  expect(Number(handleOf("amp").z)).toBeGreaterThan(0);
  expect(Number(handleOf("viz").z)).toBeGreaterThan(0);
});

test("reflowCluster bridge calls the registered cluster function", () => {
  const calls: string[] = [];
  registerReflowCluster((g) => calls.push(g));
  reg({ instanceKey: "amp", group: "amp" });
  activate("amp"); // activation reflows the cluster
  reflowCluster("amp");
  expect(calls).toContain("amp");
  expect(calls.length).toBeGreaterThanOrEqual(2);
});

// ── Modal host ──────────────────────────────────────────────────────────

test("a desktop-level modal blocks every window", () => {
  reg({ instanceKey: "a" });
  pushModal({ id: "m1", parentKey: null });
  expect(isBlockedByModal("a")).toBe(true);
  popModal("m1");
  expect(isBlockedByModal("a")).toBe(false);
});

test("a sheet does not block at the WM level (parent stays draggable)", () => {
  reg({ instanceKey: "parent" });
  reg({ instanceKey: "other" });
  pushModal({ id: "sheet1", parentKey: "parent" });
  // A sheet's modality is its parent BODY being inert (set by the sheet host),
  // NOT a WM-wide drag block: the parent titlebar stays draggable so the sheet
  // follows it, and the rest of the desktop stays usable. Only a desktop modal
  // (parentKey null) blocks at the WM level.
  expect(isBlockedByModal("parent")).toBe(false);
  expect(isBlockedByModal("other")).toBe(false);
});

test("modals stack above the window band", () => {
  // The modal window registers first (renderer Window widget); pushModal then
  // bumps its z through the window's handle by key.
  const h = reg({ instanceKey: "m1" });
  pushModal({ id: "m1", parentKey: null });
  expect(Number(h.z)).toBeGreaterThanOrEqual(800);
});
