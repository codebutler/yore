// Fade — the plain close, with a slight backward tilt.
//
// No front, no particles: the window's frozen html-in-canvas bitmap is drawn
// as a quad that hinges on its top edge, tips its bottom a few degrees away
// from the viewer, and goes transparent. Played in reverse it is how a
// window ARRIVES — tipped back and clear, settling flat as it fills in.
// Under hosts this replaces the compositor's own alpha fade (which is a 2D
// blit and cannot tilt); without hosts the frame's `.fade-in` CSS transition
// draws the identical picture (`WINDOW_FRAME_CSS` in window-frame-renderer.ts
// — keep the two in step).

import { type DissolveStyle, type RectLike, runDissolve } from "./dom/window-effects-dissolve.ts";

/** Leaving. Arrival passes its own (longer) duration — see dom-window-effects. */
export const BASE_DURATION = 250;
/** "Very slight": enough that the bottom edge visibly recedes, no more. */
export const TILT_DEGREES = 6;
export const TILT_PERSPECTIVE = 1200;

const QUAD_FRAG = `
  precision mediump float;
  varying vec2 v_uv;
  uniform sampler2D u_tex;
  uniform float u_progress;
  void main() {
    // Premultiplied: scaling the whole texel scales its alpha too.
    gl_FragColor = texture2D(u_tex, v_uv) * (1.0 - u_progress);
  }
`;

export const FADE_STYLE: DissolveStyle = {
  name: "fade",
  quadFrag: QUAD_FRAG,
  particles: 0,
  particleBlend: "normal",
  baseDuration: BASE_DURATION,
  sweep: [0, -1], // unused: no front
  tilt: { degrees: TILT_DEGREES, perspective: TILT_PERSPECTIVE },
};

/**
 * Fade `snapshot` (a window's host bitmap) out over `rect`, tipping back as
 * it goes; `reverse: true` plays the arrival instead. See `runDissolve`.
 */
export function runFade(
  snapshot: HTMLCanvasElement,
  rect: RectLike,
  opts: { duration?: number; origin?: RectLike | null; reverse?: boolean } = {},
): Promise<boolean> {
  return runDissolve(FADE_STYLE, snapshot, rect, opts);
}
