// Teapot render worker — owns the transferred OffscreenCanvas, a WebGL
// context, the tessellated Utah teapot, and the animation loop, so the desktop
// main thread never touches GL (.claude/rules/workers.md).
//
// Protocol (postMessage):
//   →  { type: "init", canvas, width, height, dpr, displayPaced }   start rendering
//   →  { type: "resize", width, height, dpr }          CSS box changed
//   →  { type: "orbit", dx, dy }                        drag delta in CSS px
//   →  { type: "run", running }                         pause/resume the loop
//   →  { type: "frame-due" }                            frame callback: draw the next one
//   ←  { type: "frame" }                                a frame was drawn (commit)
//
// When the surface is display-paced (a compositing renderer shows it), the
// display runs the loop, Wayland-style: every drawn frame is committed with a
// "frame" message and the next is drawn only on "frame-due". A worker on its
// own clock commits twice in some display frames and never in others.
// Otherwise the browser presents the frames itself, and the worker keeps its
// own requestAnimationFrame so a stalled main thread cannot stop the pot.
//   ←  { type: "error", message }                       WebGL unavailable

import { buildTeapot } from "./teapot-geometry.ts";

interface InitMessage {
  readonly type: "init";
  readonly canvas: OffscreenCanvas;
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
  readonly displayPaced: boolean;
}
interface ResizeMessage {
  readonly type: "resize";
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
}
interface OrbitMessage {
  readonly type: "orbit";
  readonly dx: number;
  readonly dy: number;
}
interface RunMessage {
  readonly type: "run";
  readonly running: boolean;
}
interface FrameDueMessage {
  readonly type: "frame-due";
}
type InMessage = InitMessage | ResizeMessage | OrbitMessage | RunMessage | FrameDueMessage;

// tsc types `self` as Window in this unit — narrow to the worker surface used.
const scope = self as unknown as {
  onmessage: ((ev: MessageEvent<InMessage>) => void) | null;
  postMessage(message: { type: "error"; message: string } | { type: "frame" }): void;
};

const VERTEX_SHADER = `
attribute vec3 aPosition;
attribute vec3 aNormal;
uniform mat4 uModelView;
uniform mat4 uProjection;
uniform mat3 uNormalMatrix;
varying vec3 vNormal;
varying vec3 vPosition;
void main() {
  vec4 eye = uModelView * vec4(aPosition, 1.0);
  vPosition = eye.xyz;
  vNormal = uNormalMatrix * aNormal;
  gl_Position = uProjection * eye;
}`;

// Blinn-Phong with a key light and a cool fill. Newell's patch table is not
// consistently wound, so culling is off and the normal is flipped by facing
// instead — every patch shades as if its normal pointed outward.
const FRAGMENT_SHADER = `
precision mediump float;
varying vec3 vNormal;
varying vec3 vPosition;
uniform vec3 uColor;
void main() {
  vec3 n = normalize(vNormal);
  if (!gl_FrontFacing) n = -n;
  vec3 v = normalize(-vPosition);
  vec3 keyDir = normalize(vec3(0.6, 0.9, 0.8));
  vec3 fillDir = normalize(vec3(-0.7, 0.2, 0.4));
  float key = max(dot(n, keyDir), 0.0);
  float fill = max(dot(n, fillDir), 0.0) * 0.35;
  vec3 h = normalize(keyDir + v);
  float spec = pow(max(dot(n, h), 0.0), 48.0) * 0.6;
  vec3 color = uColor * (0.18 + key * 0.85 + fill) + vec3(spec);
  gl_FragColor = vec4(color, 1.0);
}`;

// Column-major 4×4 helpers — enough for one perspective camera + turntable.
function perspective(fovY: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovY / 2);
  const nf = 1 / (near - far);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) * nf;
  m[11] = -1;
  m[14] = 2 * far * near * nf;
  return m;
}

function multiply(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = s;
    }
  }
  return out;
}

function rotationX(angle: number): Float32Array {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]);
}
function rotationZ(angle: number): Float32Array {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}
function translation(x: number, y: number, z: number): Float32Array {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
}

/** Upper-left 3×3 of a rotation-only modelview is its own normal matrix. */
function normalMatrix(m: Float32Array): Float32Array {
  return new Float32Array([m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]]);
}

interface Renderer {
  gl: WebGLRenderingContext;
  canvas: OffscreenCanvas;
  indexCount: number;
  uModelView: WebGLUniformLocation;
  uProjection: WebGLUniformLocation;
  uNormalMatrix: WebGLUniformLocation;
}

let renderer: Renderer | null = null;
let running = true;
let displayPaced = false;
let rafId = 0;
let spin = 0; // turntable angle, radians, advances every frame
let yaw = 0; // user drag offset around the vertical axis
let pitch = 0.35; // user tilt, radians (positive = looking down at the lid)
let lastFrame = 0;
const SPIN_RATE = 0.6; // rad/s
const DRAG_RATE = 0.01; // rad per CSS px

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("createShader failed");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader) || "shader compile failed");
  }
  return shader;
}

function init(msg: InitMessage): void {
  const gl = msg.canvas.getContext("webgl", { antialias: true, alpha: false });
  if (!gl) {
    scope.postMessage({ type: "error", message: "WebGL is not available in this browser." });
    return;
  }
  const program = gl.createProgram();
  if (!program) throw new Error("createProgram failed");
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) || "program link failed");
  }
  gl.useProgram(program);

  const mesh = buildTeapot(12);
  const bind = (name: string, data: Float32Array) => {
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
  };
  bind("aPosition", mesh.positions);
  bind("aNormal", mesh.normals);
  const indexBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);

  const uniform = (name: string) => {
    const loc = gl.getUniformLocation(program, name);
    if (!loc) throw new Error(`missing uniform ${name}`);
    return loc;
  };
  // The classic SGI demo ceramic: a warm terracotta.
  gl.uniform3f(uniform("uColor"), 0.85, 0.42, 0.28);
  gl.enable(gl.DEPTH_TEST);
  gl.disable(gl.CULL_FACE);
  gl.clearColor(0, 0, 0, 1);

  renderer = {
    gl,
    canvas: msg.canvas,
    indexCount: mesh.indices.length,
    uModelView: uniform("uModelView"),
    uProjection: uniform("uProjection"),
    uNormalMatrix: uniform("uNormalMatrix"),
  };
  displayPaced = msg.displayPaced;
  resize(msg);
  lastFrame = performance.now();
  frame(lastFrame); // display-paced: the first commit starts the callback chain
}

function resize(msg: { width: number; height: number; dpr: number }): void {
  if (!renderer) return;
  const w = Math.max(1, Math.round(msg.width * msg.dpr));
  const h = Math.max(1, Math.round(msg.height * msg.dpr));
  if (renderer.canvas.width !== w || renderer.canvas.height !== h) {
    renderer.canvas.width = w;
    renderer.canvas.height = h;
  }
  renderer.gl.viewport(0, 0, w, h);
  if (!running) frame(performance.now());
}

/** Self-paced only: a display-paced pot waits for its frame callback. */
function schedule(): void {
  if (displayPaced || rafId || !running || !renderer) return;
  rafId = requestAnimationFrame(frame);
}

function frame(now: number): void {
  rafId = 0;
  if (!renderer) return;
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  if (running) spin += dt * SPIN_RATE;

  const { gl, canvas } = renderer;
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  const aspect = canvas.width / canvas.height;
  const projection = perspective(Math.PI / 5, aspect, 1, 40);
  // Newell's data is z-up with the pot centered near z≈1.5; lay it down into
  // GL's y-up frame (rotate -90° about x), then tilt and turn.
  let modelView = translation(0, 0, -11.5);
  modelView = multiply(modelView, rotationX(pitch));
  modelView = multiply(modelView, rotationX(-Math.PI / 2));
  modelView = multiply(modelView, rotationZ(spin + yaw));
  modelView = multiply(modelView, translation(0, 0, -1.5));
  gl.uniformMatrix4fv(renderer.uProjection, false, projection);
  gl.uniformMatrix4fv(renderer.uModelView, false, modelView);
  gl.uniformMatrix3fv(renderer.uNormalMatrix, false, normalMatrix(modelView));
  gl.drawElements(gl.TRIANGLES, renderer.indexCount, gl.UNSIGNED_SHORT, 0);
  // Commit: the main thread cannot see a worker's draws, so say one happened.
  if (displayPaced) scope.postMessage({ type: "frame" });
  schedule();
}

scope.onmessage = (ev) => {
  const msg = ev.data;
  switch (msg.type) {
    case "init":
      init(msg);
      break;
    case "resize":
      resize(msg);
      break;
    case "orbit":
      yaw += msg.dx * DRAG_RATE;
      pitch = Math.max(-1.2, Math.min(1.4, pitch + msg.dy * DRAG_RATE));
      if (!running) frame(performance.now());
      break;
    case "run":
      running = msg.running;
      if (running) {
        lastFrame = performance.now();
        if (!rafId) frame(lastFrame); // restarts the callback chain or the loop
      } else if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      break;
    case "frame-due":
      if (running) frame(performance.now());
      break;
  }
};
