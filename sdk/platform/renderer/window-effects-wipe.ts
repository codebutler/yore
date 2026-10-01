// Wipe — the Cyber FX close: a CRT switching off.
//
// A flat quad of the window's html-in-canvas bitmap squashes toward its
// vertical center, brightening toward white as the band thins, until only a
// 2 px line is left; the line then shrinks toward the horizontal center and
// fades. No front, so the closing control's origin is ignored. The geometry
// is mirrored on the CPU in window-effects-crt-math.ts.

import { type DissolveStyle, type RectLike, runDissolve } from "./dom/window-effects-dissolve.ts";

export const BASE_DURATION = 280;

const QUAD_FRAG = `
  precision mediump float;
  varying vec2 v_uv;
  uniform sampler2D u_tex;
  uniform float u_progress;
  uniform vec2 u_px;
  void main() {
    float collapse = clamp(u_progress / 0.6, 0.0, 1.0);
    float shrink = clamp((u_progress - 0.6) / 0.4, 0.0, 1.0);
    float halfH = max(1.0 - collapse, 2.0 / max(u_px.y, 1.0));
    float halfW = 1.0 - shrink;
    vec2 d = abs(v_uv - 0.5) * 2.0;
    if (d.y > halfH || d.x > halfW) discard;
    vec2 uv = vec2(v_uv.x, clamp(0.5 + (v_uv.y - 0.5) / halfH, 0.0, 1.0));
    vec4 c = texture2D(u_tex, uv);
    // Premultiplied: brighten toward white at the texel's own alpha, so the
    // transparent shadow margin glows faintly instead of turning into a
    // white slab.
    gl_FragColor = vec4(mix(c.rgb, vec3(c.a), collapse), c.a) * (1.0 - shrink);
  }
`;

export const WIPE_STYLE: DissolveStyle = {
  name: "wipe",
  quadFrag: QUAD_FRAG,
  particles: 0,
  particleBlend: "normal",
  baseDuration: BASE_DURATION,
  sweep: [0, -1], // unused: no front
};

/** Wipe `snapshot` (a window's host bitmap) away over `rect`. */
export function runWipe(
  snapshot: HTMLCanvasElement,
  rect: RectLike,
  opts: { duration?: number; origin?: RectLike | null } = {},
): Promise<boolean> {
  return runDissolve(WIPE_STYLE, snapshot, rect, { duration: opts.duration });
}
