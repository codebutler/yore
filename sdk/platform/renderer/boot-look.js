// The boot curtain's look, shared by the curtain the page draws before any
// TypeScript loads (dom/boot-progress.js, plain JavaScript like this file)
// and the toolkit curtain every renderer draws afterwards
// (shell/boot-curtain.ts). Colours are accent / window theme tokens with an
// opacity; sizes are CSS pixels.

export const BOOT_LOOK = Object.freeze({
  /** Window colour under a diagonal accent wash and fine scanlines. */
  wash: { angleDegrees: 160, accentOpacity: 0.4 },
  scanlines: { accentOpacity: 0.04, periodPx: 2 },
  fadeMs: 200,
  readoutGap: 10,
  title: { text: "YoreOS", size: 32, letterSpacing: 0.12 },
  bar: {
    segments: 24,
    gap: 3,
    width: 10,
    height: 14,
    borderOpacity: 0.5,
    onOpacity: 0.85,
    /** Unknown progress: a light runs along the segments. */
    indeterminate: { periodMs: 1800, staggerMs: 60, peakAt: 0.15, offAt: 0.4, stillOpacity: 0.25 },
  },
  label: { size: 18, letterSpacing: 0.05, opacity: 0.85, maxWidth: "85vw" },
  /** Ruler ticks down both sides. */
  ticks: { inset: 24, width: 12, verticalInset: "10%", accentOpacity: 0.4, periodPx: 24 },
});

/** The segments lit for `fraction` (0–1) of the bar.
 * @param {number} fraction */
export function litSegments(fraction) {
  return Math.round(Math.max(0, Math.min(1, fraction)) * BOOT_LOOK.bar.segments);
}
