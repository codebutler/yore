import { expect, test } from "bun:test";
import { chordMatches, parseChord } from "../../sdk/gui/shortcuts.ts";
import { DESIGN_NOTES_KEY } from "../../sdk/system/design-notes.ts";
import { isDesignNoteChord } from "./index.ts";

const key = { code: "Enter", ctrl: true, alt: true, shift: true, meta: false };

test("only the whole chord takes a note", () => {
  expect(isDesignNoteChord(key)).toBe(true);
  expect(isDesignNoteChord({ ...key, code: "NumpadEnter" })).toBe(false);
  for (const off of ["ctrl", "alt", "shift"] as const)
    expect(isDesignNoteChord({ ...key, [off]: false })).toBe(false);
  expect(isDesignNoteChord({ ...key, meta: true })).toBe(false);
});

test("the key the app shows is the key that works", () => {
  expect(chordMatches(parseChord(DESIGN_NOTES_KEY), { ...key, key: "Enter", inText: false })).toBe(
    true,
  );
});
