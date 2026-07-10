// Pure, browser-free helpers for the Viewer app — zoom math, page-input
// parsing, and search match-finding over already-extracted page text.
// Kept dependency-light (no pdf.js / DOM imports) so it unit-tests under
// `bun test`; everything that touches pdf.js or the DOM lives in
// pdf-engine.js / render-engine.ts. Typed port of the classic viewer-util.js.

export const MIN_SCALE = 0.1;
export const MAX_SCALE = 10;

// Discrete zoom stops the +/- buttons step through. Fit modes compute an
// arbitrary scale off these; the stepper jumps to the neighbouring stop.
export const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3, 4, 6];

export function clampScale(scale: number): number {
  if (Number.isNaN(scale)) return 1;
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

// Step to the neighbouring discrete zoom stop. dir > 0 zooms in (next
// larger stop), dir < 0 zooms out (next smaller). When the current scale
// sits between stops (e.g. after a fit calculation), snaps to the nearest
// stop in the requested direction.
export function nextZoom(scale: number, dir: number): number {
  const EPS = 1e-4;
  if (dir > 0) {
    for (const s of ZOOM_STEPS) if (s > scale + EPS) return s;
    return clampScale(scale * 1.25);
  }
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
    if (ZOOM_STEPS[i] < scale - EPS) return ZOOM_STEPS[i];
  }
  return clampScale(scale / 1.25);
}

// Parse a user-typed page number into a 1-based page in [1, numPages], or
// null when it isn't a usable number.
export function parsePageInput(raw: string, numPages: number): number | null {
  const n = parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(n)) return null;
  return Math.min(numPages, Math.max(1, n));
}

// All (case-insensitive) occurrence start-indices of `query` in `text`.
// Non-overlapping, left-to-right — the same order the DOM highlighter
// walks the rendered text layer, so the k-th hit lines up across both.
export function findMatches(text: string, query: string): number[] {
  const out: number[] = [];
  if (!text || !query) return out;
  const hay = text.toLowerCase();
  const needle = query.toLowerCase();
  let i = hay.indexOf(needle);
  while (i !== -1) {
    out.push(i);
    i = hay.indexOf(needle, i + needle.length);
  }
  return out;
}

export interface Snippet {
  before: string;
  match: string;
  after: string;
}

// A short before/match/after window around a match, for the results list.
// Collapses runs of whitespace and adds ellipses when the context is cut.
export function snippet(text: string, at: number, len: number, ctx = 32): Snippet {
  const clean = (s: string) => s.replace(/\s+/g, " ");
  const beforeRaw = text.slice(Math.max(0, at - ctx), at);
  const matchRaw = text.slice(at, at + len);
  const afterRaw = text.slice(at + len, at + len + ctx);
  return {
    before: (at - ctx > 0 ? "…" : "") + clean(beforeRaw),
    match: clean(matchRaw),
    after: clean(afterRaw) + (at + len + ctx < text.length ? "…" : ""),
  };
}

// Format the zoom label shown in the toolbar / status bar.
export function formatZoom(scale: number): string {
  return Math.round(scale * 100) + "%";
}

// ── Toolkit-facing session types (render-engine.ts writes, view.ts reads) ──

export type FitMode = "width" | "page" | null;

export interface OutlineNode {
  id: string;
  label: string;
  children?: OutlineNode[];
}

export interface SearchMatch {
  page: number;
  occ: number;
  snip: Snippet;
}
