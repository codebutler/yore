import { expect, test } from "bun:test";
import { scrambleText } from "./text-scramble.ts";

test("progress 1 is the target", () => {
  expect(scrambleText("TASKBAR", 1, Math.random)).toBe("TASKBAR");
});

test("settles left to right", () => {
  const out = scrambleText("ABCDEFGH", 0.5, () => 0);
  expect(out.slice(0, 4)).toBe("ABCD");
  expect(out.length).toBe(8);
  expect(out.slice(4)).not.toBe("EFGH");
});

test("spaces stay spaces", () => {
  expect(scrambleText("A B", 0, () => 0)[1]).toBe(" ");
});

test("out-of-range progress clamps", () => {
  expect(scrambleText("AB", 2, () => 0)).toBe("AB");
  expect(scrambleText("AB", -1, () => 0)).toBe("00");
});
