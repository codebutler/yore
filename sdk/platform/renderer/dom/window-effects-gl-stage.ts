// Shared WebGL plumbing for the window effects (genie, cube, wobbly, burn).
//
// Every effect draws the same way: a fullscreen `position:fixed`,
// pointer-events:none canvas pinned above the desktop, one tiny shader
// program, and a texture uploaded from an html-in-canvas host bitmap. The
// per-effect part is the geometry and the shader; everything below is the
// identical boilerplate each of them used to carry its own copy of.
//
// Kept DOM-light: nothing here runs at import time, so the module is safe to
// pull into a `bun test` graph (nothing does today — the pure bits of the
// effects live in their own model modules).

export type EffectStage = {
  canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext;
};

/**
 * A fullscreen overlay canvas + its GL context. Starts `display:none`; the
 * effect flips it on for the duration of the animation.
 *
 * `zIndex` places the overlay in the same band scheme the effects already
 * used (genie 90000 so the minimize warp can land on a task button; cube
 * just above `--z-taskbar` so the overlay covers the hosted desktop, whose
 * faces already include that desktop's taskbar).
 *
 * **Returns null when WebGL is unavailable, and every caller must treat that
 * as "skip the effect".** Decoration is never load-bearing: a genie that
 * can't build its stage has to fall back to the FLIP, not throw a rejected
 * promise into the minimize path (which is exactly what
 * `Cannot read properties of null (reading 'createProgram')` was — a null
 * context cast to non-null, crashing one frame later and leaving the window
 * neither minimized nor animating).
 *
 * `onLost` fires if the context is lost, and the stage is torn down first, so
 * the effect can null its cache and rebuild on next use. This is NOT
 * hypothetical: Chrome caps a page at 16 live WebGL contexts and silently
 * **evicts the oldest** when a 17th is created (measured — creation keeps
 * succeeding, no null, just a "Too many active WebGL contexts" warning), and
 * the desktop hands contexts out freely to Machines, DOOM, ClassiCube and
 * chopper. A long-lived effect stage WILL eventually be the oldest.
 */
export function createStage(
  className: string,
  zIndex: number,
  attrs: WebGLContextAttributes = { premultipliedAlpha: true, alpha: true },
  onLost?: () => void,
): EffectStage | null {
  const canvas = document.createElement("canvas");
  canvas.className = className;
  canvas.style.cssText = `position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:${zIndex};display:none`;
  document.body.appendChild(canvas);
  const gl = canvas.getContext("webgl", attrs);
  if (!gl) {
    console.warn(`[fx] ${className}: no WebGL context — effect skipped`);
    canvas.remove();
    return null;
  }
  canvas.addEventListener("webglcontextlost", (e) => {
    // Programs, buffers and textures are all gone; rebuilding from scratch is
    // cheaper than restoring them, so don't preventDefault — just drop it.
    console.warn(`[fx] ${className}: WebGL context lost — rebuilding on next use`);
    e.preventDefault();
    canvas.remove();
    onLost?.();
  });
  return { canvas, gl };
}

function compileShader(gl: WebGLRenderingContext, type: number, src: string, label: string) {
  // createShader/createProgram only return null on a lost context; the
  // compile/link status checks below would fail in that state anyway.
  const sh = gl.createShader(type) as WebGLShader;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error(`${label} shader: ${gl.getShaderInfoLog(sh)}`);
  }
  return sh;
}

export function compileProgram(
  gl: WebGLRenderingContext,
  vertSrc: string,
  fragSrc: string,
  label: string,
): WebGLProgram {
  const prog = gl.createProgram() as WebGLProgram;
  gl.attachShader(prog, compileShader(gl, gl.VERTEX_SHADER, vertSrc, label));
  gl.attachShader(prog, compileShader(gl, gl.FRAGMENT_SHADER, fragSrc, label));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(`${label} program: ${gl.getProgramInfoLog(prog)}`);
  }
  return prog;
}

export function uniform(
  gl: WebGLRenderingContext,
  prog: WebGLProgram,
  name: string,
): WebGLUniformLocation {
  const loc = gl.getUniformLocation(prog, name);
  if (!loc) throw new Error(`uniform ${name} not found`);
  return loc;
}

/**
 * Resize the drawing buffer to the viewport at DPR and set the GL viewport.
 * A no-op when it already matches — assigning `canvas.width` reallocates (and
 * clears) the buffer, so a per-frame caller must not do it unconditionally.
 */
export function sizeStage(stage: EffectStage) {
  const dpr = window.devicePixelRatio || 1;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.ceil(vw * dpr);
  const h = Math.ceil(vh * dpr);
  if (stage.canvas.width !== w || stage.canvas.height !== h) {
    stage.canvas.width = w;
    stage.canvas.height = h;
    stage.gl.viewport(0, 0, w, h);
  }
  return { vw, vh, dpr };
}

/**
 * Hide a finished stage AND drop its drawing buffer.
 *
 * Hiding alone keeps the allocation: a fullscreen stage at device resolution
 * is `viewport × dpr × 4` bytes — on a Retina laptop that is ~120 MB EACH, and
 * genie / cube / wobbly / burn each hold their own. Four effects used once in
 * a session pinned half a gigabyte of GPU memory behind `display: none` for
 * the rest of the session. Resizing to 1×1 frees it while keeping the context,
 * program and buffers warm; the next run's `sizeStage` reallocates, which is
 * the same cost the first run already pays.
 */
export function releaseStage(stage: EffectStage) {
  stage.canvas.style.display = "none";
  stage.canvas.width = 1;
  stage.canvas.height = 1;
}

/**
 * Upload a 2D canvas (an html-in-canvas host bitmap, or a generated noise
 * tile) as an RGBA texture. `flipY` stays false for host bitmaps: they are
 * already top-row-first and our meshes put v=0 at the top edge.
 */
export function textureFromCanvas(
  gl: WebGLRenderingContext,
  src: TexImageSource,
  opts: { premultiply?: boolean; wrap?: number } = {},
): WebGLTexture {
  const tex = gl.createTexture() as WebGLTexture;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, opts.premultiply !== false);
  const wrap = opts.wrap ?? gl.CLAMP_TO_EDGE;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
  return tex;
}

/** Re-upload into an existing texture (live wobbly frames). */
export function updateTexture(
  gl: WebGLRenderingContext,
  tex: WebGLTexture,
  src: TexImageSource,
  premultiply = true,
) {
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
}
