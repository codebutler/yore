import { test, expect, beforeEach } from "bun:test";
import {
  registerWindow,
  unregisterWindow,
  getWindow,
  activate,
  activeWindow,
  setMinimized,
  pushModal,
  popModal,
  isBlockedByModal,
  registerReflowCluster,
  reflowCluster,
  listWindows,
  _resetForTest,
  type WindowEntry,
} from "./index.ts";
import * as domWindowing from "/js/platform/dom/windowing/windows.ts";
import { setActivePlatform, type Platform } from "/js/platform/contract/index.ts";

// The WM routes every DOM op through activePlatform().windowing; register the DOM
// windowing engine so it resolves headlessly. Only windowing is exercised here, so
// the rest of Platform is unneeded (double-cast — this is a test stub).
// oxlint-disable-next-line typescript/consistent-type-assertions
setActivePlatform({ windowing: domWindowing } as unknown as Platform);

// Exact subset of HTMLElement that index.ts touches: style.(zIndex/left/top),
// dataset, isConnected, offsetLeft, offsetTop, toggleAttribute, removeAttribute,
// hasAttribute. Named so the cast below is structurally grounded, not opaque.
interface FakeEl {
  style: { zIndex: string; left: string; top: string };
  dataset: Record<string, string | undefined>;
  isConnected: boolean;
  offsetLeft: number;
  offsetTop: number;
  toggleAttribute(name: string, force?: boolean): boolean;
  removeAttribute(name: string): void;
  hasAttribute(name: string): boolean;
}

// Minimal HTMLElement stand-in: the orchestrator only touches .style (zIndex/
// left/top), .dataset, .isConnected, .offset{Left,Top}, and the active-chrome
// attribute toggles (toggleAttribute/removeAttribute, backed by a tiny attrs
// map so a test can assert [data-active]). We fake those so the activation /
// modal / reflow bookkeeping is testable under bun without a DOM. (Full
// drag/render behavior is Playwright's job — Task 8 Step 4.)
//
// Cast to HTMLElement: WindowEntry.el requires HTMLElement; this headless fake
// implements only the orchestrator-used subset (FakeEl above). The named
// intermediate type documents the shape; the cast is unavoidable without a DOM.
function fakeEl(left = 0, top = 0): HTMLElement {
  const attrs = new Map<string, string>();
  const fake: FakeEl = {
    style: { zIndex: "", left: `${left}px`, top: `${top}px` },
    dataset: {},
    isConnected: true,
    offsetLeft: left,
    offsetTop: top,
    toggleAttribute(name: string, force?: boolean): boolean {
      const want = force ?? !attrs.has(name);
      if (want) attrs.set(name, "");
      else attrs.delete(name);
      return want;
    },
    removeAttribute(name: string): void {
      attrs.delete(name);
    },
    hasAttribute(name: string): boolean {
      return attrs.has(name);
    },
  };
  // oxlint-disable-next-line typescript/consistent-type-assertions
  return fake as unknown as HTMLElement;
}

// Retrieve a window that was just registered — throws a clear error if missing
// so a test never silently operates on undefined state.
function mustGetWindow(key: string): WindowEntry {
  const w = getWindow(key);
  if (!w) throw new Error(`window "${key}" not found in registry`);
  return w;
}

beforeEach(() => _resetForTest());

test("activate raises a window and fires onActivate", () => {
  const acts: string[] = [];
  registerWindow({ instanceKey: "a", el: fakeEl(), onActivate: () => acts.push("a") });
  activate("a");
  expect(acts).toEqual(["a"]);
  expect(activeWindow()?.instanceKey).toBe("a");
});

test("activating a second window deactivates the first", () => {
  const log: string[] = [];
  registerWindow({
    instanceKey: "a",
    el: fakeEl(),
    onActivate: () => log.push("a:on"),
    onDeactivate: () => log.push("a:off"),
  });
  registerWindow({
    instanceKey: "b",
    el: fakeEl(),
    onActivate: () => log.push("b:on"),
    onDeactivate: () => log.push("b:off"),
  });
  activate("a");
  activate("b");
  expect(log).toEqual(["a:on", "a:off", "b:on"]);
  expect(activeWindow()?.instanceKey).toBe("b");
});

test("the [data-active] chrome attribute follows focus", () => {
  registerWindow({ instanceKey: "a", el: fakeEl() });
  registerWindow({ instanceKey: "b", el: fakeEl() });
  const a = mustGetWindow("a").el;
  const b = mustGetWindow("b").el;
  activate("a");
  expect(a.hasAttribute("data-active")).toBe(true);
  expect(b.hasAttribute("data-active")).toBe(false);
  // Focus moves: the old active window dims, the new one lights up.
  activate("b");
  expect(a.hasAttribute("data-active")).toBe(false);
  expect(b.hasAttribute("data-active")).toBe(true);
  // Minimizing the active window clears its active chrome.
  setMinimized("b", true);
  expect(b.hasAttribute("data-active")).toBe(false);
  // Closing clears it on the way out (and a still re-gains focus).
  unregisterWindow("a");
  expect(a.hasAttribute("data-active")).toBe(false);
});

test("a whole group co-lights [data-active] when any member activates", () => {
  registerWindow({ instanceKey: "amp", el: fakeEl(), group: "amp" });
  registerWindow({ instanceKey: "viz", el: fakeEl(), group: "amp" });
  registerWindow({ instanceKey: "calc", el: fakeEl() });
  activate("calc");
  activate("amp");
  expect(mustGetWindow("amp").el.hasAttribute("data-active")).toBe(true);
  expect(mustGetWindow("viz").el.hasAttribute("data-active")).toBe(true);
  expect(mustGetWindow("calc").el.hasAttribute("data-active")).toBe(false);
});

test("re-activating the already-active window does not re-fire hooks", () => {
  const log: string[] = [];
  registerWindow({
    instanceKey: "a",
    el: fakeEl(),
    onActivate: () => log.push("on"),
    onDeactivate: () => log.push("off"),
  });
  activate("a");
  activate("a");
  expect(log).toEqual(["on"]);
});

test("activate assigns a z-index in the window band", () => {
  registerWindow({ instanceKey: "a", el: fakeEl() });
  activate("a");
  const z = Number(listWindows()[0].el.style.zIndex);
  expect(z).toBeGreaterThan(100);
  expect(z).toBeLessThan(700);
});

test("sticky windows are never the active window", () => {
  registerWindow({ instanceKey: "note", el: fakeEl(), sticky: true });
  registerWindow({ instanceKey: "calc", el: fakeEl() });
  activate("calc");
  activate("note"); // raises z but is not eligible to be "active"
  expect(activeWindow()?.instanceKey).toBe("calc");
});

test("unregistering the active window hands focus to the previous one", () => {
  const log: string[] = [];
  registerWindow({ instanceKey: "a", el: fakeEl(), onActivate: () => log.push("a") });
  registerWindow({ instanceKey: "b", el: fakeEl(), onActivate: () => log.push("b") });
  activate("a");
  activate("b");
  unregisterWindow("b");
  expect(activeWindow()?.instanceKey).toBe("a");
  expect(log).toEqual(["a", "b", "a"]); // a re-activated after b closed
});

test("minimizing the active window moves focus to the previous one", () => {
  registerWindow({ instanceKey: "a", el: fakeEl() });
  registerWindow({ instanceKey: "b", el: fakeEl() });
  activate("a");
  activate("b");
  setMinimized("b", true);
  expect(activeWindow()?.instanceKey).toBe("a");
});

test("group members co-activate (whole group raised together)", () => {
  registerWindow({ instanceKey: "amp", el: fakeEl(), group: "amp" });
  registerWindow({ instanceKey: "viz", el: fakeEl(), group: "amp" });
  registerWindow({ instanceKey: "calc", el: fakeEl() });
  activate("calc");
  activate("viz"); // clicking a group member raises the whole amp group
  // Both amp members get a fresh z (non-empty), calc keeps its older one.
  const byKey = Object.fromEntries(listWindows().map((e) => [e.instanceKey, e]));
  expect(Number(byKey.amp.el.style.zIndex)).toBeGreaterThan(0);
  expect(Number(byKey.viz.el.style.zIndex)).toBeGreaterThan(0);
});

test("reflowCluster bridge calls the registered cluster function", () => {
  const calls: string[] = [];
  registerReflowCluster((g) => calls.push(g));
  registerWindow({ instanceKey: "amp", el: fakeEl(), group: "amp" });
  activate("amp"); // activation reflows the cluster
  reflowCluster("amp");
  expect(calls).toContain("amp");
  expect(calls.length).toBeGreaterThanOrEqual(2);
});

// ── Modal host ──────────────────────────────────────────────────────────

test("a desktop-level modal blocks every window", () => {
  registerWindow({ instanceKey: "a", el: fakeEl() });
  pushModal({ id: "m1", parentKey: null });
  expect(isBlockedByModal("a")).toBe(true);
  popModal("m1");
  expect(isBlockedByModal("a")).toBe(false);
});

test("a sheet does not block at the WM level (parent stays draggable)", () => {
  registerWindow({ instanceKey: "parent", el: fakeEl() });
  registerWindow({ instanceKey: "other", el: fakeEl() });
  pushModal({ id: "sheet1", parentKey: "parent" });
  // A sheet's modality is its parent BODY being inert (set by the sheet host),
  // NOT a WM-wide drag block: the parent titlebar stays draggable so the sheet
  // follows it, and the rest of the desktop stays usable. Only a desktop modal
  // (parentKey null) blocks at the WM level.
  expect(isBlockedByModal("parent")).toBe(false);
  expect(isBlockedByModal("other")).toBe(false);
});

test("modals stack above the window band", () => {
  const el = fakeEl();
  // The modal window registers first (renderer Window widget); pushModal then
  // bumps its z through the pc-os/windows capability by key.
  registerWindow({ instanceKey: "m1", el });
  pushModal({ id: "m1", parentKey: null });
  expect(Number(el.style.zIndex)).toBeGreaterThanOrEqual(800);
});
