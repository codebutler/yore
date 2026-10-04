// Interlace — the Cyber FX arrival.
//
// A flat quad of the window's html-in-canvas bitmap, revealed in 2 px bands
// that open outward from the vertical center: even bands lead, odd bands
// trail by `INTERLACE_LAG`, and for the first fifth of the run the sampled
// column jitters sideways like a CRT finding sync. Arrival only — it always
// plays reversed (progress 1→0 = nothing → the whole window), in place of the
// fade's reversed tilt. The band geometry is mirrored on the CPU in
// window-effects-crt-math.ts.

import { INTERLACE_LAG } from "./window-effects-crt-math.ts";
import { type DissolveStyle, type RectLike, runDissolve } from "./dom/window-effects-dissolve.ts";

export const BASE_DURATION = 350;

const QUAD_FRAG = `
  #ifdef GL_FRAGMENT_PRECISION_HIGH
  precision highp float;
  #else
  precision mediump float;
  #endif
  varying vec2 v_uv;
  uniform sampler2D u_tex;
  uniform float u_progress;
  uniform vec2 u_px;
  void main() {
    float shown = 1.0 - u_progress;
    float row = floor(v_uv.y * u_px.y / 2.0);
    float lag = mod(row, 2.0) * ${INTERLACE_LAG.toFixed(2)};
    float reach = clamp((shown - lag) / (1.0 - lag), 0.0, 1.0);
    if (abs(v_uv.y - 0.5) * 2.0 > reach) discard;
    float jitter = shown < 0.2 ? sin(row * 13.7 + shown * 90.0) * 0.004 : 0.0;
    gl_FragColor = texture2D(u_tex, vec2(v_uv.x + jitter, v_uv.y));
  }
`;

export const INTERLACE_STYLE: DissolveStyle = {
  name: "interlace",
  quadFrag: QUAD_FRAG,
  particles: 0,
  particleBlend: "normal",
  baseDuration: BASE_DURATION,
  sweep: [0, -1], // unused: no front
};

/** Play the arrival over `rect` from `snapshot` (the window's host bitmap). */
export function runInterlace(
  snapshot: HTMLCanvasElement,
  rect: RectLike,
  opts: { duration?: number } = {},
): Promise<boolean> {
  return runDissolve(INTERLACE_STYLE, snapshot, rect, { ...opts, reverse: true });
}
