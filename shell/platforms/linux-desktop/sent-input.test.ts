import { expect, test } from "bun:test";
import type { WidgetId } from "../../../sdk/platform/renderer/widget-id-contract.ts";
import { createSentInput } from "./sent-input.ts";

const QUESTION = 1 as WidgetId;
const EDITOR = 2 as WidgetId;
const [MOTION, PRESS, RELEASE, WHEEL, KEY_DOWN, KEY_UP, TEXT, PREEDIT] = [2, 3, 4, 5, 6, 7, 8, 9];
const FINGER = 39;
const ENTER = 28;
const ESCAPE = 1;

/** The question is left of 100, the editor right of it, and nothing from 200. */
function desktop() {
  let keyboard: WidgetId | null = EDITOR;
  let asked = true;
  let known = true;
  let leavable = false;
  const left: WidgetId[] = [];
  const reaches = createSentInput({
    rootAt: (x) => (!known ? undefined : x < 100 ? QUESTION : x < 200 ? EDITOR : null),
    keyboardRoot: () => keyboard,
    asks: (root) => asked && root === QUESTION,
    takeAway(root) {
      if (leavable) left.push(root);
      return leavable;
    },
  });
  const event = (kind: number, slots: Record<number, number> = {}, person = false) => {
    const values = new Float64Array(20);
    values[0] = kind;
    for (const [slot, value] of Object.entries(slots)) values[Number(slot)] = value;
    return reaches({ values, person });
  };
  return {
    at: (kind: number, x: number, which = 0, finger = 0) =>
      event(kind, { 2: x, 3: 10, 4: which, 5: finger }),
    key: (kind: number, evdev: number, again = 0) => event(kind, { 9: again, 13: evdev }),
    escape: (person: boolean, { again = 0, modifiers = 0 } = {}) =>
      event(KEY_DOWN, { 8: modifiers, 9: again, 13: ESCAPE }, person),
    takenBack: () => reaches(null),
    keyboard(root: WidgetId | null) {
      keyboard = root;
    },
    answered() {
      asked = false;
    },
    left,
    /** The question knows being taken away from a no. */
    leavable() {
      leavable = true;
    },
    known(now: boolean) {
      known = now;
    },
  };
}

test("no press, wheel or pointer goes to a question, and all of it goes elsewhere", () => {
  const it = desktop();
  for (const kind of [MOTION, WHEEL]) {
    expect(it.at(kind, 50)).toBe(false);
    expect(it.at(kind, 150)).toBe(true);
    expect(it.at(kind, 250)).toBe(true);
  }
  expect(it.at(PRESS, 50, 1)).toBe(false);
  // Let go beside it: nobody heard it go down.
  expect(it.at(RELEASE, 150, 1)).toBe(false);
  expect(it.at(PRESS, 150, 1)).toBe(true);
  // Let go over it: the editor has the press.
  expect(it.at(RELEASE, 50, 1)).toBe(true);
  it.known(false);
  expect(it.at(PRESS, 150, 1)).toBe(false);
});

test("a finger put down on a question is not heard until it is lifted", () => {
  const it = desktop();
  expect(it.at(FINGER, 50, 1, 100)).toBe(false);
  expect(it.at(FINGER, 150, 2, 100)).toBe(false);
  expect(it.at(FINGER, 150, 1, 101)).toBe(true);
  expect(it.at(FINGER, 50, 2, 101)).toBe(true);
  expect(it.at(FINGER, 150, 3, 100)).toBe(false);
  expect(it.at(FINGER, 50, 3, 101)).toBe(true);
  expect(it.at(FINGER, 150, 1, 100)).toBe(true);
});

test("no key or text goes to a question that has the keyboard", () => {
  const it = desktop();
  expect(it.key(KEY_DOWN, ENTER)).toBe(true);
  it.keyboard(QUESTION);
  // Held on as the question came: not heard there, and let go where it was.
  expect(it.key(KEY_DOWN, ENTER, 1)).toBe(false);
  expect(it.key(KEY_UP, ENTER)).toBe(true);
  expect(it.key(KEY_DOWN, ENTER)).toBe(false);
  expect(it.at(TEXT, 150)).toBe(false);
  expect(it.at(PREEDIT, 150)).toBe(false);
  expect(it.key(KEY_UP, ENTER)).toBe(false);
  it.answered();
  expect(it.key(KEY_DOWN, ENTER)).toBe(true);
  expect(it.at(TEXT, 150)).toBe(true);
});

test("a person's own Escape takes a question away, and a program's does not", () => {
  const it = desktop();
  it.keyboard(QUESTION);
  expect(it.escape(true)).toBe(true);
  expect(it.key(KEY_UP, ESCAPE)).toBe(true);
  expect(it.escape(true, { again: 1 })).toBe(false);
  expect(it.escape(true, { modifiers: 1 })).toBe(false);
  expect(it.key(KEY_UP, ESCAPE)).toBe(false);
  expect(it.escape(false)).toBe(false);
  expect(it.key(KEY_UP, ESCAPE)).toBe(false);
});

test("where a no would be kept, their Escape is none", () => {
  const it = desktop();
  it.leavable();
  // An editor hears it as ever.
  expect(it.escape(true)).toBe(true);
  expect(it.key(KEY_UP, ESCAPE)).toBe(true);
  it.keyboard(QUESTION);
  expect(it.escape(false)).toBe(false);
  expect(it.left).toEqual([]);
  expect(it.escape(true)).toBe(false);
  expect(it.left).toEqual([QUESTION]);
  // The question is gone, and what is under it did not hear it go down.
  it.keyboard(EDITOR);
  expect(it.key(KEY_UP, ESCAPE)).toBe(false);
});

test("what is taken back is forgotten", () => {
  const it = desktop();
  expect(it.at(PRESS, 50, 1)).toBe(false);
  expect(it.takenBack()).toBe(true);
  expect(it.at(RELEASE, 150, 1)).toBe(true);
});
