// Generic shaded triangle-mesh renderer. The canvas and GL live only here;
// presentation callbacks pace it when the desktop compositor owns the surface.
import { openPlatformWorkerWebGL as openWorkerWebGL } from "../webgl-worker.ts";
import type {
  WorkerSurfaceValue as WorkerSurface,
  WorkerWebGL,
} from "./worker-surface-contract.ts";
import { workerFramePublisher } from "../worker-frame-publisher.ts";
import { parseObj } from "./obj-model.ts";
import { tessellatePatches } from "./mesh-geometry.ts";
import type { MeshScene } from "./mesh-contract.ts";
interface Size {
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
}
interface InitMessage extends Size {
  readonly type: "init";
  readonly canvas: WorkerSurface;
  readonly displayPaced: boolean;
  readonly scene: MeshScene;
}
type InMessage =
  | InitMessage
  | ({ readonly type: "resize" } & Size)
  | {
      readonly type: "scene";
      readonly scene: Omit<MeshScene, "geometry">;
      readonly geometry?: MeshScene["geometry"];
    }
  | { readonly type: "run"; readonly running: boolean }
  | { readonly type: "frame-due" };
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

// Two-sided Blinn-Phong shading with a key light and a cool fill.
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
      for (let k = 0; k < 4; k++) {
        const aValue = a[k * 4 + r];
        const bValue = b[c * 4 + k];
        if (aValue === undefined || bValue === undefined)
          throw new RangeError("Matrix multiplication index is out of range");
        s += aValue * bValue;
      }
      const index = c * 4 + r;
      if (index >= out.length) throw new RangeError("Matrix output index is out of range");
      out[index] = s;
    }
  }
  return out;
}

function rotationX(angle: number): Float32Array {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]);
}
function rotationY(angle: number): Float32Array {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]);
}
function translation(x: number, y: number, z: number): Float32Array {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
}

/** Upper-left 3×3 of a rotation-only modelview is its own normal matrix. */
function normalMatrix(m: Float32Array): Float32Array {
  const indexes = [0, 1, 2, 4, 5, 6, 8, 9, 10];
  return new Float32Array(
    indexes.map((index) => {
      const value = m[index];
      if (value === undefined)
        throw new RangeError(`Normal matrix index ${String(index)} is out of range`);
      return value;
    }),
  );
}

interface Renderer {
  gl: WebGLRenderingContext;
  view: WorkerWebGL;
  indexCount: number;
  program: WebGLProgram;
  buffers: WebGLBuffer[];
  uColor: WebGLUniformLocation;
  uModelView: WebGLUniformLocation;
  uProjection: WebGLUniformLocation;
  uNormalMatrix: WebGLUniformLocation;
}

let renderer: Renderer | null = null;
let running = true;
let displayPaced = false;
// Browser Skia composites a snapshot of the canvas sent on a frame port; the
// DOM renderer and the native desktop show the surface itself (null).
let publish: (() => void) | null = null;
let rafId = 0;
let spin = 0; // turntable angle, radians, advances every frame
let lastFrame = 0;
let scene: Omit<MeshScene, "geometry"> = {
  color: [0.8, 0.8, 0.8],
  yaw: 0,
  pitch: 0,
  spin: 0,
  distance: 10,
};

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

let view: WorkerWebGL | null = null;
let geometry: MeshScene["geometry"] | null = null;
let size: Size = { width: 1, height: 1, dpr: 1 };

async function init(msg: InitMessage): Promise<void> {
  size = msg;
  scene = msg.scene;
  geometry = msg.scene.geometry;
  displayPaced = msg.displayPaced;
  view = await openWorkerWebGL(msg.canvas, { antialias: true, alpha: false });
  if (!view) throw new Error("WebGL is not available.");
  publish = workerFramePublisher(msg, "canvas", msg.canvas);
  view.onContextLost(() => {
    renderer = null;
  });
  view.onContextRestored(() => {
    rebuild();
  });
  rebuild();
}

function rebuild(): void {
  if (!view) return;
  const gl = view.gl;
  const allocateProgram: () => WebGLProgram | null = gl.createProgram.bind(gl);
  const program = allocateProgram();
  if (!program) throw new Error("createProgram failed");
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) || "program link failed");
  }
  gl.useProgram(program);

  const uniform = (name: string) => {
    const loc = gl.getUniformLocation(program, name);
    if (!loc) throw new Error(`missing uniform ${name}`);
    return loc;
  };

  gl.enable(gl.DEPTH_TEST);
  gl.disable(gl.CULL_FACE);
  gl.clearColor(0, 0, 0, 1);

  renderer = {
    gl,
    view,
    indexCount: 0,
    program,
    buffers: [],
    uColor: uniform("uColor"),
    uModelView: uniform("uModelView"),
    uProjection: uniform("uProjection"),
    uNormalMatrix: uniform("uNormalMatrix"),
  };
  update(scene, geometry ?? undefined);
  resize(size);
  lastFrame = performance.now();
  frame(lastFrame); // display-paced: the first commit starts the callback chain
}

function resize(msg: { width: number; height: number; dpr: number }): void {
  size = msg;
  if (!renderer) return;
  const w = Math.max(1, Math.round(msg.width * msg.dpr));
  const h = Math.max(1, Math.round(msg.height * msg.dpr));
  renderer.view.resize(w, h);
  renderer.gl.viewport(0, 0, w, h);
  if (!rafId) frame(performance.now());
}

/** Self-paced only: a display-paced mesh waits for its frame callback. */
function schedule(): void {
  if (displayPaced || rafId || !running || !renderer || scene.spin === 0) return;
  rafId = requestAnimationFrame(frame);
}

function frame(now: number): void {
  rafId = 0;
  if (!renderer) return;
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  if (running) spin += dt * scene.spin;

  const { gl, view } = renderer;
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  const aspect = view.width / view.height;
  const projection = perspective(Math.PI / 5, aspect, 0.1, Math.max(40, scene.distance * 4));
  let modelView = translation(0, 0, -scene.distance);
  modelView = multiply(modelView, rotationX(scene.pitch));
  modelView = multiply(modelView, rotationY(spin + scene.yaw));
  gl.uniform3fv(renderer.uColor, scene.color);
  gl.uniformMatrix4fv(renderer.uProjection, false, projection);
  gl.uniformMatrix4fv(renderer.uModelView, false, modelView);
  gl.uniformMatrix3fv(renderer.uNormalMatrix, false, normalMatrix(modelView));
  gl.drawElements(gl.TRIANGLES, renderer.indexCount, gl.UNSIGNED_SHORT, 0);
  if (!view.commit()) return;
  // Publish before notifying the compositor.
  publish?.();
  if (displayPaced) scope.postMessage({ type: "frame" });
  schedule();
}

function update(settings: Omit<MeshScene, "geometry">, replacement?: MeshScene["geometry"]): void {
  scene = settings;
  if (replacement) geometry = replacement;
  if (!renderer || !replacement) return;
  const mesh =
    "obj" in replacement
      ? parseObj(replacement.obj)
      : "patches" in replacement
        ? tessellatePatches(replacement.controlPoints, replacement.patches, replacement.segments)
        : replacement;
  const { gl, program } = renderer;
  for (const buffer of renderer.buffers) gl.deleteBuffer(buffer);
  renderer.buffers = [];
  const allocateBuffer: () => WebGLBuffer | null = gl.createBuffer.bind(gl);
  const bind = (name: string, data: ArrayLike<number>) => {
    const buffer = allocateBuffer();
    if (!buffer) throw new Error("Cannot allocate mesh buffer");
    const activeRenderer = renderer;
    if (!activeRenderer) throw new Error("Mesh renderer is not initialized");
    activeRenderer.buffers.push(buffer);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
  };
  bind("aPosition", mesh.positions);
  bind("aNormal", mesh.normals);
  const buffer = allocateBuffer();
  if (!buffer) throw new Error("Cannot allocate mesh indices");
  renderer.buffers.push(buffer);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(mesh.indices), gl.STATIC_DRAW);
  renderer.indexCount = mesh.indices.length;
}

scope.onmessage = (ev) => {
  const msg = ev.data;
  try {
    switch (msg.type) {
      case "init":
        void init(msg).catch((error: unknown) => {
          scope.postMessage({ type: "error", message: String(error) });
        });
        break;
      case "resize":
        resize(msg);
        break;
      case "scene":
        update(msg.scene, msg.geometry);
        if (!rafId) frame(performance.now());
        break;
      case "run":
        running = msg.running;
        if (running) {
          lastFrame = performance.now();
          if (!rafId) frame(lastFrame);
        } else if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        break;
      case "frame-due":
        if (running && scene.spin !== 0) frame(performance.now());
        break;
    }
  } catch (error) {
    running = false;
    scope.postMessage({ type: "error", message: String(error) });
  }
};
