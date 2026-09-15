// Burn — Compiz's "close window with fire".
//
// The window's warm html-in-canvas bitmap is torn up by a noise-thresholded
// dissolve that spreads out from the control that closed the window (the
// titlebar close button) — or, with no such control (keyboard, menu, app
// code), sweeps bottom-to-top — charring and igniting the edge as it goes,
// while a few hundred additive embers peel off the burn line and drift up.
// Two passes on one overlay:
//
//   1. the window quad — `discard` everything the front has consumed, darken
//      the paper just ahead of it, add a hot rim right at it;
//   2. the particles — `gl.POINTS`, each with a fixed seed, igniting when the
//      front reaches its row. Their whole life is computed in the vertex
//      shader from one uniform, so there is zero per-frame CPU work.
//
// Unlike wobbly this runs on a FROZEN snapshot: the window is being destroyed,
// its host canvas goes away underneath us, and a burning window has no reason
// to keep updating. `destroyWindowGroup` is not gated on this — the close
// proceeds on its normal schedule and the overlay simply outlives the window.

import {
  compileProgram,
  createStage,
  releaseStage,
  type EffectStage,
  sizeStage,
  textureFromCanvas,
  uniform,
} from "./window-effects-gl-stage.ts";
import { windowEffectsCompositor } from "../compositor.ts";

export const BASE_DURATION = 900;
const PARTICLES = 1300;
/** Noise tile size (power of two — WebGL1 needs that for gl.REPEAT). */
const NOISE_SIZE = 128;

const QUAD_VERT = `
  attribute vec2 a_clip;
  attribute vec2 a_uv;
  varying vec2 v_uv;
  void main() {
    v_uv = a_uv;
    gl_Position = vec4(a_clip, 0.0, 1.0);
  }
`;

// How far a point (window uv) is from where the fire starts, 0..1. Radial mode
// measures in screen pixels from the origin, so the front is a circle on
// screen, and normalizes between the rect's nearest and farthest points from
// it — the fire starts at once and finishes on schedule wherever the origin
// is (even outside the rect, for a cluster member that didn't own the button).
// Shared by both passes: the quad's front and the embers' ignition MUST agree.
const FRONT_GLSL = `
  uniform float u_radial;   // 0: bottom-up sweep, 1: out from u_origin
  uniform vec2 u_origin;    // origin in window uv (may lie outside 0..1)
  uniform vec2 u_px;        // window size in px
  uniform vec2 u_range;     // nearest, farthest px distance from the origin
  float frontDist(vec2 uv) {
    if (u_radial < 0.5) return 1.0 - uv.y;  // 0 at the bottom edge
    float r = length((uv - u_origin) * u_px);
    return clamp((r - u_range.x) / max(u_range.y - u_range.x, 1.0), 0.0, 1.0);
  }
`;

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

/** frontDist()'s uniforms, located once per program. */
interface FrontUniforms {
  radial: WebGLUniformLocation;
  origin: WebGLUniformLocation;
  px: WebGLUniformLocation;
  range: WebGLUniformLocation;
}

function frontUniforms(gl: WebGLRenderingContext, prog: WebGLProgram): FrontUniforms {
  return {
    radial: uniform(gl, prog, "u_radial"),
    origin: uniform(gl, prog, "u_origin"),
    px: uniform(gl, prog, "u_px"),
    range: uniform(gl, prog, "u_range"),
  };
}

interface BurnStage extends EffectStage {
  quad: {
    prog: WebGLProgram;
    front: FrontUniforms;
    clip: number;
    uv: number;
    progress: WebGLUniformLocation;
    tex: WebGLUniformLocation;
    noise: WebGLUniformLocation;
    noiseScale: WebGLUniformLocation;
  };
  part: {
    prog: WebGLProgram;
    front: FrontUniforms;
    seed: number;
    rect: WebGLUniformLocation;
    viewport: WebGLUniformLocation;
    progress: WebGLUniformLocation;
    dpr: WebGLUniformLocation;
  };
  quadClipBuf: WebGLBuffer;
  quadUvBuf: WebGLBuffer;
  noiseTex: WebGLTexture;
}

/**
 * A tiled value-noise texture — two octaves, bilinear-upsampled from small
 * random grids. Generated once; it's what makes the dissolve edge ragged
 * instead of a straight line.
 */
function noiseCanvas(): OffscreenCanvas {
  const c = new OffscreenCanvas(NOISE_SIZE, NOISE_SIZE);
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("burn noise: 2d context unavailable");
  const img = ctx.createImageData(NOISE_SIZE, NOISE_SIZE);
  const octave = (cells: number) => {
    const g: number[] = [];
    for (let i = 0; i < cells * cells; i++) g.push(Math.random());
    return (x: number, y: number) => {
      // Wrap the lattice so the tile repeats seamlessly.
      const fx = (x / NOISE_SIZE) * cells;
      const fy = (y / NOISE_SIZE) * cells;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const tx = fx - x0;
      const ty = fy - y0;
      const at = (ix: number, iy: number) =>
        g[(((iy % cells) + cells) % cells) * cells + (((ix % cells) + cells) % cells)] as number;
      const sx = tx * tx * (3 - 2 * tx);
      const sy = ty * ty * (3 - 2 * ty);
      const top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * sx;
      const bot = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * sx;
      return top + (bot - top) * sy;
    };
  };
  const a = octave(6);
  const b = octave(14);
  for (let y = 0; y < NOISE_SIZE; y++) {
    for (let x = 0; x < NOISE_SIZE; x++) {
      const v = Math.min(1, Math.max(0, a(x, y) * 0.65 + b(x, y) * 0.35));
      const i = (y * NOISE_SIZE + x) * 4;
      const byte = Math.round(v * 255);
      img.data[i] = byte;
      img.data[i + 1] = byte;
      img.data[i + 2] = byte;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

let _stage: BurnStage | null = null;

function stage(): BurnStage | null {
  if (_stage) return _stage;
  const base = createStage("yore-burn-stage", 92000, undefined, () => {
    _stage = null;
  });
  if (!base) return null;
  const { gl } = base;

  const quadProg = compileProgram(gl, QUAD_VERT, QUAD_FRAG, "burn-quad");
  const partProg = compileProgram(gl, PART_VERT, PART_FRAG, "burn-particles");

  const quadClipBuf = gl.createBuffer() as WebGLBuffer;
  const quadUvBuf = gl.createBuffer() as WebGLBuffer;
  gl.bindBuffer(gl.ARRAY_BUFFER, quadUvBuf);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]),
    gl.STATIC_DRAW,
  );

  _stage = {
    ...base,
    quad: {
      prog: quadProg,
      front: frontUniforms(gl, quadProg),
      clip: gl.getAttribLocation(quadProg, "a_clip"),
      uv: gl.getAttribLocation(quadProg, "a_uv"),
      progress: uniform(gl, quadProg, "u_progress"),
      tex: uniform(gl, quadProg, "u_tex"),
      noise: uniform(gl, quadProg, "u_noise"),
      noiseScale: uniform(gl, quadProg, "u_noiseScale"),
    },
    part: {
      prog: partProg,
      front: frontUniforms(gl, partProg),
      seed: gl.getAttribLocation(partProg, "a_seed"),
      rect: uniform(gl, partProg, "u_rect"),
      viewport: uniform(gl, partProg, "u_viewport"),
      progress: uniform(gl, partProg, "u_progress"),
      dpr: uniform(gl, partProg, "u_dpr"),
    },
    quadClipBuf,
    quadUvBuf,
    noiseTex: textureFromCanvas(gl, noiseCanvas(), { premultiply: false, wrap: gl.REPEAT }),
  };
  return _stage;
}

type RectLike = { left: number; top: number; width: number; height: number };

/** Where the fire starts, precomputed for frontDist(). */
type BurnOrigin = { u: number; v: number; near: number; far: number };

/**
 * The origin rect's center in `rect`'s uv, plus the nearest and farthest
 * distances (px) from it to any point of `rect`. Null means bottom-up sweep.
 */
export function burnOrigin(rect: RectLike, origin: RectLike | null | undefined): BurnOrigin | null {
  if (!origin || !(origin.width >= 0) || !(origin.height >= 0)) return null;
  const x = origin.left + origin.width / 2 - rect.left;
  const y = origin.top + origin.height / 2 - rect.top;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const nearX = Math.max(0, -x, x - rect.width);
  const nearY = Math.max(0, -y, y - rect.height);
  const farX = Math.max(Math.abs(x), Math.abs(x - rect.width));
  const farY = Math.max(Math.abs(y), Math.abs(y - rect.height));
  return {
    u: x / rect.width,
    v: y / rect.height,
    near: Math.hypot(nearX, nearY),
    far: Math.hypot(farX, farY),
  };
}

type BurnRun = {
  rect: RectLike;
  origin: BurnOrigin | null;
  tex: WebGLTexture;
  seedBuf: WebGLBuffer;
  start: number;
  duration: number;
  done: boolean;
  resolve: (ok: boolean) => void;
};

const _runs: BurnRun[] = [];
let _raf = 0;

function seedBuffer(gl: WebGLRenderingContext): WebGLBuffer {
  const buf = gl.createBuffer() as WebGLBuffer;
  const data = new Float32Array(PARTICLES * 4);
  for (let i = 0; i < PARTICLES; i++) {
    data[i * 4] = Math.random();
    data[i * 4 + 1] = Math.random();
    data[i * 4 + 2] = Math.random();
    data[i * 4 + 3] = Math.random();
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  return buf;
}

function setFront(gl: WebGLRenderingContext, loc: FrontUniforms, run: BurnRun) {
  const o = run.origin;
  gl.uniform1f(loc.radial, o ? 1 : 0);
  gl.uniform2f(loc.origin, o?.u ?? 0, o?.v ?? 0);
  gl.uniform2f(loc.px, run.rect.width, run.rect.height);
  gl.uniform2f(loc.range, o?.near ?? 0, o?.far ?? 1);
}

function drawRun(st: BurnStage, run: BurnRun, p: number, vw: number, vh: number, dpr: number) {
  const { gl } = st;
  const { left, top, width, height } = run.rect;

  // 1. the burning window
  gl.useProgram(st.quad.prog);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  const x0 = (left / vw) * 2 - 1;
  const x1 = ((left + width) / vw) * 2 - 1;
  const y0 = 1 - (top / vh) * 2;
  const y1 = 1 - ((top + height) / vh) * 2;
  gl.bindBuffer(gl.ARRAY_BUFFER, st.quadClipBuf);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([x0, y0, x1, y0, x1, y1, x0, y0, x1, y1, x0, y1]),
    gl.DYNAMIC_DRAW,
  );
  gl.enableVertexAttribArray(st.quad.clip);
  gl.vertexAttribPointer(st.quad.clip, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, st.quadUvBuf);
  gl.enableVertexAttribArray(st.quad.uv);
  gl.vertexAttribPointer(st.quad.uv, 2, gl.FLOAT, false, 0, 0);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, run.tex);
  gl.uniform1i(st.quad.tex, 0);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, st.noiseTex);
  gl.uniform1i(st.quad.noise, 1);
  gl.activeTexture(gl.TEXTURE0);
  gl.uniform1f(st.quad.progress, p);
  setFront(gl, st.quad.front, run);
  // ~one noise tile per 190 screen px, so flame detail reads the same on a
  // 200px dialog and a maximized editor.
  gl.uniform2f(st.quad.noiseScale, width / 190, height / 190);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  gl.disableVertexAttribArray(st.quad.clip);
  gl.disableVertexAttribArray(st.quad.uv);

  // 2. the embers
  gl.useProgram(st.part.prog);
  gl.blendFunc(gl.ONE, gl.ONE); // additive (colors are premultiplied)
  gl.bindBuffer(gl.ARRAY_BUFFER, run.seedBuf);
  gl.enableVertexAttribArray(st.part.seed);
  gl.vertexAttribPointer(st.part.seed, 4, gl.FLOAT, false, 0, 0);
  gl.uniform4f(st.part.rect, left, top, width, height);
  gl.uniform2f(st.part.viewport, vw, vh);
  gl.uniform1f(st.part.progress, p);
  gl.uniform1f(st.part.dpr, dpr);
  setFront(gl, st.part.front, run);
  gl.drawArrays(gl.POINTS, 0, PARTICLES);
  gl.disableVertexAttribArray(st.part.seed);
}

/** One composited frame of every in-flight burn, each at its own progress. */
function renderAll(st: BurnStage, now: number) {
  const { gl } = st;
  const { vw, vh, dpr } = sizeStage(st);
  gl.enable(gl.BLEND);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  for (const run of _runs) {
    const p = Math.min(1, (now - run.start) / run.duration);
    try {
      drawRun(st, run, p, vw, vh, dpr);
    } catch (err) {
      console.warn("[burn] draw failed:", (err as Error).message);
      run.done = true;
    }
    if (p >= 1) run.done = true;
  }
}

function tick(now: number) {
  _raf = 0;
  const st = _stage;
  if (!st) return;
  const { gl } = st;
  renderAll(st, now);

  for (let i = _runs.length - 1; i >= 0; i--) {
    const run = _runs[i] as BurnRun;
    if (!run.done) continue;
    gl.deleteTexture(run.tex);
    gl.deleteBuffer(run.seedBuf);
    _runs.splice(i, 1);
    run.resolve(true);
  }

  if (_runs.length > 0) {
    _raf = requestAnimationFrame(tick);
  } else {
    releaseStage(st);
  }
}

/**
 * Burn `snapshot` (a window's host bitmap) away over `rect`, in viewport
 * pixels. With `origin` (the closing control's rect, viewport px) the fire
 * spreads out from it; without, it climbs from the bottom edge. Resolves when the last ember dies. Several windows can burn at
 * once — they share one overlay and one rAF loop.
 *
 * Returns false if there's no GL stage to draw on; the caller's ordinary
 * close path is untouched either way.
 */
export function runBurn(
  snapshot: HTMLCanvasElement,
  rect: RectLike,
  opts: { duration?: number; origin?: RectLike | null } = {},
): Promise<boolean> {
  const st = stage();
  if (!st) return Promise.resolve(false);
  if (!(rect.width > 0) || !(rect.height > 0)) return Promise.resolve(false);

  return new Promise<boolean>((resolve) => {
    const run: BurnRun = {
      rect,
      origin: burnOrigin(rect, opts.origin),
      tex: textureFromCanvas(st.gl, snapshot),
      seedBuf: seedBuffer(st.gl),
      start: performance.now(),
      // Policy supplies the scaled duration when the global animation-speed
      // preference is active. Keeping the default here preserves the native
      // effect's historical timing for direct renderer callers.
      duration:
        opts.duration ?? windowEffectsCompositor.animationDuration(BASE_DURATION) ?? BASE_DURATION,
      done: false,
      resolve,
    };
    _runs.push(run);
    st.canvas.style.display = "block";
    // Draw the first frame synchronously: the caller hides the live window
    // the instant this returns, so anything less leaves a one-frame hole.
    renderAll(st, run.start);
    if (!_raf) _raf = requestAnimationFrame(tick);
  });
}
