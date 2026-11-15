// Groove store — reads the step pattern and tempo the old drum machine
// saved, which a new song imports as its drum track (index.ts's newSong).
// DOM-free: headless-importable per the bun-test rule.

import { storage } from "../../sdk/system/prefs/app-state.ts";
import { isUnknownArray } from "../../sdk/std/array.ts";

export const STEP_COUNT = 16;
/** The old drum machine's rows: kick, snare, closed hat, open hat, clap,
 *  tom, perc, ride (index.ts maps them to General MIDI drum notes). */
export const DRUM_ROWS = 8;
export const STORAGE_KEY = "yore-groove-state";

export interface GrooveState {
  pattern: boolean[][];
  bpm: number;
}

export function clampBpm(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return 120;
  return Math.max(40, Math.min(240, Math.round(v)));
}

export function blankPattern(): boolean[][] {
  return Array.from({ length: DRUM_ROWS }, () => Array<boolean>(STEP_COUNT).fill(false));
}

function isStoredState(value: unknown): value is { pattern?: unknown; bpm?: unknown } {
  return value !== null && (typeof value === "object" || typeof value === "function");
}

export function loadState(): GrooveState {
  const parsed: unknown = storage.getJson(STORAGE_KEY);
  if (!isStoredState(parsed)) return { pattern: blankPattern(), bpm: 120 };
  const pattern = blankPattern();
  const savedPattern = parsed.pattern;
  if (isUnknownArray(savedPattern)) {
    for (let v = 0; v < DRUM_ROWS && v < savedPattern.length; v++) {
      const src = savedPattern[v];
      if (!isUnknownArray(src)) continue;
      for (let s = 0; s < STEP_COUNT && s < src.length; s++) {
        const row = pattern[v];
        if (row) row[s] = !!src[s];
      }
    }
  }
  return { pattern, bpm: clampBpm(parsed.bpm ?? NaN) || 120 };
}
