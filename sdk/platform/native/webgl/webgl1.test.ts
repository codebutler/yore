// WebGL 1 over a fake GLES table: marshalling and WebGL semantics, no GPU.
import { describe, expect, test } from "bun:test";
import { ptr, toArrayBuffer } from "bun:ffi";
import { required as requireFixture } from "../../../std/testing/required.ts";
import type { DrawingBufferAttributes, NativeDrawingBuffer } from "./drawing-buffer.ts";
import {
  createNativeWebGL,
  isNativeWebGL,
  nativeWebGLBuffer,
  restoreNativeWebGL,
  setNativeWebGLRestoreHandler,
  type GlPointer,
  type GlesSymbols,
} from "./webgl1.ts";

type Handler = (...args: GlPointer[]) => number | undefined;
interface Call {
  readonly name: string;
  readonly args: readonly GlPointer[];
}

const DEFAULT_FBO = 7;
const RESTORED_FBO = 9;
const GL_CONTEXT_LOST = 0x0507;

function harness(
  options: {
    attributes?: Partial<DrawingBufferAttributes>;
    version?: 1 | 2;
    requestable?: string[];
    enabled?: string[];
  } = {},
) {
  const calls: Call[] = [];
  const handlers = new Map<string, Handler>();
  const glErrors: number[] = [];
  const requestable = new TextEncoder().encode(
    `${(options.requestable ?? ["GL_ANGLE_instanced_arrays", "GL_EXT_blend_minmax", "GL_OES_element_index_uint", "GL_OES_standard_derivatives", "GL_OES_texture_float", "GL_OES_vertex_array_object", "GL_EXT_color_buffer_float"]).join(" ")}\0`,
  );
  const enabled = new TextEncoder().encode(`${(options.enabled ?? []).join(" ")}\0`);
  let nextName = 100;
  const gles = new Proxy(
    {},
    {
      get(_target, property) {
        const name = String(property);
        return (...args: GlPointer[]) => {
          calls.push({ name, args });
          const handler = handlers.get(name);
          if (handler) return handler(...args);
          if (name.startsWith("glGen")) {
            (args[1] as Uint32Array)[0] = nextName++;
            return undefined;
          }
          if (name === "glCreateProgram" || name === "glCreateShader") return nextName++;
          if (name === "glGetError") return glErrors.shift() ?? 0;
          if (name === "glGetString") return ptr(args[0] === 0x93a8 ? requestable : enabled);
          if (name === "glRequestExtensionANGLE") {
            const extension = new TextDecoder().decode(args[0] as Uint8Array).slice(0, -1);
            if (!new TextDecoder().decode(requestable).slice(0, -1).split(" ").includes(extension))
              glErrors.push(0x502);
          }
          return 0;
        };
      },
    },
  ) as GlesSymbols;
  let lost = false;
  let fbo = DEFAULT_FBO;
  const buffer: NativeDrawingBuffer = {
    glesLibrary: "/nonexistent/libGLESv2.dylib",
    attributes: {
      alpha: true,
      depth: true,
      stencil: false,
      antialias: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      ...options.attributes,
    },
    width: 64,
    height: 32,
    defaultFramebuffer: () => fbo,
    makeCurrent() {},
    readBegin: () => void calls.push({ name: "readBegin", args: [] }),
    readEnd: () => void calls.push({ name: "readEnd", args: [] }),
    isLost: () => lost,
    lose() {
      lost = true;
      calls.push({ name: "lose", args: [] });
    },
    restore() {
      lost = false;
      fbo = RESTORED_FBO;
      calls.push({ name: "restore", args: [] });
    },
    resize() {},
    commit: () => !lost,
    dispose() {},
  };
  const gl = createNativeWebGL(buffer, gles, options.version);
  return {
    gl,
    buffer,
    calls,
    handlers,
    glErrors,
    /** Simulate a real reset noticed by the drawing buffer. */
    reset: () => void (lost = true),
    named: (name: string) => calls.filter((call) => call.name === name),
    clear: () => void (calls.length = 0),
  };
}

/** Answer glGetIntegerv / glGetFloatv / glGetBooleanv from a pname table. */
function answer(h: ReturnType<typeof harness>, name: string, values: Map<number, number[]>) {
  h.handlers.set(name, (pname, out) => {
    const value = values.get(pname as number);
    if (value) (out as Int32Array | Float32Array | Uint8Array).set(value);
  });
}

describe("WebGL 1 context shape", () => {
  test("constants, attributes and identity", () => {
    const { gl, buffer } = harness();
    expect(gl.TRIANGLES).toBe(4);
    expect(gl.CONTEXT_LOST_WEBGL).toBe(0x9242);
    expect(gl.UNPACK_FLIP_Y_WEBGL).toBe(0x9240);
    expect(gl.COLOR_BUFFER_BIT).toBe(0x4000);
    const prototype: unknown = Object.getPrototypeOf(gl);
    if (prototype === null || typeof prototype !== "object") {
      throw new Error("WebGL context has no object prototype");
    }
    const names = Object.keys(prototype);
    expect(names.filter((name) => /^[A-Z][A-Z0-9_]*$/.test(name)).length).toBe(297);
    expect(gl.canvas).toBeNull();
    expect(gl.drawingBufferWidth).toBe(64);
    expect(gl.drawingBufferHeight).toBe(32);
    expect(gl.drawingBufferColorSpace).toBe("srgb");
    expect(gl.getContextAttributes()).toEqual({
      ...buffer.attributes,
      failIfMajorPerformanceCaveat: false,
      powerPreference: "default",
      desynchronized: false,
    });
    expect(isNativeWebGL(gl)).toBe(true);
    expect(isNativeWebGL({})).toBe(false);
    expect(nativeWebGLBuffer(gl)).toBe(buffer);
    expect(Object.prototype.toString.call(gl)).toBe("[object WebGLRenderingContext]");
  });

  test("creation binds the drawing buffer and sizes viewport and scissor", () => {
    const { named } = harness();
    expect(named("glBindFramebuffer")[0].args).toEqual([0x8d40, DEFAULT_FBO]);
    expect(named("glViewport")[0].args).toEqual([0, 0, 64, 32]);
    expect(named("glScissor")[0].args).toEqual([0, 0, 64, 32]);
  });
});

describe("default framebuffer", () => {
  test("null binds the drawing buffer's framebuffer and reads back as null", () => {
    const h = harness();
    const { gl } = h;
    const fb = gl.createFramebuffer();
    h.clear();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    expect(gl.getParameter(gl.FRAMEBUFFER_BINDING)).toBe(fb);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    expect(h.named("glBindFramebuffer").map((call) => call.args[1])).toEqual([100, DEFAULT_FBO]);
    expect(gl.getParameter(gl.FRAMEBUFFER_BINDING)).toBeNull();
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  test("deleting the bound framebuffer falls back to the drawing buffer", () => {
    const h = harness();
    const { gl } = h;
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    h.clear();
    gl.deleteFramebuffer(fb);
    expect(h.named("glDeleteFramebuffers")).toHaveLength(1);
    expect(h.named("glBindFramebuffer")[0].args).toEqual([0x8d40, DEFAULT_FBO]);
    expect(gl.getParameter(gl.FRAMEBUFFER_BINDING)).toBeNull();
  });

  test("host-enabled framebuffer targets and attachments to it are refused", () => {
    const h = harness();
    const { gl } = h;
    h.clear();
    gl.bindFramebuffer(0x8ca8 /* READ_FRAMEBUFFER_ANGLE */, null);
    expect(gl.getError()).toBe(gl.INVALID_ENUM);
    const rb = gl.createRenderbuffer();
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rb);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    expect(h.named("glFramebufferRenderbuffer")).toHaveLength(0);
    expect(h.named("glBindFramebuffer")).toHaveLength(0);
  });

  test("readPixels and copyTex* bracket reads of the drawing buffer only", () => {
    const h = harness();
    const { gl } = h;
    const pixels = new Uint8Array(4 * 4);
    h.clear();
    gl.readPixels(0, 0, 2, 2, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 0, 0, 2, 2, 0);
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, 2, 2);
    expect(h.calls.map((call) => call.name)).toEqual([
      "readBegin",
      "glReadPixels",
      "readEnd",
      "readBegin",
      "glCopyTexImage2D",
      "readEnd",
      "readBegin",
      "glCopyTexSubImage2D",
      "readEnd",
    ]);
    expect(h.named("glReadPixels")[0].args[6]).toBe(pixels);

    gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
    h.clear();
    gl.readPixels(0, 0, 2, 2, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 0, 0, 2, 2, 0);
    expect(h.calls.map((call) => call.name)).toEqual(["glReadPixels", "glCopyTexImage2D"]);
  });

  test("readEnd runs even when the read throws", () => {
    const h = harness();
    h.handlers.set("glReadPixels", () => {
      throw new Error("boom");
    });
    h.clear();
    expect(() => {
      h.gl.readPixels(0, 0, 1, 1, h.gl.RGBA, h.gl.UNSIGNED_BYTE, new Uint8Array(4));
    }).toThrow("boom");
    expect(h.calls.map((call) => call.name)).toEqual(["readBegin", "glReadPixels", "readEnd"]);
  });

  test("an alpha:false drawing buffer reads back opaque", () => {
    const h = harness({ attributes: { alpha: false } });
    h.handlers.set("glReadPixels", (...args) => void (args[6] as Uint8Array).fill(10));
    const pixels = new Uint8Array(8);
    h.gl.readPixels(0, 0, 2, 1, h.gl.RGBA, h.gl.UNSIGNED_BYTE, pixels);
    expect([...pixels]).toEqual([10, 10, 10, 255, 10, 10, 10, 255]);
    expect(h.gl.getParameter(h.gl.ALPHA_BITS)).toBe(0);
  });
});

describe("readPixels validation", () => {
  test("the view type must match the pixel type", () => {
    const h = harness();
    const { gl } = h;
    h.clear();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Float32Array(4));
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, new Uint8Array(16));
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    expect(h.named("glReadPixels")).toHaveLength(0);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, new Float32Array(4));
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8ClampedArray(4));
    expect(h.named("glReadPixels")).toHaveLength(2);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  test("a view smaller than the packed image is refused before GL writes", () => {
    const h = harness();
    const { gl } = h;
    gl.pixelStorei(gl.PACK_ALIGNMENT, 8);
    h.clear();
    // 3 RGB pixels per row = 9 bytes, padded to 16; two rows need 16 + 9 = 25.
    gl.readPixels(0, 0, 3, 2, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array(24));
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    gl.readPixels(0, 0, 3, 2, gl.RGB, gl.UNSIGNED_BYTE, null);
    expect(gl.getError()).toBe(gl.INVALID_VALUE);
    gl.readPixels(0, 0, 3, 2, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array(25));
    expect(h.named("glReadPixels")).toHaveLength(1);
  });
});

describe("object ownership", () => {
  test("objects from an earlier generation are INVALID_OPERATION and never reach GL", () => {
    const h = harness();
    const { gl } = h;
    const buffer = gl.createBuffer();
    const texture = gl.createTexture();
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    restoreNativeWebGL(gl);
    expect(gl.getError()).toBe(gl.NO_ERROR);
    h.clear();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    gl.deleteBuffer(buffer);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    expect(gl.isBuffer(buffer)).toBe(false);
    expect(h.calls).toEqual([]); // queued errors are reported without asking GL
  });

  test("objects from another context are INVALID_OPERATION", () => {
    const a = harness();
    const b = harness();
    const buffer = a.gl.createBuffer();
    b.clear();
    b.gl.bindBuffer(b.gl.ARRAY_BUFFER, buffer);
    expect(b.gl.getError()).toBe(b.gl.INVALID_OPERATION);
    expect(b.named("glBindBuffer")).toHaveLength(0);
  });

  test("a deleted buffer cannot be bound and is no longer a buffer", () => {
    const h = harness();
    const { gl } = h;
    const buffer = gl.createBuffer();
    expect(gl.isBuffer(buffer)).toBe(false); // never bound
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    expect(gl.isBuffer(buffer)).toBe(true);
    expect(gl.getParameter(gl.ARRAY_BUFFER_BINDING)).toBe(buffer);
    gl.deleteBuffer(buffer);
    expect(gl.getParameter(gl.ARRAY_BUFFER_BINDING)).toBeNull();
    expect(gl.isBuffer(buffer)).toBe(false);
    h.clear();
    gl.deleteBuffer(buffer); // a second delete is a no-op
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    expect(h.calls).toEqual([]); // queued errors are reported without asking GL
  });

  test("a buffer keeps its first target", () => {
    const { gl } = harness();
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
  });

  test("wrong wrapper types are a TypeError", () => {
    const { gl } = harness();
    const texture = gl.createTexture();
    expect(() => {
      gl.bindBuffer(gl.ARRAY_BUFFER, texture);
    }).toThrow(TypeError);
    expect(() => {
      gl.useProgram({});
    }).toThrow(TypeError);
  });

  test("shaders and programs live on while attached or current", () => {
    const h = harness();
    const { gl } = h;
    h.handlers.set("glGetProgramiv", (_program, pname, out) => {
      if (pname === gl.LINK_STATUS) (out as Int32Array)[0] = 1;
    });
    const program = gl.createProgram();
    const shader = gl.createShader(gl.VERTEX_SHADER);
    if (!shader) throw new Error("no shader");
    gl.attachShader(program, shader);
    gl.attachShader(program, shader);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION); // already attached
    gl.deleteShader(shader);
    expect(gl.isShader(shader)).toBe(false);
    expect(gl.getShaderParameter(shader, gl.DELETE_STATUS)).toBe(true);
    expect(gl.getAttachedShaders(program)).toEqual([shader]);

    gl.useProgram(program);
    gl.deleteProgram(program);
    expect(gl.isProgram(program)).toBe(false);
    expect(gl.getParameter(gl.CURRENT_PROGRAM)).toBe(program);
    expect(gl.getProgramParameter(program, gl.DELETE_STATUS)).toBe(true);
    expect(gl.getShaderSource(shader)).toBe(""); // still attached to the current program

    gl.useProgram(null);
    expect(gl.getProgramParameter(program, gl.LINK_STATUS)).toBeNull();
    expect(gl.getError()).toBe(gl.INVALID_VALUE);
    expect(gl.getShaderSource(shader)).toBeNull();
    expect(gl.getError()).toBe(gl.INVALID_VALUE);
  });

  test("guest resource IDs cannot overwrite native GL handles", () => {
    const h = harness();
    const program = h.gl.createProgram();
    const shader = h.gl.createShader(h.gl.VERTEX_SHADER);
    expect(program).toBeTruthy();
    expect(shader).toBeTruthy();
    const programHandle = (program as { glName: number }).glName;
    const shaderHandle = (shader as { glName: number }).glName;
    Object.assign(program, { name: 77 });
    Object.assign(shader, { name: 78 });
    h.clear();
    h.gl.attachShader(program, shader);
    expect(h.named("glAttachShader")[0]?.args).toEqual([programHandle, shaderHandle]);
    h.gl.linkProgram(program);
    expect(h.named("glLinkProgram")[0]?.args).toEqual([programHandle]);
  });

  test("useProgram refuses a program that did not link", () => {
    const h = harness();
    const { gl } = h;
    const program = gl.createProgram();
    h.clear();
    gl.useProgram(program);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    expect(h.named("glUseProgram")).toHaveLength(0);
    expect(gl.getParameter(gl.CURRENT_PROGRAM)).toBeNull();
  });
});

describe("lost context", () => {
  test("every method returns its lost value without calling GL", () => {
    const h = harness();
    const { gl } = h;
    const program = gl.createProgram();
    const shader = gl.createShader(gl.FRAGMENT_SHADER);
    if (!shader) throw new Error("no shader");
    const lose = gl.getExtension("WEBGL_lose_context");
    lose?.loseContext();
    expect(gl.isContextLost()).toBe(true);
    h.clear();
    expect(gl.createBuffer()).toBeNull();
    expect(gl.createTexture()).toBeNull();
    expect(gl.createProgram()).toBeNull();
    expect(gl.createShader(gl.VERTEX_SHADER)).toBeNull();
    expect(gl.getAttribLocation(program, "a")).toBe(-1);
    expect(gl.getUniformLocation(program, "u")).toBeNull();
    expect(gl.getParameter(gl.VIEWPORT)).toBeNull();
    expect(gl.getProgramParameter(program, gl.LINK_STATUS)).toBeNull();
    expect(gl.getShaderParameter(shader, gl.COMPILE_STATUS)).toBeNull();
    expect(gl.getShaderSource(shader)).toBeNull();
    expect(gl.getShaderInfoLog(shader)).toBeNull();
    expect(gl.getShaderPrecisionFormat(gl.VERTEX_SHADER, gl.HIGH_FLOAT)).toBeNull();
    expect(gl.getSupportedExtensions()).toBeNull();
    expect(gl.getExtension("OES_texture_float")).toBeNull();
    expect(gl.getContextAttributes()).toBeNull();
    expect(gl.isEnabled(gl.BLEND)).toBe(false);
    expect(gl.isBuffer(null)).toBe(false);
    expect(gl.getVertexAttribOffset(0, gl.VERTEX_ATTRIB_ARRAY_POINTER)).toBe(0);
    expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_UNSUPPORTED);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindBuffer(0x1234, null); // no error is recorded while lost
    expect(gl.drawingBufferWidth).toBe(64);
    expect(gl.getError()).toBe(gl.CONTEXT_LOST_WEBGL);
    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(h.calls).toEqual([]);
  });

  test("a reset noticed by the drawing buffer or by glGetError loses the context", () => {
    const a = harness();
    a.reset();
    expect(a.gl.isContextLost()).toBe(true);
    expect(a.gl.getError()).toBe(a.gl.CONTEXT_LOST_WEBGL);
    expect(a.gl.getError()).toBe(a.gl.NO_ERROR);

    const b = harness();
    b.glErrors.push(GL_CONTEXT_LOST);
    expect(b.gl.getError()).toBe(b.gl.CONTEXT_LOST_WEBGL);
    expect(b.gl.isContextLost()).toBe(true);
    expect(b.gl.getError()).toBe(b.gl.NO_ERROR);
    expect(b.gl.createBuffer()).toBeNull();
  });

  test("restoreContext goes through the restore handler; restore resets state", () => {
    const h = harness();
    const { gl } = h;
    const lose = gl.getExtension("WEBGL_lose_context");
    if (!lose) throw new Error("no WEBGL_lose_context");
    let requests = 0;
    setNativeWebGLRestoreHandler(gl, () => requests++);
    lose.restoreContext();
    expect(gl.getError()).toBe(gl.INVALID_OPERATION); // not lost
    expect(requests).toBe(0);

    const instanced = gl.getExtension("ANGLE_instanced_arrays");
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    lose.loseContext();
    lose.restoreContext();
    expect(requests).toBe(1);
    expect(gl.isContextLost()).toBe(true);

    h.clear();
    restoreNativeWebGL(gl);
    expect(gl.isContextLost()).toBe(false);
    expect(h.calls.map((call) => call.name)).toEqual([
      "restore",
      "glGetString",
      "glGetString",
      "glBindFramebuffer",
      "glViewport",
      "glScissor",
    ]);
    expect(h.named("glBindFramebuffer")[0].args).toEqual([0x8d40, RESTORED_FBO]);
    expect(gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL)).toBe(false);
    expect(gl.getParameter(gl.ARRAY_BUFFER_BINDING)).toBeNull();
    expect(gl.getError()).toBe(gl.NO_ERROR);
    // WEBGL_lose_context keeps its identity; other extensions start over.
    expect(gl.getExtension("WEBGL_lose_context")).toBe(lose);
    h.clear();
    const again = gl.getExtension("ANGLE_instanced_arrays");
    expect(again).not.toBe(instanced);
    expect(h.named("glRequestExtensionANGLE")).toHaveLength(1);
    // The pre-restore object is inert.
    h.clear();
    instanced?.drawArraysInstancedANGLE(gl.TRIANGLES, 0, 3, 2);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    expect(h.named("glDrawArraysInstancedANGLE")).toHaveLength(0);
  });
});

describe("getError", () => {
  test("JavaScript errors come first, in order, once per code; then GL's", () => {
    const h = harness();
    const { gl } = h;
    h.glErrors.push(gl.OUT_OF_MEMORY);
    gl.enable(0x8d69 /* not a WebGL 1 capability */);
    const arrayBuffer = gl.createBuffer();
    expect(arrayBuffer).not.toBeNull();
    gl.bindBuffer(gl.ARRAY_BUFFER, arrayBuffer);
    const arrayBinding: unknown = gl.getParameter(gl.ARRAY_BUFFER_BINDING);
    expect(arrayBinding).toBe(arrayBuffer);
    if (arrayBinding !== arrayBuffer) throw new Error("WebGL array buffer binding changed");
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, arrayBinding);
    gl.enable(0x8d69);
    gl.bufferData(gl.ARRAY_BUFFER, -1, gl.STATIC_DRAW);
    expect(gl.getError()).toBe(gl.INVALID_ENUM);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    expect(gl.getError()).toBe(gl.INVALID_VALUE);
    expect(gl.getError()).toBe(gl.OUT_OF_MEMORY);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });
});

describe("getParameter", () => {
  test("returns WebGL's types", () => {
    const h = harness({ attributes: { alpha: true } });
    const { gl } = h;
    answer(
      h,
      "glGetIntegerv",
      new Map([
        [gl.VIEWPORT, [0, 0, 64, 32]],
        [gl.SCISSOR_BOX, [1, 2, 3, 4]],
        [gl.MAX_VIEWPORT_DIMS, [8192, 8192]],
        [gl.MAX_TEXTURE_SIZE, [8192]],
        [gl.STENCIL_WRITEMASK, [-1]],
        [gl.ALPHA_BITS, [8]],
        [gl.TEXTURE_BINDING_2D, [100]],
      ]),
    );
    answer(
      h,
      "glGetFloatv",
      new Map([
        [gl.ALIASED_POINT_SIZE_RANGE, [1, 1024]],
        [gl.ALIASED_LINE_WIDTH_RANGE, [1, 1]],
        [gl.DEPTH_RANGE, [0, 1]],
        [gl.COLOR_CLEAR_VALUE, [0.5, 0.25, 0, 1]],
        [gl.BLEND_COLOR, [0, 0, 0, 0]],
        [gl.LINE_WIDTH, [1]],
      ]),
    );
    answer(
      h,
      "glGetBooleanv",
      new Map([
        [gl.COLOR_WRITEMASK, [1, 0, 1, 1]],
        [gl.DEPTH_WRITEMASK, [1]],
        [gl.BLEND, [0]],
      ]),
    );
    const viewport: unknown = gl.getParameter(gl.VIEWPORT);
    expect(viewport).toBeInstanceOf(Int32Array);
    if (!(viewport instanceof Int32Array)) throw new Error("Expected an integer viewport");
    expect(Array.from(viewport)).toEqual([0, 0, 64, 32]);
    expect(gl.getParameter(gl.SCISSOR_BOX)).toEqual(new Int32Array([1, 2, 3, 4]));
    expect(gl.getParameter(gl.MAX_VIEWPORT_DIMS)).toEqual(new Int32Array([8192, 8192]));
    expect(gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)).toEqual(new Float32Array([1, 1024]));
    expect(gl.getParameter(gl.ALIASED_LINE_WIDTH_RANGE)).toBeInstanceOf(Float32Array);
    expect(gl.getParameter(gl.DEPTH_RANGE)).toEqual(new Float32Array([0, 1]));
    expect(gl.getParameter(gl.COLOR_CLEAR_VALUE)).toEqual(new Float32Array([0.5, 0.25, 0, 1]));
    expect(gl.getParameter(gl.BLEND_COLOR)).toBeInstanceOf(Float32Array);
    expect(gl.getParameter(gl.COLOR_WRITEMASK)).toEqual([true, false, true, true]);
    expect(gl.getParameter(gl.DEPTH_WRITEMASK)).toBe(true);
    expect(gl.getParameter(gl.BLEND)).toBe(false);
    expect(gl.getParameter(gl.MAX_TEXTURE_SIZE)).toBe(8192);
    expect(gl.getParameter(gl.STENCIL_WRITEMASK)).toBe(0xffffffff);
    expect(gl.getParameter(gl.ALPHA_BITS)).toBe(8);
    expect(gl.getParameter(gl.LINE_WIDTH)).toBe(1);
    expect(gl.getParameter(gl.VENDOR)).toBe("WebKit");
    expect(gl.getParameter(gl.RENDERER)).toBe("WebKit WebGL");
    expect(gl.getParameter(gl.VERSION)).toBe("WebGL 1.0 (OpenGL ES 2.0 ANGLE)");
    expect(gl.getParameter(gl.SHADING_LANGUAGE_VERSION)).toBe(
      "WebGL GLSL ES 1.0 (OpenGL ES GLSL ES 1.0 ANGLE)",
    );
    expect(gl.getParameter(gl.COMPRESSED_TEXTURE_FORMATS)).toEqual(new Uint32Array(0));
    expect(gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL)).toBe(false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
    expect(gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL)).toBe(true);
    expect(gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL)).toBe(true);
    expect(gl.getParameter(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL)).toBe(gl.NONE);
    expect(gl.getParameter(gl.UNPACK_ALIGNMENT)).toBe(2);
    // WebGL-only pixel-store parameters never reach GL.
    expect(h.named("glPixelStorei").map((call) => call.args)).toEqual([[gl.UNPACK_ALIGNMENT, 2]]);
    const texture = gl.createTexture(); // GL name 100 (see glGetIntegerv above)
    expect(gl.getParameter(gl.TEXTURE_BINDING_2D)).toBe(texture);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  test("unknown and host-extension pnames are INVALID_ENUM", () => {
    const { gl } = harness();
    expect(gl.getParameter(0x1234)).toBeNull();
    expect(gl.getError()).toBe(gl.INVALID_ENUM);
    expect(gl.getParameter(0x8d57 /* MAX_SAMPLES_ANGLE */)).toBeNull();
    expect(gl.getError()).toBe(gl.INVALID_ENUM);
    expect(gl.getParameter(0x85b5 /* VERTEX_ARRAY_BINDING_OES, not enabled */)).toBeNull();
    expect(gl.getError()).toBe(gl.INVALID_ENUM);
  });
});

describe("programs and uniforms", () => {
  function linked() {
    const h = harness();
    const { gl } = h;
    h.handlers.set("glGetProgramiv", (_program, pname, out) => {
      const values = new Map([
        [gl.LINK_STATUS, 1],
        [gl.ACTIVE_UNIFORMS, 2],
        [0x8b87 /* ACTIVE_UNIFORM_MAX_LENGTH */, 16],
      ]);
      (out as Int32Array)[0] = values.get(pname as number) ?? 0;
    });
    const uniforms = [
      ["u_color", gl.FLOAT_VEC3],
      ["u_on[0]", gl.BOOL],
    ] as const;
    h.handlers.set("glGetActiveUniform", (_p, index, _size, length, size, type, name) => {
      const [text, kind] = requireFixture(uniforms[index as number], "Missing active uniform");
      const bytes = new TextEncoder().encode(text);
      (name as Uint8Array).set(bytes);
      (length as Int32Array)[0] = bytes.length;
      (size as Int32Array)[0] = 1;
      (type as Uint32Array)[0] = kind;
    });
    h.handlers.set("glGetUniformLocation", (_p, name) => {
      const text = new TextDecoder().decode(name as Uint8Array);
      return text.startsWith("u_color") ? 3 : text.startsWith("u_on") ? 4 : -1;
    });
    const program = gl.createProgram();
    gl.linkProgram(program);
    return { ...h, program };
  }

  test("uniformMatrix with transpose=true is INVALID_VALUE", () => {
    const h = linked();
    const { gl, program } = h;
    gl.useProgram(program);
    const location = gl.getUniformLocation(program, "u_color");
    h.clear();
    gl.uniformMatrix4fv(location, true, new Float32Array(16));
    expect(gl.getError()).toBe(gl.INVALID_VALUE);
    expect(h.named("glUniformMatrix4fv")).toHaveLength(0);
    const matrix = new Float32Array(16);
    gl.uniformMatrix4fv(location, false, matrix);
    expect(h.named("glUniformMatrix4fv")[0].args).toEqual([3, 1, 0, matrix]);
  });

  test("uniform vectors: count from the length, bad lengths refused", () => {
    const h = linked();
    const { gl, program } = h;
    gl.useProgram(program);
    const location = gl.getUniformLocation(program, "u_color");
    h.clear();
    gl.uniform3fv(location, [1, 2, 3, 4, 5, 6]);
    const call = h.named("glUniform3fv")[0];
    expect(call.args[1]).toBe(2);
    expect([...(call.args[2] as Float32Array)]).toEqual([1, 2, 3, 4, 5, 6]);
    gl.uniform3fv(location, [1, 2]);
    expect(gl.getError()).toBe(gl.INVALID_VALUE);
    gl.uniform3f(null, 1, 2, 3); // a null location is silently ignored
    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(h.named("glUniform3f")).toHaveLength(0);
  });

  test("a location only works with its program and its link", () => {
    const h = linked();
    const { gl, program } = h;
    const location = gl.getUniformLocation(program, "u_color");
    const other = gl.createProgram();
    gl.linkProgram(other);
    gl.useProgram(other);
    h.clear();
    gl.uniform3f(location, 1, 2, 3);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    gl.useProgram(program);
    gl.linkProgram(program); // relinking invalidates old locations
    gl.uniform3f(location, 1, 2, 3);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    expect(h.named("glUniform3f")).toHaveLength(0);
    gl.uniform3f(gl.getUniformLocation(program, "u_color"), 1, 2, 3);
    expect(h.named("glUniform3f")).toHaveLength(1);
  });

  test("getUniform decodes by the uniform's type", () => {
    const h = linked();
    const { gl, program } = h;
    h.handlers.set("glGetUniformfv", (_p, _l, out) => {
      (out as Float32Array).set([1, 2, 3]);
    });
    h.handlers.set("glGetUniformiv", (_p, _l, out) => {
      (out as Int32Array).set([1]);
    });
    const color = gl.getUniformLocation(program, "u_color");
    const on = gl.getUniformLocation(program, "u_on[0]");
    if (!color || !on) throw new Error("no locations");
    expect(gl.getUniform(program, color)).toEqual(new Float32Array([1, 2, 3]));
    expect(gl.getUniform(program, on)).toBe(true);
    expect(gl.getUniformLocation(program, "missing")).toBeNull();
  });

  test("shader source stays in JavaScript and is passed at compile", () => {
    const h = harness();
    const { gl } = h;
    let compiled = "";
    h.handlers.set("glShaderSource", (_shader, count, strings, lengths) => {
      expect(count).toBe(1);
      const length = (lengths as Int32Array)[0];
      const address = Number((strings as BigUint64Array)[0]);
      compiled = new TextDecoder().decode(new Uint8Array(toArrayBuffer(address, 0, length)));
    });
    const shader = gl.createShader(gl.VERTEX_SHADER);
    if (!shader) throw new Error("no shader");
    expect(gl.getShaderSource(shader)).toBe("");
    gl.shaderSource(shader, "void main() {}");
    expect(h.named("glShaderSource")).toHaveLength(0);
    expect(gl.getShaderSource(shader)).toBe("void main() {}");
    gl.compileShader(shader);
    expect(compiled).toBe("void main() {}");
    expect(h.calls.at(-1)?.name).toBe("glCompileShader");
  });
});

describe("texture uploads", () => {
  test("FLIP_Y and PREMULTIPLY_ALPHA on a 3-pixel-wide RGBA image", () => {
    const h = harness();
    const { gl } = h;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    // prettier-ignore
    const pixels = new Uint8Array([
      200, 100, 50, 255,   100, 100, 100, 128,   255, 255, 255, 0,
      10, 20, 30, 255,     40, 50, 60, 51,       70, 80, 90, 102,
    ]);
    const copy = pixels.slice();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 3, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    const uploaded = h.named("glTexImage2D")[0].args[8] as Uint8Array;
    // prettier-ignore
    expect([...uploaded]).toEqual([
      10, 20, 30, 255,     8, 10, 12, 51,        28, 32, 36, 102,
      200, 100, 50, 255,   50, 50, 50, 128,      0, 0, 0, 0,
    ]);
    expect(pixels).toEqual(copy); // the program's array is untouched
  });

  test("FLIP_Y keeps UNPACK_ALIGNMENT row padding on a 3-pixel-wide RGB image", () => {
    const h = harness();
    const { gl } = h;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true); // no alpha: no effect
    // 9 bytes a row, padded to 12; the last row is unpadded (21 bytes).
    // prettier-ignore
    const pixels = new Uint8Array([
      1, 2, 3, 4, 5, 6, 7, 8, 9,   0, 0, 0,
      11, 12, 13, 14, 15, 16, 17, 18, 19,
    ]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 3, 2, 0, gl.RGB, gl.UNSIGNED_BYTE, pixels);
    const uploaded = h.named("glTexImage2D")[0].args[8] as Uint8Array;
    // prettier-ignore
    expect([...uploaded]).toEqual([
      11, 12, 13, 14, 15, 16, 17, 18, 19,   0, 0, 0,
      1, 2, 3, 4, 5, 6, 7, 8, 9,
    ]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 3, 2, 0, gl.RGB, gl.UNSIGNED_BYTE, pixels.subarray(1));
    expect(gl.getError()).toBe(gl.INVALID_OPERATION); // 20 bytes < 21
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 3, 2, 0, gl.RGB, gl.UNSIGNED_BYTE, new Float32Array(8));
    expect(gl.getError()).toBe(gl.INVALID_OPERATION); // view type
    expect(h.named("glTexImage2D")).toHaveLength(1);
  });

  test("without FLIP_Y or PREMULTIPLY the view is passed through; null is a null pointer", () => {
    const h = harness();
    const { gl } = h;
    const pixels = new Uint8Array(16);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 1, 1, 2, 2, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    expect(h.named("glTexSubImage2D")[0].args[8]).toBe(pixels);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 4, 4, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    expect(h.named("glTexImage2D")[0].args[8]).toBeNull();
  });

  test("an ImageData-shaped source converts to the requested format", () => {
    const h = harness();
    const { gl } = h;
    const image = {
      width: 2,
      height: 2,
      // prettier-ignore
      data: new Uint8ClampedArray([
        255, 0, 0, 255,   0, 255, 0, 128,
        0, 0, 255, 255,   100, 100, 100, 0,
      ]),
    };
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    const rgba = h.named("glTexImage2D")[0].args;
    expect(rgba.slice(0, 8)).toEqual([
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      2,
      2,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
    ]);
    // prettier-ignore
    expect([...(rgba[8] as Uint8Array)]).toEqual([
      0, 0, 255, 255,   0, 0, 0, 0,
      255, 0, 0, 255,   0, 128, 0, 128,
    ]);

    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGB, gl.UNSIGNED_BYTE, image);
    // 6 bytes a row padded to 8 by UNPACK_ALIGNMENT 4.
    // prettier-ignore
    expect([...(h.named("glTexSubImage2D")[0].args[8] as Uint8Array)]).toEqual([
      255, 0, 0, 0, 255, 0,   0, 0,
      0, 0, 255, 100, 100, 100,   0, 0,
    ]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_SHORT_5_6_5, image);
    expect([...(h.named("glTexImage2D")[1].args[8] as Uint16Array)]).toEqual([
      0xf800, 0x07e0, 0x001f, 0x632c,
    ]);
    expect(() => {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, {});
    }).toThrow("TexImageSource is not available in a native worker");
  });
});

describe("extensions", () => {
  test("filters unavailable extensions without requesting them or queuing a GL error", () => {
    for (const version of [1, 2] as const) {
      const h = harness({ version, requestable: [] });
      const unavailable = version === 1 ? "ANGLE_instanced_arrays" : "EXT_color_buffer_float";
      expect(h.gl.getSupportedExtensions()).not.toContain(unavailable);
      expect(h.gl.getExtension(unavailable)).toBeNull();
      expect(h.named("glRequestExtensionANGLE")).toHaveLength(0);
      expect(h.gl.getError()).toBe(h.gl.NO_ERROR);
    }
  });

  test("an already enabled extension remains available without a request", () => {
    const h = harness({ version: 2, requestable: [], enabled: ["GL_EXT_color_buffer_float"] });
    expect(h.gl.getSupportedExtensions()).toContain("EXT_color_buffer_float");
    expect(h.gl.getExtension("EXT_color_buffer_float")).not.toBeNull();
    expect(h.named("glRequestExtensionANGLE")).toHaveLength(0);
  });

  test("a refused request returns null and consumes only its own GL error", () => {
    const h = harness({ version: 2 });
    h.glErrors.push(h.gl.OUT_OF_MEMORY);
    h.handlers.set("glRequestExtensionANGLE", () => void h.glErrors.push(h.gl.INVALID_OPERATION));
    expect(h.gl.getExtension("EXT_color_buffer_float")).toBeNull();
    expect(h.gl.getSupportedExtensions()).not.toContain("EXT_color_buffer_float");
    expect(h.gl.getError()).toBe(h.gl.OUT_OF_MEMORY);
    expect(h.gl.getError()).toBe(h.gl.NO_ERROR);
  });

  test("context loss during an extension request reaches getError", () => {
    const h = harness({ version: 2 });
    h.handlers.set("glRequestExtensionANGLE", () => void h.glErrors.push(GL_CONTEXT_LOST));
    expect(h.gl.getExtension("EXT_color_buffer_float")).toBeNull();
    expect(h.gl.getError()).toBe(h.gl.CONTEXT_LOST_WEBGL);
    expect(h.gl.isContextLost()).toBe(true);
    expect(h.gl.getError()).toBe(h.gl.NO_ERROR);
  });
  test("the supported list, identity, case-insensitivity and one GL request", () => {
    const h = harness();
    const { gl } = h;
    const supportedExtensions = gl.getSupportedExtensions();
    expect(supportedExtensions).not.toBeNull();
    if (supportedExtensions === null) throw new Error("WebGL extensions unavailable");
    for (const extension of [
      "ANGLE_instanced_arrays",
      "OES_element_index_uint",
      "OES_standard_derivatives",
      "OES_texture_float",
      "OES_vertex_array_object",
      "WEBGL_lose_context",
      "EXT_blend_minmax",
    ]) {
      expect(supportedExtensions).toContain(extension);
    }
    h.clear();
    const minmax = gl.getExtension("EXT_blend_minmax");
    expect(minmax?.MAX_EXT).toBe(0x8008);
    expect(gl.getExtension("ext_BLEND_minmax")).toBe(minmax);
    expect(gl.getExtension("EXT_blend_minmax")).toBe(minmax);
    const requests = h.named("glRequestExtensionANGLE");
    expect(requests).toHaveLength(1);
    expect(new TextDecoder().decode(requests[0].args[0] as Uint8Array)).toBe(
      "GL_EXT_blend_minmax\0",
    );
    expect(gl.getExtension("WEBGL_lose_context")).toBe(gl.getExtension("WEBGL_lose_context"));
    expect(h.named("glRequestExtensionANGLE")).toHaveLength(1);
    expect(gl.getExtension("WEBGL_draw_buffers")).toBeNull();
    expect(gl.getExtension("nope")).toBeNull();
  });

  test("ANGLE_instanced_arrays forwards with the offset as the pointer value", () => {
    const h = harness();
    const ext = h.gl.getExtension("ANGLE_instanced_arrays");
    if (!ext) throw new Error("no ANGLE_instanced_arrays");
    h.clear();
    ext.vertexAttribDivisorANGLE(1, 1);
    ext.drawArraysInstancedANGLE(h.gl.TRIANGLES, 0, 3, 5);
    ext.drawElementsInstancedANGLE(h.gl.TRIANGLES, 6, h.gl.UNSIGNED_SHORT, 0, 5);
    ext.drawElementsInstancedANGLE(h.gl.TRIANGLES, 6, h.gl.UNSIGNED_SHORT, 12, 5);
    expect(h.calls.map((call) => [call.name, ...call.args])).toEqual([
      ["glVertexAttribDivisorANGLE", 1, 1],
      ["glDrawArraysInstancedANGLE", 4, 0, 3, 5],
      ["glDrawElementsInstancedANGLE", 4, 6, 0x1403, null, 5],
      ["glDrawElementsInstancedANGLE", 4, 6, 0x1403, 12, 5],
    ]);
  });

  test("OES_vertex_array_object wraps vertex arrays", () => {
    const h = harness();
    const { gl } = h;
    const ext = gl.getExtension("OES_vertex_array_object");
    if (!ext) throw new Error("no OES_vertex_array_object");
    expect(ext.VERTEX_ARRAY_BINDING_OES).toBe(0x85b5);
    h.clear();
    const vao = ext.createVertexArrayOES();
    expect(h.named("glGenVertexArraysOES")).toHaveLength(1);
    expect(ext.isVertexArrayOES(vao)).toBe(false); // not bound yet
    ext.bindVertexArrayOES(vao);
    expect(h.named("glBindVertexArrayOES")[0].args).toEqual([100]);
    expect(ext.isVertexArrayOES(vao)).toBe(true);
    expect(gl.getParameter(ext.VERTEX_ARRAY_BINDING_OES)).toBe(vao);
    ext.deleteVertexArrayOES(vao);
    expect(h.named("glDeleteVertexArraysOES")).toHaveLength(1);
    expect(gl.getParameter(ext.VERTEX_ARRAY_BINDING_OES)).toBeNull();
    expect(ext.isVertexArrayOES(vao)).toBe(false);
    ext.bindVertexArrayOES(vao);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    ext.bindVertexArrayOES(null);
    expect(h.named("glBindVertexArrayOES").at(-1)?.args).toEqual([0]);
  });
});

describe("marshalling", () => {
  test("buffers, attribute pointers and draw offsets", () => {
    const h = harness();
    const { gl } = h;
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    h.clear();
    const floats = new Float32Array([1, 2, 3]);
    gl.bufferData(gl.ARRAY_BUFFER, floats, gl.STATIC_DRAW);
    gl.bufferData(gl.ARRAY_BUFFER, 64, gl.DYNAMIC_DRAW);
    const raw = new ArrayBuffer(8);
    gl.bufferSubData(gl.ARRAY_BUFFER, 4, raw);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, new DataView(raw, 2, 4));
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, true, 0, 24);
    gl.drawElements(gl.TRIANGLES, 3, gl.UNSIGNED_SHORT, 6);
    gl.colorMask(true, false, true, false);
    const calls = h.calls.map((call) => [call.name, ...call.args]);
    expect(calls[0]).toEqual(["glBufferData", gl.ARRAY_BUFFER, 12, floats, gl.STATIC_DRAW]);
    expect(calls[1]).toEqual(["glBufferData", gl.ARRAY_BUFFER, 64, null, gl.DYNAMIC_DRAW]);
    expect(calls[2].slice(0, 4)).toEqual(["glBufferSubData", gl.ARRAY_BUFFER, 4, 8]);
    expect((calls[2][4] as Uint8Array).buffer).toBe(raw);
    expect(calls[3].slice(0, 4)).toEqual(["glBufferSubData", gl.ARRAY_BUFFER, 0, 4]);
    expect(calls[4]).toEqual(["glVertexAttribPointer", 0, 3, gl.FLOAT, 0, 12, null]);
    expect(calls[5]).toEqual(["glVertexAttribPointer", 1, 2, gl.FLOAT, 1, 0, 24]);
    expect(calls[6]).toEqual(["glDrawElements", gl.TRIANGLES, 3, gl.UNSIGNED_SHORT, 6]);
    expect(calls[7]).toEqual(["glColorMask", 1, 0, 1, 0]);
    gl.drawElements(gl.TRIANGLES, 3, gl.UNSIGNED_SHORT, -2);
    expect(gl.getError()).toBe(gl.INVALID_VALUE);
    gl.vertexAttrib4fv(0, [1, 2]);
    expect(gl.getError()).toBe(gl.INVALID_VALUE);
  });

  test("renderbuffer formats are WebGL 1's and report as requested", () => {
    const h = harness();
    const { gl } = h;
    h.handlers.set("glGetRenderbufferParameteriv", (_t, pname, out) => {
      (out as Int32Array)[0] = pname === gl.RENDERBUFFER_WIDTH ? 16 : 0;
    });
    gl.bindRenderbuffer(gl.RENDERBUFFER, gl.createRenderbuffer());
    expect(gl.getRenderbufferParameter(gl.RENDERBUFFER, gl.RENDERBUFFER_INTERNAL_FORMAT)).toBe(
      gl.RGBA4,
    );
    gl.renderbufferStorage(gl.RENDERBUFFER, 0x8058 /* RGBA8 */, 16, 16);
    expect(gl.getError()).toBe(gl.INVALID_ENUM);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_STENCIL, 16, 16);
    expect(gl.getRenderbufferParameter(gl.RENDERBUFFER, gl.RENDERBUFFER_INTERNAL_FORMAT)).toBe(
      gl.DEPTH_STENCIL,
    );
    expect(gl.getRenderbufferParameter(gl.RENDERBUFFER, gl.RENDERBUFFER_WIDTH)).toBe(16);
    expect(h.named("glRenderbufferStorage")).toHaveLength(1);
  });
});

describe("WebGL2 core subset", () => {
  test("an ES 3.0 context reports WebGL 2 and has core vertex arrays", () => {
    const h = harness({ version: 2 });
    const gl = h.gl as unknown as WebGL2RenderingContext;
    expect(gl.getParameter(gl.VERSION)).toBe("WebGL 2.0 (OpenGL ES 3.0 ANGLE)");
    expect(gl.getParameter(gl.SHADING_LANGUAGE_VERSION)).toContain("GLSL ES 3.00");
    // What WebGL2 made core is no longer an extension.
    expect(gl.getExtension("OES_vertex_array_object")).toBeNull();
    expect(gl.getSupportedExtensions()).toEqual(["EXT_color_buffer_float", "WEBGL_lose_context"]);
    h.clear();
    const vao = gl.createVertexArray();
    expect(h.named("glGenVertexArrays")).toHaveLength(1);
    gl.bindVertexArray(vao);
    expect(h.named("glBindVertexArray")[0].args).toEqual([100]);
    expect(gl.isVertexArray(vao)).toBe(true);
    expect(gl.getParameter(gl.VERTEX_ARRAY_BINDING)).toBe(vao);
    gl.deleteVertexArray(vao);
    expect(h.named("glDeleteVertexArrays")).toHaveLength(1);
    expect(gl.getParameter(gl.VERTEX_ARRAY_BINDING)).toBeNull();
    gl.enable(gl.RASTERIZER_DISCARD);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  // projectM renders its motion vectors into an RG16F texture; without the
  // extension ANGLE calls that attachment incomplete, as a browser would.
  test("EXT_color_buffer_float enables ANGLE's float colour buffers once", () => {
    const h = harness({ version: 2 });
    const gl = h.gl as unknown as WebGL2RenderingContext;
    h.clear();
    const extension = gl.getExtension("EXT_color_buffer_float");
    expect(extension).not.toBeNull();
    expect(gl.getExtension("ext_color_buffer_float")).toBe(extension);
    const requests = h.named("glRequestExtensionANGLE");
    expect(requests).toHaveLength(1);
    expect(new TextDecoder().decode(requests[0].args[0] as Uint8Array)).toBe(
      "GL_EXT_color_buffer_float\0",
    );
    // WebGL 1 has no float colour buffers of this kind.
    expect(harness().gl.getExtension("EXT_color_buffer_float")).toBeNull();
  });

  test("a WebGL 1 context has neither", () => {
    const { gl } = harness();
    expect((gl as unknown as { createVertexArray?: unknown }).createVertexArray).toBeUndefined();
    gl.enable(0x8c89);
    expect(gl.getError()).toBe(gl.INVALID_ENUM);
  });
});

// The WebGL2 entry points WebRender (Gecko's GPU path) needs on native.
describe("WebGL2 beyond the core subset", () => {
  const READ_FRAMEBUFFER = 0x8ca8,
    DRAW_FRAMEBUFFER = 0x8ca9,
    PIXEL_UNPACK_BUFFER = 0x88ec,
    RED = 0x1903,
    R8 = 0x8229,
    UNSIGNED_BYTE = 0x1401,
    UNPACK_ROW_LENGTH = 0x0cf2,
    TEXTURE_2D = 0x0de1;
  type Gl2 = WebGL2RenderingContext;

  test("binds read and draw framebuffers apart; reads use the read one", () => {
    const h = harness({ version: 2 });
    const gl = h.gl as unknown as Gl2;
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(DRAW_FRAMEBUFFER, fb);
    expect(gl.getParameter(gl.FRAMEBUFFER_BINDING)).toBe(fb);
    expect(gl.getParameter(0x8caa)).toBe(null);
    h.clear();
    gl.blitFramebuffer(0, 0, 4, 4, 0, 0, 4, 4, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    // The read framebuffer is the drawing buffer: resolved around the blit.
    expect(h.calls.map((c) => c.name)).toEqual(["readBegin", "glBlitFramebuffer", "readEnd"]);
    expect(gl.getError()).toBe(gl.NO_ERROR);
    // WebGL 1 refuses the targets.
    const one = harness();
    one.gl.bindFramebuffer(READ_FRAMEBUFFER, null);
    expect(one.gl.getError()).toBe(one.gl.INVALID_ENUM);
  });

  test("uploads RED bytes with a row length, and from a pixel unpack buffer", () => {
    const h = harness({ version: 2 });
    const gl = h.gl as unknown as Gl2;
    gl.texStorage2D(TEXTURE_2D, 1, R8, 8, 8);
    gl.pixelStorei(UNPACK_ROW_LENGTH, 16);
    // 3 rows of a 16-wide image: 2 full rows + 4 pixels.
    gl.texSubImage2D(TEXTURE_2D, 0, 0, 0, 4, 3, RED, UNSIGNED_BYTE, new Uint8Array(36));
    expect(gl.getError()).toBe(gl.NO_ERROR);
    gl.texSubImage2D(TEXTURE_2D, 0, 0, 0, 4, 3, RED, UNSIGNED_BYTE, new Uint8Array(35));
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    // An offset is a source only while a PIXEL_UNPACK_BUFFER is bound.
    gl.texSubImage2D(
      TEXTURE_2D,
      0,
      0,
      0,
      4,
      3,
      RED,
      UNSIGNED_BYTE,
      64 as unknown as ArrayBufferView,
    );
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    gl.bindBuffer(PIXEL_UNPACK_BUFFER, gl.createBuffer());
    h.clear();
    gl.texSubImage2D(
      TEXTURE_2D,
      0,
      0,
      0,
      4,
      3,
      RED,
      UNSIGNED_BYTE,
      64 as unknown as ArrayBufferView,
    );
    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(h.named("glTexSubImage2D")[0].args[8]).toBe(64);
    expect(h.named("glTexStorage2D").length).toBe(0); // cleared above
  });

  test("names the drawing buffer's attachments when invalidating it", () => {
    const h = harness({ version: 2 });
    const gl = h.gl as unknown as Gl2;
    gl.invalidateFramebuffer(gl.FRAMEBUFFER, [0x1800, 0x1801]); // COLOR, DEPTH
    const [call] = h.named("glInvalidateFramebuffer");
    expect([...(call.args[2] as Uint32Array)]).toEqual([0x8ce0, 0x8d00]);
  });
});

describe("WebGL2 bounds that keep GL inside the caller's memory", () => {
  const PIXEL_UNPACK_BUFFER = 0x88ec,
    RED = 0x1903,
    UNSIGNED_BYTE = 0x1401,
    TEXTURE_2D = 0x0de1;
  type Gl2 = WebGL2RenderingContext;

  test("a deleted unpack buffer no longer makes an offset a source", () => {
    const h = harness({ version: 2 });
    const gl = h.gl as unknown as Gl2;
    const buffer = gl.createBuffer();
    gl.bindBuffer(PIXEL_UNPACK_BUFFER, buffer);
    gl.deleteBuffer(buffer);
    h.clear();
    gl.texSubImage2D(
      TEXTURE_2D,
      0,
      0,
      0,
      4,
      4,
      RED,
      UNSIGNED_BYTE,
      64 as unknown as ArrayBufferView,
    );
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    expect(h.named("glTexSubImage2D").length).toBe(0);
  });

  test("row lengths and skips count toward the view's size, both ways", () => {
    const h = harness({ version: 2 });
    const gl = h.gl as unknown as Gl2;
    gl.pixelStorei(0x0cf2, 2); // UNPACK_ROW_LENGTH below the width
    gl.texSubImage2D(TEXTURE_2D, 0, 0, 0, 4, 1, RED, UNSIGNED_BYTE, new Uint8Array(64));
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    gl.pixelStorei(0x0cf2, 0);
    gl.pixelStorei(0x0d02, 8); // PACK_ROW_LENGTH
    gl.pixelStorei(0x0d03, 1); // PACK_SKIP_ROWS
    // 2 rows of 8 RGBA pixels skipped one row: 8*4*2 + 2*4 bytes.
    gl.readPixels(0, 0, 2, 2, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(71));
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    h.clear();
    gl.readPixels(0, 0, 2, 2, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(72));
    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(h.named("glReadPixels").length).toBe(1);
  });

  test("a NaN pixel-store value is 0 to both the bounds check and GL", () => {
    const h = harness({ version: 2 });
    const gl = h.gl as unknown as Gl2;
    gl.pixelStorei(0x0cf3, Number.NaN); // UNPACK_SKIP_ROWS
    expect(h.named("glPixelStorei").at(-1)?.args[1]).toBe(0);
    gl.texSubImage2D(TEXTURE_2D, 0, 0, 0, 4, 4, RED, UNSIGNED_BYTE, new Uint8Array(3));
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
  });
});

// The WebGL2 entry points projectM's Emscripten glue calls (projectm-coverage
// .test.ts holds the names to the glue), in the shapes the glue calls them:
// Emscripten passes a range of the wasm heap as (view, srcOffset, length).
describe("WebGL2 entry points projectM needs", () => {
  const TEXTURE_2D = 0x0de1,
    TEXTURE_3D = 0x806f,
    RGBA = 0x1908,
    RGBA8 = 0x8058,
    UNSIGNED_BYTE = 0x1401,
    PIXEL_UNPACK_BUFFER = 0x88ec,
    ARRAY_BUFFER = 0x8892,
    STATIC_DRAW = 0x88e4,
    COLOR_ATTACHMENT0 = 0x8ce0,
    COLOR_ATTACHMENT1 = 0x8ce1,
    BACK = 0x0405,
    ACTIVE_UNIFORM_BLOCKS = 0x8a36,
    UNIFORM_BLOCK_NAME_LENGTH = 0x8a41,
    TEXTURE_MIN_FILTER = 0x2801,
    LINEAR = 0x2601;
  type Gl2 = WebGL2RenderingContext;
  const webgl2 = () => {
    const h = harness({ version: 2 });
    return { ...h, gl: h.gl as unknown as Gl2 };
  };
  /** The byte range of the wasm "heap" a pointer argument covers. */
  const range = (pointer: GlPointer) => {
    const view = pointer as ArrayBufferView;
    return [view.byteOffset, view.byteLength];
  };

  /** A linked WebGL2 program with one uniform at location 3. */
  function linked2() {
    const h = webgl2();
    const { gl } = h;
    h.handlers.set("glGetProgramiv", (_program, pname, out) => {
      const values = new Map([
        [gl.LINK_STATUS, 1],
        [gl.ACTIVE_UNIFORMS, 1],
        [0x8b87 /* ACTIVE_UNIFORM_MAX_LENGTH */, 16],
        [ACTIVE_UNIFORM_BLOCKS, 2],
      ]);
      (out as Int32Array)[0] = values.get(pname as number) ?? 0;
    });
    h.handlers.set("glGetActiveUniform", (_p, _index, _size, length, size, type, name) => {
      const bytes = new TextEncoder().encode("u_m");
      (name as Uint8Array).set(bytes);
      (length as Int32Array)[0] = bytes.length;
      (size as Int32Array)[0] = 1;
      (type as Uint32Array)[0] = gl.FLOAT_MAT4;
    });
    h.handlers.set("glGetUniformLocation", () => 3);
    const program = gl.createProgram();
    gl.linkProgram(program);
    gl.useProgram(program);
    const location = gl.getUniformLocation(program, "u_m");
    h.clear();
    return { ...h, program, location };
  }

  test("samplers: create, bind, parameterize, delete", () => {
    const h = webgl2();
    const { gl } = h;
    const sampler = gl.createSampler();
    expect(h.named("glGenSamplers")).toHaveLength(1);
    expect(gl.isSampler(sampler)).toBe(true);
    gl.bindSampler(2, sampler);
    expect(h.named("glBindSampler")[0].args).toEqual([2, 100]);
    gl.samplerParameteri(sampler, TEXTURE_MIN_FILTER, LINEAR);
    expect(h.named("glSamplerParameteri")[0].args).toEqual([100, TEXTURE_MIN_FILTER, LINEAR]);
    gl.bindSampler(2, null);
    expect(h.named("glBindSampler")[1].args).toEqual([2, 0]);
    gl.deleteSampler(sampler);
    const [deleted] = h.named("glDeleteSamplers");
    expect(deleted.args[0]).toBe(1);
    expect((deleted.args[1] as Uint32Array)[0]).toBe(100);
    expect(gl.isSampler(sampler)).toBe(false);
    expect(gl.getError()).toBe(gl.NO_ERROR);
    // A deleted sampler is unusable; a second delete is a no-op.
    gl.bindSampler(0, sampler);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    gl.deleteSampler(sampler);
    expect(h.named("glDeleteSamplers")).toHaveLength(1);
    expect(h.named("glBindSampler")).toHaveLength(2);
    expect(() => {
      gl.samplerParameteri(null as unknown as WebGLSampler, 0, 0);
    }).toThrow(TypeError);
    expect(() => {
      gl.bindSampler(0, {} as WebGLSampler);
    }).toThrow(TypeError);
  });

  test("a sampler from before a restore is foreign; a lost context makes none", () => {
    const h = webgl2();
    const { gl } = h;
    const sampler = gl.createSampler();
    restoreNativeWebGL(h.gl);
    h.clear();
    gl.bindSampler(0, sampler);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    expect(h.named("glBindSampler")).toHaveLength(0);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    expect(gl.createSampler()).toBeNull();
  });

  test("drawBuffers: BACK is the drawing buffer's attachment; FBO lists pass through", () => {
    const h = webgl2();
    const { gl } = h;
    const scratch = [BACK];
    gl.drawBuffers(scratch);
    scratch[0] = 0; // Emscripten reuses its array; the call kept a copy.
    const [back] = h.named("glDrawBuffers");
    expect(back.args[0]).toBe(1);
    expect([...(back.args[1] as Uint32Array)]).toEqual([COLOR_ATTACHMENT0]);
    // The default framebuffer takes only BACK or NONE.
    gl.drawBuffers([COLOR_ATTACHMENT0]);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    gl.drawBuffers([BACK, BACK]);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    expect(h.named("glDrawBuffers")).toHaveLength(1);
    gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
    gl.drawBuffers([COLOR_ATTACHMENT0, COLOR_ATTACHMENT1]);
    const [, fbo] = h.named("glDrawBuffers");
    expect(fbo.args[0]).toBe(2);
    expect([...(fbo.args[1] as Uint32Array)]).toEqual([COLOR_ATTACHMENT0, COLOR_ATTACHMENT1]);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  test("texImage3D uploads a heap range, a pixel unpack buffer offset, or nothing", () => {
    const h = webgl2();
    const { gl } = h;
    const heap = new Uint8Array(1024);
    // 2×2×2 RGBA bytes: 32 bytes from element 64.
    gl.texImage3D(TEXTURE_3D, 0, RGBA8, 2, 2, 2, 0, RGBA, UNSIGNED_BYTE, heap, 64);
    const [upload] = h.named("glTexImage3D");
    expect(upload.args.slice(0, 9)).toEqual([
      TEXTURE_3D,
      0,
      RGBA8,
      2,
      2,
      2,
      0,
      RGBA,
      UNSIGNED_BYTE,
    ]);
    expect(range(upload.args[9])).toEqual([64, 960]);
    expect(gl.getError()).toBe(gl.NO_ERROR);
    gl.texImage3D(TEXTURE_3D, 0, RGBA8, 4, 4, 4, 0, RGBA, UNSIGNED_BYTE, null);
    expect(h.named("glTexImage3D")[1].args[9]).toBeNull();
    // Too few bytes after the offset, and an offset past the view.
    gl.texImage3D(TEXTURE_3D, 0, RGBA8, 2, 2, 2, 0, RGBA, UNSIGNED_BYTE, heap, 1000);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    gl.texImage3D(TEXTURE_3D, 0, RGBA8, 2, 2, 2, 0, RGBA, UNSIGNED_BYTE, heap, 2000);
    expect(gl.getError()).toBe(gl.INVALID_VALUE);
    // An offset is a source only while a PIXEL_UNPACK_BUFFER is bound.
    gl.texImage3D(TEXTURE_3D, 0, RGBA8, 2, 2, 2, 0, RGBA, UNSIGNED_BYTE, 16);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    gl.bindBuffer(PIXEL_UNPACK_BUFFER, gl.createBuffer());
    gl.texImage3D(TEXTURE_3D, 0, RGBA8, 2, 2, 2, 0, RGBA, UNSIGNED_BYTE, 16);
    expect(h.named("glTexImage3D")[2].args[9]).toBe(16);
    expect(h.named("glTexImage3D")).toHaveLength(3);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  test("texImage3D sizes images by UNPACK_IMAGE_HEIGHT and refuses FLIP_Y", () => {
    const h = webgl2();
    const { gl } = h;
    gl.pixelStorei(0x806e, 4); // UNPACK_IMAGE_HEIGHT: each 2-row image takes 4 rows
    // Two images of 4 rows × 8 bytes, the last only 2 rows: 32 + 16 bytes.
    gl.texImage3D(TEXTURE_3D, 0, RGBA8, 2, 2, 2, 0, RGBA, UNSIGNED_BYTE, new Uint8Array(47));
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    gl.texImage3D(TEXTURE_3D, 0, RGBA8, 2, 2, 2, 0, RGBA, UNSIGNED_BYTE, new Uint8Array(48));
    expect(gl.getError()).toBe(gl.NO_ERROR);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage3D(TEXTURE_3D, 0, RGBA8, 2, 2, 2, 0, RGBA, UNSIGNED_BYTE, new Uint8Array(48));
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
    expect(h.named("glTexImage3D")).toHaveLength(1);
  });

  test("a WebGL 1 context has none of them", () => {
    const { gl } = harness();
    const one = gl as unknown as Record<string, unknown>;
    for (const name of [
      "createSampler",
      "bindSampler",
      "drawBuffers",
      "texImage3D",
      "uniformMatrix3x4fv",
      "getActiveUniformBlockName",
    ])
      expect(one[name]).toBeUndefined();
    gl.getProgramParameter(gl.createProgram(), ACTIVE_UNIFORM_BLOCKS);
    expect(gl.getError()).toBe(gl.INVALID_ENUM);
  });

  test("uniformMatrix3x4fv and uniformMatrix4fv take a heap range; transpose reaches GL", () => {
    const h = linked2();
    const { gl, location } = h;
    const heap = new Float32Array(256);
    gl.uniformMatrix3x4fv(location, true, heap, 8, 24);
    const [three] = h.named("glUniformMatrix3x4fv");
    expect(three.args.slice(0, 3)).toEqual([3, 2, 1]);
    expect(range(three.args[3])).toEqual([32, 96]);
    gl.uniformMatrix4fv(location, false, heap, 16, 16);
    const [four] = h.named("glUniformMatrix4fv");
    expect(four.args.slice(0, 3)).toEqual([3, 1, 0]);
    expect(range(four.args[3])).toEqual([64, 64]);
    expect(gl.getError()).toBe(gl.NO_ERROR);
    // A range past the values, and one that is not whole matrices.
    gl.uniformMatrix4fv(location, false, heap, 250, 16);
    expect(gl.getError()).toBe(gl.INVALID_VALUE);
    gl.uniformMatrix3x4fv(location, false, heap, 0, 13);
    expect(gl.getError()).toBe(gl.INVALID_VALUE);
    expect(h.named("glUniformMatrix4fv")).toHaveLength(1);
    expect(h.named("glUniformMatrix3x4fv")).toHaveLength(1);
  });

  test("uniform vectors take a heap range of floats or ints", () => {
    const h = linked2();
    const { gl, location } = h;
    const floats = new Float32Array(64);
    const ints = new Int32Array(64);
    gl.uniform1fv(location, floats, 4, 3);
    gl.uniform2fv(location, floats, 4, 4);
    gl.uniform3fv(location, floats, 4, 6);
    gl.uniform4fv(location, floats, 4, 8);
    gl.uniform1iv(location, ints, 2, 1);
    gl.uniform2iv(location, ints, 2, 2);
    gl.uniform4iv(location, ints, 2, 4);
    const shape = (name: string) => {
      const [call] = h.named(name);
      return [call.args[1], ...range(call.args[2])];
    };
    expect(shape("glUniform1fv")).toEqual([3, 16, 12]);
    expect(shape("glUniform2fv")).toEqual([2, 16, 16]);
    expect(shape("glUniform3fv")).toEqual([2, 16, 24]);
    expect(shape("glUniform4fv")).toEqual([2, 16, 32]);
    expect(shape("glUniform1iv")).toEqual([1, 8, 4]);
    expect(shape("glUniform2iv")).toEqual([1, 8, 8]);
    expect(shape("glUniform4iv")).toEqual([1, 8, 16]);
    expect(gl.getError()).toBe(gl.NO_ERROR);
    // srcLength 0 is "to the end"; a range past the end is refused.
    gl.uniform4fv(location, floats, 60, 0);
    expect(shape("glUniform4fv")).toEqual([2, 16, 32]);
    expect(range(h.named("glUniform4fv")[1].args[2])).toEqual([240, 16]);
    gl.uniform1iv(location, ints, 63, 2);
    expect(gl.getError()).toBe(gl.INVALID_VALUE);
    expect(h.named("glUniform1iv")).toHaveLength(1);
  });

  test("getActiveUniformBlockName and ACTIVE_UNIFORM_BLOCKS", () => {
    const h = linked2();
    const { gl, program } = h;
    h.handlers.set("glGetActiveUniformBlockiv", (_p, _index, pname, out) => {
      if (pname === UNIFORM_BLOCK_NAME_LENGTH) (out as Int32Array)[0] = 7;
    });
    h.handlers.set("glGetActiveUniformBlockName", (_p, _index, _size, length, name) => {
      (name as Uint8Array).set(new TextEncoder().encode("Lights\0"));
      (length as Int32Array)[0] = 6;
    });
    expect(gl.getProgramParameter(program, ACTIVE_UNIFORM_BLOCKS)).toBe(2);
    expect(gl.getActiveUniformBlockName(program, 1)).toBe("Lights");
    const [call] = h.named("glGetActiveUniformBlockName");
    expect(call.args.slice(0, 3)).toEqual([100, 1, 7]);
    expect(gl.getActiveUniformBlockName(program, 2)).toBeNull();
    expect(gl.getError()).toBe(gl.INVALID_VALUE);
    expect(h.named("glGetActiveUniformBlockName")).toHaveLength(1);
  });

  test("bufferData and bufferSubData upload a heap range, not the heap", () => {
    const h = webgl2();
    const { gl } = h;
    const heap = new Uint8Array(256);
    gl.bufferData(ARRAY_BUFFER, heap, STATIC_DRAW, 32, 64);
    const [data] = h.named("glBufferData");
    expect([data.args[0], data.args[1], data.args[3]]).toEqual([ARRAY_BUFFER, 64, STATIC_DRAW]);
    expect(range(data.args[2])).toEqual([32, 64]);
    gl.bufferSubData(ARRAY_BUFFER, 8, heap, 200, 16);
    const [sub] = h.named("glBufferSubData");
    expect(sub.args.slice(0, 3)).toEqual([ARRAY_BUFFER, 8, 16]);
    expect(range(sub.args[3])).toEqual([200, 16]);
    // Elements, not bytes: 4 floats from float 2.
    gl.bufferData(ARRAY_BUFFER, new Float32Array(8), STATIC_DRAW, 2, 4);
    expect(range(h.named("glBufferData")[1].args[2])).toEqual([8, 16]);
    expect(gl.getError()).toBe(gl.NO_ERROR);
    gl.bufferSubData(ARRAY_BUFFER, 0, heap, 250, 16);
    expect(gl.getError()).toBe(gl.INVALID_VALUE);
    expect(h.named("glBufferSubData")).toHaveLength(1);
    // The size form stays as it was.
    gl.bufferData(ARRAY_BUFFER, 128, STATIC_DRAW);
    expect(h.named("glBufferData")[2].args).toEqual([ARRAY_BUFFER, 128, null, STATIC_DRAW]);
  });

  test("texImage2D and compressedTexImage2D take a heap offset; compressed reads a PBO", () => {
    const h = webgl2();
    const { gl } = h;
    const heap = new Uint8Array(1024);
    gl.texImage2D(TEXTURE_2D, 0, RGBA8, 4, 4, 0, RGBA, UNSIGNED_BYTE, heap, 100);
    const [tex] = h.named("glTexImage2D");
    expect(tex.args.slice(0, 8)).toEqual([TEXTURE_2D, 0, RGBA8, 4, 4, 0, RGBA, UNSIGNED_BYTE]);
    expect(range(tex.args[8])).toEqual([100, 924]);
    gl.texImage2D(TEXTURE_2D, 0, RGBA8, 4, 4, 0, RGBA, UNSIGNED_BYTE, heap, 1000);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION); // 24 bytes left, 64 needed
    const DXT1 = 0x83f1;
    gl.compressedTexImage2D(TEXTURE_2D, 0, DXT1, 4, 4, 0, heap, 512, 8);
    const [compressed] = h.named("glCompressedTexImage2D");
    expect(compressed.args.slice(0, 7)).toEqual([TEXTURE_2D, 0, DXT1, 4, 4, 0, 8]);
    expect(range(compressed.args[7])).toEqual([512, 8]);
    gl.compressedTexImage2D(TEXTURE_2D, 0, DXT1, 4, 4, 0, heap, 1020, 8);
    expect(gl.getError()).toBe(gl.INVALID_VALUE);
    gl.compressedTexImage2D(TEXTURE_2D, 0, DXT1, 4, 4, 0, 8, 32);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION); // no PIXEL_UNPACK_BUFFER
    gl.bindBuffer(PIXEL_UNPACK_BUFFER, gl.createBuffer());
    gl.compressedTexImage2D(TEXTURE_2D, 0, DXT1, 4, 4, 0, 8, 32);
    expect(h.named("glCompressedTexImage2D")[1].args.slice(6)).toEqual([8, 32]);
    expect(h.named("glCompressedTexImage2D")).toHaveLength(2);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });
});
