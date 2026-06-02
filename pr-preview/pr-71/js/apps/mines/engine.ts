// Minesweeper engine — pure game logic ported from v1 js/apps/mines/game.js
// (windowed variant: a solid grid, no wall/obstacle cells). No canvas, no DOM,
// no timers — the app owns rendering (Canvas) + the clock (pc-os/time). The rng
// is injectable so tests can place mines deterministically.
//
// First click is always safe: mines are placed AFTER the first reveal, avoiding
// the clicked cell + its neighbours (v1 parity). Win = every non-mine cell
// revealed. Revealing a mine loses (all mines revealed). Flagging toggles on
// unrevealed cells.

export interface MineCell {
  mine: boolean;
  revealed: boolean;
  flagged: boolean;
  n: number; // adjacent mine count (valid once mines are placed)
}

export type MinePhase = "fresh" | "playing" | "won" | "lost";

export interface MinesState {
  cols: number;
  rows: number;
  cells: MineCell[];
  totalMines: number;
  revealedCount: number;
  flagCount: number;
  phase: MinePhase;
  losingIdx: number; // index of the mine that lost the game, or -1
}

export interface MinesEngine {
  readonly state: MinesState;
  // Left-click a cell: reveal (flood-filling zeros). Places mines on the first
  // reveal (safe). No-op on flagged/revealed cells or when the game is over.
  revealAt(c: number, r: number): void;
  // Right-click a cell: toggle a flag (only on unrevealed cells, while playing).
  flagAt(c: number, r: number): void;
  // Mines remaining = totalMines − flags placed (can go negative, like v1).
  remaining(): number;
  reset(): void;
}

export function createMinesEngine(
  cols: number,
  rows: number,
  density = 0.12,
  rng: () => number = Math.random,
): MinesEngine {
  const idx = (c: number, r: number): number => r * cols + c;
  const inBounds = (c: number, r: number): boolean => c >= 0 && c < cols && r >= 0 && r < rows;

  function neighbours(c: number, r: number): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nc = c + dx;
        const nr = r + dy;
        if (inBounds(nc, nr)) out.push([nc, nr]);
      }
    }
    return out;
  }

  function fresh(): MinesState {
    const cells: MineCell[] = Array.from({ length: cols * rows }, () => ({
      mine: false,
      revealed: false,
      flagged: false,
      n: 0,
    }));
    return {
      cols,
      rows,
      cells,
      totalMines: Math.max(1, Math.floor(cols * rows * density)),
      revealedCount: 0,
      flagCount: 0,
      phase: "fresh",
      losingIdx: -1,
    };
  }

  let state = fresh();

  function placeMines(safeC: number, safeR: number): void {
    const forbidden = new Set<number>([idx(safeC, safeR)]);
    for (const [nc, nr] of neighbours(safeC, safeR)) forbidden.add(idx(nc, nr));
    const candidates: number[] = [];
    for (let i = 0; i < state.cells.length; i++) {
      if (!forbidden.has(i)) candidates.push(i);
    }
    const want = Math.min(state.totalMines, candidates.length);
    // Partial Fisher–Yates: shuffle the first `want` slots, mine them.
    for (let i = 0; i < want; i++) {
      const j = i + Math.floor(rng() * (candidates.length - i));
      const tmp = candidates[i];
      candidates[i] = candidates[j];
      candidates[j] = tmp;
      state.cells[candidates[i]].mine = true;
    }
    state.totalMines = want;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cell = state.cells[idx(c, r)];
        if (cell.mine) continue;
        let n = 0;
        for (const [nc, nr] of neighbours(c, r)) if (state.cells[idx(nc, nr)].mine) n++;
        cell.n = n;
      }
    }
  }

  function reveal(c: number, r: number): void {
    const stack: Array<[number, number]> = [[c, r]];
    while (stack.length > 0) {
      // length guard above makes pop() always defined; destructure after check.
      const top = stack.pop();
      if (top === undefined) break;
      const [cc, rr] = top;
      const cell = state.cells[idx(cc, rr)];
      if (!cell || cell.revealed || cell.flagged) continue;
      cell.revealed = true;
      if (cell.mine) {
        state.phase = "lost";
        state.losingIdx = idx(cc, rr);
        for (const m of state.cells) if (m.mine) m.revealed = true;
        return;
      }
      state.revealedCount++;
      if (cell.n === 0) for (const [nc, nr] of neighbours(cc, rr)) stack.push([nc, nr]);
    }
  }

  function checkWin(): boolean {
    return state.revealedCount === cols * rows - state.totalMines;
  }

  return {
    get state() {
      return state;
    },
    revealAt(c, r) {
      if (!inBounds(c, r)) return;
      if (state.phase === "won" || state.phase === "lost") return;
      const cell = state.cells[idx(c, r)];
      if (cell.flagged) return;
      if (state.phase === "fresh") {
        placeMines(c, r);
        state.phase = "playing";
      }
      reveal(c, r); // may mutate state.phase to "lost" via closure
      if (state.phase === "playing" && checkWin()) {
        state.phase = "won";
        // Auto-flag the remaining mines (v1 parity).
        for (const m of state.cells) {
          if (m.mine && !m.flagged) {
            m.flagged = true;
            state.flagCount++;
          }
        }
      }
    },
    flagAt(c, r) {
      if (!inBounds(c, r)) return;
      if (state.phase === "won" || state.phase === "lost") return;
      const cell = state.cells[idx(c, r)];
      if (cell.revealed) return;
      cell.flagged = !cell.flagged;
      state.flagCount += cell.flagged ? 1 : -1;
    },
    remaining() {
      return state.totalMines - state.flagCount;
    },
    reset() {
      state = fresh();
    },
  };
}
