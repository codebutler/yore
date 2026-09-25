import { test, expect, beforeEach } from "bun:test";

// storage.getJson/setJson (sdk/system/prefs/app-state.js) reads/writes the `localStorage`
// global lazily (inside try/catch, per-call) rather than at module load, so
// a minimal in-memory stand-in installed here — before importing the store —
// is enough to exercise real persistence under plain `bun test` (no DOM).
const memStore = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => (memStore.has(k) ? memStore.get(k)! : null),
  setItem: (k: string, v: string) => void memStore.set(k, v),
  removeItem: (k: string) => void memStore.delete(k),
};

const { clampBpm, blankPattern, loadState, saveState, STEP_COUNT } = await import("./store.ts");
const { VOICES } = await import("./drums.ts");

const STORAGE_KEY = "yore-groove-state";

beforeEach(() => {
  memStore.delete(STORAGE_KEY);
});

test("clampBpm clamps to [40,240] and falls back to 120 for non-finite input", () => {
  expect(clampBpm(120)).toBe(120);
  expect(clampBpm(10)).toBe(40);
  expect(clampBpm(999)).toBe(240);
  expect(clampBpm(NaN)).toBe(120);
  expect(clampBpm(60.6)).toBe(61);
});

test("blankPattern is one row per voice, all steps off", () => {
  const p = blankPattern();
  expect(p.length).toBe(VOICES.length);
  for (const row of p) {
    expect(row.length).toBe(STEP_COUNT);
    expect(row.every((s) => s === false)).toBe(true);
  }
});

test("loadState returns a blank 120bpm pattern with nothing saved", () => {
  const state = loadState();
  expect(state.bpm).toBe(120);
  expect(state.pattern.every((row) => row.every((s) => s === false))).toBe(true);
});

test("saveState/loadState round-trips the pattern and bpm", () => {
  const pattern = blankPattern();
  pattern[0][0] = true;
  pattern[2][4] = true;
  saveState({ pattern, bpm: 90 });

  const loaded = loadState();
  expect(loaded.bpm).toBe(90);
  expect(loaded.pattern[0][0]).toBe(true);
  expect(loaded.pattern[2][4]).toBe(true);
  expect(loaded.pattern[1].every((s) => s === false)).toBe(true);
});

test("loadState tolerates a saved pattern narrower than the current voice/step count", () => {
  saveState({ pattern: [[true, true]], bpm: 200 });
  const loaded = loadState();
  expect(loaded.bpm).toBe(200);
  expect(loaded.pattern.length).toBe(VOICES.length);
  expect(loaded.pattern[0][0]).toBe(true);
  expect(loaded.pattern[0][1]).toBe(true);
  expect(loaded.pattern[0][2]).toBe(false);
});
