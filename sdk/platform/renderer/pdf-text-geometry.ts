// Where a PDF page's text is, from its runs (PdfEngine.textRuns): the boxes a
// range of the page's text covers and the text offset nearest a point. Pure;
// a renderer that does not lay pdf.js's text out itself (Skia) marks Find's
// ranges and selects text with it. A run's character edges come from the
// engine; without them its characters share its width equally.

import type { PdfTextRun } from "../pdf.ts";
import type { PdfTextRange } from "./pdf-page-contract.ts";

export interface TextBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Each run's first character, as an offset into the page's text. */
export function runStarts(runs: readonly PdfTextRun[]): number[] {
  const starts: number[] = [];
  let at = 0;
  for (const run of runs) {
    starts.push(at);
    at += run.text.length;
  }
  return starts;
}

/** The page's text: its runs joined. */
export function runsText(runs: readonly PdfTextRun[]): string {
  return runs.map((run) => run.text).join("");
}

/** The boxes `range` covers, one per run it touches, at `scale` CSS pixels
 *  per 100% pixel. */
export function rangeBoxes(
  runs: readonly PdfTextRun[],
  range: PdfTextRange,
  scale: number,
): TextBox[] {
  const boxes: TextBox[] = [];
  const starts = runStarts(runs);
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i]!;
    const length = run.text.length;
    if (!length) continue;
    const from = Math.max(range.start, starts[i]!) - starts[i]!;
    const to = Math.min(range.end, starts[i]! + length) - starts[i]!;
    if (to <= from) continue;
    const x0 = edge(run, from),
      x1 = edge(run, to);
    boxes.push({
      left: (run.left + x0) * scale,
      top: run.top * scale,
      width: (x1 - x0) * scale,
      height: run.height * scale,
    });
  }
  return boxes;
}

/** The text offset nearest the point (x, y) at `scale`: the nearest run by
 *  line, then the character boundary nearest x within it. */
export function offsetAt(runs: readonly PdfTextRun[], x: number, y: number, scale: number): number {
  const starts = runStarts(runs);
  const px = x / scale;
  const py = y / scale;
  let best = -1;
  let bestScore = Infinity;
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i]!;
    if (!run.text.length) continue;
    const dy =
      py < run.top ? run.top - py : py > run.top + run.height ? py - run.top - run.height : 0;
    const dx =
      px < run.left ? run.left - px : px > run.left + run.width ? px - run.left - run.width : 0;
    // A run on the pointer's line wins over a nearer one above or below it.
    const score = dy * 1000 + dx;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  if (best < 0) return 0;
  const run = runs[best]!;
  const along = px - run.left;
  let index = 0;
  for (let i = 1; i <= run.text.length; i++)
    if (Math.abs(edge(run, i) - along) < Math.abs(edge(run, index) - along)) index = i;
  return starts[best]! + index;
}

/** Where character boundary `i` of a run falls, from its left. */
function edge(run: PdfTextRun, i: number): number {
  const edges = run.edges;
  if (edges && edges.length === run.text.length + 1) return edges[i]!;
  return run.text.length ? (run.width * i) / run.text.length : 0;
}
