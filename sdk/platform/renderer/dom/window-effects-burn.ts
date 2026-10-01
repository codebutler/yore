// Burn — Compiz's "close window with fire".
//
// The window's warm html-in-canvas bitmap is torn up by a noise-thresholded
// dissolve that spreads out from the control that closed the window (the
// titlebar close button) — or, with no such control (keyboard, menu, app
// code), sweeps bottom-to-top — charring and igniting the edge as it goes,
// while a few hundred additive embers peel off the burn line and drift up.
// Two passes on the shared dissolve overlay (`window-effects-dissolve.ts`,
// which owns the stage, buffers, noise tile and rAF loop):
//
//   1. the window quad — `discard` everything the front has consumed, darken
//      the paper just ahead of it, add a hot rim right at it;
//   2. the particles — `gl.POINTS`, each with a fixed seed, igniting when the
//      front reaches its row. Their whole life is computed in the vertex
//      shader from one uniform, so there is zero per-frame CPU work.

import {
  FRONT_GLSL,
  type DissolveStyle,
  type RectLike,
  runDissolve,
} from "./window-effects-dissolve.ts";

export const BASE_DURATION = 900;
const PARTICLES = 1300;

// The burn front is a noisy sweep away from the origin. `d` is how far a texel
// still is from being consumed; the scorch and the flame line are both functions of it,
// which is what keeps them glued to the ragged dissolve boundary. Two noise
// octaves at different scales give the front big tongues plus fine fringe;
// u_noiseScale keeps those features the same SIZE ON SCREEN whatever the
// window's dimensions are (a uv-space scale would stretch them per window).
const QUAD_FRAG = `
  precision mediump float;
  varying vec2 v_uv;
  uniform sampler2D u_tex;
  uniform sampler2D u_noise;
  uniform vec2 u_noiseScale;
  uniform float u_progress;
  ${FRONT_GLSL}

  void main() {
    vec4 c = texture2D(u_tex, v_uv);
    float n = texture2D(u_noise, v_uv * u_noiseScale).r * 0.72
            + texture2D(u_noise, v_uv * u_noiseScale * 2.7 + 0.37).r * 0.28;
    float height = frontDist(v_uv);
    float burn = height * 0.72 + n * 0.38;    // ragged front
    float front = u_progress * 1.28;          // overshoot: finish the top row
    float d = burn - front;
    if (d < 0.0) discard;

    // Wide scorch trailing the front, thin incandescent line right at it.
    float scorch = 1.0 - smoothstep(0.0, 0.30, d);
    float flame = pow(1.0 - smoothstep(0.0, 0.11, d), 2.0);
    vec3 rgb = mix(c.rgb, vec3(0.05, 0.03, 0.02) * c.a, scorch * 0.95);
    vec3 ember = mix(vec3(1.0, 0.24, 0.0), vec3(1.0, 0.86, 0.38), pow(flame, 2.5));
    rgb += ember * c.a * flame * 1.9;
    gl_FragColor = vec4(rgb, c.a);
  }
`;

// a_seed: (u, v, jitter, size). Everything a particle does is derived from it
// plus u_progress — no per-frame buffer updates.
const PART_VERT = `
  attribute vec4 a_seed;
  uniform vec4 u_rect;      // left, top, width, height (viewport px)
  uniform vec2 u_viewport;  // vw, vh
  uniform float u_progress;
  uniform float u_dpr;
  varying float v_life;
  ${FRONT_GLSL}

  void main() {
    float height = frontDist(a_seed.xy);
    float ignite = (height * 0.72 + a_seed.z * 0.38) / 1.28;
    float life = (u_progress - ignite) / 0.42;
    if (life < 0.0 || life > 1.0) {
      gl_Position = vec4(2.0, 2.0, 0.0, 1.0);  // off-clip: not drawn
      gl_PointSize = 0.0;
      v_life = 1.0;
      return;
    }
    v_life = life;
    float x = u_rect.x + a_seed.x * u_rect.z
            + sin(life * 7.0 + a_seed.z * 31.0) * 14.0 * life;
    float y = u_rect.y + a_seed.y * u_rect.w
            - life * (60.0 + a_seed.w * 90.0);
    gl_Position = vec4(x / u_viewport.x * 2.0 - 1.0, 1.0 - y / u_viewport.y * 2.0, 0.0, 1.0);
    gl_PointSize = (2.0 + a_seed.w * 5.0) * (1.0 - life * 0.6) * u_dpr;
  }
`;

const PART_FRAG = `
  precision mediump float;
  varying float v_life;
  void main() {
    float r = length(gl_PointCoord - vec2(0.5)) * 2.0;
    float a = smoothstep(1.0, 0.1, r) * pow(1.0 - v_life, 1.6);
    vec3 col = mix(vec3(1.0, 0.72, 0.22), vec3(1.0, 0.18, 0.0), v_life);
    col = mix(col, vec3(0.18, 0.10, 0.08), smoothstep(0.5, 1.0, v_life));
    gl_FragColor = vec4(col * a, a);   // premultiplied, blended additively
  }
`;

export const BURN_STYLE: DissolveStyle = {
  name: "burn",
  quadFrag: QUAD_FRAG,
  partVert: PART_VERT,
  partFrag: PART_FRAG,
  particles: PARTICLES,
  particleBlend: "additive",
  baseDuration: BASE_DURATION,
  sweep: [0, -1], // no origin: climb from the bottom edge
};

/**
 * Burn `snapshot` (a window's host bitmap) away over `rect`, in viewport
 * pixels. With `origin` (the closing control's rect, viewport px) the fire
 * spreads out from it; without, it climbs from the bottom edge. Resolves when
 * the last ember dies. See `runDissolve` for the shared contract.
 */
export function runBurn(
  snapshot: HTMLCanvasElement,
  rect: RectLike,
  opts: { duration?: number; origin?: RectLike | null } = {},
): Promise<boolean> {
  return runDissolve(BURN_STYLE, snapshot, rect, opts);
}
