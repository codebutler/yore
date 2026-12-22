// Generic shaded triangle-mesh renderer. The canvas and GL live only here;
// presentation callbacks pace it when the desktop compositor owns the surface.
//
// It draws with WebGL where the surface it was handed binds one, and in
// software (mesh-raster.ts) where it does not: a native pixel surface (the
// iOS desktop, a native desktop without ANGLE) or an OffscreenCanvas with no
// WebGL. The surface decides, never the host or the app: MeshView asks for a
// `webgl-or-software` surface and takes what it is given.
import { openPlatformWorkerWebGL as openWorkerWebGL } from "../webgl-worker.ts";
import type {
  WorkerSurfaceValue as WorkerSurface,
  WorkerWebGL,
} from "./worker-surface-contract.ts";
import { workerFramePublisher } from "../worker-frame-publisher.ts";
import { parseObj } from "./obj-model.ts";
import { tessellatePatches } from "./mesh-geometry.ts";
import type { MeshScene } from "./mesh-contract.ts";
import { meshCamera, normalMatrix } from "./mesh-camera.ts";
import {
  createMeshRasterTarget,
  rasterizeMesh,
  type MeshRasterTarget,
  type RasterMesh,
} from "./mesh-raster.ts";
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
  /** Report the renderer and frame times once a second (`yore.mesh.renderDebug`). */
  readonly debug?: boolean;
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
/** What the worker reports while `debug` is on. */
export interface MeshRenderStats {
  readonly type: "stats";
  readonly renderer: "webgl" | "software";
  readonly width: number;
  readonly height: number;
  readonly frames: number;
  readonly meanMs: number;
  readonly maxMs: number;
}
const scope = self as unknown as {
  onmessage: ((ev: MessageEvent<InMessage>) => void) | null;
  postMessage(
    message: { type: "error"; message: string } | { type: "frame" } | MeshRenderStats,
  ): void;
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

interface GlRenderer {
  readonly kind: "webgl";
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

/** The software path: a raster target the worker fills, shown through a 2D
 *  context (an OffscreenCanvas without WebGL) or published as pixels (a
 *  native pixel surface). */
interface SoftwareRenderer {
  readonly kind: "software";
  target: MeshRasterTarget;
  mesh: RasterMesh;
  /** Shows the target's pixels on the surface. */
  show(target: MeshRasterTarget): void;
}

type Renderer = GlRenderer | SoftwareRenderer;

let renderer: Renderer | null = null;
let running = true;
let displayPaced = false;
// Browser Skia composites a snapshot of the canvas sent on a frame port, and
// a native pixel surface its pixels; the DOM renderer and the native WebGL
// desktop show the surface itself (null).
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

// Frame-time stats for `debug`.
let debug = false;
let statFrames = 0;
let statTotal = 0;
let statMax = 0;
let statSince = 0;
function recordFrame(ms: number): void {
  if (!debug || !renderer) return;
  statFrames++;
  statTotal += ms;
  statMax = Math.max(statMax, ms);
  const now = performance.now();
  if (now - statSince < 1000) return;
  const target = renderer.kind === "software" ? renderer.target : renderer.view;
  scope.postMessage({
    type: "stats",
    renderer: renderer.kind,
    width: target.width,
    height: target.height,
    frames: statFrames,
    meanMs: statTotal / statFrames,
    maxMs: statMax,
  });
  statFrames = 0;
  statTotal = 0;
  statMax = 0;
  statSince = now;
}

function meshOf(replacement: MeshScene["geometry"]): RasterMesh {
  return "obj" in replacement
    ? parseObj(replacement.obj)
    : "patches" in replacement
      ? tessellatePatches(replacement.controlPoints, replacement.patches, replacement.segments)
      : replacement;
}

function bufferSize(value: Size): { width: number; height: number } {
  return {
    width: Math.max(1, Math.round(value.width * value.dpr)),
    height: Math.max(1, Math.round(value.height * value.dpr)),
  };
}

async function init(msg: InitMessage): Promise<void> {
  size = msg;
  scene = msg.scene;
  geometry = msg.scene.geometry;
  displayPaced = msg.displayPaced;
  debug = msg.debug === true;
  statSince = performance.now();
  view = await openWorkerWebGL(msg.canvas, { antialias: true, alpha: false });
  if (!view) {
    initSoftware(msg);
    return;
  }
  publish = workerFramePublisher(msg, "canvas", msg.canvas);
  view.onContextLost(() => {
    renderer = null;
  });
  view.onContextRestored(() => {
    rebuild();
  });
  rebuild();
}

function initSoftware(msg: InitMessage): void {
  const surface = msg.canvas;
  let show: (target: MeshRasterTarget) => void;
  if (typeof OffscreenCanvas !== "undefined" && surface instanceof OffscreenCanvas) {
    // An OffscreenCanvas this browser has no WebGL for: a 2D context shows
    // the pixels (and is what a frame port snapshots).
    const context = surface.getContext("2d");
    if (!context) throw new Error("The mesh canvas has neither WebGL nor a 2D context.");
    show = (target) => {
      if (surface.width !== target.width) surface.width = target.width;
      if (surface.height !== target.height) surface.height = target.height;
      context.putImageData(
        new ImageData(target.pixels as Uint8ClampedArray<ArrayBuffer>, target.width, target.height),
        0,
        0,
      );
    };
    publish = workerFramePublisher(msg, "canvas", surface);
  } else if (
    typeof surface === "object" &&
    "type" in surface &&
    surface.type === "native-pixel-surface"
  ) {
    // A native pixel surface: the frame port carries the target's pixels.
    const pixels = {
      get width() {
        return renderer?.kind === "software" ? renderer.target.width : 1;
      },
      get height() {
        return renderer?.kind === "software" ? renderer.target.height : 1;
      },
      pixels: () =>
        renderer?.kind === "software" ? renderer.target.pixels : new Uint8ClampedArray(4),
    };
    publish = workerFramePublisher(msg, "canvas", pixels);
    if (!publish) throw new Error("The mesh's pixel surface has no frame port.");
    show = () => {};
  } else {
    throw new Error("WebGL is not available.");
  }
  const { width, height } = bufferSize(size);
  renderer = {
    kind: "software",
    target: createMeshRasterTarget(width, height),
    mesh: geometry ? meshOf(geometry) : { positions: [], normals: [], indices: [] },
    show,
  };
  lastFrame = performance.now();
  frame(lastFrame);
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
    kind: "webgl",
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
  const { width: w, height: h } = bufferSize(msg);
  if (renderer.kind === "webgl") {
    renderer.view.resize(w, h);
    renderer.gl.viewport(0, 0, w, h);
  } else if (renderer.target.width !== w || renderer.target.height !== h) {
    renderer.target = createMeshRasterTarget(w, h);
  }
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
  const started = performance.now();
  if (renderer.kind === "webgl") {
    const { gl, view } = renderer;
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const { modelView, projection } = meshCamera(scene, spin, view.width / view.height);
    gl.uniform3fv(renderer.uColor, scene.color);
    gl.uniformMatrix4fv(renderer.uProjection, false, projection);
    gl.uniformMatrix4fv(renderer.uModelView, false, modelView);
    gl.uniformMatrix3fv(renderer.uNormalMatrix, false, normalMatrix(modelView));
    gl.drawElements(gl.TRIANGLES, renderer.indexCount, gl.UNSIGNED_SHORT, 0);
    if (!view.commit()) return;
  } else {
    const { target } = renderer;
    rasterizeMesh(target, renderer.mesh, {
      ...meshCamera(scene, spin, target.width / target.height),
      color: scene.color,
    });
    renderer.show(target);
  }
  recordFrame(performance.now() - started);
  // Publish before notifying the compositor.
  publish?.();
  if (displayPaced) scope.postMessage({ type: "frame" });
  schedule();
}

function update(settings: Omit<MeshScene, "geometry">, replacement?: MeshScene["geometry"]): void {
  scene = settings;
  if (replacement) geometry = replacement;
  if (!renderer || !replacement) return;
  const mesh = meshOf(replacement);
  if (renderer.kind === "software") {
    renderer.mesh = mesh;
    return;
  }
  const { gl, program } = renderer;
  for (const buffer of renderer.buffers) gl.deleteBuffer(buffer);
  renderer.buffers = [];
  const allocateBuffer: () => WebGLBuffer | null = gl.createBuffer.bind(gl);
  const bind = (name: string, data: ArrayLike<number>) => {
    const buffer = allocateBuffer();
    if (!buffer) throw new Error("Cannot allocate mesh buffer");
    const activeRenderer = renderer;
    if (activeRenderer?.kind !== "webgl") throw new Error("Mesh renderer is not initialized");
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
