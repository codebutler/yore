// Scroll policy shared by every renderer (#1505): what a wheel turn or a
// scrolling key means, which scroller takes it, and how far focus scrolls to
// show the control it lands on. The kernel asks a renderer only for the
// facts (each scroller's offsets and extents) and tells it where to scroll;
// the renderer clamps and realizes the offset.
//
// The numbers are the browser's, measured on Chromium (macOS) rather than
// recalled: a line is 40px, a page is the larger of 87.5% of the viewport and
// the viewport less 40px (459px of a 499px viewport, 175px of a 200px one),
// Home and End go to the start and end, and a modified arrow or End does not
// scroll. A wheel in line units uses the host's own line step when it
// supplies one (the host knows its platform's), else the same 40px.

import type { ScrollMetrics, WidgetId } from "../../platform/renderer/types.ts";

/** Pixels one arrow key (or one wheel line without a host step) scrolls. */
export const SCROLL_LINE_STEP = 40;
/** The least of the viewport a page step scrolls. */
const PAGE_MIN_FRACTION = 0.875;
/** The most of the old page a page step keeps in view. */
const PAGE_MAX_OVERLAP = 40;

/** One page step for a viewport this many pixels long. */
export function scrollPageStep(viewport: number): number {
  return Math.max(1, viewport * PAGE_MIN_FRACTION, viewport - PAGE_MAX_OVERLAP);
}

/** A widget on the way out from where the input landed, nearest first. */
export interface ScrollCandidate {
  readonly id: WidgetId;
  /** Which axes its layout lets it scroll. */
  readonly x: boolean;
  readonly y: boolean;
  /** Its current metrics, read when they are needed. */
  metrics(): ScrollMetrics;
}

/** How far along one axis: a number of pixels, lines or pages, or to an edge. */
export type ScrollAmount =
  | { readonly unit: "pixel" | "line" | "page"; readonly delta: number }
  | { readonly unit: "edge"; readonly delta: -1 | 1 };

export interface ScrollIntent {
  readonly x: ScrollAmount | null;
  readonly y: ScrollAmount | null;
  /** Pixels in one line, for `line` amounts. */
  readonly lineStep: number;
}

/** Where one scroller should go. */
export interface ScrollMove {
  readonly id: WidgetId;
  readonly left: number;
  readonly top: number;
}

export interface WheelScrollSample {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly unit: "pixel" | "line" | "page";
  /** The host's pixels per line, required for `line` units. */
  readonly lineStep?: number;
  readonly shift: boolean;
}

/** What a wheel turn asks for. Shift turns a vertical wheel sideways, as
 *  browsers do on platforms whose system does not do it already. */
export function wheelScrollIntent(sample: WheelScrollSample): ScrollIntent {
  if (![sample.deltaX, sample.deltaY].every(Number.isFinite))
    throw new Error("Wheel values must be finite");
  const lineStep = sample.unit === "line" ? sample.lineStep : SCROLL_LINE_STEP;
  if (
    sample.unit === "line" &&
    (sample.lineStep === undefined || !Number.isFinite(sample.lineStep) || sample.lineStep <= 0)
  )
    throw new Error("Line-mode wheel input requires a positive host lineStep");
  let x = sample.deltaX,
    y = sample.deltaY;
  if (sample.shift && x === 0) {
    x = y;
    y = 0;
  }
  if (lineStep === undefined)
    throw new Error("Line-mode wheel input requires a positive host lineStep");
  return {
    x: x === 0 ? null : { unit: sample.unit, delta: x },
    y: y === 0 ? null : { unit: sample.unit, delta: y },
    lineStep,
  };
}

export interface ScrollKeySample {
  readonly key: string;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
}

/** What a key press asks the scroller to do, or null when it is not a
 *  scrolling key. Space scrolls a page (Shift+Space back); everything else
 *  scrolls only unmodified. */
export function keyScrollIntent(sample: ScrollKeySample): ScrollIntent | null {
  const { shift, alt, ctrl, meta } = sample;
  if (alt || ctrl || meta) return null;
  const y = (amount: ScrollAmount): ScrollIntent => ({
    x: null,
    y: amount,
    lineStep: SCROLL_LINE_STEP,
  });
  if (sample.key === " ") return y({ unit: "page", delta: shift ? -1 : 1 });
  if (shift) return null;
  switch (sample.key) {
    case "ArrowDown":
      return y({ unit: "line", delta: 1 });
    case "ArrowUp":
      return y({ unit: "line", delta: -1 });
    case "ArrowRight":
      return { x: { unit: "line", delta: 1 }, y: null, lineStep: SCROLL_LINE_STEP };
    case "ArrowLeft":
      return { x: { unit: "line", delta: -1 }, y: null, lineStep: SCROLL_LINE_STEP };
    case "PageDown":
      return y({ unit: "page", delta: 1 });
    case "PageUp":
      return y({ unit: "page", delta: -1 });
    case "End":
      return y({ unit: "edge", delta: 1 });
    case "Home":
      return y({ unit: "edge", delta: -1 });
    default:
      return null;
  }
}

function target(
  amount: ScrollAmount,
  offset: number,
  viewport: number,
  extent: number,
  lineStep: number,
): number {
  const max = Math.max(0, extent - viewport);
  const wanted =
    amount.unit === "edge"
      ? amount.delta > 0
        ? max
        : 0
      : offset +
        amount.delta *
          (amount.unit === "page"
            ? scrollPageStep(viewport)
            : amount.unit === "line"
              ? lineStep
              : 1);
  return Math.max(0, Math.min(wanted, max));
}

/** Which scrollers move, and where. Each axis goes to the nearest candidate
 *  that scrolls along it and is not already at the end the input pushes
 *  toward; outer scrollers take over once an inner one is at its edge. */
export function planScroll(
  intent: ScrollIntent,
  candidates: Iterable<ScrollCandidate>,
): ScrollMove[] {
  let x = intent.x,
    y = intent.y;
  const moves: ScrollMove[] = [];
  for (const candidate of candidates) {
    if (!x && !y) break;
    if (!(x && candidate.x) && !(y && candidate.y)) continue;
    const m = candidate.metrics();
    let left = m.scrollLeft,
      top = m.scrollTop;
    if (x && candidate.x) {
      left = target(x, m.scrollLeft, m.clientWidth, m.scrollWidth, intent.lineStep);
      if (left !== m.scrollLeft) x = null;
    }
    if (y && candidate.y) {
      top = target(y, m.scrollTop, m.clientHeight, m.scrollHeight, intent.lineStep);
      if (top !== m.scrollTop) y = null;
    }
    if (left !== m.scrollLeft || top !== m.scrollTop) moves.push({ id: candidate.id, left, top });
  }
  return moves;
}

/** How a focus change reveals its control: keyboard traversal brings it to
 *  the nearest edge; a program's focus() centres it when it is not already
 *  in full view (Chromium's ToEdgeIfNeeded and CenterIfNeeded). */
export type FocusReveal = "nearest" | "center-if-needed";

export interface RevealRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** Whether `inner` shows whole inside every viewport. */
export function fullyInView(inner: RevealRect, viewports: Iterable<RevealRect>): boolean {
  for (const v of viewports)
    if (
      inner.left < v.left ||
      inner.top < v.top ||
      inner.right > v.right ||
      inner.bottom > v.bottom
    )
      return false;
  return true;
}
