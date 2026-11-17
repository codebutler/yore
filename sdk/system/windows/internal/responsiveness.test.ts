import { expect, test } from "bun:test";
import { WindowBudgetLedger } from "../../../platform/window-budget.ts";
import { WindowResponsiveness } from "./responsiveness.ts";

function fixture() {
  let now = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  let serial = 0;
  const states: [boolean, boolean][] = [];
  let offers = 0;
  const ledger = new WindowBudgetLedger({ now: () => now, budgetMs: 50 });
  const policy = new WindowResponsiveness({
    budgetMs: 50,
    scheduler: {
      delay: (ms, run) => {
        const id = ++serial;
        timers.set(id, { at: now + ms, run });
        return () => {
          timers.delete(id);
        };
      },
    },
    changed: (state, deferred) => states.push([state, deferred]),
    offer: () => offers++,
  });
  const stop = ledger.subscribe((frame) => {
    policy.observe(
      frame.windows.find((row) => row.frameId === 1),
      frame.intervalMs,
    );
  });
  return {
    policy,
    states,
    timers,
    offers: () => offers,
    idle() {
      ledger.endFrame();
    },
    stall() {
      for (let i = 0; i < 8; i++) this.frame(200);
    },
    frame(ms: number) {
      const token = ledger.begin(1, "paint");
      now += ms;
      ledger.end(token);
      ledger.endFrame();
    },
    advance(ms: number) {
      now += ms;
      // Snapshot: callbacks may schedule new timers during this advance.
      // oxlint-disable-next-line unicorn/no-useless-spread
      for (const [id, timer] of [...timers])
        if (timer.at <= now) {
          timers.delete(id);
          timer.run();
        }
    },
    dispose() {
      stop();
      policy.dispose();
    },
  };
}

test("severe sustained work backs off; ordinary 60ms work stays responsive", () => {
  const f = fixture();
  for (let i = 0; i < 100; i++) f.frame(60);
  expect(f.states).toEqual([]);
  for (let i = 0; i < 7; i++) f.frame(200);
  expect(f.states).toEqual([]);
  f.frame(200);
  expect(f.states.at(-1)).toEqual([true, true]);
  f.advance(250);
  expect(f.states.at(-1)).toEqual([true, false]);
  f.frame(200);
  expect(f.states.at(-1)).toEqual([true, true]);
  f.advance(499);
  expect(f.states.at(-1)).toEqual([true, true]);
  f.advance(1);
  expect(f.states.at(-1)).toEqual([true, false]);
  f.frame(2);
  expect(f.states.at(-1)).toEqual([false, false]);
  f.advance(6000);
  expect(f.offers()).toBe(0);
  f.dispose();
  expect(f.timers.size).toBe(0);
});

test("released quiet windows recover with idle Skia frames or no DOM frames", () => {
  for (const closeIdleFrames of [true, false]) {
    const f = fixture();
    f.stall();
    f.advance(250);
    for (let i = 0; i < 100; i++) {
      if (closeIdleFrames) f.idle();
      f.advance(50);
    }
    expect(f.states.at(-1)).toEqual([false, false]);
    expect(f.offers()).toBe(0);
    expect(f.timers.size).toBe(0);
    f.dispose();
  }
});

test("Wait followed by quiet recovers; interactive resize and drag cannot trigger", () => {
  const f = fixture();
  f.policy.setInteractive(true);
  f.stall();
  f.stall();
  expect(f.states).toEqual([]);
  f.policy.setInteractive(false);
  f.stall();
  f.policy.wait();
  f.advance(250);
  expect(f.states.at(-1)).toEqual([false, false]);
  f.advance(6000);
  expect(f.offers()).toBe(0);
  f.dispose();
});

test("sustained failures offer again after Wait and disposal cancels timers", () => {
  const f = fixture();
  f.stall();
  // Keep failing every released retry while the offer deadline approaches.
  for (let i = 0; i < 6; i++) {
    f.advance(1000);
    f.frame(200);
  }
  expect(f.offers()).toBe(1);
  f.policy.wait();
  expect(f.states.at(-1)).toEqual([true, false]);
  f.frame(200);
  for (let i = 0; i < 6; i++) {
    f.advance(1000);
    f.frame(200);
  }
  expect(f.offers()).toBe(2);
  f.dispose();
  expect(f.timers.size).toBe(0);
  const count = f.states.length;
  f.policy.retry();
  expect(f.states).toHaveLength(count);
});

test("debug A/B switch releases deferral and resets detection", () => {
  const f = fixture();
  f.stall();
  f.policy.setEnabled(false);
  expect(f.states.at(-1)).toEqual([false, false]);
  expect(f.timers.size).toBe(0);
  f.stall();
  expect(f.states).toHaveLength(2);
  f.policy.setEnabled(true);
  f.frame(200);
  expect(f.states.at(-1)).toEqual([false, false]);
  f.stall();
  expect(f.states.at(-1)).toEqual([true, true]);
  f.dispose();
});

test("separate expensive DOM actions do not accumulate across quiet gaps", () => {
  const f = fixture();
  for (let i = 0; i < 20; i++) {
    f.advance(500);
    f.frame(200);
  }
  expect(f.states).toEqual([]);
  f.dispose();
});
