import { expect, test } from "bun:test";
import { noteName, noteText, parseNote, type DesignNote } from "./note.ts";

const note: DesignNote = {
  text: "Too close",
  done: false,
  time: new Date(2026, 11, 24, 14, 3, 22).toISOString(),
  app: "text",
  window: "Notes",
  target: { kind: "control", x: 10, y: 20, width: 30, height: 40 },
  control: 'Window "Notes" > Button "Bold"',
  path: [
    { type: "Window", label: "Notes" },
    { type: "Button", label: "Bold", nth: 2 },
  ],
  screen: { width: 1280, height: 800, scale: 2 },
  theme: "dark",
  renderer: "dom",
  yore: "abc123",
  picture: "x.png",
};

test("a note reads back as it was written", () => {
  expect(parseNote(noteText(note))).toEqual(note);
  const bare: DesignNote = {
    ...note,
    done: true,
    app: null,
    window: null,
    inFront: { app: null, window: "Filer" },
    picture: null,
    noPicture: "This browser can't take pictures of Yore.",
  };
  expect(parseNote(noteText(bare))).toEqual(bare);
});

test("another file in the folder is no note", () => {
  expect(parseNote("not json")).toBeNull();
  expect(parseNote("null")).toBeNull();
  expect(parseNote('{"text":"hello"}')).toBeNull();
});

test("a note's file is named by when and where, on any system", () => {
  expect(noteName(note)).toBe("2026-12-24 14.03.22 Notes");
  expect(noteName({ ...note, window: "a/b: c?" })).toBe("2026-12-24 14.03.22 a b c");
  expect(noteName({ ...note, window: null, app: null })).toBe("2026-12-24 14.03.22 Desktop");
});
