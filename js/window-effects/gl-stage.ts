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
 * used (genie 90000, cube 95000) — above every window, below nothing.
 */
export function createStage(
  className: string,
  zIndex: number,
  attrs: WebGLContextAttributes = { premultipliedAlpha: true, alpha: true },
): EffectStage {
  const canvas = document.createElement("canvas");
  canvas.className = className;
  canvas.style.cssText = `position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:${zIndex};display:none`;
  document.body.appendChild(canvas);
  const gl = canvas.getContext("webgl", attrs);
  if (!gl) throw new Error(`${className}: no webgl context`);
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
