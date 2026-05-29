// Shared case list for capture + test. Each entry is a path RELATIVE
// to the WPT submodule's `css/css-backgrounds/` root. Both the test
// and the reference can be used as cases — the capture step doesn't
// care which.
//
// Adding a case: append here, run `bun scripts/wpt/capture-baselines.mjs`,
// commit the new PNG under `baselines/`.

export const VIEWPORT_W = 800;
export const VIEWPORT_H = 600;

export const WPT_DIR =
  new URL("./wpt-corpus/css/css-backgrounds/", import.meta.url).pathname;

export const BASELINE_DIR =
  new URL("./baselines/", import.meta.url).pathname;

export const CASES = [
  // Plain green box, sized 160×160 (no border, no padding). Reference
  // file for background-clip-002 — its `<p>` instruction is hidden
  // by the capture normalization.
  "reference/background-clip-002-ref.html",

  // Plain green 100×100 box. Reference for background-paint-order-001.
  "reference/background-paint-order-001-ref.html",
];
