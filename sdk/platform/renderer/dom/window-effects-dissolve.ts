import {
  NOISE_SIZE,
  QUAD_VERT,
  noiseField,
  dissolveOrigin,
  quadCorners,
  randomSeeds,
  gridCells,
  gridSeeds,
  type DissolveStyle,
  type DissolveOrigin,
  type RectLike,
} from "../window-effects-dissolve-model.ts";
import { presenceEase } from "../window-presence.ts";
export {
  NOISE_SIZE,
  FRONT_GLSL,
  QUAD_VERT,
  noiseField,
  dissolveOrigin,
  quadCorners,
  randomSeeds,
  gridCells,
  gridSeeds,
  type DissolveStyle,
  type DissolveOrigin,
  type RectLike,
} from "../window-effects-dissolve-model.ts";
// Dissolve — the shared engine behind the close-window effects (burn, snap).
//
// Every close effect does the same thing to a window's frozen html-in-canvas
// bitmap: draw it as a quad for a few hundred milliseconds while a progress
// uniform runs 0→1 (or 1→0 for a reveal), optionally with a noise-thresholded
// front sweeping across it (out from the control that closed the window, or
// along a fixed axis when there was none) and particles peeling off the front
// line. What differs is the look — fire and embers, drifting dust, or a plain
// fade with a slight backward tilt — which is entirely the shaders plus a few
// numbers. So a "style" is that bundle, and this module owns everything else:
// ONE overlay canvas + WebGL context shared by every style (Chrome evicts the
// oldest context past 16 live ones, and the close styles are mutually
// exclusive anyway), the quad/seed buffers, the noise tile, the run list, and
// the rAF loop that composites every in-flight run.
//
// Unlike wobbly this runs on a FROZEN snapshot: the window is being
// destroyed, its host canvas goes away underneath us, and a dissolving
// window has no reason to keep updating. `destroyWindowGroup` is not gated
// on this — the close proceeds on its normal schedule and the overlay simply
// outlives the window.

import {
  compileProgram,
  createStage,
  releaseStage,
  type EffectStage,
  sizeStage,
  textureFromCanvas,
  uniform,
} from "./window-effects-gl-stage.ts";
import { windowEffectsCompositor } from "./compositor.ts";

/** frontDist()'s uniforms, located once per program; null where a style's
 *  shader has no front (a plain fade). */
interface FrontUniforms {
  radial: WebGLUniformLocation | null;
  sweep: WebGLUniformLocation | null;
  origin: WebGLUniformLocation | null;
  px: WebGLUniformLocation | null;
  range: WebGLUniformLocation | null;
}

function frontUniforms(gl: WebGLRenderingContext, prog: WebGLProgram): FrontUniforms {
  return {
    radial: gl.getUniformLocation(prog, "u_radial"),
    sweep: gl.getUniformLocation(prog, "u_sweep"),
    origin: gl.getUniformLocation(prog, "u_origin"),
    px: gl.getUniformLocation(prog, "u_px"),
    range: gl.getUniformLocation(prog, "u_range"),
  };
}

/** A style's two compiled programs and their locations on the shared stage. */
interface StylePrograms {
  /** Null for a style that draws no quad (its particles are the window). */
  quad: null | {
    prog: WebGLProgram;
    front: FrontUniforms;
    clip: number;
    uv: number;
    progress: WebGLUniformLocation;
    tex: WebGLUniformLocation;
    /** Null for a style whose quad shader has no noise. */
    noise: WebGLUniformLocation | null;
    noiseScale: WebGLUniformLocation | null;
  };
  /** Null for a style with no particles. */
  part: null | {
    prog: WebGLProgram;
    front: FrontUniforms;
    seed: number;
    rect: WebGLUniformLocation;
    viewport: WebGLUniformLocation;
    progress: WebGLUniformLocation;
    dpr: WebGLUniformLocation;
    /** Only styles whose particles carry the window's pixels sample it. */
    tex: WebGLUniformLocation | null;
    /** Grid styles only: one cell's size in uv / css px. */
    cell: WebGLUniformLocation | null;
    cellPx: WebGLUniformLocation | null;
  };
}

interface DissolveStage extends EffectStage {
  programs: Map<DissolveStyle, StylePrograms>;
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
  if (!ctx) throw new Error("dissolve noise: 2d context unavailable");
  const img = ctx.createImageData(NOISE_SIZE, NOISE_SIZE);
  const field = noiseField();
  for (let y = 0; y < NOISE_SIZE; y++) {
    for (let x = 0; x < NOISE_SIZE; x++) {
      const i = (y * NOISE_SIZE + x) * 4;
      const byte = Math.round(field(x, y) * 255);
      img.data[i] = byte;
      img.data[i + 1] = byte;
      img.data[i + 2] = byte;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

let _stage: DissolveStage | null = null;

function stage(): DissolveStage | null {
  if (_stage) return _stage;
  const base = createStage("yore-dissolve-stage", 92000, undefined, () => {
    // Programs died with the context; the map is rebuilt on next use.
    _stage = null;
  });
  if (!base) return null;
  const { gl } = base;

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
    programs: new Map(),
    quadClipBuf,
    quadUvBuf,
    noiseTex: textureFromCanvas(gl, noiseCanvas(), { premultiply: false, wrap: gl.REPEAT }),
  };
  return _stage;
}

/** Compile a style's programs on the shared stage (once per context). */
function programsFor(st: DissolveStage, style: DissolveStyle): StylePrograms {
  const cached = st.programs.get(style);
  if (cached) return cached;
  const { gl } = st;
  const quadProg = style.quadFrag
    ? compileProgram(gl, QUAD_VERT, style.quadFrag, `${style.name}-quad`)
    : null;
  const hasParticles =
    (style.particles > 0 || !!style.grid) && !!style.partVert && !!style.partFrag;
  const partProg = hasParticles
    ? compileProgram(
        gl,
        style.partVert as string,
        style.partFrag as string,
        `${style.name}-particles`,
      )
    : null;
  const built: StylePrograms = {
    quad: quadProg
      ? {
          prog: quadProg,
          front: frontUniforms(gl, quadProg),
          clip: gl.getAttribLocation(quadProg, "a_clip"),
          uv: gl.getAttribLocation(quadProg, "a_uv"),
          progress: uniform(gl, quadProg, "u_progress"),
          tex: uniform(gl, quadProg, "u_tex"),
          noise: gl.getUniformLocation(quadProg, "u_noise"),
          noiseScale: gl.getUniformLocation(quadProg, "u_noiseScale"),
        }
      : null,
    part: partProg
      ? {
          prog: partProg,
          front: frontUniforms(gl, partProg),
          seed: gl.getAttribLocation(partProg, "a_seed"),
          rect: uniform(gl, partProg, "u_rect"),
          viewport: uniform(gl, partProg, "u_viewport"),
          progress: uniform(gl, partProg, "u_progress"),
          dpr: uniform(gl, partProg, "u_dpr"),
          tex: gl.getUniformLocation(partProg, "u_tex"),
          cell: gl.getUniformLocation(partProg, "u_cell"),
          cellPx: gl.getUniformLocation(partProg, "u_cellPx"),
        }
      : null,
  };
  st.programs.set(style, built);
  return built;
}

type DissolveRun = {
  style: DissolveStyle;
  programs: StylePrograms;
  rect: RectLike;
  origin: DissolveOrigin | null;
  tex: WebGLTexture;
  seedBuf: WebGLBuffer | null;
  /** Particles in `seedBuf`. */
  count: number;
  /** Grid styles: cell size in css px (x, y); zero otherwise. */
  cellPx: [number, number];
  start: number;
  duration: number;
  /** Progress runs 1→0 (a reveal) instead of 0→1. */
  reverse: boolean;
  done: boolean;
  resolve: (ok: boolean) => void;
};

const _runs: DissolveRun[] = [];
let _raf = 0;

function seedBuffer(gl: WebGLRenderingContext, data: Float32Array): WebGLBuffer {
  const buf = gl.createBuffer() as WebGLBuffer;
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  return buf;
}

function setFront(gl: WebGLRenderingContext, loc: FrontUniforms, run: DissolveRun) {
  const o = run.origin;
  if (loc.radial) gl.uniform1f(loc.radial, o ? 1 : 0);
  if (loc.sweep) gl.uniform2f(loc.sweep, run.style.sweep[0], run.style.sweep[1]);
  if (loc.origin) gl.uniform2f(loc.origin, o?.u ?? 0, o?.v ?? 0);
  if (loc.px) gl.uniform2f(loc.px, run.rect.width, run.rect.height);
  if (loc.range) gl.uniform2f(loc.range, o?.near ?? 0, o?.far ?? 1);
}

function drawRun(
  st: DissolveStage,
  run: DissolveRun,
  p: number,
  vw: number,
  vh: number,
  dpr: number,
) {
  const { gl } = st;
  const { quad, part } = run.programs;
  const { left, top, width, height } = run.rect;

  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, run.tex);

  // 1. the dissolving window
  if (quad) drawQuad(st, run, quad, p, vw, vh);

  // 2. the particles
  if (!part || !run.seedBuf) return;
  gl.useProgram(part.prog);
  if (run.style.particleBlend === "additive") {
    gl.blendFunc(gl.ONE, gl.ONE); // colors are premultiplied
  } else {
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, run.seedBuf);
  gl.enableVertexAttribArray(part.seed);
  gl.vertexAttribPointer(part.seed, 4, gl.FLOAT, false, 0, 0);
  gl.uniform4f(part.rect, left, top, width, height);
  gl.uniform2f(part.viewport, vw, vh);
  gl.uniform1f(part.progress, p);
  gl.uniform1f(part.dpr, dpr);
  // Unit 0 holds the window texture.
  if (part.tex) gl.uniform1i(part.tex, 0);
  const [cw, ch] = run.cellPx;
  if (part.cell) gl.uniform2f(part.cell, cw / width, ch / height);
  if (part.cellPx) gl.uniform2f(part.cellPx, cw, ch);
  setFront(gl, part.front, run);
  gl.drawArrays(gl.POINTS, 0, run.count);
  gl.disableVertexAttribArray(part.seed);
}

function drawQuad(
  st: DissolveStage,
  run: DissolveRun,
  quad: NonNullable<StylePrograms["quad"]>,
  p: number,
  vw: number,
  vh: number,
) {
  const { gl } = st;
  const { width, height } = run.rect;
  gl.useProgram(quad.prog);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  const tilt = run.style.tilt;
  gl.bindBuffer(gl.ARRAY_BUFFER, st.quadClipBuf);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    quadCorners(run.rect, vw, vh, tilt ? tilt.degrees * p : 0, tilt?.perspective),
    gl.DYNAMIC_DRAW,
  );
  gl.enableVertexAttribArray(quad.clip);
  gl.vertexAttribPointer(quad.clip, 4, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, st.quadUvBuf);
  gl.enableVertexAttribArray(quad.uv);
  gl.vertexAttribPointer(quad.uv, 2, gl.FLOAT, false, 0, 0);
  gl.uniform1i(quad.tex, 0);
  if (quad.noise) {
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, st.noiseTex);
    gl.uniform1i(quad.noise, 1);
    gl.activeTexture(gl.TEXTURE0);
  }
  gl.uniform1f(quad.progress, p);
  setFront(gl, quad.front, run);
  // ~one noise tile per 190 screen px, so front detail reads the same on a
  // 200px dialog and a maximized editor.
  if (quad.noiseScale) gl.uniform2f(quad.noiseScale, width / 190, height / 190);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  gl.disableVertexAttribArray(quad.clip);
  gl.disableVertexAttribArray(quad.uv);
}

/** One composited frame of every in-flight run, each at its own progress. */
function renderAll(st: DissolveStage, now: number) {
  const { gl } = st;
  const { vw, vh, dpr } = sizeStage(st);
  gl.enable(gl.BLEND);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  for (const run of _runs) {
    const t = Math.min(1, (now - run.start) / run.duration);
    const eased = run.style.name === "fade" ? presenceEase(t) : t;
    const p = run.reverse ? 1 - eased : eased;
    try {
      drawRun(st, run, p, vw, vh, dpr);
    } catch (err) {
      console.warn(`[${run.style.name}] draw failed:`, (err as Error).message);
      run.done = true;
    }
    if (t >= 1) run.done = true;
  }
}

function tick(now: number) {
  _raf = 0;
  const st = _stage;
  if (!st) return;
  const { gl } = st;
  renderAll(st, now);

  for (let i = _runs.length - 1; i >= 0; i--) {
    const run = _runs[i] as DissolveRun;
    if (!run.done) continue;
    gl.deleteTexture(run.tex);
    if (run.seedBuf) gl.deleteBuffer(run.seedBuf);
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
 * Dissolve `snapshot` (a window's host bitmap) away over `rect`, in viewport
 * pixels, in the given style. With `origin` (the closing control's rect,
 * viewport px) the front spreads out from it; without, it sweeps along the
 * style's axis. `reverse` plays the style backwards — progress 1→0 — which
 * is how a window arrives with the fade's tilt. Resolves when the run ends.
 * Several windows can dissolve at once, in any mix of styles — they share
 * one overlay and one rAF loop.
 *
 * Returns false if there's no GL stage to draw on (or a style's shader won't
 * compile); the caller's ordinary close path is untouched either way.
 */
export function runDissolve(
  style: DissolveStyle,
  snapshot: HTMLCanvasElement,
  rect: RectLike,
  opts: { duration?: number; origin?: RectLike | null; reverse?: boolean } = {},
): Promise<boolean> {
  const st = stage();
  if (!st) return Promise.resolve(false);
  if (!(rect.width > 0) || !(rect.height > 0)) return Promise.resolve(false);
  let programs: StylePrograms;
  try {
    programs = programsFor(st, style);
  } catch (err) {
    console.warn(`[${style.name}] shader failed:`, (err as Error).message);
    return Promise.resolve(false);
  }

  let seeds: Float32Array | null = null;
  let cellPx: [number, number] = [0, 0];
  if (programs.part && style.grid) {
    const { cols, rows } = gridCells(rect, style.grid);
    seeds = gridSeeds(rect, cols, rows);
    cellPx = [rect.width / cols, rect.height / rows];
  } else if (programs.part) {
    seeds = randomSeeds(style.particles);
  }

  return new Promise<boolean>((resolve) => {
    const run: DissolveRun = {
      style,
      programs,
      rect,
      origin: dissolveOrigin(rect, opts.origin),
      tex: textureFromCanvas(st.gl, snapshot),
      seedBuf: seeds ? seedBuffer(st.gl, seeds) : null,
      count: seeds ? seeds.length / 4 : 0,
      cellPx,
      start: performance.now(),
      // Policy supplies the scaled duration when the global animation-speed
      // preference is active. Keeping the default here preserves the native
      // effect's historical timing for direct renderer callers.
      duration:
        opts.duration ??
        windowEffectsCompositor.animationDuration(style.baseDuration) ??
        style.baseDuration,
      reverse: !!opts.reverse,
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
