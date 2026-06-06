// Pure, browser-free zoom + page-input math for the Viewer toolbar (ported from
// v1 legacy/apps/viewer/viewer-util.js). No pdf.js / DOM imports, so it unit-tests
// under `bun test`. The search helpers (findMatches/snippet) are NOT ported here —
// find-in-document is deferred with the sidebar (see the Viewer DEFERRED set).

export const MIN_SCALE = 0.1;
export const MAX_SCALE = 10;

/** Discrete zoom stops the +/- buttons step through. */
export const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3, 4, 6];
/** The preset stops offered in the zoom dropdown (a coarser subset). */
export const ZOOM_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 4];

export function clampScale(scale: number): number {
  if (Number.isNaN(scale)) return 1;
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

/**
 * Step to the neighbouring discrete zoom stop. dir > 0 zooms in (next larger
 * stop), dir < 0 zooms out (next smaller). When the current scale sits between
 * stops (e.g. after a fit calculation), snaps to the nearest stop in the
 * requested direction.
 */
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

/**
 * Parse a user-typed page number into a 1-based page in [1, numPages], or null
 * when it isn't a usable number.
 */
export function parsePageInput(raw: string, numPages: number): number | null {
  const n = parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(n)) return null;
  return Math.min(numPages, Math.max(1, n));
}

/** Format the zoom label shown in the toolbar / status bar. */
export function formatZoom(scale: number): string {
  return Math.round(scale * 100) + "%";
}
