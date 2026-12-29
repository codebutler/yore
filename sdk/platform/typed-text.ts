// Text a host delivers apart from the key that typed it. A native host sends a
// key and then its text (and an input method sends text with no key at all), so
// the text has to ask whether it may still go to the focused widget: the
// keyboard knows (`UiKeyboard.admitsText`).

/** Text typed, or being composed by an input method. */
export type TypedText =
  | { readonly type: "text"; readonly text: string; readonly source?: "paste" }
  | {
      readonly type: "preedit";
      readonly text: string;
      readonly start: number;
      readonly length: number;
    };

/** What the focused widget gets of `input`: all of it when it is admitted;
 *  otherwise nothing, apart from the end of a composition it is in the middle
 *  of, which must not stay open. */
export function admittedText<Input extends TypedText>(
  input: Input,
  admitted: boolean,
  composing: boolean,
): Input | TypedText | null {
  if (admitted || (input.type === "preedit" && !input.text)) return input;
  return composing ? { type: "preedit", text: "", start: 0, length: 0 } : null;
}
