import { expect, test } from "bun:test";
import { focusOnRightPress } from "./right-press-focus.ts";

test("a right press keeps the editor's field focused; other buttons are left alone", () => {
  const area = new EventTarget();
  const stop = new AbortController();
  let focused = 0;
  focusOnRightPress(area, { focus: () => focused++ }, stop.signal);
  const press = (button: number) => {
    const event = Object.assign(new Event("mousedown", { cancelable: true }), { button });
    area.dispatchEvent(event);
    // Not prevented, the browser moves the focus to what was pressed.
    return { focused, prevented: event.defaultPrevented };
  };
  expect(press(0)).toEqual({ focused: 0, prevented: false });
  expect(press(1)).toEqual({ focused: 0, prevented: false });
  expect(press(2)).toEqual({ focused: 1, prevented: true });
  stop.abort();
  expect(press(2)).toEqual({ focused: 1, prevented: false });
});
