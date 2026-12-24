// Text that arrives while an open menu has every key. The keys go to the menu,
// but text from an input method comes to the browser's focused field without a
// key anyone could take. The Skia hosts ask the keyboard before each text
// (`UiKeyboard.admitsText`); here the browser writes into the field itself, so
// the widgets are told nothing and the field gets back what it held.
//
// A composition that began before the menu opened goes on: the browser ends
// it, and what it leaves was meant for the field.

import type { Dispose } from "../../input.ts";

interface NativeField {
  value: string;
  readonly selectionStart: number | null;
  readonly selectionEnd: number | null;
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

/** Keeps text out of the native fields under `source` while `held()`. */
export function installHeldText(
  source: Pick<EventTarget, "addEventListener" | "removeEventListener">,
  held: () => boolean,
): Dispose {
  let dropped: { field: NativeField; value: string; caret: [number, number] | null } | null = null;
  const start = (event: Event) => {
    dropped = null;
    const field = held() ? nativeField(event) : null;
    if (!field) return;
    // A field of numbers has no caret to read, and refuses one.
    const { value, selectionStart: from, selectionEnd: to } = field;
    dropped = { field, value, caret: from === null || to === null ? null : [from, to] };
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
  const end = (event: Event) => {
    if (!isDropped(event) || !dropped) return;
    event.stopImmediatePropagation();
    const { field, value, caret } = dropped;
    dropped = null;
    field.value = value;
    if (caret) field.setSelectionRange(...caret);
  };
  const typed = (event: Event) => {
    if (isDropped(event)) {
      event.stopImmediatePropagation();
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
    ["input", during],
  ] as const;
  for (const [type, listener] of listeners) source.addEventListener(type, listener, true);
  return () => {
    for (const [type, listener] of listeners) source.removeEventListener(type, listener, true);
  };
}
