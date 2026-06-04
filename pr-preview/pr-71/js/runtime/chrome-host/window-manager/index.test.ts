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
// modal / reflow bookkeeping is testable under bun without a DOM.
//
// Cast to HTMLElement: registerWindow + the windowing host require HTMLElement;
// this headless fake implements only the orchestrator-used subset (FakeEl above).
// The named intermediate type documents the shape; the cast is unavoidable
// without a DOM.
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

// Resolve a registered window's frame from the WindowingHost registry (el lives
// there now, NOT on the WM entry) — throws if missing so a test never silently
// operates on undefined state.
function elOf(key: string): HTMLElement {
  const el = domWindowing.hostEl(key);
  if (!el) throw new Error(`window "${key}" has no registered frame`);
  return el;
}

beforeEach(() => {
  _resetForTest();
  domWindowing._resetForTest();
});

test("activate raises a window and fires onActivate", () => {
  const acts: string[] = [];
  registerWindow({ instanceKey: "a", onActivate: () => acts.push("a") }, fakeEl());
  activate("a");
  expect(acts).toEqual(["a"]);
  expect(activeWindow()?.instanceKey).toBe("a");
});

test("activating a second window deactivates the first", () => {
  const log: string[] = [];
  registerWindow({
    instanceKey: "a",
    onActivate: () => log.push("a:on"),
    onDeactivate: () => log.push("a:off"),
  }, fakeEl());
  registerWindow({
    instanceKey: "b",
    onActivate: () => log.push("b:on"),
    onDeactivate: () => log.push("b:off"),
  }, fakeEl());
  activate("a");
  activate("b");
  expect(log).toEqual(["a:on", "a:off", "b:on"]);
  expect(activeWindow()?.instanceKey).toBe("b");
});

test("the [data-active] chrome attribute follows focus", () => {
  registerWindow({ instanceKey: "a" }, fakeEl());
  registerWindow({ instanceKey: "b" }, fakeEl());
  const a = elOf("a");
  const b = elOf("b");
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
  registerWindow({ instanceKey: "amp", group: "amp" }, fakeEl());
  registerWindow({ instanceKey: "viz", group: "amp" }, fakeEl());
  registerWindow({ instanceKey: "calc" }, fakeEl());
  activate("calc");
  activate("amp");
  expect(elOf("amp").hasAttribute("data-active")).toBe(true);
  expect(elOf("viz").hasAttribute("data-active")).toBe(true);
  expect(elOf("calc").hasAttribute("data-active")).toBe(false);
});

test("re-activating the already-active window does not re-fire hooks", () => {
  const log: string[] = [];
  registerWindow({
    instanceKey: "a",
    onActivate: () => log.push("on"),
    onDeactivate: () => log.push("off"),
  }, fakeEl());
  activate("a");
  activate("a");
  expect(log).toEqual(["on"]);
});

test("activate assigns a z-index in the window band", () => {
  registerWindow({ instanceKey: "a" }, fakeEl());
  activate("a");
  const z = Number(elOf("a").style.zIndex);
  expect(z).toBeGreaterThan(100);
  expect(z).toBeLessThan(700);
});

test("sticky windows are never the active window", () => {
  registerWindow({ instanceKey: "note", sticky: true }, fakeEl());
  registerWindow({ instanceKey: "calc" }, fakeEl());
  activate("calc");
  activate("note"); // raises z but is not eligible to be "active"
  expect(activeWindow()?.instanceKey).toBe("calc");
});

test("unregistering the active window hands focus to the previous one", () => {
  const log: string[] = [];
  registerWindow({ instanceKey: "a", onActivate: () => log.push("a") }, fakeEl());
  registerWindow({ instanceKey: "b", onActivate: () => log.push("b") }, fakeEl());
  activate("a");
  activate("b");
  unregisterWindow("b");
  expect(activeWindow()?.instanceKey).toBe("a");
  expect(log).toEqual(["a", "b", "a"]); // a re-activated after b closed
});

test("minimizing the active window moves focus to the previous one", () => {
  registerWindow({ instanceKey: "a" }, fakeEl());
  registerWindow({ instanceKey: "b" }, fakeEl());
  activate("a");
  activate("b");
  setMinimized("b", true);
  expect(activeWindow()?.instanceKey).toBe("a");
});

test("group members co-activate (whole group raised together)", () => {
  registerWindow({ instanceKey: "amp", group: "amp" }, fakeEl());
  registerWindow({ instanceKey: "viz", group: "amp" }, fakeEl());
  registerWindow({ instanceKey: "calc" }, fakeEl());
  activate("calc");
  activate("viz"); // clicking a group member raises the whole amp group
  // Both amp members get a fresh z (non-empty), calc keeps its older one.
  expect(Number(elOf("amp").style.zIndex)).toBeGreaterThan(0);
  expect(Number(elOf("viz").style.zIndex)).toBeGreaterThan(0);
});

test("reflowCluster bridge calls the registered cluster function", () => {
  const calls: string[] = [];
  registerReflowCluster((g) => calls.push(g));
  registerWindow({ instanceKey: "amp", group: "amp" }, fakeEl());
  activate("amp"); // activation reflows the cluster
  reflowCluster("amp");
  expect(calls).toContain("amp");
  expect(calls.length).toBeGreaterThanOrEqual(2);
});

// ── Modal host ──────────────────────────────────────────────────────────

test("a desktop-level modal blocks every window", () => {
  registerWindow({ instanceKey: "a" }, fakeEl());
  pushModal({ id: "m1", parentKey: null });
  expect(isBlockedByModal("a")).toBe(true);
  popModal("m1");
  expect(isBlockedByModal("a")).toBe(false);
});

test("a sheet does not block at the WM level (parent stays draggable)", () => {
  registerWindow({ instanceKey: "parent" }, fakeEl());
  registerWindow({ instanceKey: "other" }, fakeEl());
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
  registerWindow({ instanceKey: "m1" }, el);
  pushModal({ id: "m1", parentKey: null });
  expect(Number(el.style.zIndex)).toBeGreaterThanOrEqual(800);
});
