import { describe, expect, test } from "bun:test";
import {
  createDisplayPeriod,
  displayPeriodMs,
  FALLBACK_REFRESH_HZ,
  IDLE_POLL_MS,
  nextTurnDue,
  REFRESH_READ_MS,
} from "./loop-pacing.ts";

describe("run loop pacing", () => {
  test("a busy turn is followed a display interval after it was due, never sooner", () => {
    const period = 1000 / 120;
    const base = { busy: true, due: 100, periodMs: period, nextDueMs: null };
    // A 2 ms turn waits out the rest of the interval.
    expect(nextTurnDue({ ...base, now: 102 })).toBeCloseTo(100 + period);
    // A turn that ran past the interval is followed at once.
    expect(nextTurnDue({ ...base, now: 125 })).toBe(125);
    // A timer due sooner does not hurry a busy loop past the display.
    expect(nextTurnDue({ ...base, now: 102, nextDueMs: 1 })).toBeCloseTo(100 + period);
  });

  test("a late timer does not add up: busy turns keep the display's rate", () => {
    const period = 1000 / 120;
    let due = 0;
    let now = 0;
    for (let turn = 0; turn < 120; turn++) {
      // Each timer fires 1.5 ms late and each turn takes 2 ms.
      now = Math.max(now, due) + 1.5 + 2;
      due = nextTurnDue({ busy: true, due, now, periodMs: period, nextDueMs: null });
    }
    expect(due).toBeCloseTo(120 * period);
  });

  test("an idle turn waits for the next timer or the idle poll, whichever is first", () => {
    const base = { busy: false, due: 100, now: 101, periodMs: 1000 / 120 };
    expect(nextTurnDue({ ...base, nextDueMs: null })).toBe(101 + IDLE_POLL_MS);
    expect(nextTurnDue({ ...base, nextDueMs: 5 })).toBe(106);
    expect(nextTurnDue({ ...base, nextDueMs: 500 })).toBe(101 + IDLE_POLL_MS);
    expect(nextTurnDue({ ...base, nextDueMs: 500, idleMs: 40 })).toBe(141);
  });

  test("the display interval follows the screen's refresh rate, 60 Hz when unknown", () => {
    expect(displayPeriodMs(120)).toBeCloseTo(1000 / 120);
    expect(displayPeriodMs(60)).toBeCloseTo(1000 / 60);
    for (const unknown of [null, 0, Number.NaN, 5, 10_000])
      expect(displayPeriodMs(unknown)).toBeCloseTo(1000 / FALLBACK_REFRESH_HZ);
  });

  test("the refresh rate is read again once a second, not every turn", () => {
    let time = 0;
    let reads = 0;
    let rate: number | null = 120;
    const period = createDisplayPeriod(
      () => {
        reads++;
        return rate;
      },
      () => time,
    );
    expect(period()).toBeCloseTo(1000 / 120);
    time += REFRESH_READ_MS / 2;
    rate = 60;
    expect(period()).toBeCloseTo(1000 / 120);
    expect(reads).toBe(1);
    time += REFRESH_READ_MS / 2;
    expect(period()).toBeCloseTo(1000 / 60);
    expect(reads).toBe(2);
  });
});
