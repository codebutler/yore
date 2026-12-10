import { describe, expect, test } from "bun:test";
import {
  createDisplayPeriod,
  createLoopWake,
  IDLE_CHECK_MS,
  IDLE_TURN_MS,
  waitWhileIdle,
  displayPeriodMs,
  FALLBACK_REFRESH_HZ,
  IDLE_POLL_MS,
  nextTurnDue,
  REFRESH_READ_MS,
  TIMER_FLOOR_MS,
  turnWait,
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

  test("a busy turn's wait shorter than a timer can give starts the next at the end of the event loop pass", () => {
    // A presenting turn ends just before its next is due: no 1.3 ms timer.
    expect(turnWait(0, true)).toBe("immediate");
    expect(turnWait(0.2, true)).toBe("immediate");
    expect(turnWait(TIMER_FLOOR_MS - 0.01, true)).toBe("immediate");
    // A turn that ended early still sleeps.
    expect(turnWait(TIMER_FLOOR_MS, true)).toBe("timer");
    expect(turnWait(1000 / 120 - 1, true)).toBe("timer");
  });

  test("an idle turn waits on the timer however short its wait: a sliding timer cannot spin it", () => {
    // The scheduler's next timer keeps falling due a millisecond ahead: an
    // immediate after each idle turn would run them back to back.
    let now = 0;
    let immediates = 0;
    for (let turn = 0; turn < 100; turn++) {
      const due = nextTurnDue({ busy: false, due: now, now, periodMs: 1000 / 120, nextDueMs: 1 });
      if (turnWait(due - now, false) === "immediate") immediates++;
      now = due;
    }
    expect(immediates).toBe(0);
    expect(turnWait(0, false)).toBe("timer");
  });

  test("the timer floor is real: a timer asked for less still waits about a millisecond", async () => {
    const started = performance.now();
    await new Promise((done) => setTimeout(done, 0));
    // The constant exists because of this; if Bun's timers ever fire at
    // once, the floor should come down.
    expect(performance.now() - started).toBeGreaterThan(0.5);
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

describe("the idle wait", () => {
  /** A fake clock: each sleep moves time on by what it was asked. */
  function clock() {
    let time = 0;
    const sleeps: number[] = [];
    return {
      sleeps,
      now: () => time,
      sleep: (ms: number) => {
        sleeps.push(ms);
        time += ms;
        return Promise.resolve();
      },
    };
  }

  test("checks every interval until a check wants a turn", async () => {
    const c = clock();
    let checks = 0;
    const made = await waitWhileIdle({
      ...c,
      check: () => ++checks === 3,
      nextDueMs: () => null,
      closed: () => false,
    });
    expect(made).toBe(3);
    expect(c.sleeps).toEqual([IDLE_CHECK_MS, IDLE_CHECK_MS, IDLE_CHECK_MS]);
  });

  test("a timer due sooner shortens the wait; a whole turn runs at least every IDLE_TURN_MS", async () => {
    const c = clock();
    const made = await waitWhileIdle({
      ...c,
      check: () => false,
      nextDueMs: () => 3,
      closed: () => false,
    });
    expect(c.sleeps.every((ms) => ms <= 3)).toBe(true);
    expect(c.now()).toBe(IDLE_TURN_MS);
    expect(made).toBe(c.sleeps.length);
  });

  test("a closed loop stops waiting without another check", async () => {
    const c = clock();
    let checks = 0;
    let closed = false;
    const made = await waitWhileIdle({
      ...c,
      check: () => {
        checks++;
        closed = true;
        return false;
      },
      nextDueMs: () => null,
      closed: () => closed,
    });
    expect(made).toBe(1);
    expect(checks).toBe(1);
  });

  test("a wake ends the sleep at once; one with no sleep waiting is dropped", async () => {
    const pending = new Map<number, () => void>();
    let next = 0;
    const wake = createLoopWake({
      set: (fn) => {
        pending.set(++next, fn);
        return next;
      },
      clear: (handle) => {
        pending.delete(handle as number);
      },
    });
    wake.wake();
    let woke = false;
    const sleeping = wake.sleep(1000).then(() => {
      woke = true;
    });
    await Promise.resolve();
    expect(woke).toBe(false);
    wake.wake();
    await sleeping;
    expect(woke).toBe(true);
    expect(pending.size).toBe(0);
    // A sleep that runs out resolves by its timer.
    const timed = wake.sleep(5);
    for (const fn of pending.values()) fn();
    await timed;
  });
});
