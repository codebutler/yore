import { expect, test } from "bun:test";
import { mapSdlShortcutKey } from "../../sdk/platform/native/native-sdl-shortcut-key.ts";
import { keyForCharacter } from "./record-desktop.ts";

test("every character a demo types maps to the key the desktop decodes back", () => {
  const typed = "Hello #lobby! Eric's 6.35: a/b\\c [x] {y} <z> ~`@$%^&*()_+-=|;\",.?";
  for (const char of typed) {
    const key = keyForCharacter(char);
    const mapped = mapSdlShortcutKey({
      phase: 1,
      location: 0,
      scancode: key.scancode,
      keycode: key.keycode,
      raw: 0,
      modifiers: key.shift ? 1 : 0,
      repeat: false,
    });
    expect(mapped.status).toBe("mapped");
    if (mapped.status === "mapped") {
      expect(mapped.value.key).toBe(char);
      expect(mapped.value.modifiers.shift).toBe(key.shift);
    }
  }
});

test("named keys decode to their names", () => {
  for (const name of [
    "Enter",
    "Escape",
    "Backspace",
    "Tab",
    "ArrowUp",
    "ArrowLeft",
    "Home",
    "End",
  ]) {
    const key = keyForCharacter(name);
    const mapped = mapSdlShortcutKey({
      phase: 1,
      location: 0,
      scancode: key.scancode,
      keycode: key.keycode,
      raw: 0,
      modifiers: 0,
      repeat: false,
    });
    expect(mapped.status === "mapped" && mapped.value.key).toBe(name);
  }
  expect(() => keyForCharacter("é")).toThrow("No US-layout key");
});
