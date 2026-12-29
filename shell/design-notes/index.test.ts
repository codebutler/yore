import { expect, spyOn, test } from "bun:test";
import { chordMatches, parseChord } from "../../sdk/gui/shortcuts.ts";
import { emit } from "../../sdk/system/bus.ts";
import {
  DESIGN_NOTES_KEY,
  onTakeDesignNotes,
  takeDesignNotes,
} from "../../sdk/system/design-notes.ts";
import { initDesignNotes, isDesignNoteChord } from "./index.ts";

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

test("the app starts the mode, and a message on the bus does not", () => {
  let started = 0;
  const release = onTakeDesignNotes(() => started++);
  emit("yore.designNotes.start");
  expect(started).toBe(0);
  takeDesignNotes();
  expect(started).toBe(1);
  release();
  takeDesignNotes();
  expect(started).toBe(1);
});

test("a key that cannot be set up does not stop the desktop's start", () => {
  // No desktop is installed here, so there is no keyboard to ask.
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    const release = initDesignNotes();
    expect(logged.mock.calls.map((call) => String(call[0]))).toEqual(["[design-notes] no key"]);
    release();
  } finally {
    logged.mockRestore();
  }
});
