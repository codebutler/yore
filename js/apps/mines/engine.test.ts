import { test, expect } from "bun:test";
import { createMinesEngine } from "./engine.ts";

// Deterministic rng (always 0) → partial Fisher–Yates leaves candidates in
// index order, so mines land on the lowest-index non-forbidden cells. Lets us
// assert exact mine positions.
const zero = () => 0;

test("fresh engine: no mines until the first reveal", () => {
  const e = createMinesEngine(4, 4, 0.25, zero);
  expect(e.state.phase).toBe("fresh");
  expect(e.state.cells.every((c) => !c.mine)).toBe(true);
  expect(e.state.totalMines).toBe(4); // floor(16 * 0.25)
  expect(e.remaining()).toBe(4);
});

test("first reveal is safe + places mines + starts play", () => {
  const e = createMinesEngine(4, 4, 0.25, zero);
  e.revealAt(1, 1);
  expect(e.state.phase).toBe("playing");
  const placed = e.state.cells.filter((c) => c.mine).length;
  expect(placed).toBe(4);
  // The clicked cell + its 8 neighbours are mine-free (first-click safety).
  const idx = (c: number, r: number) => r * 4 + c;
  for (const [c, r] of [[1, 1], [0, 0], [1, 0], [2, 0], [0, 1], [2, 1], [0, 2], [1, 2], [2, 2]] as const) {
    expect(e.state.cells[idx(c, r)].mine).toBe(false);
  }
  expect(e.state.revealedCount).toBeGreaterThan(0);
});

test("flagAt toggles + adjusts remaining; revealed cells can't be flagged", () => {
  const e = createMinesEngine(4, 4, 0.25, zero);
  e.flagAt(0, 0);
  expect(e.state.cells[0].flagged).toBe(true);
  expect(e.remaining()).toBe(3);
  e.flagAt(0, 0);
  expect(e.state.cells[0].flagged).toBe(false);
  expect(e.remaining()).toBe(4);
  e.revealAt(1, 1); // reveals (1,1) safe
  expect(e.state.cells[5].revealed).toBe(true);
  e.flagAt(1, 1); // already revealed → no-op
  expect(e.state.cells[5].flagged).toBe(false);
});

test("revealing a mine loses + reveals all mines", () => {
  const e = createMinesEngine(4, 4, 0.25, zero);
  e.revealAt(1, 1); // safe first click → mines at indices 3,7,11,12 (rng=0)
  const mineIdxs = e.state.cells.map((c, i) => (c.mine ? i : -1)).filter((i) => i >= 0);
  expect(mineIdxs.length).toBe(4);
  const m = mineIdxs[0];
  e.revealAt(m % 4, Math.floor(m / 4));
  expect(e.state.phase).toBe("lost");
  expect(e.state.losingIdx).toBe(m);
  expect(e.state.cells.filter((c) => c.mine).every((c) => c.revealed)).toBe(true);
});

test("revealing every non-mine cell wins (auto-flags mines)", () => {
  const e = createMinesEngine(4, 4, 0.25, zero);
  e.revealAt(1, 1);
  // Reveal all non-mine, non-revealed cells.
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      const cell = e.state.cells[r * 4 + c];
      if (!cell.mine && !cell.revealed) e.revealAt(c, r);
    }
  }
  expect(e.state.phase).toBe("won");
  expect(e.state.cells.filter((c) => c.mine).every((c) => c.flagged)).toBe(true);
  expect(e.remaining()).toBe(0);
});

test("reset returns to a fresh, mine-free board", () => {
  const e = createMinesEngine(4, 4, 0.25, zero);
  e.revealAt(1, 1);
  e.reset();
  expect(e.state.phase).toBe("fresh");
  expect(e.state.cells.every((c) => !c.mine && !c.revealed && !c.flagged)).toBe(true);
  expect(e.state.revealedCount).toBe(0);
});
