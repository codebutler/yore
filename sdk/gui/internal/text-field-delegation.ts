import type { EventModifiers } from "../../platform/renderer/types.ts";
import type { EditorKeyboardPlatform } from "../../platform/renderer/editor-key.ts";

/** One user action on a single-line text field. `word` is the platform's
 *  word modifier (Alt on a Mac, Ctrl elsewhere) and `primary` its command
 *  modifier (Cmd on a Mac, Ctrl elsewhere), so one sequence reads the same on
 *  every keyboard. */
export type TextFieldStep =
  | { readonly type: "type"; readonly text: string }
  | { readonly type: "paste"; readonly text: string }
  | {
      readonly type: "key";
      readonly key: string;
      readonly word?: boolean;
      readonly primary?: boolean;
      readonly shift?: boolean;
    }
  /** An input method composing `preedit` (each entry one update) and then
   *  committing `commit`. */
  | { readonly type: "compose"; readonly preedit: readonly string[]; readonly commit: string };

export interface TextFieldCase {
  readonly name: string;
  /** The field's value, with the caret at its end. */
  readonly start: string;
  readonly steps: readonly TextFieldStep[];
  /** The value and caret offset (a collapsed selection) after the steps. */
  readonly expect: { readonly value: string; readonly caret: number };
}

/** The behaviour a text field must have however it is executed (audit B10).
 *  With `editingExecutor: "shared"` (Skia, native host) the toolkit's
 *  editing session runs these keys; with `"native-peer"` (the DOM renderer)
 *  the platform's own `<input>` does, and the toolkit only reads its value.
 *  This table is the contract that delegation has to meet: the session is
 *  tested against it headless (`text-field-delegation.test.ts`), and the same
 *  sequences are replayed with real keys on both renderers in a browser
 *  (audit B10 in `docs/renderer-boundary-audit.md` records the last run). A
 *  case belongs here only when both executors agree on it; a known difference
 *  goes in the audit as a gap, never as a case one side fails. */
export const TEXT_FIELD_DELEGATION: readonly TextFieldCase[] = [
  {
    name: "word delete backward",
    start: "hello world",
    steps: [{ type: "key", key: "Backspace", word: true }],
    expect: { value: "hello ", caret: 6 },
  },
  {
    name: "word move then word delete forward",
    start: "hello world",
    steps: [
      { type: "key", key: "ArrowLeft", word: true },
      { type: "key", key: "ArrowLeft", word: true },
      { type: "key", key: "Delete", word: true },
    ],
    expect: { value: " world", caret: 0 },
  },
  {
    name: "undo after paste removes the paste",
    start: "ab",
    steps: [
      { type: "paste", text: "XYZ" },
      { type: "key", key: "z", primary: true },
    ],
    expect: { value: "ab", caret: 2 },
  },
  {
    name: "undo after typing then paste keeps the typing",
    start: "",
    steps: [
      { type: "type", text: "a" },
      { type: "type", text: "b" },
      { type: "paste", text: "XYZ" },
      { type: "key", key: "z", primary: true },
    ],
    expect: { value: "ab", caret: 2 },
  },
  {
    name: "an input method's commit replaces its preedit",
    start: "x",
    steps: [{ type: "compose", preedit: ["に", "にほ", "にほん"], commit: "日本" }],
    expect: { value: "x日本", caret: 3 },
  },
  {
    name: "select all then type replaces the value",
    start: "old text",
    steps: [
      { type: "key", key: "a", primary: true },
      { type: "type", text: "n" },
    ],
    expect: { value: "n", caret: 1 },
  },
  {
    name: "shift-word-left selects a word that typing replaces",
    start: "one two",
    steps: [
      { type: "key", key: "ArrowLeft", word: true, shift: true },
      { type: "type", text: "2" },
    ],
    expect: { value: "one 2", caret: 5 },
  },
];

/** The modifiers a step's key carries on `platform`. */
export function stepModifiers(
  step: Extract<TextFieldStep, { type: "key" }>,
  platform: EditorKeyboardPlatform,
): EventModifiers {
  const mac = platform === "mac";
  return {
    shift: step.shift ?? false,
    alt: mac && !!step.word,
    ctrl: !mac && !!(step.word || step.primary),
    meta: mac && !!step.primary,
  };
}
