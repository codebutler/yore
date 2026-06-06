import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { parseAsciimation, totalDurationMs, frameIndexAtMs, FRAME_ROWS, TICK_MS } from "./asciimation.ts";

// A synthetic 2-frame stream: delay line + 13 body lines, twice.
const frameBody = (label: string): string[] => Array.from({ length: FRAME_ROWS }, (_, r) => `${label} row ${r}`);
const FIXTURE = ["2", ...frameBody("A"), "0", ...frameBody("B")].join("\n");

test("parses delay + 13-row frames with chained start times", () => {
  const frames = parseAsciimation(FIXTURE);
  expect(frames.length).toBe(2);
  expect(frames[0].delay).toBe(2);
  expect(frames[0].startMs).toBe(0);
  expect(frames[0].body.split("\n").length).toBe(FRAME_ROWS);
  // delay=0 clamps to 1; the second frame starts after the first's dwell.
  expect(frames[1].delay).toBe(1);
  expect(frames[1].startMs).toBe(2 * TICK_MS);
  expect(totalDurationMs(frames)).toBe(2 * TICK_MS + 1 * TICK_MS);
});

test("a trailing blank line doesn't fabricate an empty frame", () => {
  expect(parseAsciimation(FIXTURE + "\n").length).toBe(2);
  expect(parseAsciimation(FIXTURE + "\n\n").length).toBe(2);
});

test("frameIndexAtMs maps time back to the showing frame", () => {
  const frames = parseAsciimation(FIXTURE);
  expect(frameIndexAtMs(frames, 0)).toBe(0);
  expect(frameIndexAtMs(frames, 2 * TICK_MS - 1)).toBe(0);
  expect(frameIndexAtMs(frames, 2 * TICK_MS)).toBe(1);
  expect(frameIndexAtMs(frames, 1e9)).toBe(1);
});

test("parses the real movies/starwars asset", () => {
  const text = readFileSync(new URL("../../../movies/starwars", import.meta.url), "utf8");
  const frames = parseAsciimation(text);
  // The Star Wars ASCIImation is a long stream of many frames.
  expect(frames.length).toBeGreaterThan(100);
  // Every frame body is exactly FRAME_ROWS lines.
  for (const f of frames) expect(f.body.split("\n").length).toBe(FRAME_ROWS);
  // It's a multi-minute movie.
  const total = totalDurationMs(frames);
  expect(total).toBeGreaterThan(60_000);
  // Round-trip the bounds through the time→index map.
  expect(frameIndexAtMs(frames, 0)).toBe(0);
  expect(frameIndexAtMs(frames, total)).toBe(frames.length - 1);
});
