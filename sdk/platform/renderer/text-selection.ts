import { requiredValue as checkedInvariant } from "../required-value.ts";
// Text selection for a renderer that lays text out itself (Skia), where the
// browser's own selection does not reach. The DOM renderer needs none of it:
// `selectableText` is `user-select` there and the browser selects.
//
// A selection runs from an anchor to a focus, each a place in one widget's
// text (a widget id and an offset into its text). The two may sit in
// different widgets — a drag from one paragraph of a document into the next
// — and everything selectable between them in document order is selected
// whole. What a widget's text is, and where its offsets fall, is its
// source's (`SelectableText`): a styled paragraph's, or a PDF page's runs.
// The renderer maps pointers into a widget's frame and draws the ranges
// `rangeFor` returns; this module holds the state and the gestures' rules.
//
// Pure and headless: the host supplies the sources and the document order.
//
// localStorage["yore.skia.selectionDebug"]="1" traces each gesture as
// `[text-selection]`.

import { EditorClicks } from "./click-sequence.ts";
import type { WidgetId } from "./types.ts";

/** A range of one widget's text, start ≤ end. */
export interface TextRange {
  readonly start: number;
  readonly end: number;
}

/** What a widget's text answers for a selection. */
export interface SelectableText {
  /** How many offsets the text has (offsets run 0…length). */
  readonly length: number;
  /** The text of `range`, as it copies. */
  text(range: TextRange): string;
  /** The word around `offset` (a double-click), or null where none is. */
  wordAt(offset: number): TextRange | null;
}

export interface TextSelectionHost {
  /** The widget's selectable text, or null when it has none (or is gone). */
  source(id: WidgetId): SelectableText | null;
  /** Negative when `a` comes before `b` in document order, 0 when equal. */
  compare(a: WidgetId, b: WidgetId): number;
  /** The selectable widgets strictly between `first` and `last`, in document
   *  order (`first` comes before `last`). */
  between(first: WidgetId, last: WidgetId): readonly WidgetId[];
  /** The selection changed: draw it again. */
  changed(): void;
  /** Whether to trace gestures. */
  debug?(): boolean;
}

interface Place {
  readonly id: WidgetId;
  readonly offset: number;
}

/** How a press extends: by character, or (a double/triple click held and
 *  dragged) by whole words or whole texts. */
type Unit = "character" | "word" | "text";

export class TextSelection {
  #anchor: Place | null = null;
  #focus: Place | null = null;
  /** The range a double/triple click selected, which a drag keeps. */
  #origin: { readonly start: Place; readonly end: Place } | null = null;
  #unit: Unit = "character";
  #pointerId: number | null = null;
  readonly #clicks = new EditorClicks();

  constructor(private readonly host: TextSelectionHost) {}

  /** A primary press on `id`'s text at `offset`: one click places a caret
   *  (nothing selected yet), two select the word, three the whole text.
   *  `extend` (Shift) moves the focus of a selection already there. */
  press(
    id: WidgetId,
    pointerId: number,
    offset: number,
    at: { readonly x: number; readonly y: number; readonly time: number; readonly extend: boolean },
  ): void {
    const source = this.host.source(id);
    if (!source) {
      this.clear();
      return;
    }
    const clicks = this.#clicks.press(at.x, at.y, at.time);
    const place = { id, offset: clamp(offset, source.length) };
    this.#pointerId = pointerId;
    if (at.extend && this.#anchor && this.host.source(this.#anchor.id)) {
      this.#unit = "character";
      this.#origin = null;
      this.#set(this.#anchor, place, "extend");
      return;
    }
    const range =
      clicks === 2
        ? (source.wordAt(place.offset) ?? { start: place.offset, end: place.offset })
        : clicks === 3
          ? { start: 0, end: source.length }
          : null;
    this.#unit = clicks === 2 ? "word" : clicks === 3 ? "text" : "character";
    if (range) {
      const start = { id, offset: range.start };
      const end = { id, offset: range.end };
      this.#origin = { start, end };
      this.#set(start, end, `press ×${String(clicks)}`);
    } else {
      this.#origin = null;
      this.#set(place, place, "press");
    }
  }

  /** The pointer `pointerId` drags to `offset` in `id`'s text; true when it
   *  is dragging a selection. */
  drag(pointerId: number, id: WidgetId, offset: number): boolean {
    if (this.#pointerId !== pointerId || !this.#anchor) return false;
    const source = this.host.source(id);
    if (!source) return true;
    const place = { id, offset: clamp(offset, source.length) };
    const origin = this.#origin;
    if (!origin || this.#unit === "character") {
      this.#set(this.#anchor, place, "drag");
      return true;
    }
    // A word or text selection grows by its unit, and always keeps the
    // range the clicks chose.
    const range =
      this.#unit === "word"
        ? (source.wordAt(place.offset) ?? { start: place.offset, end: place.offset })
        : { start: 0, end: source.length };
    if (this.#before(place, origin.start))
      this.#set(origin.end, { id, offset: range.start }, "drag");
    else this.#set(origin.start, { id, offset: range.end }, "drag");
    return true;
  }

  /** The drag ends; the selection stays. */
  release(pointerId: number): void {
    if (this.#pointerId === pointerId) this.#pointerId = null;
  }

  /** Whether `pointerId` is dragging a selection. */
  dragging(pointerId: number): boolean {
    return this.#pointerId === pointerId && this.#anchor !== null;
  }

  /** The widget the selection's anchor is in (where a drag started). */
  anchorId(): WidgetId | null {
    return this.#anchor?.id ?? null;
  }

  clear(): void {
    this.#pointerId = null;
    this.#origin = null;
    if (!this.#anchor) return;
    this.#anchor = this.#focus = null;
    this.#trace("clear");
    this.host.changed();
  }

  /** Drops the selection when a widget it starts or ends in is gone. */
  prune(): void {
    const anchor = this.#anchor,
      focus = this.#focus;
    if (anchor && focus && (!this.host.source(anchor.id) || !this.host.source(focus.id)))
      this.clear();
  }

  /** Whether anything is selected (a caret alone is not). */
  get hasSelection(): boolean {
    return this.#ordered() !== null;
  }

  /** The part of `id`'s text selected, or null when none is. */
  rangeFor(id: WidgetId): TextRange | null {
    const ordered = this.#ordered();
    if (!ordered) return null;
    const [first, last] = ordered;
    const length = (): number | null => this.host.source(id)?.length ?? null;
    let range: TextRange | null = null;
    if (first.id === id && last.id === id) range = { start: first.offset, end: last.offset };
    else if (first.id === id) {
      const n = length();
      range = n === null ? null : { start: first.offset, end: n };
    } else if (last.id === id) range = { start: 0, end: last.offset };
    else if (this.host.compare(first.id, id) < 0 && this.host.compare(id, last.id) < 0) {
      const n = length();
      range = n === null ? null : { start: 0, end: n };
    }
    return range && range.end > range.start ? range : null;
  }

  /** The selected text: each widget's part, in document order, one per line
   *  ("" when nothing is selected). */
  selectedText(): string {
    const ordered = this.#ordered();
    if (!ordered) return "";
    const [first, last] = ordered;
    const ids =
      first.id === last.id
        ? [first.id]
        : [first.id, ...this.host.between(first.id, last.id), last.id];
    const parts: string[] = [];
    for (const id of ids) {
      const source = this.host.source(id);
      const range = this.rangeFor(id);
      if (source && range) parts.push(source.text(range));
    }
    return parts.join("\n");
  }

  /** The anchor and focus in document order, or null when nothing (or only
   *  a caret) is selected. */
  #ordered(): readonly [Place, Place] | null {
    const anchor = this.#anchor,
      focus = this.#focus;
    if (!anchor || !focus) return null;
    if (anchor.id === focus.id && anchor.offset === focus.offset) return null;
    return this.#before(focus, anchor) ? [focus, anchor] : [anchor, focus];
  }

  #before(a: Place, b: Place): boolean {
    if (a.id === b.id) return a.offset < b.offset;
    return this.host.compare(a.id, b.id) < 0;
  }

  #set(anchor: Place, focus: Place, why: string): void {
    const same =
      this.#anchor?.id === anchor.id &&
      this.#anchor.offset === anchor.offset &&
      this.#focus?.id === focus.id &&
      this.#focus.offset === focus.offset;
    this.#anchor = anchor;
    this.#focus = focus;
    if (same) return;
    this.#trace(why);
    this.host.changed();
  }

  #trace(why: string): void {
    if (!this.host.debug?.()) return;
    console.log("[text-selection]", why, { anchor: this.#anchor, focus: this.#focus });
  }
}

function clamp(offset: number, length: number): number {
  return Math.max(0, Math.min(length, Math.round(offset)));
}

/** The word around `offset` in `text` — letters, digits, apostrophes and
 *  hyphens, as a double-click selects — or null when the offset touches
 *  none (a double-click on a space selects nothing). */
export function wordRange(text: string, offset: number): TextRange | null {
  const isWord = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}'_-]/u.test(c);
  let start = Math.max(0, Math.min(offset, text.length));
  let end = start;
  while (start > 0 && isWord(text[start - 1])) start--;
  while (end < text.length && isWord(text[end])) end++;
  return end > start ? { start, end } : null;
}

/** Document order of two nodes of one tree: negative when `a` comes first
 *  (an ancestor comes before its descendants), 0 when they are the same. */
export function compareDocumentOrder(
  a: WidgetId,
  b: WidgetId,
  parentOf: (id: WidgetId) => WidgetId | null,
  childrenOf: (id: WidgetId) => readonly WidgetId[],
): number {
  if (a === b) return 0;
  const chain = (id: WidgetId): WidgetId[] => {
    const out: WidgetId[] = [];
    for (let at: WidgetId | null = id; at !== null; at = parentOf(at)) out.push(at);
    return out.reverse();
  };
  const left = chain(a),
    right = chain(b);
  let i = 0;
  while (i < left.length && i < right.length && left[i] === right[i]) i++;
  if (i === left.length) return -1;
  if (i === right.length) return 1;
  if (i === 0) return 0; // different trees: no order
  const siblings = childrenOf(checkedInvariant(left[i - 1], "required left[i - 1]"));
  return (
    siblings.indexOf(checkedInvariant(left[i], "required left[i]")) -
    siblings.indexOf(checkedInvariant(right[i], "required right[i]"))
  );
}
