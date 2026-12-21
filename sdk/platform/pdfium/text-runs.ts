// A page's text runs (sdk/platform/pdf.ts's PdfTextRun) from PDFium's
// characters. Pure: the worker reads each character's box and angle and maps
// them to the page's CSS pixels; this groups them.
//
// A run is the characters of one line that read in one direction. A
// line break PDFium generates (`\r\n`) ends a run and becomes its `eol`, never
// text, so the runs joined are the page's text with no line breaks in it
// (as pdf.js's items were). A space PDFium generates between words is text,
// so a phrase found across words is found. A character with no box (such a
// space) sits at the end of the run it joins and is dropped at a line's start.
// A character that turns another way, leaves the line, or is set back along
// it starts a new run.

import type { PdfTextRun } from "../pdf.ts";

/** One of PDFium's characters, in CSS pixels at 100% from the page's top
 *  left. */
export interface PdfChar {
  /** The character, as UTF-16 (one or two code units). */
  readonly text: string;
  /** PDFium made it up: a space between words, or a line break. */
  readonly generated: boolean;
  /** Its box's four corners, or null when it has none. */
  readonly corners: readonly (readonly [number, number])[] | null;
  /** Its baseline's angle, radians clockwise on screen. */
  readonly angle: number;
}

interface Placed {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

interface Building {
  readonly angle: number;
  readonly origin: readonly [number, number];
  readonly dir: readonly [number, number];
  readonly normal: readonly [number, number];
  start: number;
  end: number;
  top: number;
  bottom: number;
  readonly chars: Placed[];
}

/** How far a character's line may sit from the run's, as a share of the
 *  shorter of the two. */
const LINE_OVERLAP = 0.5;
/** How far back along the line a character may start (a share of the line's
 *  height) before it begins a new run. */
const SET_BACK = 0.5;
const SAME_ANGLE = 0.02;

function project(
  run: Pick<Building, "origin" | "dir" | "normal">,
  corners: readonly (readonly [number, number])[],
): { start: number; end: number; top: number; bottom: number } {
  let start = Infinity,
    end = -Infinity,
    top = Infinity,
    bottom = -Infinity;
  for (const [x, y] of corners) {
    const dx = x - run.origin[0],
      dy = y - run.origin[1];
    const u = dx * run.dir[0] + dy * run.dir[1];
    const v = dx * run.normal[0] + dy * run.normal[1];
    start = Math.min(start, u);
    end = Math.max(end, u);
    top = Math.min(top, v);
    bottom = Math.max(bottom, v);
  }
  return { start, end, top, bottom };
}

function angleDifference(a: number, b: number): number {
  const d = Math.abs(a - b) % (2 * Math.PI);
  return Math.min(d, 2 * Math.PI - d);
}

function finish(run: Building, eol: boolean): PdfTextRun {
  const width = run.end - run.start;
  const edges: number[] = [];
  let previous = 0;
  const edge = (u: number) => {
    previous = Math.min(width, Math.max(previous, u - run.start));
    edges.push(previous);
  };
  for (const char of run.chars) {
    edge(char.start);
    // The second code unit of a pair: the offset between them is its end.
    for (let i = 1; i < char.text.length; i++) edge(char.end);
  }
  edges.push(width);
  const left = run.origin[0] + run.start * run.dir[0] + run.top * run.normal[0];
  const top = run.origin[1] + run.start * run.dir[1] + run.top * run.normal[1];
  return {
    text: run.chars.map((char) => char.text).join(""),
    left,
    top,
    width,
    height: run.bottom - run.top,
    ...(Math.abs(run.angle) > 1e-3 ? { angle: run.angle } : {}),
    ...(eol ? { eol: true } : {}),
    edges,
  };
}

/** The runs of a page's characters, in their order. */
export function textRunsOf(chars: readonly PdfChar[]): PdfTextRun[] {
  const runs: PdfTextRun[] = [];
  let current: Building | null = null;
  const close = (eol: boolean) => {
    if (current) runs.push(finish(current, eol));
    else if (eol && runs.length) {
      const last = runs.pop();
      if (last) runs.push({ ...last, eol: true });
    }
    current = null;
  };
  for (const char of chars) {
    if (char.text === "\r" || char.text === "\n") {
      // "\r\n" is one break: the "\n" finds no run to end.
      if (current || char.text === "\r") close(true);
      continue;
    }
    const corners = char.corners;
    if (!corners || corners.length === 0) {
      if (current) current.chars.push({ text: char.text, start: current.end, end: current.end });
      continue;
    }
    if (current) {
      const run: Building = current;
      const at = project(run, corners);
      const height = Math.min(run.bottom - run.top, at.bottom - at.top);
      const overlap = Math.min(run.bottom, at.bottom) - Math.max(run.top, at.top);
      if (
        angleDifference(run.angle, char.angle) < SAME_ANGLE &&
        overlap >= LINE_OVERLAP * height &&
        at.start >= run.end - SET_BACK * (run.bottom - run.top)
      ) {
        run.chars.push({ text: char.text, start: at.start, end: at.end });
        run.end = Math.max(run.end, at.end);
        run.top = Math.min(run.top, at.top);
        run.bottom = Math.max(run.bottom, at.bottom);
        continue;
      }
      close(false);
    }
    const first = corners[0];
    if (!first) continue;
    const dir = [Math.cos(char.angle), Math.sin(char.angle)] as const;
    const frame = { origin: first, dir, normal: [-dir[1], dir[0]] as const };
    const at = project(frame, corners);
    current = {
      ...frame,
      angle: char.angle,
      ...at,
      chars: [{ text: char.text, start: at.start, end: at.end }],
    };
  }
  close(false);
  return runs;
}
