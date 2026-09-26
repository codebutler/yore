import { test, expect } from "bun:test";
import {
  GAME_ORDER,
  GAME_LABELS,
  isGameId,
  difficultyLabel,
  cycleDifficulty,
  formatStatsValue,
} from "./store.ts";

test("game roster has a label per id and stable order", () => {
  expect(GAME_ORDER).toEqual(["klondike", "freecell", "spider", "pyramid"]);
  for (const id of GAME_ORDER) expect(GAME_LABELS[id]).toBeTruthy();
});

test("isGameId narrows valid ids only", () => {
  expect(isGameId("klondike")).toBe(true);
  expect(isGameId("spider")).toBe(true);
  expect(isGameId("hearts")).toBe(false);
  expect(isGameId("")).toBe(false);
});

test("difficultyLabel maps suit counts, empty when null/unknown", () => {
  expect(difficultyLabel(1)).toBe("1 Suit");
  expect(difficultyLabel(2)).toBe("2 Suit");
  expect(difficultyLabel(4)).toBe("4 Suit");
  expect(difficultyLabel(null)).toBe("");
  expect(difficultyLabel(3)).toBe("");
});

test("cycleDifficulty walks 1 → 2 → 4 → 1", () => {
  expect(cycleDifficulty(1)).toBe(2);
  expect(cycleDifficulty(2)).toBe(4);
  expect(cycleDifficulty(4)).toBe(1);
});

test("formatStatsValue renders wins/losses and streak only when positive", () => {
  expect(formatStatsValue({ wins: 3, losses: 1, currentStreak: 2 })).toBe("3W / 1L · streak 2");
  expect(formatStatsValue({ wins: 0, losses: 0, currentStreak: 0 })).toBe("0W / 0L");
  expect(formatStatsValue(undefined)).toBe("0W / 0L");
});
