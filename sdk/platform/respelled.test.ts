import { expect, test } from "bun:test";
import { isRespelled } from "./respelled.ts";

test("capitals, and how an accent is written, are another spelling", () => {
  expect(isRespelled("Notes.txt", "notes.txt")).toBe(true);
  expect(isRespelled("/Plans/\u00c9", "/plans/e\u0301")).toBe(true);
  expect(isRespelled("notes.txt", "notes.txt")).toBe(false);
  expect(isRespelled("notes.txt", "note.txt")).toBe(false);
});
