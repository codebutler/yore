import { test, expect, beforeEach } from "bun:test";
import {
  registerPopup,
  closePopup,
  closeOwnedByWindow,
  closeOwnedByWindows,
  onWindowFocusLoss,
  closeTopmost,
  onClickOutside,
  _resetPopupRegistry,
  _popupCount,
  type PopupKind,
  type PopupRecord,
} from "./popup-registry.ts";

let closed: string[];
beforeEach(() => {
  _resetPopupRegistry();
  closed = [];
});

// Build a record; close() records the id so tests can assert what closed + order.
function rec(id: string, kind: PopupKind, opts: Partial<PopupRecord> = {}): PopupRecord {
  return {
    id,
    kind,
    ownerWindow: "w1",
    parent: null,
    closeOnFocusLoss: false,
    closeOnClickOutside: true,
    closeOnEsc: true,
    close: () => closed.push(id),
    ...opts,
  };
}
// A containment predicate over a fixed set of node tokens — the PopupRecord
// `contains?: (target) => boolean` shape the registry calls for click-outside.
function containsOf(contained: Node[]): (n: Node | null) => boolean {
  return (n) => n !== null && contained.includes(n);
}

// Returns a plain object typed as Node via overload — at runtime these tokens
// are only compared by identity inside the fake el.contains check above.
function nodeToken(): Node;
function nodeToken(): object { return {}; }

test("register / unregister tracks count without calling close", () => {
  const un = registerPopup(rec("a", "menu"));
  expect(_popupCount()).toBe(1);
  un();
  expect(_popupCount()).toBe(0);
  expect(closed).toEqual([]); // unregister never calls close()
});

test("closePopup cascades to descendants, deepest-first", () => {
  registerPopup(rec("menu", "menu"));
  registerPopup(rec("sub", "popover", { parent: "menu" }));
  registerPopup(rec("subsub", "popover", { parent: "sub" }));
  closePopup("menu");
  expect(closed).toEqual(["subsub", "sub", "menu"]); // descendants before ancestor
  expect(_popupCount()).toBe(0);
});

test("closeOwnedByWindow closes all popups of that window only", () => {
  registerPopup(rec("a", "menu", { ownerWindow: "w1" }));
  registerPopup(rec("b", "contextmenu", { ownerWindow: "w1" }));
  registerPopup(rec("c", "menu", { ownerWindow: "w2" }));
  closeOwnedByWindow("w1");
  expect(closed.sort()).toEqual(["a", "b"]);
  expect(_popupCount()).toBe(1); // w2's popup survives
});

test("closeOwnedByWindows (app quit) closes popups of any of the app's windows", () => {
  registerPopup(rec("a", "menu", { ownerWindow: "w1" }));
  registerPopup(rec("b", "popover", { ownerWindow: "w2" }));
  registerPopup(rec("sys", "menu", { ownerWindow: null }));
  closeOwnedByWindows(["w1", "w2"]);
  expect(closed.sort()).toEqual(["a", "b"]);
  expect(_popupCount()).toBe(1); // system-owned (null) survives
});

test("focus-loss closes menus/contextmenu/autocomplete/tooltip, keeps popover + dialog", () => {
  registerPopup(rec("menu", "menu"));
  registerPopup(rec("ctx", "contextmenu"));
  registerPopup(rec("ac", "autocomplete"));
  registerPopup(rec("tip", "tooltip"));
  registerPopup(rec("pop", "popover")); // closeOnFocusLoss default false → stays
  registerPopup(rec("dlg", "dialog"));  // focus-trapped → never
  onWindowFocusLoss("w1");
  expect(closed.sort()).toEqual(["ac", "ctx", "menu", "tip"]);
  expect(_popupCount()).toBe(2); // popover + dialog remain
});

test("focus-loss closes a popover that opted in via closeOnFocusLoss", () => {
  registerPopup(rec("pop", "popover", { closeOnFocusLoss: true }));
  onWindowFocusLoss("w1");
  expect(closed).toEqual(["pop"]);
});

test("Esc closes the single topmost layer by kind priority (contextmenu before menu)", () => {
  registerPopup(rec("menu", "menu"));
  registerPopup(rec("ctx", "contextmenu"));
  expect(closeTopmost()).toBe(true);
  expect(closed).toEqual(["ctx"]); // contextmenu outranks menu
  expect(closeTopmost()).toBe(true);
  expect(closed).toEqual(["ctx", "menu"]);
  expect(closeTopmost()).toBe(false); // nothing left
});

test("Esc respects closeOnEsc=false and the popover→dialog tail of the order", () => {
  registerPopup(rec("dlg", "dialog"));
  registerPopup(rec("pop", "popover", { closeOnEsc: false })); // opted out
  expect(closeTopmost()).toBe(true);
  expect(closed).toEqual(["dlg"]); // popover ineligible → dialog closes
});

test("Esc ties break by most-recent within a kind", () => {
  registerPopup(rec("m1", "menu"));
  registerPopup(rec("m2", "menu"));
  closeTopmost();
  expect(closed).toEqual(["m2"]); // most recently registered
});

test("click-outside closes popups the target fell outside of", () => {
  const inside = nodeToken();
  const outside = nodeToken();
  registerPopup(rec("p", "popover", { contains: containsOf([inside]) }));
  onClickOutside(inside);
  expect(closed).toEqual([]); // click landed inside → stays
  onClickOutside(outside);
  expect(closed).toEqual(["p"]); // click outside → closes
});

test("click-outside keeps an ancestor when the click is inside its descendant", () => {
  const inChild = nodeToken();
  registerPopup(rec("parent", "menu", { contains: containsOf([]) }));
  registerPopup(rec("child", "popover", { parent: "parent", contains: containsOf([inChild]) }));
  onClickOutside(inChild);
  // child contains the click (stays); parent's subtree includes child → stays too.
  expect(closed).toEqual([]);
  expect(_popupCount()).toBe(2);
});

test("click-outside skips popups with closeOnClickOutside=false", () => {
  registerPopup(rec("sticky", "popover", { closeOnClickOutside: false, contains: containsOf([]) }));
  onClickOutside(nodeToken());
  expect(closed).toEqual([]);
});

test("a throwing close() does not abort the rest of the cascade", () => {
  registerPopup(rec("boom", "popover", { parent: "menu", close: () => { throw new Error("x"); } }));
  registerPopup(rec("menu", "menu"));
  closePopup("menu"); // boom (descendant) throws; menu must still close
  expect(closed).toEqual(["menu"]);
  expect(_popupCount()).toBe(0);
});
