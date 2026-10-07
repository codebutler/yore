// Cross-host WebGL 1 parity scenes. Post `{ canvas }` (an OffscreenCanvas in
// a browser, a native surface descriptor on the native desktop); the worker
// draws each scene with sdk/lib/webgl.ts and replies with
// `{ results: { [scene]: number[] } }` — readPixels samples chosen so every
// value is exact on any conformant implementation (nearest sampling, exact
// blend fractions, no antialiasing). Compared by scripts/native/webgl-parity-gpu.test.ts
// against the browser's own output recorded in docs/native-webgl.md.
import { openWorkerWebGL, type WorkerSurface } from "../../sdk/lib/webgl.ts";

type GL = WebGLRenderingContext;

function program(gl: GL, vertex: string, fragment: string): WebGLProgram {
  const make = (type: number, source: string) => {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
      throw new Error(gl.getShaderInfoLog(shader) ?? "compile failed");
    return shader;
  };
  const p = gl.createProgram()!;
  gl.attachShader(p, make(gl.VERTEX_SHADER, vertex));
  gl.attachShader(p, make(gl.FRAGMENT_SHADER, fragment));
  gl.bindAttribLocation(p, 0, "aPosition");
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(p) ?? "link failed");
  return p;
}

const QUAD = new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]);

function quad(gl: GL): WebGLBuffer {
  const buffer = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, QUAD, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  return buffer;
}

function read(gl: GL, points: ReadonlyArray<readonly [number, number]>): number[] {
  const out: number[] = [];
  const pixel = new Uint8Array(4);
  for (const [x, y] of points) {
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    out.push(...pixel);
  }
  return out;
}

const VERTEX = `attribute vec2 aPosition; varying vec2 vUv;
void main() { vUv = aPosition * 0.5 + 0.5; gl_Position = vec4(aPosition, 0.0, 1.0); }`;

const scenes: Record<string, (gl: GL) => number[]> = {
  // Uniform arrays, integer uniforms and boolean uniforms.
  uniforms(gl) {
    const p = program(
      gl,
      VERTEX,
      `precision mediump float; varying vec2 vUv;
       uniform vec4 uColors[3]; uniform int uPick; uniform bool uInvert;
       void main() {
         vec4 c = uPick == 0 ? uColors[0] : uPick == 1 ? uColors[1] : uColors[2];
         gl_FragColor = uInvert ? vec4(1.0 - c.rgb, c.a) : c;
       }`,
    );
    gl.useProgram(p);
    quad(gl);
    gl.uniform4fv(
      gl.getUniformLocation(p, "uColors")!,
      new Float32Array([1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1]),
    );
    gl.uniform1i(gl.getUniformLocation(p, "uPick"), 2);
    gl.uniform1i(gl.getUniformLocation(p, "uInvert"), 1);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    const active = gl.getActiveUniform(p, 0);
    return [...read(gl, [[8, 8]]), gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS), active ? 1 : 0];
  },
  // Texture upload with UNPACK_FLIP_Y and UNPACK_PREMULTIPLY_ALPHA, nearest sampling.
  texture(gl) {
    const p = program(
      gl,
      VERTEX,
      `precision mediump float; varying vec2 vUv; uniform sampler2D uTex;
       void main() { gl_FragColor = texture2D(uTex, vUv); }`,
    );
    gl.useProgram(p);
    quad(gl);
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    // 2×2: top row red / half-alpha white, bottom row green / blue.
    const texels = new Uint8Array([
      0, 255, 0, 255, 0, 0, 255, 255, 255, 0, 0, 255, 255, 255, 255, 128,
    ]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 2, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, texels);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    for (const [name, value] of [
      [gl.TEXTURE_MIN_FILTER, gl.NEAREST],
      [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ] as const)
      gl.texParameteri(gl.TEXTURE_2D, name, value);
    gl.uniform1i(gl.getUniformLocation(p, "uTex"), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    return read(gl, [
      [4, 4],
      [12, 4],
      [4, 12],
      [12, 12],
    ]);
  },
  // Blending with exact fractions, scissor and colour mask.
  blend(gl) {
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const p = program(
      gl,
      VERTEX,
      `precision mediump float; uniform vec4 uColor; void main() { gl_FragColor = uColor; }`,
    );
    gl.useProgram(p);
    quad(gl);
    const color = gl.getUniformLocation(p, "uColor");
    gl.uniform4f(color, 1, 1, 1, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform4f(color, 0, 0, 1, 0.5);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, 0, 8, 16);
    gl.colorMask(true, false, true, true);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.colorMask(true, true, true, true);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    return [
      ...read(gl, [
        [2, 2],
        [12, 2],
      ]),
      Number(gl.getParameter(gl.BLEND)),
      ...Array.from(gl.getParameter(gl.SCISSOR_BOX) as Int32Array),
    ];
  },
  // Render to a texture through a framebuffer object, then sample it.
  framebuffer(gl) {
    const target = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, target);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 4, 4, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.viewport(0, 0, 4, 4);
    gl.clearColor(1, 0.5, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const inside = read(gl, [[1, 1]]);
    const boundIsFbo = Number(gl.getParameter(gl.FRAMEBUFFER_BINDING) === fbo);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const boundIsDefault = Number(gl.getParameter(gl.FRAMEBUFFER_BINDING) === null);
    gl.viewport(0, 0, 16, 16);
    const p = program(
      gl,
      VERTEX,
      `precision mediump float; varying vec2 vUv; uniform sampler2D uTex;
       void main() { gl_FragColor = texture2D(uTex, vUv); }`,
    );
    gl.useProgram(p);
    quad(gl);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    return [status, ...inside, boundIsFbo, boundIsDefault, ...read(gl, [[8, 8]])];
  },
  // Depth test against indexed geometry, element index buffer.
  depth(gl) {
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.clearColor(0, 0, 0, 1);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const p = program(
      gl,
      `attribute vec2 aPosition; uniform float uZ;
       void main() { gl_Position = vec4(aPosition, uZ, 1.0); }`,
      `precision mediump float; uniform vec4 uColor; void main() { gl_FragColor = uColor; }`,
    );
    gl.useProgram(p);
    const vertices = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const indices = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);
    const z = gl.getUniformLocation(p, "uZ"),
      color = gl.getUniformLocation(p, "uColor");
    gl.uniform1f(z, 0.2);
    gl.uniform4f(color, 0, 1, 0, 1);
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
    gl.uniform1f(z, 0.6); // farther: rejected
    gl.uniform4f(color, 1, 0, 0, 1);
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
    gl.disable(gl.DEPTH_TEST);
    return [...read(gl, [[8, 8]]), gl.getError()];
  },
  // Errors are WebGL's, not GL's.
  errors(gl) {
    const before = gl.getError();
    gl.bindBuffer(0x1234, null);
    const badEnum = gl.getError();
    const shader = gl.createShader(gl.VERTEX_SHADER)!;
    gl.deleteShader(shader);
    gl.compileShader(shader);
    const deleted = gl.getError();
    const location = gl.getUniformLocation(gl.createProgram()!, "x");
    return [before, badEnum, deleted, location === null ? 1 : 0, gl.getError()];
  },
};

self.onmessage = async ({ data }: MessageEvent<{ canvas: WorkerSurface }>) => {
  try {
    const view = await openWorkerWebGL(data.canvas, {
      alpha: true,
      antialias: false,
      depth: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
    });
    if (!view) return postMessage({ error: "no WebGL" });
    view.resize(16, 16);
    const results: Record<string, number[]> = {};
    for (const [name, scene] of Object.entries(scenes)) {
      view.gl.viewport(0, 0, 16, 16);
      view.gl.clearColor(0, 0, 0, 0);
      view.gl.clear(view.gl.COLOR_BUFFER_BIT | view.gl.DEPTH_BUFFER_BIT);
      results[name] = scene(view.gl);
    }
    view.commit();
    postMessage({ results });
    view.dispose();
  } catch (error) {
    postMessage({ error: String(error instanceof Error ? (error.stack ?? error) : error) });
  }
};
