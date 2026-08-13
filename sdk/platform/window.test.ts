import { describe, expect, test } from "bun:test";
import { FLAG_STORAGE, formatZIndex, WindowHandle, windowHandle } from "./window.ts";

// This module is the DOM boundary, so most of it can only be exercised in a
// browser (the Playwright pass covers drag/resize/z-order/minimize). What IS
// testable headless is the part a browser test would never catch cleanly:
// handle IDENTITY, and the enumeration of the legacy state vocabulary.

describe("formatZIndex (the setFrame z-index contract)", () => {
  test("numbers become unitless strings", () => {
    expect(formatZIndex(101)).toBe("101");
    expect(formatZIndex(0)).toBe("0");
  });

  test("strings pass through", () => {
    expect(formatZIndex("456")).toBe("456");
  });

  test("empty values clear the property", () => {
    expect(formatZIndex(null)).toBeNull();
    expect(formatZIndex(undefined)).toBeNull();
    expect(formatZIndex("")).toBeNull();
  });
});

describe("windowHandle interning", () => {
  // A handle only touches its element when a method runs, so the interning
  // contract is testable against a stand-in object — no DOM needed.
  const fakeWindow = () => ({ tagName: "DIV" });

  test("the same window always yields the SAME handle", () => {
    const el = fakeWindow();
    expect(windowHandle(el)).toBe(windowHandle(el));
  });

  test("different windows yield different handles", () => {
    expect(windowHandle(fakeWindow())).not.toBe(windowHandle(fakeWindow()));
  });

  test("handles behave in identity-keyed collections", () => {
    // The five collections this protects: the WM's activeStack array, its
    // `windows` Set, `windowOwners`, its observer map, and gui-app's
    // `instances`/`instanceValues`. All of them do exactly this.
    const a = fakeWindow();
    const b = fakeWindow();
    const set = new Set([windowHandle(a), windowHandle(b), windowHandle(a)]);
    expect(set.size).toBe(2);
    expect(set.has(windowHandle(a))).toBe(true);

    const state = new WeakMap<object, string>();
    state.set(windowHandle(a), "a");
    expect(state.get(windowHandle(a))).toBe("a");
    expect(state.has(windowHandle(b))).toBe(false);

    const stack = [windowHandle(a), windowHandle(b)];
    expect(stack.filter((w) => w !== windowHandle(a))).toEqual([windowHandle(b)]);
    expect(stack.indexOf(windowHandle(b))).toBe(1);
  });

  test("a handle passed back in returns THAT handle, not a new one", () => {
    // The WeakMap is keyed by elements, so a handle used to MISS it and mint a
    // second handle wrapping the handle itself — silent until a method reached
    // for classList/dataset. `windowAt()` has always had this guard; the two
    // agree now. `El.closestWindow()` returning a handle makes it reachable.
    const h = windowHandle(fakeWindow());
    expect(windowHandle(h)).toBe(h);
    expect(windowHandle(windowHandle(h))).toBe(h);
  });

  test("a stray _mint call cannot mint a duplicate — it interns too", () => {
    // `_mint` is @internal but a PUBLIC static; during the staged migration a
    // caller still holding a raw element could reach it directly. It must
    // consult the same intern cache as `windowHandle()`, both ways round.
    const el = fakeWindow() as unknown as HTMLElement;
    const viaFactory = windowHandle(el);
    expect(WindowHandle._mint(el)).toBe(viaFactory);
    const el2 = fakeWindow() as unknown as HTMLElement;
    const viaMint = WindowHandle._mint(el2);
    expect(WindowHandle._mint(el2)).toBe(viaMint);
    expect(windowHandle(el2)).toBe(viaMint);
  });

  test("a non-window argument names the function, not the WeakMap", () => {
    for (const bad of [null, undefined, "win", 7]) {
      expect(() => windowHandle(bad)).toThrow(/^windowHandle: expected a window element/);
    }
    // Specifically NOT the cryptic platform-internal failure it used to be.
    expect(() => windowHandle(null)).not.toThrow(/weak ?map/i);
    expect(() => windowHandle(null)).toThrow("got null");
    expect(() => windowHandle(undefined)).toThrow("got undefined");
  });
});

describe("WindowFlags storage table", () => {
  // The point of the table is that the window layer's class/dataset vocabulary
  // is written down ONCE. These pin the legacy spellings: change one and the
  // CSS (and every un-ported reader) stops matching.
  test("every flag maps to its legacy marker", () => {
    expect(FLAG_STORAGE).toEqual({
      active: { kind: "class", key: "active" },
      minimized: { kind: "class", key: "minimized" },
      maximized: { kind: "class", key: "maximized" },
      snapped: { kind: "class", key: "snapped" },
      collapsed: { kind: "class", key: "collapsed" },
      visible: { kind: "class", key: "visible" },
      offDesktop: { kind: "class", key: "yore-ws-hidden" },
      closed: { kind: "data", key: "closed" },
      animating: { kind: "data", key: "animating" },
      userClosed: { kind: "data", key: "userClosed" },
      detached: { kind: "data", key: "detached" },
      dirty: { kind: "attr", key: "data-dirty" },
      attention: { kind: "attr", key: "attention" },
    });
  });

  test("no two flags share a marker", () => {
    const keys = Object.values(FLAG_STORAGE).map((s) => `${s.kind}:${s.key}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
