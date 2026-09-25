// Solitaire store — the pure, headless helpers behind the toolkit chrome:
// the game roster + labels, the Spider difficulty cycle/label, and the
// lifetime-stats row formatting. No DOM, no card-engine storage imports, so it
// imports cleanly under bun test (see store.test.ts). The reactive chrome state
// (active game, canUndo, difficulty, muted) lives as signals in view.ts; the
// game orchestration + persistence + mute seam live in solitaire-window.ts.

export const GAME_ORDER = ["klondike", "freecell", "spider", "pyramid"] as const;
export type GameId = (typeof GAME_ORDER)[number];

export const GAME_LABELS: Record<GameId, string> = {
  klondike: "Klondike",
  freecell: "FreeCell",
  spider: "Spider",
  pyramid: "Pyramid",
};

export function isGameId(id: string): id is GameId {
  return (GAME_ORDER as readonly string[]).includes(id);
}

/** The Spider suit-count button label. `null` (non-Spider) → "" (hidden). */
export function difficultyLabel(d: number | null): string {
  return d === 1 ? "1 Suit" : d === 2 ? "2 Suit" : d === 4 ? "4 Suit" : "";
}

/** Spider's suit cycle: 1 → 2 → 4 → 1. */
export function cycleDifficulty(cur: number): number {
  return cur === 1 ? 2 : cur === 2 ? 4 : 1;
}

export interface GameStats {
  wins: number;
  losses: number;
  currentStreak: number;
  bestStreak: number;
}

export const DEFAULT_STATS: GameStats = { wins: 0, losses: 0, currentStreak: 0, bestStreak: 0 };

/** The lifetime-stats value string: "3W / 1L · streak 2" (streak only when > 0). */
export function formatStatsValue(s: Partial<GameStats> | undefined): string {
  const wins = s?.wins ?? 0;
  const losses = s?.losses ?? 0;
  const cur = s?.currentStreak ?? 0;
  const streak = cur > 0 ? ` · streak ${cur}` : "";
  return `${wins}W / ${losses}L${streak}`;
}
