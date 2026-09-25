// The keys of the code-action, format and symbol commands (./keys.ts).

import { expect, test } from "bun:test";
import { codeKeyCommand } from "./keys.ts";

const key = (
  key: string,
  code: string,
  mods: Partial<Record<"ctrl" | "meta" | "alt" | "shift", boolean>> = {},
) => ({
  key,
  code,
  ctrl: false,
  meta: false,
  alt: false,
  shift: false,
  ...mods,
});

test("each chord, on both platforms' modifier", () => {
  expect(codeKeyCommand(key(".", "Period", { ctrl: true }))).toBe("code-actions");
  expect(codeKeyCommand(key(".", "Period", { meta: true }))).toBe("code-actions");
  expect(codeKeyCommand(key("t", "KeyT", { meta: true }))).toBe("go-to-symbol");
  expect(codeKeyCommand(key("O", "KeyO", { ctrl: true, shift: true }))).toBe("go-to-file-symbol");
  expect(codeKeyCommand(key("s", "KeyS", { ctrl: true }))).toBe("save");
  expect(codeKeyCommand(key("F", "KeyF", { alt: true, shift: true }))).toBe("format-document");
});

test("⌥⇧F on a Mac types Ï, and is still Format Document", () => {
  expect(codeKeyCommand(key("Ï", "KeyF", { alt: true, shift: true }))).toBe("format-document");
});

test("plain typing and other chords are nobody's", () => {
  expect(codeKeyCommand(key(".", "Period"))).toBeNull();
  expect(codeKeyCommand(key("t", "KeyT"))).toBeNull();
  expect(codeKeyCommand(key("f", "KeyF", { alt: true }))).toBeNull();
  expect(codeKeyCommand(key("s", "KeyS", { ctrl: true, alt: true }))).toBeNull();
});
