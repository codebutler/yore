// Groove store — reads the step pattern and tempo the old drum machine
// saved, which a new song imports as its drum track (index.ts's newSong).
// DOM-free: headless-importable per the bun-test rule.

import { storage } from "../../sdk/system/prefs/app-state.ts";

export const STEP_COUNT = 16;
/** The old drum machine's rows: kick, snare, closed hat, open hat, clap,
 *  tom, perc, ride (index.ts maps them to General MIDI drum notes). */
export const DRUM_ROWS = 8;
export const STORAGE_KEY = "yore-groove-state";

export interface GrooveState {
  pattern: boolean[][];
  bpm: number;
}

export function clampBpm(v: number): number {
  if (!Number.isFinite(v)) return 120;
  return Math.max(40, Math.min(240, Math.round(v)));
}

export function blankPattern(): boolean[][] {
  return Array.from({ length: DRUM_ROWS }, () => Array(STEP_COUNT).fill(false));
}

export function loadState(): GrooveState {
  const parsed = storage.getJson(STORAGE_KEY) as {
    pattern?: unknown[][];
    bpm?: number;
  } | null;
  if (!parsed) return { pattern: blankPattern(), bpm: 120 };
  const pattern = blankPattern();
  if (Array.isArray(parsed.pattern)) {
    for (let v = 0; v < DRUM_ROWS && v < parsed.pattern.length; v++) {
      const src = parsed.pattern[v];
      if (!Array.isArray(src)) continue;
      for (let s = 0; s < STEP_COUNT && s < src.length; s++) {
        const row = pattern[v];
        if (row) row[s] = !!src[s];
      }
    }
  }
  return { pattern, bpm: clampBpm(parsed.bpm ?? NaN) || 120 };
}
