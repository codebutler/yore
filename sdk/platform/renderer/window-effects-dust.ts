// Dust — the Thanos snap: the window turns to dust and blows away.
//
// The same frozen-snapshot dissolve as burn (`window-effects-dissolve.ts`
// owns the stage, buffers, noise tile and rAF loop), with a different look:
// no fire. The front sweeps across the window — out from the close button,
// or left-to-right when nothing on screen asked for the close — and the
// texels just ahead of it thin out and lift off as a cloud of dust motes
// that carry the window's own pixels, drifting up and to the right on a
// light wind before they fade. Two passes:
//
//   1. the window quad — `discard` what the front has consumed and fade the
//      band just ahead of it, so the picture looks like it is coming apart
//      rather than being wiped;
//   2. the dust — `gl.POINTS`, one per seed, each sampling the window texture
//      at its own uv in the FRAGMENT shader (WebGL1 may give a vertex shader
//      zero texture units — sampling there would silently draw nothing).
//      Normal (premultiplied) blending, since dust is matter, not light.

import {
  FRONT_GLSL,
  type DissolveStyle,
  type RectLike,
  runDissolve,
} from "./window-effects-dissolve.ts";

export const BASE_DURATION = 1100;
/** Dense enough that a mid-sized window visibly becomes the cloud. */
const PARTICLES = 6000;

// Same 0.72 / 0.38 / 1.28 front arithmetic as burn's, so the particles'
// ignition (which uses the seed's jitter in place of the noise sample) lines
// up statistically with the quad's ragged edge.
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
    float n = texture2D(u_noise, v_uv * u_noiseScale).r * 0.6
            + texture2D(u_noise, v_uv * u_noiseScale * 3.1 + 0.53).r * 0.4;
    float height = frontDist(v_uv);
    float edge = height * 0.72 + n * 0.38;     // ragged front
    float front = u_progress * 1.28;           // overshoot: finish the far row
    float d = edge - front;
    if (d < 0.0) discard;

    // The band just ahead of the front is already coming apart: fade it so
    // the dust appears to be leaving the picture rather than sitting on it.
    float fade = smoothstep(0.0, 0.18, d);
    gl_FragColor = c * fade;   // premultiplied
  }
`;

// a_seed: (u, v, jitter, size). Motes lift with an ease-out — a quick
// departure, then a long slow drift — on a wind blowing up and to the right,
// with a little per-mote wobble so the cloud doesn't move as a sheet.
const PART_VERT = `
  attribute vec4 a_seed;
  uniform vec4 u_rect;      // left, top, width, height (viewport px)
  uniform vec2 u_viewport;  // vw, vh
  uniform float u_progress;
  uniform float u_dpr;
  varying float v_life;
  varying vec2 v_uv;
  ${FRONT_GLSL}

  void main() {
    v_uv = a_seed.xy;
    float height = frontDist(a_seed.xy);
    float ignite = (height * 0.72 + a_seed.z * 0.38) / 1.28;
    float life = (u_progress - ignite) / 0.5;
    if (life < 0.0 || life > 1.0) {
      gl_Position = vec4(2.0, 2.0, 0.0, 1.0);  // off-clip: not drawn
      gl_PointSize = 0.0;
      v_life = 1.0;
      return;
    }
    v_life = life;
    float ease = 1.0 - (1.0 - life) * (1.0 - life);
    float reach = 70.0 + a_seed.w * 150.0;
    float x = u_rect.x + a_seed.x * u_rect.z
            + ease * reach * 0.85
            + sin(life * 9.0 + a_seed.z * 40.0) * 12.0 * life;
    float y = u_rect.y + a_seed.y * u_rect.w
            - ease * reach * 0.55
            + cos(life * 7.0 + a_seed.w * 27.0) * 8.0 * life;
    gl_Position = vec4(x / u_viewport.x * 2.0 - 1.0, 1.0 - y / u_viewport.y * 2.0, 0.0, 1.0);
    gl_PointSize = (1.5 + a_seed.w * 3.5) * (1.0 - life * 0.55) * u_dpr;
  }
`;

const PART_FRAG = `
  precision mediump float;
  varying float v_life;
  varying vec2 v_uv;
  uniform sampler2D u_tex;
  void main() {
    vec4 c = texture2D(u_tex, v_uv);   // the mote is a piece of the window
    // Dust catches the light: lift it a little so motes off a dark window
    // still read against a dark desktop instead of vanishing into it.
    c.rgb = c.rgb * 1.25 + c.a * 0.08;
    float r = length(gl_PointCoord - vec2(0.5)) * 2.0;
    float a = smoothstep(1.0, 0.35, r) * pow(1.0 - v_life, 1.3);
    gl_FragColor = c * a;   // premultiplied, normal blend
  }
`;

export const DUST_STYLE: DissolveStyle = {
  name: "dust",
  quadFrag: QUAD_FRAG,
  partVert: PART_VERT,
  partFrag: PART_FRAG,
  particles: PARTICLES,
  particleBlend: "normal",
  baseDuration: BASE_DURATION,
  sweep: [1, 0], // no origin: left to right, with the wind
};

/**
 * Turn `snapshot` (a window's host bitmap) to dust over `rect`, in viewport
 * pixels. With `origin` (the closing control's rect, viewport px) the dust
 * spreads out from it; without, it sweeps left to right. Resolves when the
 * last mote fades. See `runDissolve` for the shared contract.
 */
export function runDust(
  snapshot: HTMLCanvasElement,
  rect: RectLike,
  opts: { duration?: number; origin?: RectLike | null } = {},
): Promise<boolean> {
  return runDissolve(DUST_STYLE, snapshot, rect, opts);
}
