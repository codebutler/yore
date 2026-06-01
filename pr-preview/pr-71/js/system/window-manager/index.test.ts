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
} from "./index.ts";

// Minimal HTMLElement stand-in: the orchestrator only touches .style (zIndex/
// left/top), .dataset, .isConnected, .offset{Left,Top}, and the active-chrome
// attribute toggles (toggleAttribute/removeAttribute, backed by a tiny attrs
// map so a test can assert [data-active]). We fake those so the activation /
// modal / reflow bookkeeping is testable under bun without a DOM. (Full
// drag/render behavior is Playwright's job — Task 8 Step 4.)
function fakeEl(left = 0, top = 0): HTMLElement {
  const attrs = new Map<string, string>();
  return {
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
  } as unknown as HTMLElement;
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
  const a = getWindow("a")!.el;
  const b = getWindow("b")!.el;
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
  expect(getWindow("amp")!.el.hasAttribute("data-active")).toBe(true);
  expect(getWindow("viz")!.el.hasAttribute("data-active")).toBe(true);
  expect(getWindow("calc")!.el.hasAttribute("data-active")).toBe(false);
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
  pushModal({ id: "m1", parentKey: null, el: fakeEl() });
  expect(isBlockedByModal("a")).toBe(true);
  popModal("m1");
  expect(isBlockedByModal("a")).toBe(false);
});

test("a sheet blocks only its parent window", () => {
  registerWindow({ instanceKey: "parent", el: fakeEl() });
  registerWindow({ instanceKey: "other", el: fakeEl() });
  pushModal({ id: "sheet1", parentKey: "parent", el: fakeEl() });
  expect(isBlockedByModal("parent")).toBe(true);
  expect(isBlockedByModal("other")).toBe(false);
});

test("modals stack above the window band", () => {
  const el = fakeEl();
  pushModal({ id: "m1", parentKey: null, el });
  expect(Number(el.style.zIndex)).toBeGreaterThanOrEqual(800);
});
