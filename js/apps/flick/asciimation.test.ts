import { describe, expect, test } from "bun:test";
import { FRAME_ROWS, TICK_MS, parseAsciimation, totalDurationMs } from "./asciimation.ts";

// Pads to FRAME_ROWS lines with "." rather than "" — an all-blank trailing
// row would collide with parseAsciimation's own trailing-blank-line trim.
function frameBody(rows: string[]) {
  const lines: string[] = [];
  for (let i = 0; i < FRAME_ROWS; i++) lines.push(rows[i] ?? ".");
  return lines.join("\n");
}

describe("parseAsciimation", () => {
  test("parses a single delay+frame record", () => {
    const body = frameBody(["hello"]);
    const text = `2\n${body}\n`;
    const frames = parseAsciimation(text);
    expect(frames).toHaveLength(1);
    expect(frames[0].delay).toBe(2);
    expect(frames[0].body).toBe(body);
    expect(frames[0].startMs).toBe(0);
  });

  test("chains startMs across multiple frames", () => {
    const bodyA = frameBody(["a"]);
    const bodyB = frameBody(["b"]);
    const text = `3\n${bodyA}\n5\n${bodyB}\n`;
    const frames = parseAsciimation(text);
    expect(frames).toHaveLength(2);
    expect(frames[0].startMs).toBe(0);
    expect(frames[1].startMs).toBe(3 * TICK_MS);
  });

  test("clamps a non-positive delay to 1 tick", () => {
    const body = frameBody(["x"]);
    const text = `0\n${body}\n`;
    const frames = parseAsciimation(text);
    expect(frames[0].delay).toBe(1);
  });

  test("skips a record whose delay line isn't a number", () => {
    const body = frameBody(["x"]);
    const text = `not-a-number\n${body}\n`;
    expect(parseAsciimation(text)).toHaveLength(0);
  });

  test("normalizes CRLF/CR line endings and drops a trailing blank line", () => {
    const body = frameBody(["a"]);
    const text = `2\r\n${body}\r\n\r\n`.replace(/\n/g, "\r\n");
    const frames = parseAsciimation(text.replace(/\r\r/g, "\r"));
    expect(frames).toHaveLength(1);
  });

  test("ignores a trailing partial record (fewer than FRAME_ROWS+1 lines)", () => {
    const text = `2\nonly one line\n`;
    expect(parseAsciimation(text)).toHaveLength(0);
  });
});

describe("totalDurationMs", () => {
  test("is 0 for an empty frame list", () => {
    expect(totalDurationMs([])).toBe(0);
  });

  test("sums to the last frame's startMs + its own dwell", () => {
    const body = frameBody(["a"]);
    const bodyB = frameBody(["b"]);
    const frames = parseAsciimation(`4\n${body}\n6\n${bodyB}\n`);
    expect(totalDurationMs(frames)).toBe(4 * TICK_MS + 6 * TICK_MS);
  });
});
