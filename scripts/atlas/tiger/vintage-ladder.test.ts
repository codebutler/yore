import { describe, expect, test } from "bun:test";
import { CD_BYTES } from "./disc.ts";
import { CACHE_MIN_FREE_BYTES, type LadderHost, runLadder } from "./vintage-ladder.ts";

/** A host whose builds answer from a table: per rung, its exit and the size its record gives (null: no record). */
function fakeHost(answers: Record<string, { exit: number; bytes: number | null }>, free = 0) {
  const calls: { dp: number | null; cache: string | null }[] = [];
  const aside: number[] = [];
  const lines: string[] = [];
  let last: { exit: number; bytes: number | null } | null = null;
  let removed = 0;
  const host: LadderHost = {
    build(dp, cache) {
      calls.push({ dp, cache });
      last = answers[String(dp)] ?? { exit: 2, bytes: null };
      return Promise.resolve(last.exit);
    },
    recordBytes: () => last?.bytes ?? null,
    // The real build removes the ISO when the CD gate refuses it, and writes none on a failure.
    isoExists: () => last !== null && last.exit === 0,
    setAside: (dp) => aside.push(dp),
    freeBytes: () => free,
    removeCache: () => {
      removed++;
    },
    report: (l) => lines.push(l),
  };
  return { host, calls, aside, lines, removed: () => removed };
}

const over = { exit: 1, bytes: CD_BYTES + 22_000_000 };
const fits = { exit: 0, bytes: CD_BYTES - 15_000_000 };

describe("the workflow's DP ladder", () => {
  test("a record year builds once, at the build's own tolerance, with no cache", async () => {
    const f = fakeHost({ null: { exit: 0, bytes: 1 } });
    expect(await runLadder(null, "/c", f.host)).toEqual({ exit: 0, dpMeters: null, tried: [] });
    expect(f.calls).toEqual([{ dp: null, cache: null }]);
  });

  test("4 m fits: one build, shipped at 4 m", async () => {
    const f = fakeHost({ 4: fits });
    const r = await runLadder(4, null, f.host);
    expect([r.exit, r.dpMeters]).toEqual([0, 4]);
    expect(f.calls.map((c) => c.dp)).toEqual([4]);
  });

  test("4 m over the CD, 8 m fits: rebuilt at 8 m, the 4 m record set aside (2011)", async () => {
    const f = fakeHost({ 4: over, 8: fits });
    const r = await runLadder(4, null, f.host);
    expect([r.exit, r.dpMeters]).toEqual([0, 8]);
    expect(f.calls.map((c) => c.dp)).toEqual([4, 8]);
    expect(f.aside).toEqual([4]);
    expect(f.lines.join("\n")).toMatch(
      /DP 4 m: .* over the CD[\s\S]*DP 8 m: .* fits[\s\S]*ships at DP 8 m/,
    );
  });

  test("over at every rung: fails, the last rung's record left at the disc's path", async () => {
    const f = fakeHost({ 4: over, 8: over });
    const r = await runLadder(4, null, f.host);
    expect([r.exit, r.dpMeters, r.tried.length]).toEqual([1, null, 2]);
    expect(f.aside).toEqual([4]);
    expect(f.lines.at(-1)).toMatch(/over the CD at every rung tried\*\* \(4 m, 8 m\)/);
  });

  test("a row at 8 m builds 8 m only", async () => {
    const f = fakeHost({ 8: over });
    const r = await runLadder(8, "/c", f.host);
    expect([r.exit, f.calls.length]).toEqual([1, 1]);
    // No rung follows, so no zips are kept.
    expect(f.calls[0]?.cache).toBeNull();
  });

  test("any other failure fails at once, never retried at another tolerance", async () => {
    for (const fail of [
      { exit: 1, bytes: null }, // a guard error: no record
      { exit: 3, bytes: CD_BYTES + 1 },
    ]) {
      const f = fakeHost({ 4: fail, 8: fits });
      const r = await runLadder(4, null, f.host);
      expect(r.exit).toBe(fail.exit);
      expect(f.calls.map((c) => c.dp)).toEqual([4]);
    }
  });

  test("zips are kept between rungs only with room, and removed when the ladder ends", async () => {
    const roomy = fakeHost({ 4: over, 8: fits }, CACHE_MIN_FREE_BYTES);
    await runLadder(4, "/c", roomy.host);
    expect(roomy.calls.map((c) => c.cache)).toEqual(["/c", "/c"]);
    expect(roomy.removed()).toBe(1);
    const tight = fakeHost({ 4: over, 8: fits }, CACHE_MIN_FREE_BYTES - 1);
    await runLadder(4, "/c", tight.host);
    expect(tight.calls.map((c) => c.cache)).toEqual([null, null]);
    expect(tight.lines[0]).toMatch(/too little free space/);
    expect(tight.removed()).toBe(0);
  });
});
