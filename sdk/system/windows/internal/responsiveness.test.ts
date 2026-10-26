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
  const stop = ledger.subscribe((frame) =>
    policy.observe(frame.windows.find((row) => row.frameId === 1)),
  );
  return {
    policy,
    states,
    timers,
    offers: () => offers,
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

test("consecutive over-budget frames isolate only after three, retry with backoff and recover on real work", () => {
  const f = fixture();
  f.frame(60);
  f.frame(1);
  f.frame(60);
  f.frame(60);
  expect(f.states).toEqual([]);
  f.frame(60);
  expect(f.states.at(-1)).toEqual([true, true]);
  f.frame(0);
  f.frame(1);
  expect(f.states).toHaveLength(1);
  f.advance(248);
  expect(f.states).toHaveLength(1);
  f.advance(1);
  expect(f.states.at(-1)).toEqual([true, false]);
  f.frame(60);
  expect(f.states.at(-1)).toEqual([true, true]);
  f.advance(499);
  expect(f.states).toHaveLength(3);
  f.advance(1);
  expect(f.states.at(-1)).toEqual([true, false]);
  f.frame(0);
  expect(f.states.at(-1)).toEqual([true, false]);
  f.frame(2);
  expect(f.states.at(-1)).toEqual([false, false]);
  f.advance(6000);
  expect(f.offers()).toBe(0);
  f.dispose();
  expect(f.timers.size).toBe(0);
});

test("sustained stalls offer Wait/Quit; Wait retries without declaring recovery; disposal cancels all timers", () => {
  const f = fixture();
  f.frame(60);
  f.frame(60);
  f.frame(60);
  f.advance(5000);
  expect(f.offers()).toBe(1);
  f.frame(60);
  f.policy.wait();
  expect(f.states.at(-1)).toEqual([true, false]);
  f.frame(60);
  f.advance(5000);
  expect(f.offers()).toBe(2);
  f.dispose();
  expect(f.timers.size).toBe(0);
  const count = f.states.length;
  f.policy.retry();
  expect(f.states).toHaveLength(count);
});

test("debug A/B switch releases deferral and cancels recovery work", () => {
  const f = fixture();
  f.frame(60);
  f.frame(60);
  f.frame(60);
  f.policy.setEnabled(false);
  expect(f.states.at(-1)).toEqual([false, false]);
  expect(f.timers.size).toBe(0);
  f.frame(60);
  expect(f.states).toHaveLength(2);
  f.policy.setEnabled(true);
  f.frame(60);
  expect(f.states.at(-1)).toEqual([true, true]);
  f.dispose();
});
