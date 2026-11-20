import { describe, expect, test } from "bun:test";
import type { HistoryFeature } from "../../../apps/atlas/history/format.ts";
import { canals, railroads } from "./atack.ts";
import { chainLines } from "./chain.ts";
import { openFixture } from "./fixtures.ts";

type Pt = [number, number];

const rail = (from: number, ...line: Pt[]): HistoryFeature => ({
  layer: "rail",
  from,
  until: null,
  building: null,
  line,
});

/** Every segment (an unordered pair of points) per set of years, counted. */
function edges(fs: readonly HistoryFeature[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const f of fs)
    for (let i = 1; i < f.line.length; i++) {
      const a = f.line[i - 1] as Pt;
      const b = f.line[i] as Pt;
      const [p, q] = a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1]) ? [a, b] : [b, a];
      const k = `${String(f.from)}|${String(f.until)}|${String(f.building)}:${p.join(",")}-${q.join(",")}`;
      out.set(k, (out.get(k) ?? 0) + 1);
    }
  return out;
}

/** A deterministic shuffle with every piece's direction flipped at random. */
function scramble(fs: readonly HistoryFeature[], seed: number): HistoryFeature[] {
  let s = seed;
  const rnd = (): number => {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    return s / 2 ** 31;
  };
  const out = fs.map((f) => (rnd() < 0.5 ? { ...f, line: f.line.slice().reverse() } : f));
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j] as HistoryFeature, out[i] as HistoryFeature];
  }
  return out;
}

describe("chainLines", () => {
  test("a run of pieces with the same years becomes one line", () => {
    const out = chainLines([rail(1850, [0, 0], [1, 0]), rail(1850, [1, 0], [2, 0], [3, 1])]);
    expect(out).toEqual([rail(1850, [0, 0], [1, 0], [2, 0], [3, 1])]);
  });

  test("pieces with different years are not joined", () => {
    const out = chainLines([rail(1850, [0, 0], [1, 0]), rail(1851, [1, 0], [2, 0])]);
    expect(out).toHaveLength(2);
    expect(out.map((f) => f.from)).toEqual([1850, 1851]);
  });

  test("a fork stays the end of every branch, all of them kept", () => {
    const pieces = [
      rail(1850, [0, 0], [5, 5]),
      rail(1850, [5, 5], [10, 5]),
      rail(1850, [5, 5], [5, 10]),
    ];
    const out = chainLines(pieces);
    expect(out).toHaveLength(3);
    for (const f of out) expect(f.line.some(([x, y]) => x === 5 && y === 5)).toBe(true);
    expect(edges(out)).toEqual(edges(pieces));
  });

  test("a junction made by a piece of another year is not joined across", () => {
    // Two 1850 pieces meet where an 1860 branch starts: three ends there.
    const out = chainLines([
      rail(1850, [0, 0], [1, 0]),
      rail(1850, [1, 0], [2, 0]),
      rail(1860, [1, 0], [1, 1]),
    ]);
    expect(out).toHaveLength(3);
  });

  test("a loop of pieces stays closed", () => {
    const out = chainLines([
      rail(1850, [0, 0], [1, 0]),
      rail(1850, [1, 0], [1, 1]),
      rail(1850, [1, 1], [0, 0]),
    ]);
    expect(out).toHaveLength(1);
    const line = (out[0] as HistoryFeature).line;
    expect(line).toHaveLength(4);
    expect(line[0]).toEqual(line[3] as Pt);
  });

  test("a joined line stays within the span", () => {
    const pieces = [0, 1, 2, 3].map((i) => rail(1850, [i * 400, 0], [(i + 1) * 400, 0]));
    const out = chainLines(pieces, 1000);
    expect(out.length).toBeGreaterThan(1);
    for (const f of out) {
      const xs = f.line.map(([x]) => x);
      expect(Math.max(...xs) - Math.min(...xs)).toBeLessThanOrEqual(1000);
    }
    expect(edges(out)).toEqual(edges(pieces));
  });

  test("other layers are refused when mixed", () => {
    expect(() =>
      chainLines([rail(1850, [0, 0], [1, 0]), { ...rail(1850, [1, 0], [2, 0]), layer: "canal" }]),
    ).toThrow(/mixed/);
  });

  for (const [name, read] of [
    ["railroads", () => railroads(openFixture("rail"))],
    ["canals", () => canals(openFixture("canals"))],
  ] as const)
    describe(`the CT ${name}`, () => {
      const pieces = read();
      const out = chainLines(pieces);
      test("every segment keeps its years, none lost or added", () => {
        expect(out.length).toBeLessThan(pieces.length);
        expect(edges(out)).toEqual(edges(pieces));
      });
      test("the order and direction of the pieces change nothing", () => {
        for (const seed of [1, 2, 3]) expect(chainLines(scramble(pieces, seed))).toEqual(out);
        // The span cap is the one rule that depends on where a walk starts.
        const capped = chainLines(pieces, 50_000);
        expect(capped.length).toBeGreaterThan(out.length);
        for (const seed of [1, 2, 3])
          expect(chainLines(scramble(pieces, seed), 50_000)).toEqual(capped);
      });
      test("pieces are joined only where exactly two pieces end", () => {
        const ends = new Map<string, number>();
        const inner = new Set<string>();
        for (const f of pieces) {
          for (const p of [f.line[0] as Pt, f.line[f.line.length - 1] as Pt])
            ends.set(p.join(","), (ends.get(p.join(",")) ?? 0) + 1);
          for (let i = 1; i + 1 < f.line.length; i++) inner.add((f.line[i] as Pt).join(","));
        }
        let joins = 0;
        for (const f of out)
          for (let i = 1; i + 1 < f.line.length; i++) {
            const k = (f.line[i] as Pt).join(",");
            if (inner.has(k)) continue;
            joins++;
            expect(ends.get(k)).toBe(2);
          }
        expect(joins).toBe(pieces.length - out.length);
      });
    });
});
