// Dust — the Thanos snap: the window turns to dust and blows away.
//
// Built on the burn engine (`window-effects-dissolve.ts` owns the stage,
// buffers and rAF loop), but with no quad: the window is tiled into a grid of
// square motes, and the motes ARE the picture. Each one samples exactly its
// own cell of the window's frozen bitmap, so at rest the grid is
// pixel-identical to the window. When the front reaches a cell — out from the
// close button, or left-to-right when nothing on screen asked for the close —
// that cell's mote lifts off and drifts up and to the right on a light wind,
// shrinking and rounding into a speck before it fades. Nothing disappears
// except by leaving as dust.
//
// (The first version faded a quad under a noise mask and scattered a few
// thousand independent motes on top; the motes covered a fraction of the
// area and none of them came from the pixels vanishing beside them, so the
// window visibly wiped away while unrelated dust floated past.)
//
// Motes sample the window texture in the FRAGMENT shader (WebGL1 may give a
// vertex shader zero texture units — sampling there would silently draw
// nothing). Normal (premultiplied) blending, since dust is matter, not light.

import {
  FRONT_GLSL,
  type DissolveStyle,
  type RectLike,
  runDissolve,
} from "./window-effects-dissolve.ts";

export const BASE_DURATION = 1300;

// The front crosses the window in the first IGNITE of progress; every mote
// then lives for LIFE, so the last cell to go is gone right at progress 1.
const IGNITE = "0.55";
const LIFE = "0.45";

// a_seed: (cell-center u, cell-center v, jitter, size). Jitter is coherent
// noise sampled at the cell (see `gridSeeds`), so the front is ragged the
// way burn's is rather than a speckle. Motes lift with an ease-out — a quick
// departure, then a long slow drift — with a little per-mote wobble so the
// cloud doesn't move as a sheet.
const PART_VERT = `
  attribute vec4 a_seed;
  uniform vec4 u_rect;      // left, top, width, height (viewport px)
  uniform vec2 u_viewport;  // vw, vh
  uniform vec2 u_cellPx;    // one cell, css px
  uniform float u_progress;
  uniform float u_dpr;
  varying float v_life;
  varying vec2 v_uv;
  varying vec2 v_span;      // uv covered by the point's full width/height
  ${FRONT_GLSL}

  void main() {
    v_uv = a_seed.xy;
    float height = frontDist(a_seed.xy);
    float ignite = clamp((height * 0.72 + a_seed.z * 0.38) / 1.1, 0.0, 1.0) * ${IGNITE};
    float life = max(0.0, (u_progress - ignite) / ${LIFE});
    if (life >= 1.0) {
      gl_Position = vec4(2.0, 2.0, 0.0, 1.0);  // off-clip: not drawn
      gl_PointSize = 0.0;
      v_life = 1.0;
      v_span = vec2(0.0);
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

    // At rest the point covers its cell plus a hair of overlap (so fractional
    // cell sizes leave no seams); airborne it shrinks toward a speck.
    float cell = max(u_cellPx.x, u_cellPx.y) + 0.5;
    float speck = 1.2 + a_seed.w * 2.0;
    float size = mix(cell, speck, smoothstep(0.0, 0.35, life)) * (1.0 - life * 0.4);
    gl_PointSize = size * u_dpr;
    v_span = vec2(size) / u_rect.zw;
  }
`;

const PART_FRAG = `
  #ifdef GL_FRAGMENT_PRECISION_HIGH
  precision highp float;    // uv needs better than 1/1024 on a wide window
  #else
  precision mediump float;
  #endif
  varying float v_life;
  varying vec2 v_uv;
  varying vec2 v_span;
  uniform sampler2D u_tex;
  void main() {
    // The mote is a piece of the window: map the point across the patch of
    // the texture it covers, so the resting grid reproduces the picture.
    vec4 c = texture2D(u_tex, v_uv + (gl_PointCoord - 0.5) * v_span);
    float air = smoothstep(0.0, 0.3, v_life);
    // Dust catches the light: once airborne, lift DARK motes a little so they
    // still read against a dark desktop. Light motes are left alone — a
    // blanket lift bleached a light window's dust into a light desktop.
    float luma = dot(c.rgb, vec3(0.299, 0.587, 0.114)) / max(c.a, 0.001);
    c.rgb += c.a * 0.14 * air * (1.0 - luma);
    // Square at rest (it tiles), round once it's a speck.
    float r = length(gl_PointCoord - vec2(0.5)) * 2.0;
    float shape = mix(1.0, smoothstep(1.0, 0.35, r), air);
    float a = shape * pow(1.0 - v_life, 1.3);
    gl_FragColor = c * a;   // premultiplied, normal blend
  }
`;

export const DUST_STYLE: DissolveStyle = {
  name: "dust",
  partVert: PART_VERT,
  partFrag: PART_FRAG,
  particles: 0,
  // ~2.5 px motes; a maximized window grows its cells rather than its count.
  grid: { minPx: 2.5, maxCells: 90000 },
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
