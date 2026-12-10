import { expect, test } from "bun:test";
import { ManualUiScheduler } from "./ui-scheduler.ts";

test("nextDue says when the scheduler next has work", () => {
  const scheduler = new ManualUiScheduler();
  expect(scheduler.nextDue()).toBeNull();
  const cancelLate = scheduler.delay(50, () => {});
  scheduler.delay(20, () => {});
  expect(scheduler.nextDue()).toBe(20);
  scheduler.advance(15);
  expect(scheduler.nextDue()).toBe(5);
  // A waiting frame callback or microtask is due now.
  const cancelFrame = scheduler.frame(() => {});
  expect(scheduler.nextDue()).toBe(0);
  cancelFrame();
  scheduler.microtask(() => {});
  expect(scheduler.nextDue()).toBe(0);
  scheduler.flush();
  scheduler.advance(10);
  expect(scheduler.nextDue()).toBe(25);
  cancelLate();
  expect(scheduler.nextDue()).toBeNull();
  scheduler.dispose();
});

test("onSchedule hears every piece of work scheduled until it unsubscribes", () => {
  const scheduler = new ManualUiScheduler();
  let heard = 0;
  const stop = scheduler.onSchedule(() => heard++);
  scheduler.microtask(() => {});
  scheduler.frame(() => {});
  scheduler.delay(10, () => {});
  expect(heard).toBe(3);
  stop();
  scheduler.delay(10, () => {});
  expect(heard).toBe(3);
  scheduler.dispose();
});
