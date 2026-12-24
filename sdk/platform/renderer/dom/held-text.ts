// Text that arrives while an open menu has every key. The keys go to the menu,
// but text from an input method comes to the browser's focused field without a
// key anyone could take. The Skia hosts ask the keyboard before each text
// (`UiKeyboard.admitsText`); here the browser writes into the field itself, so
// the widgets are told nothing and the field gets back what it held.
//
// A composition that began before the menu opened goes on: the browser ends
// it, and what it leaves was meant for the field. So does one that begins once
// the menu is gone, while the late keys are still kept.

import type { Dispose } from "../../input.ts";

interface NativeField {
  value: string;
  readonly selectionStart: number | null;
  readonly selectionEnd: number | null;
  /** Below 0: as long as it likes. */
  readonly maxLength?: number;
  setSelectionRange(start: number, end: number): void;
}

/** What is typed without a paste, a drop or an editing command. */
const TYPED = new Set(["insertText", "insertReplacementText"]);

function nativeField(event: Event): NativeField | null {
  const target = event.composedPath()[0] as (EventTarget & Partial<NativeField>) | undefined;
  return typeof target?.value === "string" && typeof target.setSelectionRange === "function"
    ? (target as unknown as NativeField)
    : null;
}

type Caret = readonly [number, number] | null;

/** Where the caret is. A field of numbers has none to read, and refuses one. */
const caretOf = ({ selectionStart: from, selectionEnd: to }: NativeField): Caret =>
  from === null || to === null ? null : [from, to];

/** What stays of `text`, just composed beside `others` letters. A field may grow
 *  over its `maxlength` while something is composed; Firefox cuts the text as
 *  it ends, and leaves no half of a surrogate pair. */
function kept(text: string, others: number, { maxLength = -1 }: NativeField): string {
  if (maxLength < 0 || others + text.length <= maxLength) return text;
  return text.slice(0, Math.max(0, maxLength - others)).replace(/[\ud800-\udbff]$/, "");
}

/** Keeps text out of the native fields under `source` while `held()`, and what
 *  an input method begins to compose while `menuOpen()`. */
export function installHeldText(
  source: Pick<EventTarget, "addEventListener" | "removeEventListener">,
  held: () => boolean,
  menuOpen: () => boolean,
): Dispose {
  /** The composition that goes nowhere: what the field held when it began, and
   *  what the composition last made of it. */
  let dropped: { field: NativeField; value: string; caret: Caret; made: string } | null = null;
  /** The field whose dropped composition just ended. Firefox sends one more
   *  `input` for it, at once after `compositionend`. */
  let ended: NativeField | null = null;
  const start = (event: Event) => {
    dropped = null;
    ended = null;
    const field = menuOpen() ? nativeField(event) : null;
    if (!field) return;
    dropped = { field, value: field.value, caret: caretOf(field), made: field.value };
    event.stopImmediatePropagation();
  };
  /** Whether it belongs to the text that is dropped. A field taken out of the
   *  page may never say that its composition ended: an edit of another field, or
   *  one that composes nothing, says so too. */
  const isDropped = (event: Event): boolean => {
    if (!dropped) return false;
    // The composition's own events have neither.
    const { isComposing, inputType = "" } = event as Partial<InputEvent>;
    const composes = isComposing !== false || inputType.includes("Composition");
    const target: unknown = event.composedPath()[0];
    if (composes && target === dropped.field) return true;
    dropped = null;
    return false;
  };
  const during = (event: Event) => {
    if (isDropped(event)) event.stopImmediatePropagation();
  };
  const edited = (event: Event) => {
    const last = ended;
    ended = null;
    const { inputType = "" } = event as Partial<InputEvent>;
    if (last && inputType.includes("Composition") && nativeField(event) === last) {
      event.stopImmediatePropagation();
      return;
    }
    if (!isDropped(event) || !dropped) return;
    dropped.made = dropped.field.value;
    event.stopImmediatePropagation();
  };
  const end = (event: Event) => {
    if (!isDropped(event) || !dropped) return;
    event.stopImmediatePropagation();
    const { field, value, caret, made } = dropped;
    dropped = null;
    // The last of it may be in the field before the browser says so (`input`).
    const { data } = event as Partial<CompositionEvent>;
    const [before, after] = caret ? [value.slice(0, caret[0]), value.slice(caret[1])] : ["", ""];
    const text = kept(data ?? "", before.length + after.length, field);
    const ends = caret && before + text + after;
    // Any other value is one the program set meanwhile, and stays.
    if (field.value !== made && field.value !== ends) return;
    ended = field;
    field.value = value;
    if (caret) field.setSelectionRange(...caret);
  };
  const typed = (event: Event) => {
    ended = null;
    if (isDropped(event) && dropped) {
      event.stopImmediatePropagation();
      const { field, made } = dropped;
      // The program set another value: the composition goes on in that one.
      if (field.value !== made)
        dropped = { field, value: field.value, caret: caretOf(field), made: field.value };
      return;
    }
    const { isComposing, inputType } = event as InputEvent;
    if (isComposing || !event.cancelable || !TYPED.has(inputType)) return;
    if (!nativeField(event) || !held()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const listeners = [
    ["compositionstart", start],
    ["compositionupdate", during],
    ["compositionend", end],
    ["beforeinput", typed],
    ["input", edited],
  ] as const;
  for (const [type, listener] of listeners) source.addEventListener(type, listener, true);
  return () => {
    for (const [type, listener] of listeners) source.removeEventListener(type, listener, true);
  };
}
