// sdk/platform/text-input.ts — the plain-text input primitive (#627 Phase 5
// stage 1, ticket #862; design: docs/superpowers/specs/2026-08-12-627-phase5-
// text-input.md).
//
// `TextField` wraps ONE native text control — an `<input>` or a `<textarea>` —
// behind a DOM-free surface: values in and out are strings, positions are
// integer offsets (Decision 2 — a position is a number; nothing above
// `sdk/platform/` ever holds a `Node`, a `Range`, or a `Selection`), and every
// event crosses upward as a typed value sample (Decision 3 / epic locked
// decision 5 — no DOM event type crosses the boundary). Everything the browser
// does natively for a text control — IME composition, the caret, autocorrect,
// spellcheck, native undo, clipboard — STAYS native: this primitive observes
// and commands the control, it never re-implements it.
//
// Same idiom as `pointer-lock.ts`: an opaque `El` in, a typed DOM-free
// capability out. The toolkit's `Input`/`TextArea` widgets are the first
// consumers (their internals ride this instead of casting events themselves);
// Sheet's cell editor and Burst's text overlay (stages 4/5) are next.
//
// Scope notes (stage 1, per the design doc):
// - The host must be a native `<input>`/`<textarea>`. The single-line
//   contenteditable flavor (Sheet's cell editor span) lands with its first
//   consumer in stage 4 — the epic's rule is that a capability ships with a
//   real caller, not ahead of one.
// - `PasteSample`/`PasteVerdict`/`CopySample` from the design's Decision 3
//   block land with `rich-text.ts` in stage 2: `PasteVerdict`'s
//   `{ insertHtml, policy }` arm names `HtmlPolicy`, which Decision 4 places
//   in `rich-text.ts`, and no stage-1 consumer intercepts paste (a native
//   control's native paste is the behavior).
// - `beforeinput` is specified but deliberately NOT shipped (see the design
//   doc): it goes in the moment an editor needs input-level veto, not before.
// - Rich text is NOT this file. `RichTextSurface` (stage 2) is a separate
//   primitive so the plain-text cases don't carry the rich-text risk
//   (Decision 1).

import { keySampleFrom, type Dispose, type El, type KeySample } from "./dom.ts";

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

/** One `input` event, flattened. `composing` is true for the input events a
 *  browser fires DURING an IME composition — a handler that commits on those
 *  double-inserts. */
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

/** A plain-text field capability bound to one native text control. Construct
 *  via `attachTextField(el)`; dispose via `dispose()` (the toolkit widgets tie
 *  it to their own disposer list). All reads are live DOM reads — never cached
 *  — so the value/selection are always what the user sees. */
export interface TextField {
  // ── value (strings only — Decision 4's posture: content crosses as values) ──
  value(): string;
  setValue(s: string): void;

  // ── selection (offsets in value()'s space — Decision 2) ──
  /** The current selection/caret, or null when the control doesn't expose one
   *  (some `<input>` types report no selection). NOT gated on focus — a
   *  native input keeps its selection while blurred, and callers that save a
   *  caret across an async gap (a dialog) read it after focus has moved. */
  selection(): TextSelection | null;
  /** Set the selection/caret (`{ from: n, to: n }` is caret placement). */
  select(r: TextRange): void;
  /** Select the whole value (the "rename this" affordance). */
  selectAll(): void;

  // ── state ──
  focus(): void;
  blur(): void;
  /** Whether an IME composition is in flight — tracked off the control's own
   *  composition events, so an Enter/Escape handler can tell a candidate
   *  confirmation from a real commit without asking the DOM. */
  isComposing(): boolean;
  setDisabled(on: boolean): void;
  setReadOnly(on: boolean): void;

  // ── typed value events (Decision 3 — no DOM event type crosses upward) ──
  onInput(fn: (s: InputSample) => void): Dispose;
  onComposition(fn: (s: CompositionSample) => void): Dispose;
  /** keydown+keyup as `KeySample`s (which carry `composing` — see
   *  `KeySample`'s field doc). `consume()`/`preventDefault()` act on the
   *  underlying event, so Enter-to-commit handlers work unchanged. */
  onKeys(fn: (k: KeySample) => void): Dispose;
  onBlur(fn: () => void): Dispose;

  /** Remove the primitive's own listeners (composition tracking). Does not
   *  touch the element. */
  dispose(): void;
}

/** Build a `TextField` over `el` — see `TextField` for the contract. `el`
 *  must wrap a native `<input>` or `<textarea>`. */
export function attachTextField(el: El): TextField {
  const node = el.raw as HTMLInputElement | HTMLTextAreaElement;

  // Composition state is tracked here, once, for the field's lifetime — both
  // `isComposing()` and nothing else; the per-event `composing` flags come off
  // the events themselves (`isComposing` on InputEvent/KeyboardEvent).
  let composing = false;
  const onCompStart = () => {
    composing = true;
  };
  const onCompEnd = () => {
    composing = false;
  };
  node.addEventListener("compositionstart", onCompStart);
  node.addEventListener("compositionend", onCompEnd);

  return {
    value(): string {
      return node.value;
    },
    setValue(s: string): void {
      node.value = s;
    },

    selection(): TextSelection | null {
      const start = node.selectionStart;
      const end = node.selectionEnd;
      if (start === null || end === null) return null;
      const dir = node.selectionDirection;
      return { from: start, to: end, direction: dir === null ? "none" : dir };
    },
    select(r: TextRange): void {
      node.setSelectionRange(r.from, r.to);
    },
    selectAll(): void {
      node.select();
    },

    focus(): void {
      node.focus();
    },
    blur(): void {
      node.blur();
    },
    isComposing(): boolean {
      return composing;
    },
    // Attribute toggles, matching `El.setDisabled`/`setReadOnly` — for these
    // two the content attribute and the live property stay in sync, and the
    // attribute form keeps CSS `:disabled`/`[readonly]` selectors honest.
    setDisabled(on: boolean): void {
      if (on) node.setAttribute("disabled", "");
      else node.removeAttribute("disabled");
    },
    setReadOnly(on: boolean): void {
      if (on) node.setAttribute("readonly", "");
      else node.removeAttribute("readonly");
    },

    onInput(fn: (s: InputSample) => void): Dispose {
      const listener = (e: Event) => {
        // Usually an `InputEvent`, but a PROGRAMMATIC `El.notifyInput()`
        // dispatches a bare `Event("input")` — read the InputEvent fields
        // defensively so a synthetic notification flattens to
        // `{ inputType: "", data: null, composing: false }`.
        const ie = e as InputEvent;
        fn({
          inputType: typeof ie.inputType === "string" ? ie.inputType : "",
          data: typeof ie.data === "string" ? ie.data : null,
          composing: ie.isComposing === true,
        });
      };
      node.addEventListener("input", listener);
      return () => node.removeEventListener("input", listener);
    },
    onComposition(fn: (s: CompositionSample) => void): Dispose {
      const make = (phase: CompositionSample["phase"]) => (e: Event) => {
        fn({ phase, data: (e as CompositionEvent).data });
      };
      const start = make("start");
      const update = make("update");
      const end = make("end");
      node.addEventListener("compositionstart", start);
      node.addEventListener("compositionupdate", update);
      node.addEventListener("compositionend", end);
      return () => {
        node.removeEventListener("compositionstart", start);
        node.removeEventListener("compositionupdate", update);
        node.removeEventListener("compositionend", end);
      };
    },
    onKeys(fn: (k: KeySample) => void): Dispose {
      const down = (e: Event) => fn(keySampleFrom(e as KeyboardEvent, "down"));
      const up = (e: Event) => fn(keySampleFrom(e as KeyboardEvent, "up"));
      node.addEventListener("keydown", down);
      node.addEventListener("keyup", up);
      return () => {
        node.removeEventListener("keydown", down);
        node.removeEventListener("keyup", up);
      };
    },
    onBlur(fn: () => void): Dispose {
      const listener = () => fn();
      node.addEventListener("blur", listener);
      return () => node.removeEventListener("blur", listener);
    },

    dispose(): void {
      node.removeEventListener("compositionstart", onCompStart);
      node.removeEventListener("compositionend", onCompEnd);
    },
  };
}
