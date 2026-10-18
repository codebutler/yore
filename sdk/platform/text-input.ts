// Value-level text input contract. Browser controls realize it in
// renderer/dom/text-input.ts; no DOM event or element crosses this boundary.

import type { Dispose, KeySample } from "./input.ts";

/** A contiguous range of text, as integer offsets into the field's value
 *  (UTF-16 code units — the same space `value().length` and
 *  `String.prototype.slice` index). A caret is `from === to`. */
export interface TextRange {
  from: number;
  to: number;
}

/** The live selection, with the direction the user extended it in —
 *  "backward" when the anchor sits after the focus (shift+Home), "none" when
 *  the control doesn't track a direction. */
export interface TextSelection extends TextRange {
  direction: "forward" | "backward" | "none";
}

/** One text edit, flattened. `composing` marks edits within an IME composition
 *  so a handler does not commit them twice. */
export interface InputSample {
  readonly inputType: string; // "insertText" | "deleteContentBackward" | …
  readonly data: string | null;
  readonly composing: boolean;
}

/** One composition transition (IME). `data` is the in-progress composition
 *  text ("" at start, the committed text at end). */
export interface CompositionSample {
  readonly phase: "start" | "update" | "end";
  readonly data: string;
}

/** A plain-text field capability. Reads reflect the current host control,
 *  including its live value and selection, without exposing that control. */
export interface TextField {
  // ── value (strings only — Decision 4's posture: content crosses as values) ──
  value(): string;
  setValue(s: string): void;
  /** Notify typed input observers after a toolkit-owned programmatic edit. */
  notifyInput(): void;

  // ── selection (offsets in value()'s space — Decision 2) ──
  /** The current selection/caret, or null if this control has no selection.
   *  This remains readable after focus moves away. */
  selection(): TextSelection | null;
  /** Set the selection/caret (`{ from: n, to: n }` is caret placement). */
  select(r: TextRange): void;
  /** Select the whole value (the "rename this" affordance). */
  selectAll(): void;

  // ── state ──
  focus(): void;
  blur(): void;
  /** Whether an IME composition is in flight. */
  isComposing(): boolean;
  setDisabled(on: boolean): void;
  /** Refuse edits while keeping the caret and selection reachable. */
  setReadOnly(on: boolean): void;

  // ── typed value events (Decision 3 — no DOM event type crosses upward) ──
  onInput(fn: (s: InputSample) => void): Dispose;
  onComposition(fn: (s: CompositionSample) => void): Dispose;
  /** keydown+keyup as `KeySample`s (which carry `composing` — see
   *  `KeySample`'s field doc). `consume()`/`preventDefault()` act on the
   *  underlying event, so Enter-to-commit handlers work unchanged. */
  onKeys(fn: (k: KeySample) => void): Dispose;
  onBlur(fn: () => void): Dispose;

  /** Release the field's host observation without disposing its owner. */
  dispose(): void;
}
