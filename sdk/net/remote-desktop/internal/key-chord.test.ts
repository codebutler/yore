import { expect, test } from "bun:test";
import { remoteKeyChord } from "./key-chord.ts";

test("remote key chords hold and release modifiers around one physical key", () => {
  const chord = remoteKeyChord("Ctrl+Shift+P");
  expect(chord?.map((event) => `${event.kind}:${event.code}`)).toEqual([
    "down:ControlLeft",
    "down:ShiftLeft",
    "down:KeyP",
    "up:KeyP",
    "up:ShiftLeft",
    "up:ControlLeft",
  ]);
  expect(chord?.[2]).toMatchObject({
    key: "P",
    keyCode: 80,
    modifiers: { ctrl: true, shift: true, alt: false, meta: false },
  });
  expect(chord?.at(-1)?.modifiers).toEqual({ ctrl: false, alt: false, shift: false, meta: false });
  expect(remoteKeyChord("Ctrl+Alt+Delete")?.[2]).toMatchObject({
    kind: "down",
    key: "Delete",
    modifiers: { ctrl: true, alt: true },
  });
});

test("remote key chord input is bounded and rejects ambiguous keys", () => {
  expect(remoteKeyChord("Esc")?.map((event) => event.key)).toEqual(["Escape", "Escape"]);
  expect(remoteKeyChord("Shift+1")?.[1]?.key).toBe("!");
  expect(remoteKeyChord("Ctrl+Ctrl+P")).toBeNull();
  expect(remoteKeyChord("Ctrl+Unknown")).toBeNull();
  expect(remoteKeyChord("Ctrl+")).toBeNull();
  expect(remoteKeyChord("x".repeat(81))).toBeNull();
});
