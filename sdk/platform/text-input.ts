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
// Same idiom as `pointer-lock.ts`: a native element in, a typed value-level
// capability out. The toolkit's `Input`/`TextArea` widgets are the first
// consumers (their internals ride this instead of casting events themselves);
// Sheet's cell editor and Burst's text overlay (stages 4/5) are next.
//
// Scope notes (stage 1, per the design doc):
// - `attachTextField` hosts a native `<input>`/`<textarea>`;
//   `attachEditableText` (stage 4, landed with Sheet's cell editor — its
//   first consumer) hosts a single-line `contenteditable` element behind the
//   SAME `TextField` contract, so a caller never learns which flavor it holds.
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

import { keySampleFrom } from "./renderer/dom/dom.ts";
import type { Dispose, KeySample } from "./input.ts";
import { supportsTextSelection } from "./text-selection.ts";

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
  /** Notify typed input observers after a toolkit-owned programmatic edit. */
  notifyInput(): void;

  // ── selection (offsets in value()'s space — Decision 2) ──
  /** The current selection/caret, or null when the control doesn't expose one.
   *  Null is reachable ONLY on the native-control flavor (`attachTextField`) —
   *  some `<input>` types (email/number/…) report no selection at all. The
   *  `contenteditable` flavor (`attachEditableText`) NEVER answers null: an
   *  editable host always has a caret, so it degrades to a collapsed
   *  `{ from: 0, to: 0, direction: "none" }` when the browser exposes no
   *  usable range (see its own `selection()` doc for the shadow-root case that
   *  forces this).
   *
   *  NOT gated on focus — a native input keeps its selection while blurred,
   *  and callers that save a caret across an async gap (a dialog) read it
   *  after focus has moved. */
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
  /** Make the field refuse edits. On a native control this is the `readonly`
   *  attribute; on a `contenteditable` host (`attachEditableText`) it is the
   *  `contenteditable` flag itself — the same user-visible contract (the
   *  caret/selection stay reachable, typing does not land). */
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
export function attachTextField(el: HTMLElement): TextField {
  if (!(el instanceof HTMLInputElement) && !(el instanceof HTMLTextAreaElement)) {
    throw new Error("attachTextField requires an input or textarea");
  }
  const node = el;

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
    notifyInput(): void {
      node.dispatchEvent(new Event("input", { bubbles: true }));
    },

    selection(): TextSelection | null {
      const start = node.selectionStart;
      const end = node.selectionEnd;
      if (start === null || end === null) return null;
      const dir = node.selectionDirection;
      return { from: start, to: end, direction: dir === null ? "none" : dir };
    },
    select(r: TextRange): void {
      if (supportsTextSelection(node.type)) node.setSelectionRange(r.from, r.to);
    },
    selectAll(): void {
      if (supportsTextSelection(node.type)) node.select();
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
    // Attribute toggles, matching `HTMLElement.setDisabled`/`setReadOnly` — for these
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
        // Usually an `InputEvent`, but a PROGRAMMATIC `programmatic input notification()`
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

// ── the contenteditable flavor (#627 Phase 5 stage 4 — Sheet's cell editor) ──
//
// A `contenteditable` element has no `value`/`selectionStart`: its value is
// its text content and its caret is a `Range` in the document's (or the shadow
// root's) `Selection`. Both are mapped HERE, so a program still only ever sees
// a string and integer offsets — Decision 2's rule holds for this flavor too.
//
// The offset space is the concatenation of the host's text nodes in document
// order, indexed in UTF-16 code units — i.e. exactly `value().length` and what
// `String.prototype.slice` indexes. A single-line cell editor normally holds
// ONE text node; the walk exists because a browser may split it (an IME
// commit, a paste) without telling anyone.

/** The `Selection` that owns ranges inside `root`. Chromium scopes selections
 *  to the shadow root (`ShadowRoot.getSelection()`, a non-standard extension
 *  the DOM lib doesn't declare); everywhere else the document selection is
 *  shared. Same branch `js/shadow-selection.ts` carries today, one layer down
 *  (that module is deleted in stage 7). */
function rootSelection(root: Document | ShadowRoot): Selection | null {
  const getSel =
    root instanceof ShadowRoot
      ? (root as ShadowRoot & { getSelection?: () => Selection | null }).getSelection
      : root.getSelection;
  if (typeof getSel === "function") return getSel.call(root);
  return document.getSelection();
}

function textNodesOf(host: Node): Text[] {
  const out: Text[] = [];
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  let n = walker.nextNode();
  while (n) {
    out.push(n as Text);
    n = walker.nextNode();
  }
  return out;
}

/** (node, nodeOffset) → flat offset, or null when the point is outside `host`.
 *  Measured as the TEXT LENGTH of everything in the host before the point —
 *  which is the same space `value()` (the host's `textContent`) indexes, and
 *  handles a boundary point on the host itself (where `nodeOffset` counts
 *  CHILD NODES, not characters) without a special case. */
function pointToOffset(host: HTMLElement, node: Node, nodeOffset: number): number | null {
  if (!host.contains(node)) return null;
  try {
    const r = document.createRange();
    r.selectNodeContents(host);
    r.setEnd(node, nodeOffset);
    return r.toString().length;
  } catch {
    return null;
  }
}

/** flat offset → (node, nodeOffset), clamped to the host's text. Falls back to
 *  the host itself when it holds no text node at all (an empty cell). */
function offsetToPoint(host: HTMLElement, offset: number): { node: Node; offset: number } {
  const nodes = textNodesOf(host);
  if (!nodes.length) return { node: host, offset: 0 };
  let remaining = Math.max(0, offset);
  for (const t of nodes) {
    if (remaining <= t.data.length) return { node: t, offset: remaining };
    remaining -= t.data.length;
  }
  const last = nodes[nodes.length - 1];
  return { node: last, offset: last.data.length };
}

/** Build a `TextField` over a `contenteditable` host — the same contract as
 *  `attachTextField`, for the one plain-text case that is not a native control
 *  (Sheet edits a cell in place, inside the grid's own `<span>`, so the cell's
 *  padding/alignment/font keep painting while it is edited).
 *
 *  The factory does NOT flip `contenteditable` itself: the caller opens the
 *  editor with `setReadOnly(false)` and closes it with `setReadOnly(true)`, so
 *  the element's editability is explicit at the call site rather than a side
 *  effect of attaching. */
export function attachEditableText(node: HTMLElement): TextField {
  const root = node.getRootNode() as Document | ShadowRoot;

  let composing = false;
  const onCompStart = () => {
    composing = true;
  };
  const onCompEnd = () => {
    composing = false;
  };
  node.addEventListener("compositionstart", onCompStart);
  node.addEventListener("compositionend", onCompEnd);

  /** The live range whose boundary points sit inside the host, or null. Tries
   *  the directly-addressable path first (Chromium's shadow-scoped selection
   *  and the plain document selection), then the standard `getComposedRanges`
   *  path (Safari/Firefox shadow selections), then the bare anchor point.
   *
   *  Null here does NOT mean "no caret" — see `selection()`, which resolves a
   *  null to the collapsed-at-zero caret a `contenteditable` always has. */
  const liveRange = (): { start: number; end: number; backward: boolean } | null => {
    const sel = rootSelection(root);
    if (!sel) return null;
    if (sel.rangeCount > 0) {
      const r = sel.getRangeAt(0);
      if (node.contains(r.commonAncestorContainer)) {
        const start = pointToOffset(node, r.startContainer, r.startOffset);
        const end = pointToOffset(node, r.endContainer, r.endOffset);
        if (start === null || end === null) return null;
        const anchor =
          sel.anchorNode && node.contains(sel.anchorNode)
            ? pointToOffset(node, sel.anchorNode, sel.anchorOffset)
            : null;
        return { start, end, backward: anchor !== null && anchor > start };
      }
    }
    if (typeof sel.getComposedRanges === "function") {
      let composed: readonly StaticRange[] | null = null;
      try {
        composed = sel.getComposedRanges(root instanceof ShadowRoot ? { shadowRoots: [root] } : {});
      } catch {
        composed = null;
      }
      const sr = composed && composed.length ? composed[0] : null;
      if (sr && sr.startContainer && node.contains(sr.startContainer)) {
        const start = pointToOffset(node, sr.startContainer, sr.startOffset);
        const end = pointToOffset(node, sr.endContainer, sr.endOffset);
        if (start === null || end === null) return null;
        return { start, end, backward: false };
      }
    }
    // No range from either path, but the selection may still carry a bare
    // anchor point inside the host — a caret with no range object. Chromium
    // reports `rangeCount === 0` for a focused, EMPTY `contenteditable` inside
    // a shadow root whose box has no layout (the same host in light DOM
    // reports a real collapsed range), and a browser is free to expose the
    // caret as an anchor without a range in other states too. Derive the
    // collapsed caret from it rather than reporting "no selection".
    if (sel.anchorNode && node.contains(sel.anchorNode)) {
      const at = pointToOffset(node, sel.anchorNode, sel.anchorOffset);
      if (at !== null) return { start: at, end: at, backward: false };
    }
    return null;
  };

  const setRange = (from: number, to: number): void => {
    const sel = rootSelection(root);
    if (!sel) return;
    const a = offsetToPoint(node, Math.min(from, to));
    const b = offsetToPoint(node, Math.max(from, to));
    try {
      const range = document.createRange();
      range.setStart(a.node, a.offset);
      range.setEnd(b.node, b.offset);
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {
      /* the nodes may have been replaced by an edit mid-flight */
    }
  };

  return {
    value(): string {
      return node.textContent ?? "";
    },
    setValue(s: string): void {
      node.textContent = s;
    },
    notifyInput(): void {
      node.dispatchEvent(new Event("input", { bubbles: true }));
    },

    /** NEVER null for this flavor — a `contenteditable` always has a caret, so
     *  when the browser exposes no usable range or anchor inside the host the
     *  answer is the collapsed caret at offset 0, not "no selection". (Only
     *  the native-control flavor can genuinely answer null: some `<input>`
     *  types expose no selection API at all.) The nullable return type is
     *  `TextField`'s shared one — a caller holding either flavor still has to
     *  handle it, it just never fires here. */
    selection(): TextSelection | null {
      const r = liveRange();
      if (!r) return { from: 0, to: 0, direction: "none" };
      return {
        from: r.start,
        to: r.end,
        direction: r.start === r.end ? "none" : r.backward ? "backward" : "forward",
      };
    },
    select(r: TextRange): void {
      setRange(r.from, r.to);
    },
    selectAll(): void {
      setRange(0, (node.textContent ?? "").length);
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
    // A contenteditable has no `disabled`/`readonly` attribute — both map onto
    // the editability flag itself (see `TextField.setReadOnly`).
    setDisabled(on: boolean): void {
      node.contentEditable = on ? "false" : "true";
    },
    setReadOnly(on: boolean): void {
      node.contentEditable = on ? "false" : "true";
    },

    onInput(fn: (s: InputSample) => void): Dispose {
      const listener = (e: Event) => {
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
