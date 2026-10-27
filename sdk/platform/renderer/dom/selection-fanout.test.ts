import { expect, test } from "bun:test";
import { SelectionFanout, type FanoutSelection } from "./selection-fanout.ts";

const caret = (at: number): FanoutSelection => ({ from: at, to: at, direction: "none" });
const range = (from: number, to: number): FanoutSelection => ({ from, to, direction: "forward" });

test("a shared session's selection reaches the listeners, once per change", () => {
  const fanout = new SelectionFanout<FanoutSelection>();
  const heard: (FanoutSelection | null)[] = [];
  fanout.add((selection) => heard.push(selection));

  // A click puts the caret; a double-click then selects a word. The listener
  // must hear the selected range, not only the first caret (Page's Cut and
  // Copy stayed disabled with a word selected when it did not).
  fanout.publish(caret(6));
  fanout.publish(range(6, 10));
  expect(heard).toEqual([caret(6), range(6, 10)]);

  // A presentation that does not move the selection (typing elsewhere is a
  // new revision too) says nothing new.
  fanout.publish(range(6, 10));
  expect(heard.length).toBe(2);

  fanout.publish({ from: 6, to: 10, direction: "backward" });
  fanout.publish(null);
  fanout.publish(null);
  expect(heard.length).toBe(4);
  expect(heard[3]).toBeNull();
});

test("a listener that left hears nothing more", () => {
  const fanout = new SelectionFanout<FanoutSelection>();
  const heard: (FanoutSelection | null)[] = [];
  const off = fanout.add((selection) => heard.push(selection));
  fanout.publish(range(0, 3));
  off();
  fanout.publish(range(0, 4));
  expect(heard).toEqual([range(0, 3)]);
});
