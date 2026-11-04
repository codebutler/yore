import { expect, test } from "bun:test";
import { InteractionTracker, isPressTarget, NO_INTERACTION } from "./interaction-tracker.ts";

test("hover covers the target and its ancestors, and reports what changed", () => {
  const t = new InteractionTracker<string>();
  expect([...t.hover(["row", "list", "window"])].sort()).toEqual(["list", "row", "window"]);
  expect(t.observe("list").hovered).toBe(true);
  expect([...t.hover(["row2", "list", "window"])].sort()).toEqual(["row", "row2"]);
  expect(t.observe("row")).toBe(NO_INTERACTION);
  expect([...t.hover([])].sort()).toEqual(["list", "row2", "window"]);
});

test("a press holds its target alone until any release; Space holds a button", () => {
  const t = new InteractionTracker<string>();
  expect([...t.press("button")]).toEqual(["button"]);
  expect(t.observe("button").pressed).toBe(true);
  expect(t.observe("toolbar").pressed).toBe(false);
  expect([...t.release()]).toEqual(["button"]);
  t.key("button");
  expect(t.observe("button").pressed).toBe(true);
  t.release();
  expect(t.observe("button").pressed).toBe(false);
});

test("the press target is a control, a caption button or a widget that listens", () => {
  expect(isPressTarget("button", {})).toBe(true);
  expect(isPressTarget("window-close", {})).toBe(true);
  expect(isPressTarget("box", {})).toBe(false);
  expect(isPressTarget("box", { press: true })).toBe(true);
  expect(isPressTarget("text", { pointer: true })).toBe(true);
});

test("focus is visible after keyboard use or in a text field, not after a click", () => {
  const t = new InteractionTracker<string>();
  t.press("button");
  t.release();
  t.focus(["button", "panel"], { self: true, textField: false });
  expect(t.observe("button")).toMatchObject({ focused: true, focusVisible: false });
  expect(t.observe("panel")).toMatchObject({ focused: false, focusWithin: true });
  // A key while focused makes the ring show, as :focus-visible does, on the
  // focused widget and every focusWithin ring around it.
  expect([...t.key(null)]).toEqual(["button", "panel"]);
  expect(t.observe("panel")).toMatchObject({ focusWithin: true, focusWithinVisible: true });
  expect(t.observe("button").focusVisible).toBe(true);
  t.press("field");
  t.release();
  t.focus(["field"], { self: true, textField: true });
  expect(t.observe("field").focusVisible).toBe(true);
  t.key(null);
  t.focus(["other"], { self: true, textField: false });
  expect(t.observe("other").focusVisible).toBe(true);
  // Asked for without a ring, it has none however it came.
  t.focus(["quiet"], { self: true, textField: false, visible: false });
  expect(t.observe("quiet").focusVisible).toBe(false);
});

test("a focus asked for with a ring follows the last input (keyboard cues)", () => {
  const t = new InteractionTracker<string>();
  t.press("row");
  t.release();
  // A list focusing itself after a click, or a dialog's default button.
  t.focus(["list"], { self: true, textField: false, visible: true });
  expect(t.observe("list").focusVisible).toBe(false);
  t.key(null);
  expect(t.observe("list").focusVisible).toBe(true);
  // From the keyboard the same request shows the ring; a text field always does.
  t.focus(["next"], { self: true, textField: false, visible: true });
  expect(t.observe("next").focusVisible).toBe(true);
  t.press("field");
  t.focus(["field"], { self: true, textField: true, visible: true });
  expect(t.observe("field").focusVisible).toBe(true);
});

test("focus on a part that is no widget is focus within, not focus", () => {
  const t = new InteractionTracker<string>();
  t.focus(["check", "form"], { self: false, textField: false });
  expect(t.observe("check")).toMatchObject({ focused: false, focusWithin: true });
});

test("a forgotten key leaves every path", () => {
  const t = new InteractionTracker<string>();
  t.hover(["a", "b"]);
  t.press("a");
  t.focus(["a", "b"], { self: true, textField: false });
  t.forget("a");
  expect(t.observe("a")).toBe(NO_INTERACTION);
  expect(t.observe("b")).toMatchObject({ hovered: true, pressed: false, focusWithin: true });
});
