import { expect, test } from "bun:test";
import { keysForGrab } from "./keyboard-grab.ts";

test("a worker's key handler takes only the keys it needs from the focused field", () => {
  // Signature help in a Wren editor, a pop-out dock panel, a phone's back
  // bar: they close on Escape and are up while the user types.
  for (const name of ["wren-signature-help", "popover", "dock-flyout", "split-compact-drill"])
    expect(keysForGrab(name)).toEqual(["Escape"]);
  expect(keysForGrab("wren-rename", ["Enter", "Escape"])).toEqual(["Enter", "Escape"]);
  // An address being edited: Space, Home and End are the field's.
  expect(keysForGrab("address-field-edit")).toEqual(["Escape", "ArrowUp", "ArrowDown", "Enter"]);
  for (const key of [" ", "Tab", "Home"]) expect(keysForGrab("select")).toContain(key);
  expect(keysForGrab("context-menu", "all")).toBe("all");
});
