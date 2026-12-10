import { describe, expect, test } from "bun:test";
import { ptr, toArrayBuffer } from "bun:ffi";
import { required as requireFixture } from "../../../std/testing/required.ts";
import type { DrawingBufferAttributes, NativeDrawingBuffer } from "./drawing-buffer.ts";
import {
  createNativeWebGL,
  restoreNativeWebGL,
  type GlPointer,
  type GlesSymbols,
} from "./webgl1.ts";

type Handler = (...args: GlPointer[]) => number | undefined;
interface Call {
  readonly name: string;
  readonly args: readonly GlPointer[];
}

function harness(attributes: Partial<DrawingBufferAttributes> = {}) {
  const calls: Call[] = [];
  const handlers = new Map<string, Handler>();
  const requestable = new TextEncoder().encode("GL_EXT_color_buffer_float\0");
  const enabled = new TextEncoder().encode("\0");
  let nextName = 200;
  let nextSync = 0x1000;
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
          if (name === "glFenceSync") return nextSync++;
          if (name === "glIsSync" || name === "glIsQuery" || name === "glIsTransformFeedback")
            return 1;
          if (name === "glGetString") return ptr(args[0] === 0x93a8 ? requestable : enabled);
          if (name === "glGetError") return 0;
          return 0;
        };
      },
    },
  ) as GlesSymbols;
  let lost = false;
  const buffer: NativeDrawingBuffer = {
    glesLibrary: "/nonexistent/libGLESv2.dylib",
    attributes: {
      alpha: true,
      depth: true,
      stencil: false,
      antialias: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      ...attributes,
    },
    width: 64,
    height: 32,
    defaultFramebuffer: () => 7,
    makeCurrent() {},
    readBegin: () => void calls.push({ name: "readBegin", args: [] }),
    readEnd: () => void calls.push({ name: "readEnd", args: [] }),
    isLost: () => lost,
    lose() {
      lost = true;
    },
    restore() {
      lost = false;
    },
    resize() {},
    commit: () => !lost,
    dispose() {},
  };
  const gl = createNativeWebGL(buffer, gles, 2) as unknown as WebGL2RenderingContext;
  return {
    gl,
    calls,
    handlers,
    named: (name: string) => calls.filter((c) => c.name === name),
    clear: () => void (calls.length = 0),
  };
}

describe("WebGL2 3D textures", () => {
  test("texStorage3D, texSubImage3D, copyTexSubImage3D, compressed3D, and framebufferTextureLayer", () => {
    const h = harness();
    const { gl } = h;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, tex);

    gl.texStorage3D(gl.TEXTURE_3D, 2, 0x8058 /* RGBA8 */, 4, 4, 2);
    expect(h.named("glTexStorage3D")[0]?.args).toEqual([gl.TEXTURE_3D, 2, 0x8058, 4, 4, 2]);

    // Invalid dimensions queue INVALID_VALUE without calling GL.
    h.clear();
    gl.texStorage3D(gl.TEXTURE_3D, 0, 0x8058, 4, 4, 2);
    expect(h.named("glTexStorage3D")).toHaveLength(0);
    expect(gl.getError()).toBe(gl.INVALID_VALUE);

    // texSubImage3D with typed array and srcOffset.
    const data = new Uint8Array(64);
    for (let i = 0; i < data.length; i++) data[i] = i;
    h.clear();
    gl.texSubImage3D(gl.TEXTURE_3D, 0, 1, 1, 0, 2, 2, 2, gl.RGBA, gl.UNSIGNED_BYTE, data, 4);
    const sub = requireFixture(h.named("glTexSubImage3D")[0], "glTexSubImage3D call");
    expect(sub.args.slice(0, 10)).toEqual([
      gl.TEXTURE_3D,
      0,
      1,
      1,
      0,
      2,
      2,
      2,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
    ]);
    expect((sub.args[10] as Uint8Array).byteOffset).toBe(4);

    // copyTexSubImage3D brackets drawing-buffer read.
    h.clear();
    gl.copyTexSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 1, 2, 3, 8, 8);
    expect(h.calls.map((c) => c.name)).toEqual(["readBegin", "glCopyTexSubImage3D", "readEnd"]);

    // compressedTexImage3D and compressedTexSubImage3D with slice range.
    h.clear();
    const compressed = new Uint8Array(32);
    gl.compressedTexImage3D(gl.TEXTURE_3D, 0, 0x9274, 4, 4, 2, 0, compressed, 4, 16);
    expect(h.named("glCompressedTexImage3D")[0]?.args[7]).toBe(16);
    gl.compressedTexSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, 4, 4, 2, 0x9274, compressed, 8, 12);
    expect(h.named("glCompressedTexSubImage3D")[0]?.args[9]).toBe(12);

    // framebufferTextureLayer attaches to non-default FBO and refuses default FBO.
    h.clear();
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, tex, 0, 1);
    expect(h.named("glFramebufferTextureLayer")).toHaveLength(0);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);

    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    h.clear();
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, tex, 0, 1);
    expect(h.named("glFramebufferTextureLayer")[0]?.args).toEqual([
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      200,
      0,
      1,
    ]);
  });
});

describe("WebGL2 Uniform Buffer Objects (UBOs)", () => {
  test("block index, binding, active block params, uniform indices, active uniforms, and indexed buffers", () => {
    const h = harness();
    const { gl } = h;
    const program = gl.createProgram();
    h.handlers.set("glGetUniformBlockIndex", (_prog, namePtr) => {
      const raw = new TextDecoder().decode(namePtr as Uint8Array);
      const text = raw.endsWith("\0") ? raw.slice(0, -1) : raw;
      return text === "CameraBlock" ? 2 : 0xffffffff;
    });
    h.handlers.set("glGetActiveUniformBlockiv", (_prog, _idx, pname, out) => {
      const view = out as Int32Array;
      if (pname === gl.UNIFORM_BLOCK_DATA_SIZE) view[0] = 64;
      else if (pname === gl.UNIFORM_BLOCK_ACTIVE_UNIFORMS) view[0] = 2;
      else if (pname === gl.UNIFORM_BLOCK_ACTIVE_UNIFORM_INDICES) view.set([5, 7]);
      else if (pname === gl.UNIFORM_BLOCK_REFERENCED_BY_VERTEX_SHADER) view[0] = 1;
      else if (pname === gl.UNIFORM_BLOCK_REFERENCED_BY_FRAGMENT_SHADER) view[0] = 0;
    });
    h.handlers.set("glGetUniformIndices", (_prog, count, namesPtr, indicesOut) => {
      const pointers = namesPtr as BigUint64Array;
      const decoded: string[] = [];
      for (let i = 0; i < (count as number); i++) {
        const bytes = new Uint8Array(toArrayBuffer(Number(pointers[i]) as never, 0, 32));
        const end = bytes.indexOf(0);
        decoded.push(new TextDecoder().decode(bytes.subarray(0, end)));
      }
      expect(decoded).toEqual(["uView", "uProj"]);
      (indicesOut as Uint32Array).set([5, 7]);
    });
    h.handlers.set("glGetActiveUniformsiv", (_prog, _count, _indices, pname, out) => {
      const view = out as Int32Array;
      if (pname === gl.UNIFORM_OFFSET) view.set([0, 64]);
      else if (pname === gl.UNIFORM_IS_ROW_MAJOR) view.set([0, 1]);
    });

    expect(gl.getUniformBlockIndex(program, "CameraBlock")).toBe(2);
    expect(gl.getUniformBlockIndex(program, "Missing")).toBe(gl.INVALID_INDEX);

    gl.uniformBlockBinding(program, 2, 1);
    expect(h.named("glUniformBlockBinding")[0]?.args).toEqual([200, 2, 1]);

    expect(gl.getActiveUniformBlockParameter(program, 2, gl.UNIFORM_BLOCK_DATA_SIZE)).toBe(64);
    expect(
      gl.getActiveUniformBlockParameter(program, 2, gl.UNIFORM_BLOCK_REFERENCED_BY_VERTEX_SHADER),
    ).toBe(true);
    expect(
      gl.getActiveUniformBlockParameter(program, 2, gl.UNIFORM_BLOCK_REFERENCED_BY_FRAGMENT_SHADER),
    ).toBe(false);
    expect(
      gl.getActiveUniformBlockParameter(program, 2, gl.UNIFORM_BLOCK_ACTIVE_UNIFORM_INDICES),
    ).toEqual(new Uint32Array([5, 7]));

    expect(gl.getUniformIndices(program, ["uView", "uProj"])).toEqual([5, 7]);
    expect(gl.getActiveUniforms(program, [5, 7], gl.UNIFORM_OFFSET)).toEqual([0, 64]);
    expect(gl.getActiveUniforms(program, [5, 7], gl.UNIFORM_IS_ROW_MAJOR)).toEqual([false, true]);

    const ubo = gl.createBuffer();
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 1, ubo);
    expect(h.named("glBindBufferBase")[0]?.args).toEqual([gl.UNIFORM_BUFFER, 1, 201]);
    gl.bindBufferRange(gl.UNIFORM_BUFFER, 2, ubo, 256, 128);
    expect(h.named("glBindBufferRange")[0]?.args).toEqual([gl.UNIFORM_BUFFER, 2, 201, 256, 128]);

    // ELEMENT_ARRAY_BUFFER cannot bind to UNIFORM_BUFFER.
    const ebo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
    h.clear();
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, ebo);
    expect(h.named("glBindBufferBase")).toHaveLength(0);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);

    // getIndexedParameter resolves buffer wrappers and 64-bit offsets.
    h.handlers.set("glGetIntegeri_v", (_target, _idx, out) => {
      (out as Int32Array)[0] = 201;
    });
    h.handlers.set("glGetInteger64i_v", (_target, _idx, out) => {
      (out as BigInt64Array)[0] = 256n;
    });
    expect(gl.getIndexedParameter(gl.UNIFORM_BUFFER_BINDING, 1)).toBe(ubo);
    expect(gl.getIndexedParameter(gl.UNIFORM_BUFFER_START, 2)).toBe(256);
  });
});

describe("WebGL2 fence sync objects", () => {
  test("fenceSync, isSync, clientWaitSync, waitSync, getSyncParameter, deleteSync, and restore invalidation", () => {
    const h = harness();
    const { gl } = h;
    h.handlers.set("glClientWaitSync", () => gl.CONDITION_SATISFIED);
    h.handlers.set("glGetSynciv", (_sync, pname, _bufSize, _len, out) => {
      (out as Int32Array)[0] = pname === gl.SYNC_STATUS ? gl.SIGNALED : gl.SYNC_FENCE;
    });

    const sync = requireFixture(gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), "fenceSync");
    expect(gl.isSync(sync)).toBe(true);
    expect(gl.clientWaitSync(sync, gl.SYNC_FLUSH_COMMANDS_BIT, 5000)).toBe(gl.CONDITION_SATISFIED);
    expect(h.named("glClientWaitSync")[0]?.args[2]).toBe(5000n as unknown as number);
    gl.waitSync(sync, 0, gl.TIMEOUT_IGNORED);
    expect(h.named("glWaitSync")[0]?.args[2]).toBe(0xffffffffffffffffn as unknown as number);
    expect(gl.getSyncParameter(sync, gl.SYNC_STATUS)).toBe(gl.SIGNALED);
    expect(gl.getSyncParameter(sync, gl.OBJECT_TYPE)).toBe(gl.SYNC_FENCE);

    gl.deleteSync(sync);
    expect(gl.isSync(sync)).toBe(false);
    expect(gl.clientWaitSync(sync, 0, 0)).toBe(gl.WAIT_FAILED);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);

    // Context restore invalidates previous generation sync handles.
    const beforeRestore = requireFixture(
      gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0),
      "fenceSync before restore",
    );
    restoreNativeWebGL(gl as unknown as WebGLRenderingContext);
    expect(gl.isSync(beforeRestore)).toBe(false);
    expect(gl.getSyncParameter(beforeRestore, gl.SYNC_STATUS)).toBeNull();
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);
  });
});

describe("WebGL2 query objects", () => {
  test("createQuery, begin/endQuery, getQuery, getQueryParameter, deleteQuery", () => {
    const h = harness();
    const { gl } = h;
    const query = gl.createQuery();
    expect(gl.isQuery(query)).toBe(true);

    gl.beginQuery(gl.ANY_SAMPLES_PASSED, query);
    h.handlers.set("glGetQueryiv", (_target, _pname, out) => {
      (out as Int32Array)[0] = 200;
    });
    expect(gl.getQuery(gl.ANY_SAMPLES_PASSED, gl.CURRENT_QUERY)).toBe(query);

    gl.endQuery(gl.ANY_SAMPLES_PASSED);
    h.handlers.set("glGetQueryObjectuiv", (_id, pname, out) => {
      (out as Uint32Array)[0] = pname === gl.QUERY_RESULT_AVAILABLE ? 1 : 42;
    });
    expect(gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)).toBe(true);
    expect(gl.getQueryParameter(query, gl.QUERY_RESULT)).toBe(42);

    gl.deleteQuery(query);
    expect(gl.isQuery(query)).toBe(false);
  });
});

describe("WebGL2 transform feedback and supporting ES 3.0 calls", () => {
  test("transform feedback lifecycle, varyings, pause/resume, and binding query", () => {
    const h = harness();
    const { gl } = h;
    const tf = gl.createTransformFeedback();
    expect(gl.isTransformFeedback(tf)).toBe(false); // not bound yet
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, tf);
    expect(gl.isTransformFeedback(tf)).toBe(true);
    expect(gl.getParameter(gl.TRANSFORM_FEEDBACK_BINDING)).toBe(tf);

    const program = gl.createProgram();
    h.handlers.set("glTransformFeedbackVaryings", (_prog, count, namesPtr, mode) => {
      expect(count).toBe(2);
      expect(mode).toBe(gl.INTERLEAVED_ATTRIBS);
      const pointers = namesPtr as BigUint64Array;
      const first = new Uint8Array(toArrayBuffer(Number(pointers[0]) as never, 0, 16));
      expect(new TextDecoder().decode(first.subarray(0, first.indexOf(0)))).toBe("vPos");
    });
    gl.transformFeedbackVaryings(program, ["vPos", "vVel"], gl.INTERLEAVED_ATTRIBS);

    h.handlers.set("glGetProgramiv", (_prog, pname, out) => {
      const view = out as Int32Array;
      if (pname === gl.TRANSFORM_FEEDBACK_VARYINGS) view[0] = 2;
      else if (pname === gl.TRANSFORM_FEEDBACK_VARYING_MAX_LENGTH) view[0] = 16;
    });
    h.handlers.set("glGetTransformFeedbackVarying", (_p, _i, _cap, len, size, type, nameBuf) => {
      const encoded = new TextEncoder().encode("vPos");
      (nameBuf as Uint8Array).set(encoded);
      (len as Int32Array)[0] = encoded.length;
      (size as Int32Array)[0] = 1;
      (type as Uint32Array)[0] = gl.FLOAT_VEC3;
    });
    const info = gl.getTransformFeedbackVarying(program, 0);
    expect(info).toEqual({ name: "vPos", size: 1, type: gl.FLOAT_VEC3 });

    gl.beginTransformFeedback(gl.POINTS);
    gl.pauseTransformFeedback();
    gl.resumeTransformFeedback();
    gl.endTransformFeedback();
    expect(h.named("glBeginTransformFeedback")[0]?.args).toEqual([gl.POINTS]);
    expect(h.named("glPauseTransformFeedback")).toHaveLength(1);
    expect(h.named("glResumeTransformFeedback")).toHaveLength(1);
    expect(h.named("glEndTransformFeedback")).toHaveLength(1);

    gl.deleteTransformFeedback(tf);
    expect(gl.getParameter(gl.TRANSFORM_FEEDBACK_BINDING)).toBeNull();
  });

  test("readBuffer, renderbufferStorageMultisample, copyBufferSubData, clearBuffer*, and sampler float params", () => {
    const h = harness();
    const { gl } = h;

    // Default read framebuffer maps BACK -> COLOR_ATTACHMENT0 and rejects COLOR_ATTACHMENT1.
    gl.readBuffer(gl.BACK);
    expect(h.named("glReadBuffer")[0]?.args).toEqual([gl.COLOR_ATTACHMENT0]);
    h.clear();
    gl.readBuffer(gl.COLOR_ATTACHMENT0 + 1);
    expect(h.named("glReadBuffer")).toHaveLength(0);
    expect(gl.getError()).toBe(gl.INVALID_OPERATION);

    const rb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, 4, 0x8058, 32, 32);
    expect(h.named("glRenderbufferStorageMultisample")[0]?.args).toEqual([
      gl.RENDERBUFFER,
      4,
      0x8058,
      32,
      32,
    ]);

    gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER, 16, 32, 64);
    expect(h.named("glCopyBufferSubData")[0]?.args).toEqual([
      gl.COPY_READ_BUFFER,
      gl.COPY_WRITE_BUFFER,
      16,
      32,
      64,
    ]);

    gl.clearBufferfv(gl.COLOR, 0, [1, 0.5, 0.25, 1]);
    gl.clearBufferiv(gl.COLOR, 0, [1, 2, 3, 4]);
    gl.clearBufferuiv(gl.COLOR, 0, [5, 6, 7, 8]);
    gl.clearBufferfi(gl.DEPTH_STENCIL, 0, 1.0, 0);
    expect(h.named("glClearBufferfv")).toHaveLength(1);
    expect(h.named("glClearBufferiv")).toHaveLength(1);
    expect(h.named("glClearBufferuiv")).toHaveLength(1);
    expect(h.named("glClearBufferfi")[0]?.args).toEqual([gl.DEPTH_STENCIL, 0, 1.0, 0]);

    const sampler = gl.createSampler();
    gl.samplerParameterf(sampler, gl.TEXTURE_MIN_LOD, -2.5);
    expect(h.named("glSamplerParameterf")[0]?.args).toEqual([201, gl.TEXTURE_MIN_LOD, -2.5]);
    h.handlers.set("glGetSamplerParameterfv", (_s, _p, out) => {
      (out as Float32Array)[0] = -2.5;
    });
    expect(gl.getSamplerParameter(sampler, gl.TEXTURE_MIN_LOD)).toBe(-2.5);

    gl.invalidateSubFramebuffer(gl.FRAMEBUFFER, [gl.COLOR, gl.DEPTH], 0, 0, 16, 16);
    const invCall = requireFixture(
      h.named("glInvalidateSubFramebuffer")[0],
      "glInvalidateSubFramebuffer call",
    );
    expect([...(invCall.args[2] as Uint32Array)]).toEqual([
      gl.COLOR_ATTACHMENT0,
      gl.DEPTH_ATTACHMENT,
    ]);
  });
});
