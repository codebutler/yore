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
  uniform float u_shade;
  void main() {
    vec4 c = texture2D(u_tex, v_uv);
    gl_FragColor = vec4(c.rgb * u_shade, c.a);
  }
`;

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error("cube shader: " + gl.getShaderInfoLog(sh));
  }
  return sh;
}

let _stage = null;
function stage() {
  if (_stage) return _stage;
  const canvas = document.createElement("canvas");
  canvas.className = "cb-cube-stage";
  canvas.style.cssText =
    "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:95000;display:none";
  document.body.appendChild(canvas);
  const gl = canvas.getContext("webgl", { alpha: false });
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT_SRC));
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG_SRC));
  gl.linkProgram(prog);
  gl.useProgram(prog);
  const loc = {
    clip: gl.getAttribLocation(prog, "a_clip"),
    uv: gl.getAttribLocation(prog, "a_uv"),
    shade: gl.getUniformLocation(prog, "u_shade"),
  };
  const clipBuf = gl.createBuffer();
  const uvBuf = gl.createBuffer();
  // Two triangles, UVs fixed (top-left origin to match canvas textures).
  const uv = new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]);
  gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
  gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
  _stage = { canvas, gl, prog, loc, clipBuf, uvBuf };
  return _stage;
}

function texFromCanvas(gl, src) {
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

function easeInOut(t) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

// Project a face quad (at base angle phi, cube rotated by A) into clip space.
function faceClip(phi, A, vw, vh) {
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
  const proj = corners.map(([lx, ly]) => {
    const x = lx * cb + d * sb;
    const z = -lx * sb + d * cb;
    const denom = camZ - z;
    const sx = vw / 2 + (x * focal) / denom;
    const sy = vh / 2 - (ly * focal) / denom;
    return [(sx / vw) * 2 - 1, 1 - (sy / vh) * 2];
  });
  // two triangles: 0,1,2  0,2,3
  const p = proj;
  return new Float32Array([...p[0], ...p[1], ...p[2], ...p[0], ...p[2], ...p[3]]);
}

function drawFaceWith(st, phi, A, tex, shade, vw, vh) {
  const { gl, loc } = st;
  gl.bindBuffer(gl.ARRAY_BUFFER, st.clipBuf);
  gl.bufferData(gl.ARRAY_BUFFER, faceClip(phi, A, vw, vh), gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(loc.clip);
  gl.vertexAttribPointer(loc.clip, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.uniform1f(loc.shade, shade);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
}

// Put the cube stage up immediately with the outgoing desktop drawn square-on,
// covering the live desktop so the caller can flip window visibility + capture
// the incoming face behind it without a flash. Pairs with runCube().
export function primeCube(fromCanvas) {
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

// Run the cube spin. Must follow primeCube(fromCanvas). `toCanvas` is the
// incoming desktop face; direction +1 next, −1 previous. Resolves when done.
export function runCube(toCanvas, direction = 1) {
  const st = stage();
  const { gl } = st;
  const { fromTex, vw, vh } = st._primed;
  const toTex = texFromCanvas(gl, toCanvas);

  // Outgoing face at φ=0; incoming face one quarter-turn away. Compiz
  // convention: going to the NEXT desktop (direction +1) rotates the cube so
  // the current face exits LEFT and the next enters from the RIGHT — i.e. the
  // incoming face starts on the +x (right) side (φ=+90°) and the cube turns by
  // −90°. direction −1 mirrors it (incoming from the left).
  const fromPhi = 0;
  const toPhi = (Math.PI / 2) * direction;
  const endA = (-Math.PI / 2) * direction;

  const duration = animDuration(BASE_DURATION);
  const start = performance.now();
  return new Promise((resolve) => {
    const drawFace = (phi, A, tex, shade) => drawFaceWith(st, phi, A, tex, shade, vw, vh);
    function frame(now) {
      const raw = Math.min(1, (now - start) / duration);
      const A = easeInOut(raw) * endA;

      gl.clearColor(0.05, 0.06, 0.09, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      // Shade each face by how square-on it is, so the turning cube reads as
      // 3D (faces angled away from the camera dim).
      const fromFront = Math.cos(A + fromPhi);
      const toFront = Math.cos(A + toPhi);
      const fromShade = 0.55 + 0.45 * Math.max(0, fromFront);
      const toShade = 0.55 + 0.45 * Math.max(0, toFront);
      // Painter's order: draw the face that is further from the camera (smaller
      // front-facing cosine) FIRST so the nearer face overlaps it correctly.
      if (toFront <= fromFront) {
        drawFace(toPhi, A, toTex, toShade);
        drawFace(fromPhi, A, fromTex, fromShade);
      } else {
        drawFace(fromPhi, A, fromTex, fromShade);
        drawFace(toPhi, A, toTex, toShade);
      }

      if (raw < 1) {
        requestAnimationFrame(frame);
      } else {
        st.canvas.style.display = "none";
        gl.deleteTexture(fromTex);
        gl.deleteTexture(toTex);
        st._primed = null;
        resolve();
      }
    }
    requestAnimationFrame(frame);
  });
}
