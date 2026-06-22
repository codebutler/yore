// @ts-nocheck
import { test, expect } from "bun:test";
import { toMacKeyCode } from "./keymap.js";

test("maps common keys to Mac key codes", () => {
  expect(toMacKeyCode("KeyA")).toBe(0x00);
  expect(toMacKeyCode("Enter")).toBe(0x24);
  expect(toMacKeyCode("Space")).toBe(0x31);
  expect(toMacKeyCode("Backspace")).toBe(0x33);
});

test("returns null for unmapped keys", () => {
  expect(toMacKeyCode("F13")).toBeNull();
});
