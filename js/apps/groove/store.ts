// Groove store — pattern/BPM persistence + the pure state shape the view
// hydrates its per-cell signals from. DOM-free: headless-importable per the
// bun-test rule. See .claude/rules/gui-apps.md "Views are UI-only".

import { storage } from "../../../sdk/system/prefs/app-state.ts";
import { VOICES } from "./drums.ts";

export const STEP_COUNT = 16;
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
  return VOICES.map(() => Array(STEP_COUNT).fill(false));
}

export function loadState(): GrooveState {
  const parsed = storage.getJson(STORAGE_KEY) as {
    pattern?: unknown[][];
    bpm?: number;
  } | null;
  if (!parsed) return { pattern: blankPattern(), bpm: 120 };
  const pattern = blankPattern();
  if (Array.isArray(parsed.pattern)) {
    for (let v = 0; v < VOICES.length && v < parsed.pattern.length; v++) {
      const src = parsed.pattern[v];
      if (!Array.isArray(src)) continue;
      for (let s = 0; s < STEP_COUNT && s < src.length; s++) {
        pattern[v][s] = !!src[s];
      }
    }
  }
  return { pattern, bpm: clampBpm(parsed.bpm ?? NaN) || 120 };
}

export function saveState(state: GrooveState): void {
  storage.setJson(STORAGE_KEY, state);
}
