// Shared persistence for card games (Solitaire + Hearts). Two keys:
//   yore-cards-meta  — { lastGame, muted, spiderSuits, stats: { [gameId]: { wins, losses, currentStreak, bestStreak } } }
//   yore-cards-state — { [gameId]: serializedState }
//
// Each game decides how to serialize/restore its state. Persist is dumb
// JSON storage. Keys kept as `yore-cards-*` so stats from the pre-split
// Cards app survive the rename.

import { storage } from "../../sdk/system/prefs/app-state.ts";

export interface CardsMeta {
  lastGame: string;
  spiderSuits: number;
  stats: Record<string, unknown>;
}

const META_KEY = "yore-cards-meta";
const STATE_KEY = "yore-cards-state";

const DEFAULT_META = {
  lastGame: "klondike",
  spiderSuits: 1,
  stats: {},
};

export function getMeta() {
  return { ...DEFAULT_META, ...storage.getJson(META_KEY) };
}

export function setMeta(patch: Partial<CardsMeta>) {
  const cur = getMeta();
  const next = { ...cur, ...patch };
  storage.setJson(META_KEY, next);
  return next;
}

export function getState(gameId: string) {
  const all = storage.getJson(STATE_KEY) || {};
  return all[gameId] || null;
}

export function setState(gameId: string, state: unknown) {
  const all = storage.getJson(STATE_KEY) || {};
  if (state === null) delete all[gameId];
  else all[gameId] = state;
  storage.setJson(STATE_KEY, all);
}

export function clearState(gameId: string) {
  setState(gameId, null);
}

export function recordWin(gameId: string) {
  const meta = getMeta();
  const s = meta.stats[gameId] || { wins: 0, losses: 0, currentStreak: 0, bestStreak: 0 };
  s.wins++;
  s.currentStreak = s.currentStreak >= 0 ? s.currentStreak + 1 : 1;
  if (s.currentStreak > s.bestStreak) s.bestStreak = s.currentStreak;
  meta.stats[gameId] = s;
  setMeta({ stats: meta.stats });
}

export function recordLoss(gameId: string) {
  const meta = getMeta();
  const s = meta.stats[gameId] || { wins: 0, losses: 0, currentStreak: 0, bestStreak: 0 };
  s.losses++;
  s.currentStreak = s.currentStreak <= 0 ? s.currentStreak - 1 : -1;
  meta.stats[gameId] = s;
  setMeta({ stats: meta.stats });
}
