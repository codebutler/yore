import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { beforeEach as beforeStorageTest, afterEach as afterStorageTest } from "bun:test";
import { test, expect, beforeEach } from "bun:test";

// Bind the same preference storage seam used by each desktop host.
const memStore = new Map<string, string>();
let releaseStorage = () => {};
beforeStorageTest(() => {
  releaseStorage = bindTestStorage(memStore);
});
afterStorageTest(() => {
  releaseStorage();
});

const { clampBpm, blankPattern, loadState, DRUM_ROWS, STEP_COUNT } = await import("./store.ts");

const STORAGE_KEY = "yore-groove-state";
/** What the old drum machine wrote. */
const saveState = (state: { pattern: boolean[][]; bpm: number }) =>
  memStore.set(STORAGE_KEY, JSON.stringify(state));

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
  expect(p.length).toBe(DRUM_ROWS);
  for (const row of p) {
    expect(row.length).toBe(STEP_COUNT);
    expect(row.every((s: unknown) => s === false)).toBe(true);
  }
});

test("loadState returns a blank 120bpm pattern with nothing saved", () => {
  const state = loadState();
  expect(state.bpm).toBe(120);
  expect(state.pattern.every((row) => row.every((s: unknown) => s === false))).toBe(true);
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
  expect(loaded.pattern[1].every((s: unknown) => s === false)).toBe(true);
});

test("loadState tolerates a saved pattern narrower than the current voice/step count", () => {
  saveState({ pattern: [[true, true]], bpm: 200 });
  const loaded = loadState();
  expect(loaded.bpm).toBe(200);
  expect(loaded.pattern.length).toBe(DRUM_ROWS);
  expect(loaded.pattern[0][0]).toBe(true);
  expect(loaded.pattern[0][1]).toBe(true);
  expect(loaded.pattern[0][2]).toBe(false);
});

test("legacy JSON keeps truthy step normalization and ignores nonnumeric tempo", () => {
  memStore.set(
    STORAGE_KEY,
    JSON.stringify({ pattern: [[0, 1, "", "on", null, {}, []], "bad row"], bpm: "90" }),
  );
  const loaded = loadState();
  expect(loaded.bpm).toBe(120);
  expect(loaded.pattern[0].slice(0, 7)).toEqual([false, true, false, true, false, true, true]);
  expect(loaded.pattern[1].every((value: unknown) => value === false)).toBe(true);
});

test("nonobject stored JSON retains the blank default", () => {
  for (const raw of ["null", "false", "0", '"legacy"']) {
    memStore.set(STORAGE_KEY, raw);
    expect(loadState()).toEqual({ pattern: blankPattern(), bpm: 120 });
  }
});
