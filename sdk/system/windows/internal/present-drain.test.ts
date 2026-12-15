import { expect, test } from "bun:test";
import { createPresentDrain, DRAIN_FLOOR_MS, type DrainFrame } from "./present-drain.ts";

const P = 1000 / 120;

/** A display at 120 Hz and a window that draws on its ticks. Frames commit
 *  `phase` ms after their tick's vsync and show `depth(n)` refreshes after
 *  it, one per refresh at most, oldest first (a display-synced queue). */
function display(depthOf: (frame: number) => number, phase = 0.5) {
  const drain = createPresentDrain();
  const commits: { committed: number; vsync: number; earliest: number }[] = [];
  let lastShownVsync = -Infinity;
  const shown: { committed: number; vsync: number; at: number; before: number }[] = [];
  let skipped = 0;
  for (let tick = 1; tick <= 600; tick++) {
    const vsync = tick * P;
    // What has shown by this tick (shown at a vsync before now).
    const now = vsync + 0.2;
    const visible = shown.filter((s) => s.at < now);
    const newest = visible.at(-1) ?? { committed: 0, vsync: 0, at: 0, before: 0 };
    const frame: DrainFrame = {
      vsync,
      target: vsync + P,
      committed: commits.at(-1)?.committed ?? 0,
      held: false,
      shown: newest,
    };
    if (drain.skip(frame, now)) {
      skipped++;
      continue;
    }
    const committed = vsync + phase;
    const earliest = vsync + depthOf(commits.length) * P;
    const at = Math.max(earliest, lastShownVsync + P);
    shown.push({ committed, vsync, at, before: shown.at(-1)?.at ?? 0 });
    lastShownVsync = at;
    commits.push({ committed, vsync, earliest });
  }
  const depths = shown.map((s) => Math.round((s.at - s.vsync) / P));
  const gaps = shown.filter((s, i) => i > 0 && s.at - (shown[i - 1]?.at ?? 0) > 1.5 * P).length;
  return { depths, gaps, skipped, stats: drain.stats() };
}

test("a frame shown a refresh late is drained: one tick left out, no refresh left empty", () => {
  // Every frame could show 3 refreshes after its vsync; frame 100 shows 4.
  const run = display((n) => (n === 100 ? 4 : 3));
  // Without a drain every frame after 100 would show at depth 4.
  expect(run.depths.slice(0, 100).every((d) => d === 3)).toBe(true);
  expect(run.depths.slice(-100).every((d) => d === 3)).toBe(true);
  expect(run.skipped).toBe(1);
  expect(run.gaps).toBe(1); // frame 100's own late refresh, not the drain's
  expect(run.stats).toEqual({ skips: 1, gaps: 0 });
});

test("several slips: each is drained by one tick", () => {
  const run = display((n) => (n % 120 === 60 ? 4 : 3));
  expect(run.depths.slice(-50).every((d) => d === 3)).toBe(true);
  expect(run.skipped).toBe(run.stats.skips);
  expect(run.stats.gaps).toBe(0);
  // One skip per slip (frames 60, 180, 300, 420, 540 when not shifted by skips).
  expect(run.skipped).toBeGreaterThanOrEqual(4);
  expect(run.skipped).toBeLessThanOrEqual(5);
});

test("frames that show deeper on their own (drawn late in the refresh) are left alone after one gap", () => {
  // Depth 3 for the first 200 frames, then every frame shows 4 deep with no
  // queue (heavier frames that miss the compositor's deadline).
  const run = display((n) => (n < 200 ? 3 : 4));
  expect(run.stats.gaps).toBe(1);
  expect(run.stats.skips).toBe(1);
  expect(run.depths.slice(-100).every((d) => d === 4)).toBe(true);
});

test("a held resize frame is never left out", () => {
  const drain = createPresentDrain();
  const base = { vsync: 1000, target: 1000 + P, committed: 990, held: false };
  // A shallow frame, then a deep one: the next ask would skip.
  expect(
    drain.skip(
      { ...base, shown: { committed: 900, vsync: 899, at: 899 + 3 * P, before: 0 } },
      1000,
    ),
  ).toBe(false);
  const deep = { committed: 950, vsync: 949, at: 949 + 4 * P, before: 899 + 3 * P };
  expect(drain.skip({ ...base, held: true, shown: deep }, 1000)).toBe(false);
  expect(drain.skip({ ...base, shown: deep }, 1000)).toBe(true);
});

test("no link, no shown frame or an implausible interval: never left out", () => {
  const drain = createPresentDrain();
  const shown = { committed: 900, vsync: 899, at: 899 + 9 * P, before: 0 };
  expect(drain.skip({ vsync: 0, target: 0, committed: 0, held: false, shown }, 1000)).toBe(false);
  expect(
    drain.skip(
      {
        vsync: 1000,
        target: 1000 + P,
        committed: 0,
        held: false,
        shown: { committed: 0, vsync: 0, at: 0, before: 0 },
      },
      1000,
    ),
  ).toBe(false);
  expect(drain.skip({ vsync: 1000, target: 1500, committed: 0, held: false, shown }, 1000)).toBe(
    false,
  );
});

test("the least depth is the recent one", () => {
  const drain = createPresentDrain();
  const ask = (at: number, depth: number, committed: number) =>
    drain.skip(
      {
        vsync: at,
        target: at + P,
        committed,
        held: false,
        shown: { committed, vsync: at - depth * P, at, before: at - P },
      },
      at + 1,
    );
  expect(ask(1000, 2, 900)).toBe(false);
  // Long after, a deeper frame is measured against what was seen since.
  const later = 1000 + DRAIN_FLOOR_MS + 100;
  expect(ask(later, 3, later - 30)).toBe(false);
  expect(ask(later + P, 3, later - 20)).toBe(false);
});
