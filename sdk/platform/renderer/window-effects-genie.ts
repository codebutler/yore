// Genie minimize/restore — the macOS "suck into the dock" warp.
//
// CSS transforms are affine, so they can only ever do the FLIP shrink that
// window-actions.js falls back to. A real genie is a NON-affine mesh warp:
// the window funnels into a thin neck as it pours into the taskbar button.
// We get the pixels via the platform compositor (drawElementImage) and deform them
// on a textured WebGL mesh whose vertices are recomputed every frame.
//
// Geometry: the window is a (COLS × ROWS) grid in normalized (u,v) space
// (u: 0→1 left→right, v: 0→1 top→bottom). A per-row "phase" makes the bottom
// rows reach the dock target first while the top trails behind — that lag IS
// the stretched neck. Each column simultaneously converges onto the target's
// narrow horizontal span, giving the pinch. Output vertices are mapped from
// screen pixels into clip space against a full-viewport overlay canvas.

import { createStage, releaseStage } from "./window-effects-gl-stage.ts";
import { windowEffectsCompositor } from "../compositor.ts";

const COLS = 16;
const ROWS = 48;
const SPREAD = 0.65; // how much the bottom leads the top (the neck length)
export const BASE_DURATION = 480;

const VERT_SRC = `
  attribute vec2 a_clip;
  attribute vec2 a_uv;
  varying vec2 v_uv;
  void main() {
    v_uv = a_uv;
    gl_Position = vec4(a_clip, 0.0, 1.0);
  }
`;

const FRAG_SRC = `
  precision mediump float;
  varying vec2 v_uv;
  uniform sampler2D u_tex;
  uniform float u_alpha;
  void main() {
    vec4 c = texture2D(u_tex, v_uv);
    gl_FragColor = vec4(c.rgb, c.a * u_alpha);
  }
`;

function compile(gl: WebGLRenderingContext, type: number, src: string) {
  // createShader only returns null on a lost context — the throw below
  // would fire on the compile-status check in that state anyway.
  const sh = gl.createShader(type) as WebGLShader;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error("genie shader: " + gl.getShaderInfoLog(sh));
  }
  return sh;
}

// Lazily-built singleton GL overlay shared across all genie animations.
interface GenieStage {
  canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext;
  prog: WebGLProgram;
  loc: { clip: number; uv: number; alpha: WebGLUniformLocation };
  clipBuf: WebGLBuffer;
  uvBuf: WebGLBuffer;
  idxBuf: WebGLBuffer;
  idxCount: number;
  uvs: Float32Array;
}
let _stage: GenieStage | null = null;
/** Null when WebGL is unavailable — `runGenie` then bails to the FLIP. */
function stage(): GenieStage | null {
  if (_stage) return _stage;
  const base = createStage(
    "yore-genie-stage",
    90000,
    { premultipliedAlpha: true, alpha: true },
    () => {
      _stage = null;
    },
  );
  if (!base) return null;
  const { canvas, gl } = base;
  // The null branches of createProgram/createBuffer/getUniformLocation only
  // fire on a lost context; the original untyped code proceeded regardless,
  // so keep that behavior with plain casts.
  const prog = gl.createProgram() as WebGLProgram;
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT_SRC));
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG_SRC));
  gl.linkProgram(prog);
  gl.useProgram(prog);

  const loc = {
    clip: gl.getAttribLocation(prog, "a_clip"),
    uv: gl.getAttribLocation(prog, "a_uv"),
    alpha: gl.getUniformLocation(prog, "u_alpha") as WebGLUniformLocation,
  };
  const clipBuf = gl.createBuffer() as WebGLBuffer;
  const uvBuf = gl.createBuffer() as WebGLBuffer;
  const idxBuf = gl.createBuffer() as WebGLBuffer;

  // UVs + index buffer are static; only clip-space positions change per frame.
  const uvs = new Float32Array((COLS + 1) * (ROWS + 1) * 2);
  let k = 0;
  for (let r = 0; r <= ROWS; r++) {
    for (let c = 0; c <= COLS; c++) {
      uvs[k++] = c / COLS;
      uvs[k++] = r / ROWS;
    }
  }
  const idx: number[] = [];
  const stride = COLS + 1;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const a = r * stride + c;
      const b = a + 1;
      const d = a + stride;
      const e = d + 1;
      idx.push(a, b, d, b, e, d);
    }
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
  gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  _stage = { canvas, gl, prog, loc, clipBuf, uvBuf, idxBuf, idxCount: idx.length, uvs };
  return _stage;
}

// The rect shape both endpoints use — viewport coordinates. Either endpoint
// may instead be a zero-arg function returning one (re-read each frame so it
// can track a moving element — see runGenie's doc comment).
type RectLike = { left: number; top: number; width: number; height: number };
function isRectFn(value: RectLike | (() => RectLike)): value is () => RectLike {
  return typeof value === "function";
}

interface RunGenieOpts {
  /** The window's own rect (or a live-tracking function of it). */
  rect?: RectLike | (() => RectLike);
  /** Pre-captured window texture (see window-actions' genieMinimize). */
  snapshot?: { canvas: HTMLCanvasElement } | null;
  /** Overrides animDuration(BASE_DURATION). */
  duration?: number;
  /** Which edge leads into the neck: "bottom" (default) | "top". */
  neck?: string;
  onPrimed?: () => void;
  /**
   * Called every drawn frame with linear progress `raw`∈[0,1], *before*
   * live rects are read. A concurrent slide (sheet parent) must move here
   * so the mesh and the parent share one clock and land on the same frame.
   */
  onFrame?: (raw: number) => void;
  /**
   * Pin endpoints before the final overlay redraw (e.g. sheet land). Runs
   * before `onFinish`; the mesh is then redrawn at progress=1 so the overlay
   * matches post-pin geometry.
   */
  onBeforeFinish?: () => void | Promise<void>;
  /** Reveal the live window under the overlay. May return a Promise. */
  onFinish?: () => void | Promise<void>;
}

function easeInOut(t: number) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

// Build clip-space vertex positions for genie progress p∈[0,1]. `topLead` flips
// which edge leads into the neck: the dock is BELOW a minimized window so the
// bottom leads (default); a sheet's parent is ABOVE it, so the top must lead or
// the mesh folds back over itself.
function buildPositions(
  out: Float32Array,
  winRect: RectLike,
  targetRect: RectLike,
  p: number,
  vw: number,
  vh: number,
  topLead: boolean,
) {
  const wx0 = winRect.left;
  const wy0 = winRect.top;
  const ww = winRect.width;
  const wh = winRect.height;
  // Target = the narrow dock/task-button footprint the window pours into.
  // Converge onto the NEAR edge of that footprint (not its center):
  //   • minimize into a dock BELOW → top of the task button
  //   • sheet pouring UP into a parent → bottom of the neck strip
  // Using the center left the minimize neck half a button-height too low.
  const tx0 = targetRect.left;
  const tw = targetRect.width;
  const ty = topLead ? targetRect.top + targetRect.height : targetRect.top;

  let k = 0;
  for (let r = 0; r <= ROWS; r++) {
    const v = r / ROWS;
    // The leading edge reaches the target first; the trailing edge lags by up to
    // SPREAD (that lag is the stretched neck). Bottom leads by default; top leads
    // when topLead is set.
    const lag = topLead ? v : 1 - v;
    const phase = Math.min(1, Math.max(0, p * (1 + SPREAD) - lag * SPREAD));
    const t = easeInOut(phase);
    const rowY = wy0 + v * wh;
    for (let c = 0; c <= COLS; c++) {
      const u = c / COLS;
      const winX = wx0 + u * ww;
      const tgtX = tx0 + u * tw;
      const x = winX + (tgtX - winX) * t;
      const y = rowY + (ty - rowY) * t;
      // pixel → clip space
      out[k++] = (x / vw) * 2 - 1;
      out[k++] = 1 - (y / vh) * 2;
    }
  }
}

// Run the genie. `direction` is "minimize" (window→dock) or "restore"
// (dock→window). Resolves when the animation completes.
//
// `targetRect` and `opts.rect` (the window rect) may each be either a plain
// rect OR a zero-arg function returning one — pass functions when an endpoint
// must TRACK a moving element across the animation (e.g. a sheet warping out of
// a window that is sliding at the same time). `opts.duration` overrides the
// default (animDuration(BASE_DURATION)) so a caller can match another
// concurrent animation's duration exactly. `opts.neck` ("bottom" default |
// "top") picks which edge leads into the neck — "top" when the target sits
// ABOVE the window (a sheet pouring up into its parent) so the mesh doesn't fold.
//
// To avoid any flicker, the FIRST frame is drawn synchronously and the
// overlay is up before this returns control via `opts.onPrimed()` — the caller
// hides the live window there, so the overlay covers it with no gap. At the
// end `opts.onFinish()` fires while the overlay still shows the final frame, so
// the caller can reveal the live window before the overlay is torn down.
export async function runGenie(
  win: HTMLElement,
  targetRect: RectLike | (() => RectLike),
  direction = "minimize",
  opts: RunGenieOpts = {},
) {
  const winRectFn = opts.rect && isRectFn(opts.rect) ? opts.rect : null;
  const tgtFn = isRectFn(targetRect) ? targetRect : null;
  const staticTarget = typeof targetRect === "function" ? targetRect() : targetRect;
  // When `rect` isn't a function the ternary already excluded it, but TS
  // can't see that through the winRectFn indirection — hence the cast.
  const requestedRect = opts.rect;
  const winRect = requestedRect
    ? typeof requestedRect === "function"
      ? requestedRect()
      : requestedRect
    : undefined;
  if (!winRect) return false;
  const winRectValue: RectLike = winRect;
  const cap = opts.snapshot;
  if (!cap) return false;

  const st = stage();
  if (!st) return false;
  // Destructured up front: `drawAt` below is a hoisted function declaration,
  // so TS can't carry the null-narrowing of `st` into it.
  const { gl, loc, clipBuf, idxCount } = st;
  const dpr = window.devicePixelRatio || 1;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  st.canvas.width = Math.ceil(vw * dpr);
  st.canvas.height = Math.ceil(vh * dpr);
  st.canvas.style.display = "block";
  gl.viewport(0, 0, st.canvas.width, st.canvas.height);

  // Upload the window snapshot as the mesh texture.
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  // The capture canvas is already top-row-first; our UV v=0 maps to the top
  // vertex, so no flip — flipping would render the window upside down.
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cap.canvas);

  const positions = new Float32Array((COLS + 1) * (ROWS + 1) * 2);

  // Static UV attribute.
  gl.bindBuffer(gl.ARRAY_BUFFER, st.uvBuf);
  gl.enableVertexAttribArray(loc.uv);
  gl.vertexAttribPointer(loc.uv, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, st.idxBuf);

  // Draw a single frame at progress `raw` (0→1 through the animation). The
  // window/target rects are re-read each frame when given as functions, so an
  // endpoint can track a moving element.
  const topLead = opts.neck === "top";
  function drawAt(raw: number) {
    try {
      opts.onFrame?.(raw);
    } catch {
      /* caller handles */
    }
    const p = direction === "restore" ? 1 - raw : raw;
    const wr = winRectFn ? winRectFn() : winRectValue;
    const tr = tgtFn ? tgtFn() : staticTarget;
    buildPositions(positions, wr, tr, p, vw, vh, topLead);
    gl.bindBuffer(gl.ARRAY_BUFFER, clipBuf);
    gl.bufferData(gl.ARRAY_BUFFER, positions, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(loc.clip);
    gl.vertexAttribPointer(loc.clip, 2, gl.FLOAT, false, 0, 0);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(loc.alpha, 1.0);
    gl.drawElements(gl.TRIANGLES, idxCount, gl.UNSIGNED_SHORT, 0);
  }

  // Scale the duration at start time (so Shift-held / cbAnim.set apply to this
  // run); the in-flight animation keeps the same duration throughout. A caller
  // can override (e.g. to match a concurrent slide) via opts.duration.
  //
  // Stamp `start` BEFORE onPrimed so a concurrent slide kicked from onPrimed
  // can share this clock. Prefer `onFrame(raw)` for anything that must land
  // on the same frame as the mesh (sheet parent slide): two rAF loops with
  // two performance.now() starts always drift, even when the stamp is first.
  const duration =
    opts.duration ?? windowEffectsCompositor.animationDuration(BASE_DURATION) ?? BASE_DURATION;
  const start = performance.now();

  // Paint the opening frame NOW (synchronously) so the overlay is already
  // covering before the caller hides the live window — no blink either way.
  // Guard: a thrown draw (bad rects / lost GL context) must not leave the
  // caller awaiting a Promise that never resolves — sheet open would stick
  // on visibility:hidden until something else reveals it.
  try {
    drawAt(0);
  } catch {
    gl.deleteTexture(tex);
    releaseStage(st);
    return false;
  }
  opts.onPrimed?.();

  return new Promise((resolve) => {
    const tearDown = (ok: boolean) => {
      gl.deleteTexture(tex);
      releaseStage(st);
      resolve(ok);
    };
    // Reveal (onFinish) while the overlay still shows the final frame, then
    // wait for paints + one rAF before tearing down — dropping the overlay
    // in the same turn as unskip left a frame where the screen bitmap had
    // not yet drawn the live host (reads as a position jump at handoff).
    const finish = (ok: boolean) => {
      void (async () => {
        // 1) Pin endpoints (sheet open lands parent+sheet on the final rect).
        try {
          await opts.onBeforeFinish?.();
        } catch {
          /* caller handles */
        }
        // 2) Redraw final frame at post-pin geometry so overlay == live.
        if (ok) {
          try {
            drawAt(1);
          } catch {
            /* keep going */
          }
        }
        // 3) Reveal live host under the overlay; wait for paints.
        try {
          await opts.onFinish?.();
        } catch {
          /* caller handles */
        }
        await new Promise<void>((r) => requestAnimationFrame(() => r()));
        tearDown(ok);
      })();
    };
    function frame(now: number) {
      const raw = Math.min(1, (now - start) / duration);
      try {
        drawAt(raw);
      } catch {
        finish(false);
        return;
      }
      if (raw < 1) {
        requestAnimationFrame(frame);
      } else {
        finish(true);
      }
    }
    requestAnimationFrame(frame);
  });
}
