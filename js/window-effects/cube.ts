// Compiz desktop cube — the 3D rotating-cube workspace switch.
//
// Two desktop faces (the one you're leaving + the one you're entering) are
// textured onto adjacent faces of a cube and spun 90° about the vertical
// axis, against a dark void. The face textures come from js/virtual-desktops.js
// (wallpaper canvas composited under a drawElementImage capture of cb-desktop),
// so this module only does the WebGL projection + animation.
//
// Geometry: a face is a quad in cube-local space (x∈[-W/2,W/2], y∈[-H/2,H/2],
// z=d where d=W/2 so four faces close a cube). Face f sits at base angle φ_f;
// the whole cube rotates by A. A point rotates about y by β=A+φ_f, then a
// pinhole projection maps it to the overlay. direction +1 spins toward the
// next desktop, −1 toward the previous.

import { animDuration } from "../anim-speed.js";

const BASE_DURATION = 820;

const VERT_SRC = `
  attribute vec3 a_clip;
  attribute vec2 a_uv;
  varying vec2 v_uv;
  void main() {
    v_uv = a_uv;
    // a_clip is (ndcX*w, ndcY*w, w): GL divides xy by w, restoring the NDC
    // position AND interpolating the texture perspective-correctly (no affine
    // texture "swim" on the angled faces).
    gl_Position = vec4(a_clip.xy, 0.0, a_clip.z);
  }
`;

const FRAG_SRC = `
  precision mediump float;
  varying vec2 v_uv;
  uniform sampler2D u_tex;
  uniform float u_shade;
  void main() {
    vec4 c = texture2D(u_tex, v_uv);
    gl_FragColor = vec4(c.rgb * u_shade, c.a);
  }
`;

function compile(gl: WebGLRenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error("cube shader: createShader failed");
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error("cube shader: " + gl.getShaderInfoLog(sh));
  }
  return sh;
}

type CubeStage = {
  canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext;
  prog: WebGLProgram;
  loc: { clip: number; uv: number; shade: WebGLUniformLocation };
  clipBuf: WebGLBuffer;
  uvBuf: WebGLBuffer;
  _primed?: { fromTex: WebGLTexture; vw: number; vh: number } | null;
};

let _stage: CubeStage | null = null;
function stage(): CubeStage {
  if (_stage) return _stage;
  const canvas = document.createElement("canvas");
  canvas.className = "cb-cube-stage";
  canvas.style.cssText =
    "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:95000;display:none";
  document.body.appendChild(canvas);
  const gl = canvas.getContext("webgl", { alpha: false });
  if (!gl) throw new Error("cube stage: no webgl context");
  const prog = gl.createProgram();
  if (!prog) throw new Error("cube stage: createProgram failed");
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT_SRC));
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG_SRC));
  gl.linkProgram(prog);
  gl.useProgram(prog);
  const shadeLoc = gl.getUniformLocation(prog, "u_shade");
  if (!shadeLoc) throw new Error("cube stage: u_shade uniform not found");
  const loc = {
    clip: gl.getAttribLocation(prog, "a_clip"),
    uv: gl.getAttribLocation(prog, "a_uv"),
    shade: shadeLoc,
  };
  const clipBuf = gl.createBuffer();
  const uvBuf = gl.createBuffer();
  if (!clipBuf || !uvBuf) throw new Error("cube stage: createBuffer failed");
  // Two triangles, UVs fixed (top-left origin to match canvas textures).
  const uv = new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]);
  gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
  gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
  _stage = { canvas, gl, prog, loc, clipBuf, uvBuf };
  return _stage;
}

function texFromCanvas(
  gl: {
    createTexture: () => any;
    bindTexture: (arg0: any, arg1: any) => void;
    TEXTURE_2D: any;
    pixelStorei: (arg0: any, arg1: boolean) => void;
    UNPACK_FLIP_Y_WEBGL: any;
    texParameteri: (arg0: any, arg1: any, arg2: any) => void;
    TEXTURE_MIN_FILTER: any;
    LINEAR: any;
    TEXTURE_MAG_FILTER: any;
    TEXTURE_WRAP_S: any;
    CLAMP_TO_EDGE: any;
    TEXTURE_WRAP_T: any;
    texImage2D: (arg0: any, arg1: number, arg2: any, arg3: any, arg4: any, arg5: any) => void;
    RGBA: any;
    UNSIGNED_BYTE: any;
  },
  src: HTMLCanvasElement,
) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
  return tex;
}

function easeInOut(t: number) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

// Project a face quad (at base angle phi, cube rotated by A) into clip space.
function faceClip(phi: any, A: any, vw: number, vh: number) {
  const W = vw;
  const H = vh;
  const d = W / 2;
  const focal = W; // moderate perspective
  const camZ = focal + d;
  const beta = A + phi;
  const cb = Math.cos(beta);
  const sb = Math.sin(beta);
  // quad corners (lx, ly) top-left, top-right, bottom-right, bottom-left
  const corners = [
    [-W / 2, H / 2],
    [W / 2, H / 2],
    [W / 2, -H / 2],
    [-W / 2, -H / 2],
  ];
  // Each corner → (ndcX*w, ndcY*w, w) so the GPU does the perspective divide
  // and interpolates the texture perspective-correctly across the quad.
  const proj = corners.map(([lx, ly]) => {
    const x = lx * cb + d * sb;
    const z = -lx * sb + d * cb;
    const w = camZ - z;
    const sx = vw / 2 + (x * focal) / w;
    const sy = vh / 2 - (ly * focal) / w;
    const ndcX = (sx / vw) * 2 - 1;
    const ndcY = 1 - (sy / vh) * 2;
    return [ndcX * w, ndcY * w, w];
  });
  // two triangles: 0,1,2  0,2,3
  const p = proj;
  return new Float32Array([...p[0], ...p[1], ...p[2], ...p[0], ...p[2], ...p[3]]);
}

function drawFaceWith(
  st: { clipBuf?: any; gl?: any; loc?: any },
  phi: number,
  A: number,
  tex: any,
  shade: number,
  vw: number,
  vh: number,
) {
  const { gl, loc } = st;
  gl.bindBuffer(gl.ARRAY_BUFFER, st.clipBuf);
  gl.bufferData(gl.ARRAY_BUFFER, faceClip(phi, A, vw, vh), gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(loc.clip);
  gl.vertexAttribPointer(loc.clip, 3, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.uniform1f(loc.shade, shade);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
}

// Pre-build the WebGL stage AND run one throwaway draw so the first real spin
// doesn't stall a frame paying the context-create / shader-compile / first-draw
// JIT cost. Call once, ahead of time (off-screen, instantly hidden).
export function warmCube() {
  const st = stage();
  const { gl, loc } = st;
  const prev = st.canvas.style.display;
  // Tiny off-screen draw exercising the whole path (texture upload + buffers +
  // shader) without flashing anything: keep the stage hidden the whole time.
  st.canvas.width = 4;
  st.canvas.height = 4;
  gl.viewport(0, 0, 4, 4);
  const tmp = document.createElement("canvas");
  tmp.width = 2;
  tmp.height = 2;
  const tex = texFromCanvas(gl, tmp);
  gl.bindBuffer(gl.ARRAY_BUFFER, st.uvBuf);
  gl.enableVertexAttribArray(loc.uv);
  gl.vertexAttribPointer(loc.uv, 2, gl.FLOAT, false, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  drawFaceWith(st, 0, 0, tex, 1, 4, 4);
  gl.finish();
  gl.deleteTexture(tex);
  st.canvas.style.display = prev || "none";
}

// Put the cube stage up immediately with the outgoing desktop drawn square-on,
// covering the live desktop so the caller can flip window visibility + capture
// the incoming face behind it without a flash. Pairs with runCube().
export function primeCube(fromCanvas: any) {
  const st = stage();
  const { gl, loc } = st;
  const dpr = window.devicePixelRatio || 1;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  st.canvas.width = Math.ceil(vw * dpr);
  st.canvas.height = Math.ceil(vh * dpr);
  st.canvas.style.display = "block";
  gl.viewport(0, 0, st.canvas.width, st.canvas.height);
  gl.bindBuffer(gl.ARRAY_BUFFER, st.uvBuf);
  gl.enableVertexAttribArray(loc.uv);
  gl.vertexAttribPointer(loc.uv, 2, gl.FLOAT, false, 0, 0);
  const fromTex = texFromCanvas(gl, fromCanvas);
  gl.clearColor(0.05, 0.06, 0.09, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  drawFaceWith(st, 0, 0, fromTex, 1, vw, vh);
  st._primed = { fromTex, vw, vh };
}

// Run the cube spin. Must follow primeCube(fromCanvas).
//
// `faces` is the ordered list of desktops swept through, each
// `{ canvas, phi }` — the outgoing desktop at φ=0, then one entry per quarter
// turn along the path (φ = ±90°, ±180°, …). `steps` is the signed number of
// quarter turns (±1 single, ±2 passes one desktop in the middle, …). Compiz
// convention: next desktop (steps +1) turns the cube by −90° so the current
// face exits left and the next enters from the right.
export function runCube(faces: any[], steps = 1): Promise<void> {
  const st = stage();
  const { gl, loc } = st;
  if (!st._primed) throw new Error("runCube: must follow primeCube()");
  const { fromTex, vw, vh } = st._primed;

  // Upload every face texture. (The prime's fromTex was just the cover.)
  const items: { phi: number; tex: WebGLTexture }[] = faces.map((f: { phi: any; canvas: any }) => ({
    phi: f.phi,
    tex: texFromCanvas(gl, f.canvas),
  }));
  const endA = (-Math.PI / 2) * steps;

  // Keep the angular speed constant: a 2-turn sweep takes ~twice as long.
  const duration = animDuration(BASE_DURATION) * Math.max(1, Math.abs(steps));
  const start = performance.now();

  // Make sure the static UV attribute is bound for this run.
  gl.bindBuffer(gl.ARRAY_BUFFER, st.uvBuf);
  gl.enableVertexAttribArray(loc.uv);
  gl.vertexAttribPointer(loc.uv, 2, gl.FLOAT, false, 0, 0);

  return new Promise<void>((resolve) => {
    function frame(now: number) {
      const raw = Math.min(1, (now - start) / duration);
      const A = easeInOut(raw) * endA;

      gl.clearColor(0.05, 0.06, 0.09, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      // Draw only the camera-facing faces, back-to-front (painter's order), so
      // the nearer face overlaps the one behind it at the convex edge.
      const visible = items
        .map((it) => ({ ...it, front: Math.cos(A + it.phi) }))
        .filter((it) => it.front > 0.001)
        .sort((a, b) => a.front - b.front);
      for (const it of visible) {
        const shade = 0.55 + 0.45 * it.front;
        drawFaceWith(st, it.phi, A, it.tex, shade, vw, vh);
      }

      if (raw < 1) {
        requestAnimationFrame(frame);
      } else {
        st.canvas.style.display = "none";
        for (const it of items) gl.deleteTexture(it.tex);
        gl.deleteTexture(fromTex);
        st._primed = null;
        resolve();
      }
    }
    requestAnimationFrame(frame);
  });
}
