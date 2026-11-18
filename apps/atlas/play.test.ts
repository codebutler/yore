import { expect, test } from "bun:test";
import { PLAY_BEAT_MS, createPlayback, createPlayer, playYears, playableYears } from "./play.ts";

const installed =
  (...ids: string[]) =>
  (id: string) =>
    ids.includes(id);

/** Timers a test runs by hand. */
function fakeTimers() {
  const pending = new Map<number, { fn: () => void; ms: number }>();
  let next = 1;
  return {
    setTimer: (fn: () => void, ms: number) => {
      const id = next++;
      pending.set(id, { fn, ms });
      return id;
    },
    clearTimer: (h: unknown) => {
      pending.delete(h as number);
    },
    pending,
    /** Fires every pending timer once; returns their delays. */
    fire(): number[] {
      const due = [...pending.entries()];
      pending.clear();
      for (const [, t] of due) t.fn();
      return due.map(([, t]) => t.ms);
    },
  };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

test("playYears: after the start year when it is one of them and not the last", () => {
  expect(playYears(installed("atlas-1992", "atlas-2006"), "streets", 1992)).toEqual([2006]);
  expect(playYears(installed("atlas-1992", "atlas-2006"), "streets", 2006)).toEqual([1992, 2006]);
  // A year between editions starts at the first.
  expect(playYears(installed("atlas-1992", "atlas-2006"), "streets", 1993)).toEqual([1992, 2006]);
  expect(playYears(installed("atlas-1992", "atlas-2000", "atlas-2006"), "streets", 2000)).toEqual([
    2006,
  ]);
  // No major-roads editions in the catalog yet: nothing to play.
  expect(playYears(installed("atlas-1992", "atlas-2006"), "major", 1992)).toEqual([]);
  expect(playableYears(installed("atlas-2006", "atlas-1992"), "streets")).toEqual([1992, 2006]);
  expect(playableYears(installed("atlas-1992"), "streets")).toEqual([1992]);
});

test("steps run in order, one at a time, each waiting the beat", async () => {
  const timers = fakeTimers();
  const calls: string[] = [];
  const pendingGo: (() => void)[] = [];
  const player = createPlayer(
    [1992, 2000, 2006],
    (year) => {
      calls.push(`go ${String(year)}`);
      return new Promise<void>((resolve) => {
        pendingGo.push(() => {
          calls.push(`landed ${String(year)}`);
          resolve();
        });
      });
    },
    { setTimer: timers.setTimer, clearTimer: timers.clearTimer },
  );
  let end: string | null = null;
  void player.done.then((how) => {
    end = how;
  });
  await flush();
  expect(calls).toEqual(["go 1992"]);
  expect(timers.pending.size).toBe(0);
  // The route lands: the beat starts, and the next year waits for it.
  pendingGo.shift()?.();
  await flush();
  expect(calls).toEqual(["go 1992", "landed 1992"]);
  expect(timers.fire()).toEqual([PLAY_BEAT_MS]);
  await flush();
  expect(calls.at(-1)).toBe("go 2000");
  pendingGo.shift()?.();
  await flush();
  expect(timers.fire()).toEqual([PLAY_BEAT_MS]);
  await flush();
  pendingGo.shift()?.();
  await flush();
  expect(player.playing.get()).toBe(true);
  // The last year is held a beat too, then Play ends by itself.
  expect(timers.fire()).toEqual([PLAY_BEAT_MS]);
  await flush();
  expect(calls).toEqual([
    "go 1992",
    "landed 1992",
    "go 2000",
    "landed 2000",
    "go 2006",
    "landed 2006",
  ]);
  expect(player.playing.get()).toBe(false);
  expect(end).toBe("finished");
});

test("stop during a step aborts it and no later step runs", async () => {
  const timers = fakeTimers();
  const calls: string[] = [];
  let seen: AbortSignal | null = null;
  const player = createPlayer(
    [1992, 2006],
    (year, signal) => {
      calls.push(String(year));
      seen = signal;
      return new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => {
          resolve();
        });
      });
    },
    { setTimer: timers.setTimer, clearTimer: timers.clearTimer },
  );
  await flush();
  expect(calls).toEqual(["1992"]);
  player.stop();
  await flush();
  timers.fire();
  await flush();
  expect(calls).toEqual(["1992"]);
  expect((seen as AbortSignal | null)?.aborted).toBe(true);
  expect(player.playing.get()).toBe(false);
  expect(await player.done).toBe("stopped");
});

test("stop during the beat clears it and no later step runs", async () => {
  const timers = fakeTimers();
  const calls: number[] = [];
  const player = createPlayer(
    [1992, 2006],
    (year) => {
      calls.push(year);
      return Promise.resolve();
    },
    { setTimer: timers.setTimer, clearTimer: timers.clearTimer },
  );
  await flush();
  expect(timers.pending.size).toBe(1);
  player.stop();
  expect(timers.pending.size).toBe(0);
  await flush();
  expect(calls).toEqual([1992]);
});

test("a failed step still moves on", async () => {
  const timers = fakeTimers();
  const calls: number[] = [];
  createPlayer(
    [1992, 2006],
    (year) => {
      calls.push(year);
      return Promise.reject(new Error("the disc could not be read"));
    },
    { setTimer: timers.setTimer, clearTimer: timers.clearTimer },
  );
  await flush();
  timers.fire();
  await flush();
  expect(calls).toEqual([1992, 2006]);
});

/** A fake desktop around Playback: the cursor (the trip's year unless Play
 *  shows another), the map's shows and the trip's edits. */
function harness(steps: number[]) {
  const timers = fakeTimers();
  const shows: { year: number; install: boolean }[] = [];
  const edits: string[] = [];
  const tripYear = 1992;
  let held: (() => void) | null = null;
  const playback = createPlayback({
    steps: () => steps,
    go: (year, signal) => {
      shows.push({ year, install: false });
      return new Promise<void>((resolve) => {
        held = resolve;
        signal.addEventListener("abort", () => {
          resolve();
        });
      });
    },
    restore: () => {
      shows.push({ year: tripYear, install: false });
    },
    player: { setTimer: timers.setTimer, clearTimer: timers.clearTimer },
  });
  const cursor = () => playback.year.get() ?? tripYear;
  return {
    playback,
    timers,
    shows,
    edits,
    cursor,
    land: () => {
      held?.();
    },
  };
}

test("Play while the user acts: a cursor input mid-step stops it, restores once, writes nothing", async () => {
  const h = harness([2006]);
  h.playback.start();
  await flush();
  expect(h.playback.playing.get()).toBe(true);
  expect(h.cursor()).toBe(2006);
  // The user drags the cursor while 2006's route is still on its way.
  h.playback.stop("cursor");
  expect(h.playback.playing.get()).toBe(false);
  expect(h.cursor()).toBe(1992);
  h.land();
  await flush();
  h.timers.fire();
  await flush();
  // One step, one restore of the trip's year; nothing installed, nothing edited.
  expect(h.shows).toEqual([
    { year: 2006, install: false },
    { year: 1992, install: false },
  ]);
  expect(h.shows.every((s) => !s.install)).toBe(true);
  expect(h.edits).toEqual([]);
  // A second stop is a no-op.
  h.playback.stop("button");
  expect(h.shows).toHaveLength(2);
});

test("Play ends by itself: the cursor returns and the trip's year is shown again", async () => {
  const h = harness([1992, 2006]);
  h.playback.start();
  await flush();
  h.land();
  await flush();
  h.timers.fire();
  await flush();
  expect(h.cursor()).toBe(2006);
  h.land();
  await flush();
  h.timers.fire();
  await flush();
  expect(h.playback.playing.get()).toBe(false);
  expect(h.cursor()).toBe(1992);
  expect(h.shows.map((s) => s.year)).toEqual([1992, 2006, 1992]);
});

test("a map-kind change or a quit stops Play without a restore (it shows its own map)", async () => {
  for (const reason of ["choice", "quit"] as const) {
    const h = harness([2006]);
    h.playback.start();
    await flush();
    h.playback.stop(reason);
    await flush();
    expect(h.shows.map((s) => s.year)).toEqual([2006]);
    expect(h.cursor()).toBe(1992);
  }
});

test("nothing to step through: Play does not start", () => {
  const h = harness([]);
  h.playback.start();
  expect(h.playback.playing.get()).toBe(false);
  expect(h.shows).toEqual([]);
});
