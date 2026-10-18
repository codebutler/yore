import { type DissolveStyle } from "./window-effects-dissolve-model.ts";
import { WINDOW_PRESENCE } from "./window-presence.ts";

export const BASE_DURATION = WINDOW_PRESENCE.leaveMs;
/** "Very slight": enough that the bottom edge visibly recedes, no more. */
export const TILT_DEGREES = WINDOW_PRESENCE.tilt.degrees;
export const TILT_PERSPECTIVE = WINDOW_PRESENCE.tilt.perspective;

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
