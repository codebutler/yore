import { expect, test } from "bun:test";
import { focusOnRightPress, onContextPress } from "./right-press-focus.ts";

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

test("a finger held down is a context press, as the right button is", () => {
  const area = new EventTarget();
  const stop = new AbortController();
  const pressed: [number, number][] = [];
  onContextPress(area, (x, y) => pressed.push([x, y]), stop.signal);
  const send = (type: string, init: { button: number; pointerType: string }, x: number) =>
    area.dispatchEvent(Object.assign(new Event(type), { ...init, clientX: x, clientY: 5 }));
  send("pointerdown", { button: 0, pointerType: "touch" }, 1);
  expect(pressed).toEqual([]);
  send("contextmenu", { button: 2, pointerType: "touch" }, 2);
  // The mouse's: its press has been told, its menu event says nothing new.
  send("pointerdown", { button: 2, pointerType: "mouse" }, 3);
  send("contextmenu", { button: 2, pointerType: "mouse" }, 3);
  expect(pressed).toEqual([
    [2, 5],
    [3, 5],
  ]);
  stop.abort();
  send("contextmenu", { button: 2, pointerType: "touch" }, 4);
  expect(pressed).toHaveLength(2);
});
