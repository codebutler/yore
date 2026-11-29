import { required as requireFixture } from "../std/testing/required.ts";
import { expect, test } from "bun:test";
import { WindowBudgetLedger, type WindowBudgetFrame } from "./window-budget.ts";
import type { WidgetId } from "./renderer/types.ts";

const A = 1 as WidgetId;
const B = 2 as WidgetId;

function ledger(options: { budgetMs?: number; frames?: number } = {}) {
  const clock = { t: 0, reads: 0 };
  const budget = new WindowBudgetLedger({
    now: () => {
      clock.reads++;
      return clock.t;
    },
    ...options,
  });
  return { budget, clock };
}

test("off until someone reads it: no slices, no clock reads", () => {
  const { budget, clock } = ledger();
  const before = clock.reads;
  const token = budget.begin(A, "layout");
  clock.t += 10;
  budget.end(token);
  expect(token).toBe(0);
  expect(clock.reads).toBe(before);
  expect(budget.read(A)).toBeNull();
});

test("nested slices on one window count each instant once, by kind", () => {
  const { budget, clock } = ledger();
  budget.setForced(true);
  // pointer → flush → event → handler reads a rect → flush
  const input = budget.begin(A, "input");
  clock.t += 1;
  const layout = budget.begin(A, "layout");
  clock.t += 4;
  budget.end(layout);
  const event = budget.begin(A, "event");
  clock.t += 2;
  const again = budget.begin(A, "layout");
  clock.t += 3;
  budget.end(again);
  clock.t += 1;
  budget.end(event);
  budget.end(input);
  budget.endFrame();
  const reading = requireFixture(
    budget.read(A),
    "window-budget.test.ts:49: expected budget.read(A)",
  );
  expect(reading.totalMs).toBe(11);
  expect(reading.lastFrameMs).toBe(11);
  expect(reading.byKind).toMatchObject({ input: 1, layout: 7, event: 3, paint: 0 });
  // The whole call held the thread for 11ms in one go.
  expect(reading.worstSliceMs).toBe(11);
  expect(reading.worstSliceKind).toBe("input");
  expect(reading.slices).toBe(4);
});

test("a slice for another window inside a handler charges that window", () => {
  const { budget, clock } = ledger();
  budget.setForced(true);
  const event = budget.begin(A, "event");
  clock.t += 2;
  const other = budget.begin(B, "update");
  clock.t += 30;
  const inner = budget.begin(A, "layout"); // B's update measures A again
  clock.t += 5;
  budget.end(inner);
  budget.end(other);
  clock.t += 1;
  budget.end(event);
  budget.endFrame();
  const a = requireFixture(budget.read(A), "window-budget.test.ts:73: expected budget.read(A)");
  const b = requireFixture(budget.read(B), "window-budget.test.ts:74: expected budget.read(B)");
  expect(a.totalMs).toBe(8);
  expect(b.totalMs).toBe(30);
  // A's spans exclude B's 30ms: the handler's 3ms, the nested layout's 5ms.
  expect(a.worstSliceMs).toBe(5);
  expect(a.worstSliceKind).toBe("layout");
  expect(b.worstSliceMs).toBe(30);
});

test("frames roll into a ring with a worst frame, worst slice and over-budget streak", () => {
  const { budget, clock } = ledger({ budgetMs: 16, frames: 3 });
  budget.setForced(true);
  const frame = (ms: number) => {
    if (ms) {
      const token = budget.begin(A, "paint");
      clock.t += ms;
      budget.end(token);
    }
    budget.endFrame();
  };
  frame(5);
  frame(20);
  frame(40);
  expect(
    requireFixture(budget.read(A), "window-budget.test.ts:97: expected budget.read(A)")
      .overBudgetStreak,
  ).toBe(2);
  frame(30);
  let reading = requireFixture(budget.read(A), "window-budget.test.ts:99: expected budget.read(A)");
  expect(reading.recentMs).toEqual([20, 40, 30]);
  expect(reading.recentTotalMs).toBe(90);
  expect(reading.recentWorstFrameMs).toBe(40);
  expect(reading.recentWorstSliceMs).toBe(40);
  expect(reading.overBudgetStreak).toBe(3);
  frame(0);
  reading = requireFixture(budget.read(A), "window-budget.test.ts:106: expected budget.read(A)");
  expect(reading.lastFrameMs).toBe(0);
  expect(reading.overBudgetStreak).toBe(0);
  expect(reading.worstSliceMs).toBe(40);
});

test("subscribing turns accounting on and reports each closed frame", () => {
  const { budget, clock } = ledger({ budgetMs: 10 });
  expect(budget.active).toBe(false);
  const frames: WindowBudgetFrame[] = [];
  const stop = budget.subscribe((frame) => frames.push(frame));
  expect(budget.active).toBe(true);
  expect(budget.detail).toBe(false);
  // Detail kinds are the debug flag's alone.
  expect(budget.beginDetail(A, "text")).toBe(0);
  clock.t = 100;
  const token = budget.begin(A, "layout");
  clock.t += 12;
  budget.end(token);
  clock.t += 4;
  budget.endFrame();
  expect(frames).toHaveLength(1);
  expect(frames[0].chargedMs).toBe(12);
  expect(frames[0].intervalMs).toBe(116);
  expect(frames[0].windows.map((w) => [w.frameId, w.lastFrameMs, w.overBudgetStreak])).toEqual([
    [A, 12, 1],
  ]);
  stop();
  expect(budget.active).toBe(false);
});

test("an end that skips an inner slice closes it too", () => {
  const { budget, clock } = ledger();
  budget.setForced(true);
  const outer = budget.begin(A, "input");
  clock.t += 1;
  budget.begin(B, "event"); // never ended by its caller
  clock.t += 5;
  budget.end(outer);
  budget.endFrame();
  expect(
    requireFixture(budget.read(A), "window-budget.test.ts:146: expected budget.read(A)").totalMs,
  ).toBe(1);
  expect(
    requireFixture(budget.read(B), "window-budget.test.ts:147: expected budget.read(B)").totalMs,
  ).toBe(5);
  // A later end for a slice already closed is ignored.
  budget.end(outer);
});

test("a bound frame clock closes frames until a presenter closes them itself", () => {
  const { budget, clock } = ledger();
  budget.setForced(true);
  const requests: Array<() => void> = [];
  budget.bindFrameClock((close) => requests.push(close));
  const charge = (ms: number) => {
    const token = budget.begin(A, "event");
    clock.t += ms;
    budget.end(token);
  };
  charge(3);
  charge(4);
  expect(requests).toHaveLength(1);
  requireFixture(requests.shift(), "window-budget.test.ts:166: expected requests.shift()")();
  expect(
    requireFixture(budget.read(A), "window-budget.test.ts:166: expected budget.read(A)").recentMs,
  ).toEqual([7]);
  charge(2);
  expect(requests).toHaveLength(1);
  // The Skia desktop draws and closes its own frames: the clock goes quiet.
  budget.endFrame();
  requireFixture(requests.shift(), "window-budget.test.ts:172: expected requests.shift()")();
  expect(
    requireFixture(budget.read(A), "window-budget.test.ts:172: expected budget.read(A)").recentMs,
  ).toEqual([7, 2]);
  charge(1);
  expect(requests).toHaveLength(0);
});

test("the desktop's shared work is charged apart from every window", () => {
  const { budget, clock } = ledger({ budgetMs: 10 });
  const frames: WindowBudgetFrame[] = [];
  budget.subscribe((frame) => frames.push(frame));
  // Composing the frame: a window paints inside it, then the GPU flush.
  const shared = budget.begin(null, "paint");
  clock.t += 1;
  const paint = budget.begin(A, "paint");
  clock.t += 4;
  budget.end(paint);
  clock.t += 12; // the flush no window owns
  budget.end(shared);
  budget.endFrame();
  expect(frames[0]).toMatchObject({ chargedMs: 4, desktopMs: 13 });
  expect(frames[0].desktop).toMatchObject({ lastFrameMs: 13, overBudgetStreak: 1 });
  expect(budget.readings().map((reading) => reading.frameId)).toEqual([A]);
  expect(budget.readDesktop().byKind.paint).toBe(13);
  budget.reset();
  expect(budget.readDesktop().totalMs).toBe(0);
});

test("forget and reset drop history", () => {
  const { budget, clock } = ledger();
  budget.setForced(true);
  const token = budget.begin(A, "paint");
  clock.t += 2;
  budget.end(token);
  budget.endFrame();
  budget.forget(A);
  expect(budget.read(A)).toBeNull();
  const open = budget.begin(B, "paint");
  budget.reset();
  budget.end(open);
  expect(budget.readings()).toEqual([]);
});
