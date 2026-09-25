// @ts-nocheck
import { test, expect } from "bun:test";
import {
  CLIPBOARD_BUFFER_SIZE,
  writeClipboardBuffer,
  readClipboardText,
} from "./basilisk-clipboard.ts";

test("round-trips clipboard text via SAB JSON", () => {
  const sab = new SharedArrayBuffer(CLIPBOARD_BUFFER_SIZE);
  writeClipboardBuffer(sab, "hello from host");
  expect(readClipboardText(sab)).toBe("hello from host");
});

test("empty text clears to empty object", () => {
  const sab = new SharedArrayBuffer(CLIPBOARD_BUFFER_SIZE);
  writeClipboardBuffer(sab, "x");
  writeClipboardBuffer(sab, "");
  expect(readClipboardText(sab)).toBe("");
});
