import { requiredValue as checkedInvariant } from "../required-value.ts";
// Where a PDF page's text is, from its runs (PdfEngine.textRuns): the boxes a
// range of the page's text covers and the text offset nearest a point. Pure;
// a renderer that does not lay pdf.js's text out itself (Skia) marks Find's
// ranges and selects text with it. A run's character edges come from the
// engine; without them its characters share its width equally.

import type { PdfTextRun } from "../pdf.ts";
import type { PdfTextRange } from "./pdf-page-contract.ts";

/** A box `width` × `height` turned `angle` radians (clockwise on screen)
 *  about its corner at (`left`, `top`). */
export interface TextBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly angle: number;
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

/** The text of `range`, as it copies: a line break after each run that ends
 *  a line inside the range. */
export function rangeText(runs: readonly PdfTextRun[], range: PdfTextRange): string {
  const starts = runStarts(runs);
  let text = "";
  for (let i = 0; i < runs.length; i++) {
    const run = checkedInvariant(runs[i], "required runs[i]");
    const start = checkedInvariant(starts[i], "required starts[i]");
    const end = start + run.text.length;
    // A run that ends where the range starts adds nothing, not even its
    // line break (a drag from a line's first character).
    if (end <= range.start || start >= range.end) continue;
    text += run.text.slice(Math.max(0, range.start - start), range.end - start);
    if (run.eol && end < range.end) text += "\n";
  }
  return text;
}

/** The axis-aligned bounds of a box (where a turned one reaches). */
export function boxBounds(box: TextBox): { top: number; bottom: number } {
  const cos = Math.cos(box.angle),
    sin = Math.sin(box.angle);
  const ys = [0, box.width * sin, box.height * cos, box.width * sin + box.height * cos];
  return { top: box.top + Math.min(...ys), bottom: box.top + Math.max(...ys) };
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
    const run = checkedInvariant(runs[i], "required runs[i]");
    const length = run.text.length;
    if (!length) continue;
    const from =
      Math.max(range.start, checkedInvariant(starts[i], "required starts[i]")) -
      checkedInvariant(starts[i], "required starts[i]");
    const to =
      Math.min(range.end, checkedInvariant(starts[i], "required starts[i]") + length) -
      checkedInvariant(starts[i], "required starts[i]");
    if (to <= from) continue;
    const x0 = edge(run, from),
      x1 = edge(run, to);
    const angle = run.angle ?? 0;
    boxes.push({
      left: (run.left + x0 * Math.cos(angle)) * scale,
      top: (run.top + x0 * Math.sin(angle)) * scale,
      width: (x1 - x0) * scale,
      height: run.height * scale,
      angle,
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
    const run = checkedInvariant(runs[i], "required runs[i]");
    if (!run.text.length) continue;
    const [lx, ly] = local(run, px, py);
    const dy = ly < 0 ? -ly : ly > run.height ? ly - run.height : 0;
    const dx = lx < 0 ? -lx : lx > run.width ? lx - run.width : 0;
    // A run on the pointer's line wins over a nearer one above or below it.
    const score = dy * 1000 + dx;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  if (best < 0) return 0;
  const run = checkedInvariant(runs[best], "required runs[best]");
  const [along] = local(run, px, py);
  let index = 0;
  for (let i = 1; i <= run.text.length; i++)
    if (Math.abs(edge(run, i) - along) < Math.abs(edge(run, index) - along)) index = i;
  return checkedInvariant(starts[best], "required starts[best]") + index;
}

/** A point in a run's own frame: along its baseline from its corner, and
 *  down across it. */
function local(run: PdfTextRun, x: number, y: number): [number, number] {
  const angle = run.angle ?? 0;
  const dx = x - run.left,
    dy = y - run.top;
  const cos = Math.cos(angle),
    sin = Math.sin(angle);
  return [dx * cos + dy * sin, -dx * sin + dy * cos];
}

/** Where character boundary `i` of a run falls, from its left. */
function edge(run: PdfTextRun, i: number): number {
  const edges = run.edges;
  if (edges && edges.length === run.text.length + 1)
    return checkedInvariant(edges[i], "required edges[i]");
  return run.text.length ? (run.width * i) / run.text.length : 0;
}
