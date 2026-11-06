import { expect, test } from "bun:test";
import { assertPaintedStatus } from "./native-state.mjs";

const rect = (left, top, width, height) => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
});
const state = (parts) => ({
  status: "all sets  ·  2490 icons",
  statusRect: rect(0, 514, 640, 26),
  statusParts: parts,
});

test("all retained status fragments must paint on one line inside the statusbar", () => {
  const correct = state([
    { text: "all sets", rect: rect(10, 520, 60, 14) },
    { text: "  ·  ", rect: rect(70, 520, 20, 14) },
    { text: "2490 icons", rect: rect(90, 520, 80, 14) },
  ]);
  expect(() => assertPaintedStatus(correct)).not.toThrow();
});

test("a correct retained string cannot hide vertically clipped native status text", () => {
  const clipped = state([
    { text: "all sets", rect: rect(11, 527.5, 60.2, 14) },
    { text: "  ·  ", rect: rect(11, 541.5, 60.2, 14) },
    { text: "2490 icons", rect: rect(11, 555.5, 60.2, 14) },
  ]);
  expect(clipped.status).toContain("2490 icons");
  expect(() => assertPaintedStatus(clipped)).toThrow("Status text is clipped");
});

test("wrapped or missing status fragments cannot count as a painted single line", () => {
  const wrapped = state([
    { text: "all sets", rect: rect(10, 515, 60, 10) },
    { text: "2490 icons", rect: rect(10, 527, 80, 10) },
  ]);
  expect(() => assertPaintedStatus(wrapped)).toThrow("multiple lines");
  expect(() => assertPaintedStatus(state([]))).toThrow("absent");
});
