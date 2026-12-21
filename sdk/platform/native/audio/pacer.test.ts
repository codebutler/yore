import { expect, test } from "bun:test";
import { paceAudioOutput, type PacedAudioOutput } from "./pacer.ts";

function fakes() {
  const busy = new Set<() => void>();
  let ticks: (() => void) | null = null;
  let intervals = 0;
  const output = {
    resources: 0,
    queuedBytes: 0,
    pumps: 0,
    fail: null as Error | null,
    pump() {
      this.pumps++;
      if (this.fail) throw this.fail;
    },
    whenBusy(callback: () => void) {
      busy.add(callback);
      return () => {
        busy.delete(callback);
      };
    },
  };
  const timers = {
    setInterval(callback: () => void) {
      intervals++;
      ticks = callback;
      return intervals;
    },
    clearInterval() {
      ticks = null;
    },
  };
  return {
    output: output satisfies PacedAudioOutput,
    timers,
    busy: () => {
      output.resources++;
      for (const listener of busy) listener();
    },
    tick: () => ticks?.(),
    get running() {
      return ticks !== null;
    },
    get intervals() {
      return intervals;
    },
    get listeners() {
      return busy.size;
    },
  };
}

test("an idle output is never pumped; a player starts the pump and its close stops it", () => {
  const f = fakes();
  const stop = paceAudioOutput(f.output, { timers: f.timers });
  expect(f.running).toBe(false);
  f.busy();
  expect(f.running).toBe(true);
  f.tick();
  f.tick();
  expect(f.output.pumps).toBe(2);
  f.output.resources = 0;
  f.tick();
  expect(f.output.pumps).toBe(3);
  expect(f.running).toBe(false);
  f.busy();
  expect(f.intervals).toBe(2);
  stop();
  expect(f.running).toBe(false);
  expect(f.listeners).toBe(0);
  f.busy();
  expect(f.running).toBe(false);
});

test("an output already playing is pumped at once, and a failing pump keeps pumping", () => {
  const f = fakes();
  f.output.resources = 1;
  f.output.fail = new Error("stream");
  const errors: unknown[] = [];
  paceAudioOutput(f.output, { timers: f.timers, onError: (e) => errors.push(e) });
  expect(f.running).toBe(true);
  f.tick();
  f.tick();
  expect(errors).toEqual([f.output.fail, f.output.fail]);
  expect(f.running).toBe(true);
});

test("the debug report counts pumps, the longest gap and empty queues", () => {
  const f = fakes();
  let at = 0;
  const lines: string[] = [];
  paceAudioOutput(f.output, { timers: f.timers, now: () => at, report: (l) => lines.push(l) });
  f.busy();
  at = 10;
  f.tick();
  at = 60;
  f.output.queuedBytes = 4096;
  f.tick();
  f.output.resources = 0;
  at = 70;
  f.tick();
  expect(lines).toEqual(["[audio-pace] idle pumps=3 maxGapMs=50.0 emptyQueue=1 queuedBytes=4096"]);
});
