// WebGL 1.0 (`WebGLRenderingContext`) for a native Bun worker, over ANGLE's
// GLES2 C API through Bun FFI. The worker that owns a native WebGL surface has
// an ANGLE context created with EGL_CONTEXT_WEBGL_COMPATIBILITY_ANGLE current
// (sdk/platform/native/yore-native/src/webgl.rs), so ANGLE performs WebGL's GL-level
// validation. This module is the JavaScript-facing half: object wrappers and
// their ownership, argument marshalling, return-type conversion, the
// default-framebuffer mapping, lost-context semantics, pixel-store behaviour GL
// does not have (UNPACK_FLIP_Y_WEBGL, UNPACK_PREMULTIPLY_ALPHA_WEBGL), and the
// bounds checks GL cannot make because it never sees a JavaScript view's length.
//
// Presenting frames (commit) and dispatching webglcontextlost/restored events
// belong to the layer above; it drives this one through `restoreNativeWebGL`
// and `setNativeWebGLRestoreHandler`.
//
// Pointer arguments are passed to Bun FFI as the typed arrays themselves (Bun
// takes the address, honouring byteOffset, with no copy). That is what `ptr()`
// does, minus its refusal of zero-length views, and it lets a fake GLES table
// in the tests write out-parameters.
// @ts-expect-error -- Bun FFI is available only in the native runtime.
import * as runtimeFFI from "bun:ffi";
import type { NativeDrawingBuffer } from "./drawing-buffer.ts";

function glOutput(values: ArrayLike<number>, index: number, label: string): number {
  const value = values[index];
  if (value === undefined)
    throw new RangeError(`${label} output index ${String(index)} is missing`);
  return value;
}

// ---------------------------------------------------------------------------
// GLES symbol table

type FfiType = "u8" | "i32" | "u32" | "f32" | "i64" | "u64" | "ptr" | "void";
/** A pointer argument: a view (its address), an integer offset, or NULL. */
export type GlPointer = ArrayBufferView | number | null;
type FfiArgs<A extends readonly FfiType[]> = {
  -readonly [I in keyof A]: A[I] extends "ptr"
    ? GlPointer
    : A[I] extends "u64"
      ? number | bigint
      : number;
};
type FfiSymbol<E> = E extends readonly [infer A extends readonly FfiType[], infer R extends FfiType]
  ? R extends "void"
    ? (...args: FfiArgs<A>) => void
    : (...args: FfiArgs<A>) => number
  : never;

const U = "u32",
  I = "i32",
  F = "f32",
  B = "u8",
  P = "ptr",
  V = "void";

/** Every GLES2 (+ the extension) entry point this context calls. */
const GLES = {
  glActiveTexture: [[U], V],
  glAttachShader: [[U, U], V],
  glBindAttribLocation: [[U, U, P], V],
  glBindBuffer: [[U, U], V],
  glBindFramebuffer: [[U, U], V],
  glBindRenderbuffer: [[U, U], V],
  glBindTexture: [[U, U], V],
  glBlendColor: [[F, F, F, F], V],
  glBlendEquation: [[U], V],
  glBlendEquationSeparate: [[U, U], V],
  glBlendFunc: [[U, U], V],
  glBlendFuncSeparate: [[U, U, U, U], V],
  glBufferData: [[U, "i64", P, U], V],
  glBufferSubData: [[U, "i64", "i64", P], V],
  glCheckFramebufferStatus: [[U], U],
  glClear: [[U], V],
  glClearColor: [[F, F, F, F], V],
  glClearDepthf: [[F], V],
  glClearStencil: [[I], V],
  glColorMask: [[B, B, B, B], V],
  glCompileShader: [[U], V],
  glCompressedTexImage2D: [[U, I, U, I, I, I, I, P], V],
  glCompressedTexSubImage2D: [[U, I, I, I, I, I, U, I, P], V],
  glCopyTexImage2D: [[U, I, U, I, I, I, I, I], V],
  glCopyTexSubImage2D: [[U, I, I, I, I, I, I, I], V],
  glCreateProgram: [[], U],
  glCreateShader: [[U], U],
  glCullFace: [[U], V],
  glDeleteBuffers: [[I, P], V],
  glDeleteFramebuffers: [[I, P], V],
  glDeleteProgram: [[U], V],
  glDeleteRenderbuffers: [[I, P], V],
  glDeleteShader: [[U], V],
  glDeleteTextures: [[I, P], V],
  glDepthFunc: [[U], V],
  glDepthMask: [[B], V],
  glDepthRangef: [[F, F], V],
  glDetachShader: [[U, U], V],
  glDisable: [[U], V],
  glDisableVertexAttribArray: [[U], V],
  glDrawArrays: [[U, I, I], V],
  glDrawElements: [[U, I, U, P], V],
  glEnable: [[U], V],
  glEnableVertexAttribArray: [[U], V],
  glFinish: [[], V],
  glFlush: [[], V],
  glFramebufferRenderbuffer: [[U, U, U, U], V],
  glFramebufferTexture2D: [[U, U, U, U, I], V],
  glFrontFace: [[U], V],
  glGenBuffers: [[I, P], V],
  glGenFramebuffers: [[I, P], V],
  glGenRenderbuffers: [[I, P], V],
  glGenTextures: [[I, P], V],
  glGenerateMipmap: [[U], V],
  glGetActiveAttrib: [[U, U, I, P, P, P, P], V],
  glGetActiveUniform: [[U, U, I, P, P, P, P], V],
  glGetAttribLocation: [[U, P], I],
  glGetBooleanv: [[U, P], V],
  glGetBufferParameteriv: [[U, U, P], V],
  glGetError: [[], U],
  glGetFloatv: [[U, P], V],
  glGetFramebufferAttachmentParameteriv: [[U, U, U, P], V],
  glGetIntegerv: [[U, P], V],
  glGetProgramInfoLog: [[U, I, P, P], V],
  glGetProgramiv: [[U, U, P], V],
  glGetRenderbufferParameteriv: [[U, U, P], V],
  glGetShaderInfoLog: [[U, I, P, P], V],
  glGetShaderPrecisionFormat: [[U, U, P, P], V],
  glGetShaderiv: [[U, U, P], V],
  glGetString: [[U], P],
  glGetTexParameteriv: [[U, U, P], V],
  glGetUniformLocation: [[U, P], I],
  glGetUniformfv: [[U, I, P], V],
  glGetUniformiv: [[U, I, P], V],
  glGetVertexAttribPointerv: [[U, U, P], V],
  glGetVertexAttribfv: [[U, U, P], V],
  glGetVertexAttribiv: [[U, U, P], V],
  glHint: [[U, U], V],
  glIsEnabled: [[U], B],
  glLineWidth: [[F], V],
  glLinkProgram: [[U], V],
  glPixelStorei: [[U, I], V],
  glPolygonOffset: [[F, F], V],
  glReadPixels: [[I, I, I, I, U, U, P], V],
  glRenderbufferStorage: [[U, U, I, I], V],
  glSampleCoverage: [[F, B], V],
  glScissor: [[I, I, I, I], V],
  glShaderSource: [[U, I, P, P], V],
  glStencilFunc: [[U, I, U], V],
  glStencilFuncSeparate: [[U, U, I, U], V],
  glStencilMask: [[U], V],
  glStencilMaskSeparate: [[U, U], V],
  glStencilOp: [[U, U, U], V],
  glStencilOpSeparate: [[U, U, U, U], V],
  glTexImage2D: [[U, I, I, I, I, I, U, U, P], V],
  glTexParameterf: [[U, U, F], V],
  glTexParameteri: [[U, U, I], V],
  glTexSubImage2D: [[U, I, I, I, I, I, U, U, P], V],
  glUniform1f: [[I, F], V],
  glUniform1fv: [[I, I, P], V],
  glUniform1i: [[I, I], V],
  glUniform1iv: [[I, I, P], V],
  glUniform2f: [[I, F, F], V],
  glUniform2fv: [[I, I, P], V],
  glUniform2i: [[I, I, I], V],
  glUniform2iv: [[I, I, P], V],
  glUniform3f: [[I, F, F, F], V],
  glUniform3fv: [[I, I, P], V],
  glUniform3i: [[I, I, I, I], V],
  glUniform3iv: [[I, I, P], V],
  glUniform4f: [[I, F, F, F, F], V],
  glUniform4fv: [[I, I, P], V],
  glUniform4i: [[I, I, I, I, I], V],
  glUniform4iv: [[I, I, P], V],
  glUniformMatrix2fv: [[I, I, B, P], V],
  glUniformMatrix3fv: [[I, I, B, P], V],
  glUniformMatrix4fv: [[I, I, B, P], V],
  glUseProgram: [[U], V],
  glValidateProgram: [[U], V],
  glVertexAttrib1f: [[U, F], V],
  glVertexAttrib1fv: [[U, P], V],
  glVertexAttrib2f: [[U, F, F], V],
  glVertexAttrib2fv: [[U, P], V],
  glVertexAttrib3f: [[U, F, F, F], V],
  glVertexAttrib3fv: [[U, P], V],
  glVertexAttrib4f: [[U, F, F, F, F], V],
  glVertexAttrib4fv: [[U, P], V],
  glVertexAttribPointer: [[U, I, U, B, I, P], V],
  glViewport: [[I, I, I, I], V],
  // Extensions (ANGLE exports their entry points by name).
  glRequestExtensionANGLE: [[P], V],
  glVertexAttribDivisorANGLE: [[U, U], V],
  glDrawArraysInstancedANGLE: [[U, I, I, I], V],
  glDrawElementsInstancedANGLE: [[U, I, U, P, I], V],
  glGenVertexArraysOES: [[I, P], V],
  glDeleteVertexArraysOES: [[I, P], V],
  glBindVertexArrayOES: [[U], V],
  // ES 3.0 core, used by a WebGL2 context.
  glGenVertexArrays: [[I, P], V],
  glDeleteVertexArrays: [[I, P], V],
  glBindVertexArray: [[U], V],
  glTexStorage2D: [[U, I, U, I, I], V],
  glVertexAttribDivisor: [[U, U], V],
  glVertexAttribIPointer: [[U, I, U, I, P], V],
  glDrawArraysInstanced: [[U, I, I, I], V],
  glDrawElementsInstanced: [[U, I, U, P, I], V],
  glInvalidateFramebuffer: [[U, I, P], V],
  glBlitFramebuffer: [[I, I, I, I, I, I, I, I, U, U], V],
  glGenSamplers: [[I, P], V],
  glDeleteSamplers: [[I, P], V],
  glBindSampler: [[U, U], V],
  glSamplerParameteri: [[U, U, I], V],
  glDrawBuffers: [[I, P], V],
  glTexImage3D: [[U, I, I, I, I, I, I, U, U, P], V],
  glTexStorage3D: [[U, I, U, I, I, I], V],
  glTexSubImage3D: [[U, I, I, I, I, I, I, I, U, U, P], V],
  glCopyTexSubImage3D: [[U, I, I, I, I, I, I, I, I], V],
  glCompressedTexImage3D: [[U, I, U, I, I, I, I, I, P], V],
  glCompressedTexSubImage3D: [[U, I, I, I, I, I, I, I, U, I, P], V],
  glFramebufferTextureLayer: [[U, U, U, I, I], V],
  glUniformMatrix3x4fv: [[I, I, B, P], V],
  glGetUniformBlockIndex: [[U, P], U],
  glUniformBlockBinding: [[U, U, U], V],
  glGetActiveUniformBlockiv: [[U, U, U, P], V],
  glGetActiveUniformBlockName: [[U, U, I, P, P], V],
  glGetUniformIndices: [[U, I, P, P], V],
  glGetActiveUniformsiv: [[U, I, P, U, P], V],
  glBindBufferBase: [[U, U, U], V],
  glBindBufferRange: [[U, U, U, "i64", "i64"], V],
  glGetIntegeri_v: [[U, U, P], V],
  glGetInteger64i_v: [[U, U, P], V],
  glFenceSync: [[U, U], P],
  glIsSync: [[P], B],
  glDeleteSync: [[P], V],
  glClientWaitSync: [[P, U, "u64"], U],
  glWaitSync: [[P, U, "u64"], V],
  glGetSynciv: [[P, U, I, P, P], V],
  glGenQueries: [[I, P], V],
  glDeleteQueries: [[I, P], V],
  glIsQuery: [[U], B],
  glBeginQuery: [[U, U], V],
  glEndQuery: [[U], V],
  glGetQueryiv: [[U, U, P], V],
  glGetQueryObjectuiv: [[U, U, P], V],
  glGenTransformFeedbacks: [[I, P], V],
  glDeleteTransformFeedbacks: [[I, P], V],
  glIsTransformFeedback: [[U], B],
  glBindTransformFeedback: [[U, U], V],
  glBeginTransformFeedback: [[U], V],
  glEndTransformFeedback: [[], V],
  glTransformFeedbackVaryings: [[U, I, P, U], V],
  glGetTransformFeedbackVarying: [[U, U, I, P, P, P, P], V],
  glPauseTransformFeedback: [[], V],
  glResumeTransformFeedback: [[], V],
  glReadBuffer: [[U], V],
  glRenderbufferStorageMultisample: [[U, I, U, I, I], V],
  glCopyBufferSubData: [[U, U, "i64", "i64", "i64"], V],
  glInvalidateSubFramebuffer: [[U, I, P, I, I, I, I], V],
  glClearBufferfv: [[U, I, P], V],
  glClearBufferiv: [[U, I, P], V],
  glClearBufferuiv: [[U, I, P], V],
  glClearBufferfi: [[U, I, F, I], V],
  glSamplerParameterf: [[U, U, F], V],
  glGetSamplerParameteriv: [[U, U, P], V],
  glGetSamplerParameterfv: [[U, U, P], V],
} as const satisfies Record<string, readonly [readonly FfiType[], FfiType]>;

/** The GLES2 entry points, by C name. Tests pass a fake table. */
export type GlesSymbols = { readonly [K in keyof typeof GLES]: FfiSymbol<(typeof GLES)[K]> };

const dlopen: (
  path: string,
  definitions: Record<string, { args: readonly FfiType[]; returns: FfiType }>,
) => { symbols: GlesSymbols; close(): void } = runtimeFFI.dlopen;
const ptr: (view: ArrayBufferView) => number = runtimeFFI.ptr;

function openGles(library: string): GlesSymbols {
  const definitions: Record<string, { args: readonly FfiType[]; returns: FfiType }> = {};
  for (const [name, [args, returns]] of Object.entries(GLES)) definitions[name] = { args, returns };
  return dlopen(library, definitions).symbols;
}

// ---------------------------------------------------------------------------
// Constants

/** WebGLRenderingContextBase's 297 constants, generated from TypeScript's
 *  lib.dom.d.ts declaration of the interface. */
const WEBGL_CONSTANTS = {
  DEPTH_BUFFER_BIT: 0x100,
  STENCIL_BUFFER_BIT: 0x400,
  COLOR_BUFFER_BIT: 0x4000,
  POINTS: 0x0,
  LINES: 0x1,
  LINE_LOOP: 0x2,
  LINE_STRIP: 0x3,
  TRIANGLES: 0x4,
  TRIANGLE_STRIP: 0x5,
  TRIANGLE_FAN: 0x6,
  ZERO: 0,
  ONE: 1,
  SRC_COLOR: 0x300,
  ONE_MINUS_SRC_COLOR: 0x301,
  SRC_ALPHA: 0x302,
  ONE_MINUS_SRC_ALPHA: 0x303,
  DST_ALPHA: 0x304,
  ONE_MINUS_DST_ALPHA: 0x305,
  DST_COLOR: 0x306,
  ONE_MINUS_DST_COLOR: 0x307,
  SRC_ALPHA_SATURATE: 0x308,
  FUNC_ADD: 0x8006,
  BLEND_EQUATION: 0x8009,
  BLEND_EQUATION_RGB: 0x8009,
  BLEND_EQUATION_ALPHA: 0x883d,
  FUNC_SUBTRACT: 0x800a,
  FUNC_REVERSE_SUBTRACT: 0x800b,
  BLEND_DST_RGB: 0x80c8,
  BLEND_SRC_RGB: 0x80c9,
  BLEND_DST_ALPHA: 0x80ca,
  BLEND_SRC_ALPHA: 0x80cb,
  CONSTANT_COLOR: 0x8001,
  ONE_MINUS_CONSTANT_COLOR: 0x8002,
  CONSTANT_ALPHA: 0x8003,
  ONE_MINUS_CONSTANT_ALPHA: 0x8004,
  BLEND_COLOR: 0x8005,
  ARRAY_BUFFER: 0x8892,
  ELEMENT_ARRAY_BUFFER: 0x8893,
  ARRAY_BUFFER_BINDING: 0x8894,
  ELEMENT_ARRAY_BUFFER_BINDING: 0x8895,
  STREAM_DRAW: 0x88e0,
  STATIC_DRAW: 0x88e4,
  DYNAMIC_DRAW: 0x88e8,
  BUFFER_SIZE: 0x8764,
  BUFFER_USAGE: 0x8765,
  CURRENT_VERTEX_ATTRIB: 0x8626,
  FRONT: 0x404,
  BACK: 0x405,
  FRONT_AND_BACK: 0x408,
  CULL_FACE: 0xb44,
  BLEND: 0xbe2,
  DITHER: 0xbd0,
  STENCIL_TEST: 0xb90,
  DEPTH_TEST: 0xb71,
  SCISSOR_TEST: 0xc11,
  POLYGON_OFFSET_FILL: 0x8037,
  SAMPLE_ALPHA_TO_COVERAGE: 0x809e,
  SAMPLE_COVERAGE: 0x80a0,
  NO_ERROR: 0,
  INVALID_ENUM: 0x500,
  INVALID_VALUE: 0x501,
  INVALID_OPERATION: 0x502,
  OUT_OF_MEMORY: 0x505,
  CW: 0x900,
  CCW: 0x901,
  LINE_WIDTH: 0xb21,
  ALIASED_POINT_SIZE_RANGE: 0x846d,
  ALIASED_LINE_WIDTH_RANGE: 0x846e,
  CULL_FACE_MODE: 0xb45,
  FRONT_FACE: 0xb46,
  DEPTH_RANGE: 0xb70,
  DEPTH_WRITEMASK: 0xb72,
  DEPTH_CLEAR_VALUE: 0xb73,
  DEPTH_FUNC: 0xb74,
  STENCIL_CLEAR_VALUE: 0xb91,
  STENCIL_FUNC: 0xb92,
  STENCIL_FAIL: 0xb94,
  STENCIL_PASS_DEPTH_FAIL: 0xb95,
  STENCIL_PASS_DEPTH_PASS: 0xb96,
  STENCIL_REF: 0xb97,
  STENCIL_VALUE_MASK: 0xb93,
  STENCIL_WRITEMASK: 0xb98,
  STENCIL_BACK_FUNC: 0x8800,
  STENCIL_BACK_FAIL: 0x8801,
  STENCIL_BACK_PASS_DEPTH_FAIL: 0x8802,
  STENCIL_BACK_PASS_DEPTH_PASS: 0x8803,
  STENCIL_BACK_REF: 0x8ca3,
  STENCIL_BACK_VALUE_MASK: 0x8ca4,
  STENCIL_BACK_WRITEMASK: 0x8ca5,
  VIEWPORT: 0xba2,
  SCISSOR_BOX: 0xc10,
  COLOR_CLEAR_VALUE: 0xc22,
  COLOR_WRITEMASK: 0xc23,
  UNPACK_ALIGNMENT: 0xcf5,
  PACK_ALIGNMENT: 0xd05,
  MAX_TEXTURE_SIZE: 0xd33,
  MAX_VIEWPORT_DIMS: 0xd3a,
  SUBPIXEL_BITS: 0xd50,
  RED_BITS: 0xd52,
  GREEN_BITS: 0xd53,
  BLUE_BITS: 0xd54,
  ALPHA_BITS: 0xd55,
  DEPTH_BITS: 0xd56,
  STENCIL_BITS: 0xd57,
  POLYGON_OFFSET_UNITS: 0x2a00,
  POLYGON_OFFSET_FACTOR: 0x8038,
  TEXTURE_BINDING_2D: 0x8069,
  SAMPLE_BUFFERS: 0x80a8,
  SAMPLES: 0x80a9,
  SAMPLE_COVERAGE_VALUE: 0x80aa,
  SAMPLE_COVERAGE_INVERT: 0x80ab,
  COMPRESSED_TEXTURE_FORMATS: 0x86a3,
  DONT_CARE: 0x1100,
  FASTEST: 0x1101,
  NICEST: 0x1102,
  GENERATE_MIPMAP_HINT: 0x8192,
  BYTE: 0x1400,
  UNSIGNED_BYTE: 0x1401,
  SHORT: 0x1402,
  UNSIGNED_SHORT: 0x1403,
  INT: 0x1404,
  UNSIGNED_INT: 0x1405,
  FLOAT: 0x1406,
  DEPTH_COMPONENT: 0x1902,
  ALPHA: 0x1906,
  RGB: 0x1907,
  RGBA: 0x1908,
  LUMINANCE: 0x1909,
  LUMINANCE_ALPHA: 0x190a,
  UNSIGNED_SHORT_4_4_4_4: 0x8033,
  UNSIGNED_SHORT_5_5_5_1: 0x8034,
  UNSIGNED_SHORT_5_6_5: 0x8363,
  FRAGMENT_SHADER: 0x8b30,
  VERTEX_SHADER: 0x8b31,
  MAX_VERTEX_ATTRIBS: 0x8869,
  MAX_VERTEX_UNIFORM_VECTORS: 0x8dfb,
  MAX_VARYING_VECTORS: 0x8dfc,
  MAX_COMBINED_TEXTURE_IMAGE_UNITS: 0x8b4d,
  MAX_VERTEX_TEXTURE_IMAGE_UNITS: 0x8b4c,
  MAX_TEXTURE_IMAGE_UNITS: 0x8872,
  MAX_FRAGMENT_UNIFORM_VECTORS: 0x8dfd,
  SHADER_TYPE: 0x8b4f,
  DELETE_STATUS: 0x8b80,
  LINK_STATUS: 0x8b82,
  VALIDATE_STATUS: 0x8b83,
  ATTACHED_SHADERS: 0x8b85,
  ACTIVE_UNIFORMS: 0x8b86,
  ACTIVE_ATTRIBUTES: 0x8b89,
  SHADING_LANGUAGE_VERSION: 0x8b8c,
  CURRENT_PROGRAM: 0x8b8d,
  NEVER: 0x200,
  LESS: 0x201,
  EQUAL: 0x202,
  LEQUAL: 0x203,
  GREATER: 0x204,
  NOTEQUAL: 0x205,
  GEQUAL: 0x206,
  ALWAYS: 0x207,
  KEEP: 0x1e00,
  REPLACE: 0x1e01,
  INCR: 0x1e02,
  DECR: 0x1e03,
  INVERT: 0x150a,
  INCR_WRAP: 0x8507,
  DECR_WRAP: 0x8508,
  VENDOR: 0x1f00,
  RENDERER: 0x1f01,
  VERSION: 0x1f02,
  NEAREST: 0x2600,
  LINEAR: 0x2601,
  NEAREST_MIPMAP_NEAREST: 0x2700,
  LINEAR_MIPMAP_NEAREST: 0x2701,
  NEAREST_MIPMAP_LINEAR: 0x2702,
  LINEAR_MIPMAP_LINEAR: 0x2703,
  TEXTURE_MAG_FILTER: 0x2800,
  TEXTURE_MIN_FILTER: 0x2801,
  TEXTURE_WRAP_S: 0x2802,
  TEXTURE_WRAP_T: 0x2803,
  TEXTURE_2D: 0xde1,
  TEXTURE: 0x1702,
  TEXTURE_CUBE_MAP: 0x8513,
  TEXTURE_BINDING_CUBE_MAP: 0x8514,
  TEXTURE_CUBE_MAP_POSITIVE_X: 0x8515,
  TEXTURE_CUBE_MAP_NEGATIVE_X: 0x8516,
  TEXTURE_CUBE_MAP_POSITIVE_Y: 0x8517,
  TEXTURE_CUBE_MAP_NEGATIVE_Y: 0x8518,
  TEXTURE_CUBE_MAP_POSITIVE_Z: 0x8519,
  TEXTURE_CUBE_MAP_NEGATIVE_Z: 0x851a,
  MAX_CUBE_MAP_TEXTURE_SIZE: 0x851c,
  TEXTURE0: 0x84c0,
  TEXTURE1: 0x84c1,
  TEXTURE2: 0x84c2,
  TEXTURE3: 0x84c3,
  TEXTURE4: 0x84c4,
  TEXTURE5: 0x84c5,
  TEXTURE6: 0x84c6,
  TEXTURE7: 0x84c7,
  TEXTURE8: 0x84c8,
  TEXTURE9: 0x84c9,
  TEXTURE10: 0x84ca,
  TEXTURE11: 0x84cb,
  TEXTURE12: 0x84cc,
  TEXTURE13: 0x84cd,
  TEXTURE14: 0x84ce,
  TEXTURE15: 0x84cf,
  TEXTURE16: 0x84d0,
  TEXTURE17: 0x84d1,
  TEXTURE18: 0x84d2,
  TEXTURE19: 0x84d3,
  TEXTURE20: 0x84d4,
  TEXTURE21: 0x84d5,
  TEXTURE22: 0x84d6,
  TEXTURE23: 0x84d7,
  TEXTURE24: 0x84d8,
  TEXTURE25: 0x84d9,
  TEXTURE26: 0x84da,
  TEXTURE27: 0x84db,
  TEXTURE28: 0x84dc,
  TEXTURE29: 0x84dd,
  TEXTURE30: 0x84de,
  TEXTURE31: 0x84df,
  ACTIVE_TEXTURE: 0x84e0,
  REPEAT: 0x2901,
  CLAMP_TO_EDGE: 0x812f,
  MIRRORED_REPEAT: 0x8370,
  FLOAT_VEC2: 0x8b50,
  FLOAT_VEC3: 0x8b51,
  FLOAT_VEC4: 0x8b52,
  INT_VEC2: 0x8b53,
  INT_VEC3: 0x8b54,
  INT_VEC4: 0x8b55,
  BOOL: 0x8b56,
  BOOL_VEC2: 0x8b57,
  BOOL_VEC3: 0x8b58,
  BOOL_VEC4: 0x8b59,
  FLOAT_MAT2: 0x8b5a,
  FLOAT_MAT3: 0x8b5b,
  FLOAT_MAT4: 0x8b5c,
  SAMPLER_2D: 0x8b5e,
  SAMPLER_CUBE: 0x8b60,
  VERTEX_ATTRIB_ARRAY_ENABLED: 0x8622,
  VERTEX_ATTRIB_ARRAY_SIZE: 0x8623,
  VERTEX_ATTRIB_ARRAY_STRIDE: 0x8624,
  VERTEX_ATTRIB_ARRAY_TYPE: 0x8625,
  VERTEX_ATTRIB_ARRAY_NORMALIZED: 0x886a,
  VERTEX_ATTRIB_ARRAY_POINTER: 0x8645,
  VERTEX_ATTRIB_ARRAY_BUFFER_BINDING: 0x889f,
  IMPLEMENTATION_COLOR_READ_TYPE: 0x8b9a,
  IMPLEMENTATION_COLOR_READ_FORMAT: 0x8b9b,
  COMPILE_STATUS: 0x8b81,
  LOW_FLOAT: 0x8df0,
  MEDIUM_FLOAT: 0x8df1,
  HIGH_FLOAT: 0x8df2,
  LOW_INT: 0x8df3,
  MEDIUM_INT: 0x8df4,
  HIGH_INT: 0x8df5,
  FRAMEBUFFER: 0x8d40,
  RENDERBUFFER: 0x8d41,
  RGBA4: 0x8056,
  RGB5_A1: 0x8057,
  RGBA8: 0x8058,
  RGB565: 0x8d62,
  DEPTH_COMPONENT16: 0x81a5,
  STENCIL_INDEX8: 0x8d48,
  DEPTH_STENCIL: 0x84f9,
  RENDERBUFFER_WIDTH: 0x8d42,
  RENDERBUFFER_HEIGHT: 0x8d43,
  RENDERBUFFER_INTERNAL_FORMAT: 0x8d44,
  RENDERBUFFER_RED_SIZE: 0x8d50,
  RENDERBUFFER_GREEN_SIZE: 0x8d51,
  RENDERBUFFER_BLUE_SIZE: 0x8d52,
  RENDERBUFFER_ALPHA_SIZE: 0x8d53,
  RENDERBUFFER_DEPTH_SIZE: 0x8d54,
  RENDERBUFFER_STENCIL_SIZE: 0x8d55,
  FRAMEBUFFER_ATTACHMENT_OBJECT_TYPE: 0x8cd0,
  FRAMEBUFFER_ATTACHMENT_OBJECT_NAME: 0x8cd1,
  FRAMEBUFFER_ATTACHMENT_TEXTURE_LEVEL: 0x8cd2,
  FRAMEBUFFER_ATTACHMENT_TEXTURE_CUBE_MAP_FACE: 0x8cd3,
  COLOR_ATTACHMENT0: 0x8ce0,
  DEPTH_ATTACHMENT: 0x8d00,
  STENCIL_ATTACHMENT: 0x8d20,
  DEPTH_STENCIL_ATTACHMENT: 0x821a,
  NONE: 0,
  FRAMEBUFFER_COMPLETE: 0x8cd5,
  FRAMEBUFFER_INCOMPLETE_ATTACHMENT: 0x8cd6,
  FRAMEBUFFER_INCOMPLETE_MISSING_ATTACHMENT: 0x8cd7,
  FRAMEBUFFER_INCOMPLETE_DIMENSIONS: 0x8cd9,
  FRAMEBUFFER_UNSUPPORTED: 0x8cdd,
  FRAMEBUFFER_BINDING: 0x8ca6,
  RENDERBUFFER_BINDING: 0x8ca7,
  MAX_RENDERBUFFER_SIZE: 0x84e8,
  INVALID_FRAMEBUFFER_OPERATION: 0x506,
  UNPACK_FLIP_Y_WEBGL: 0x9240,
  UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
  CONTEXT_LOST_WEBGL: 0x9242,
  UNPACK_COLORSPACE_CONVERSION_WEBGL: 0x9243,
  BROWSER_DEFAULT_WEBGL: 0x9244,
} as const;
const C = WEBGL_CONSTANTS;

/** GLES / extension enums WebGL 1 does not name on the context. */
const GL_CONTEXT_LOST = 0x0507;
const GL_REQUESTABLE_EXTENSIONS_ANGLE = 0x93a8;
const GL_INFO_LOG_LENGTH = 0x8b84;
const GL_ACTIVE_UNIFORM_MAX_LENGTH = 0x8b87;
const GL_ACTIVE_ATTRIBUTE_MAX_LENGTH = 0x8b8a;
const HALF_FLOAT_OES = 0x8d61;
const UNSIGNED_INT_24_8_WEBGL = 0x84fa;
const VERTEX_ATTRIB_ARRAY_DIVISOR_ANGLE = 0x88fe;
const VERTEX_ARRAY_BINDING_OES = 0x85b5;
const FRAGMENT_SHADER_DERIVATIVE_HINT_OES = 0x8b8b;

/** The extensions this context offers: WebGL name → the GL extension to enable. */
const EXTENSIONS: ReadonlyMap<string, string | null> = new Map([
  ["ANGLE_instanced_arrays", "GL_ANGLE_instanced_arrays"],
  ["EXT_blend_minmax", "GL_EXT_blend_minmax"],
  ["OES_element_index_uint", "GL_OES_element_index_uint"],
  ["OES_standard_derivatives", "GL_OES_standard_derivatives"],
  ["OES_texture_float", "GL_OES_texture_float"],
  ["OES_vertex_array_object", "GL_OES_vertex_array_object"],
  ["WEBGL_lose_context", null],
]);

/** The capabilities WebGL 1 lets enable/disable/isEnabled touch. ANGLE would
 *  accept more: the host enables extensions on the same GL context. */
const CAPABILITIES: ReadonlySet<number> = new Set([
  C.BLEND,
  C.CULL_FACE,
  C.DEPTH_TEST,
  C.DITHER,
  C.POLYGON_OFFSET_FILL,
  C.SAMPLE_ALPHA_TO_COVERAGE,
  C.SAMPLE_COVERAGE,
  C.SCISSOR_TEST,
  C.STENCIL_TEST,
]);

const RENDERBUFFER_FORMATS: ReadonlySet<number> = new Set([
  C.RGBA4,
  C.RGB565,
  C.RGB5_A1,
  C.DEPTH_COMPONENT16,
  C.STENCIL_INDEX8,
  C.DEPTH_STENCIL,
]);

const ATTACHMENTS: ReadonlySet<number> = new Set([
  C.COLOR_ATTACHMENT0,
  C.DEPTH_ATTACHMENT,
  C.STENCIL_ATTACHMENT,
  C.DEPTH_STENCIL_ATTACHMENT,
]);

// WebGL2's targets, formats and types beyond WebGL 1's (ES 3.0 enums).
const READ_FRAMEBUFFER = 0x8ca8,
  DRAW_FRAMEBUFFER = 0x8ca9,
  READ_FRAMEBUFFER_BINDING = 0x8caa,
  PIXEL_PACK_BUFFER = 0x88eb,
  PIXEL_UNPACK_BUFFER = 0x88ec;
/** WebGL2's getProgramParameter pnames beyond WebGL 1's. */
const ACTIVE_UNIFORM_BLOCKS = 0x8a36,
  TRANSFORM_FEEDBACK_BUFFER_MODE = 0x8c7f,
  TRANSFORM_FEEDBACK_VARYINGS = 0x8c83;
const WEBGL2_BUFFER_TARGETS: ReadonlySet<number> = new Set([
  PIXEL_PACK_BUFFER,
  PIXEL_UNPACK_BUFFER,
  0x8f36, // COPY_READ_BUFFER
  0x8f37, // COPY_WRITE_BUFFER
  0x8c8e, // TRANSFORM_FEEDBACK_BUFFER
  0x8a11, // UNIFORM_BUFFER
]);
const WEBGL2_TEXTURE_TARGETS: ReadonlySet<number> = new Set([
  0x806f, // TEXTURE_3D
  0x8c1a, // TEXTURE_2D_ARRAY
]);
/** WebGL2's pixel-store parameters: passed to GL; the unpack ones also size
 *  an upload. */
const UNPACK_ROW_LENGTH = 0x0cf2,
  UNPACK_SKIP_ROWS = 0x0cf3,
  UNPACK_SKIP_PIXELS = 0x0cf4,
  PACK_ROW_LENGTH = 0x0d02,
  PACK_SKIP_ROWS = 0x0d03,
  PACK_SKIP_PIXELS = 0x0d04,
  UNPACK_IMAGE_HEIGHT = 0x806e,
  UNPACK_SKIP_IMAGES = 0x806d;

/** The bytes GL touches for a width×height rectangle placed in a larger
 *  image by a row length and skips (WebGL2), rows padded to `alignment`. */
function placedImageBytes(
  width: number,
  height: number,
  bpp: number,
  alignment: number,
  rowLength: number,
  skipRows: number,
  skipPixels: number,
): number {
  if (width === 0 || height === 0) return 0;
  const stride = alignUp((rowLength || width) * bpp, alignment);
  return stride * (skipRows + height - 1) + (skipPixels + width) * bpp;
}
const WEBGL2_PIXEL_STORE: ReadonlySet<number> = new Set([
  UNPACK_ROW_LENGTH,
  UNPACK_SKIP_ROWS,
  UNPACK_SKIP_PIXELS,
  0x0d02, // PACK_ROW_LENGTH
  0x0d03, // PACK_SKIP_ROWS
  0x0d04, // PACK_SKIP_PIXELS
  UNPACK_IMAGE_HEIGHT,
  UNPACK_SKIP_IMAGES,
]);

/** WebGL2's (srcOffset, length) overloads: the bytes of `view` from element
 *  `srcOffset`, `length` elements long (0: to the end), or null when the range
 *  leaves the view (INVALID_VALUE). Emscripten's glue passes the whole wasm
 *  heap with an offset, so the range is what reaches GL. */
function elementRange(view: ArrayBufferView, srcOffset: number, length: number): Uint8Array | null {
  const size = "BYTES_PER_ELEMENT" in view ? Number(view.BYTES_PER_ELEMENT) : 1;
  const elements = view.byteLength / size;
  const offset = Math.trunc(srcOffset);
  const count = Math.trunc(length);
  if (offset < 0 || count < 0 || offset > elements) return null;
  if (count !== 0 && offset + count > elements) return null;
  const bytes = (count === 0 ? elements - offset : count) * size;
  return new Uint8Array(view.buffer, view.byteOffset + offset * size, bytes);
}

/** A typed array's elements from `srcOffset` (WebGL2 uploads), or null when
 *  the offset leaves it (INVALID_VALUE). */
function elementsFrom(view: ArrayBufferView, srcOffset: number): ArrayBufferView | null {
  const offset = Math.trunc(srcOffset);
  if (offset === 0) return view;
  if (!("subarray" in view) || typeof view.subarray !== "function") return null;
  const size = "BYTES_PER_ELEMENT" in view ? Number(view.BYTES_PER_ELEMENT) : 1;
  if (offset < 0 || offset > view.byteLength / size) return null;
  return (view as Uint8Array).subarray(offset);
}

/** Uniform values from a WebGL2 (srcOffset, srcLength) call: the elements
 *  that reach GL, or null when the range leaves the values (INVALID_VALUE). */
function uniformRange<T extends Float32Array | Int32Array>(
  values: T,
  srcOffset: number,
  srcLength: number,
): T | null {
  const offset = Math.trunc(srcOffset);
  const length = Math.trunc(srcLength);
  if (offset < 0 || length < 0 || offset > values.length) return null;
  if (length !== 0 && offset + length > values.length) return null;
  return values.subarray(offset, length === 0 ? values.length : offset + length) as T;
}
const isColorAttachment2 = (attachment: number) => attachment >= 0x8ce0 && attachment <= 0x8cef;

/** Bytes per pixel of a WebGL2 format/type pair beyond WebGL 1's (0: none). */
function bytesPerPixel2(format: number, type: number): number {
  const components =
    format === 0x1903 || format === 0x8d94 // RED, RED_INTEGER
      ? 1
      : format === 0x8227 || format === 0x8228 // RG, RG_INTEGER
        ? 2
        : format === C.RGB || format === 0x8d98 // RGB_INTEGER
          ? 3
          : format === C.RGBA || format === 0x8d99 // RGBA_INTEGER
            ? 4
            : format === C.ALPHA || format === C.LUMINANCE
              ? 1
              : format === C.LUMINANCE_ALPHA
                ? 2
                : 0;
  if (format === C.DEPTH_COMPONENT && type === C.FLOAT) return 4;
  if (format === C.DEPTH_STENCIL && type === 0x8dad) return 8; // FLOAT_32_UNSIGNED_INT_24_8_REV
  switch (type) {
    case 0x1400: // BYTE
    case C.UNSIGNED_BYTE:
      return components;
    case C.FLOAT:
      return components * 4;
    case 0x140b: // HALF_FLOAT
    case 0x1402: // SHORT
    case C.UNSIGNED_SHORT:
      return components * 2;
    case 0x1404: // INT
    case C.UNSIGNED_INT:
      return components * 4;
    case 0x8368: // UNSIGNED_INT_2_10_10_10_REV
    case 0x8c3b: // UNSIGNED_INT_10F_11F_11F_REV
    case 0x8c3e: // UNSIGNED_INT_5_9_9_9_REV
      return 4;
    default:
      return 0;
  }
}

/** The typed array a WebGL2 type must arrive in (beyond WebGL 1's). */
function viewMatchesType2(view: ArrayBufferView, type: number): boolean {
  switch (type) {
    case 0x1400:
      return view instanceof Int8Array;
    case 0x1402:
      return view instanceof Int16Array;
    case 0x140b:
      return view instanceof Uint16Array;
    case 0x1404:
      return view instanceof Int32Array;
    case 0x8368:
    case 0x8c3b:
    case 0x8c3e:
      return view instanceof Uint32Array;
    default:
      return false;
  }
}

type ParameterKind =
  | "bool"
  | "bool4"
  | "int"
  | "uint"
  | "float"
  | "float2"
  | "float4"
  | "int2"
  | "int4";
const parameters = (k: ParameterKind, pnames: readonly number[]) =>
  pnames.map((pname) => [pname, k] as const);

/** getParameter's GL-queried pnames and how each one returns. */
const PARAMETERS: ReadonlyMap<number, ParameterKind> = new Map([
  ...parameters("bool", [
    C.BLEND,
    C.CULL_FACE,
    C.DEPTH_TEST,
    C.DEPTH_WRITEMASK,
    C.DITHER,
    C.POLYGON_OFFSET_FILL,
    C.SAMPLE_ALPHA_TO_COVERAGE,
    C.SAMPLE_COVERAGE,
    C.SAMPLE_COVERAGE_INVERT,
    C.SCISSOR_TEST,
    C.STENCIL_TEST,
  ]),
  ...parameters("bool4", [C.COLOR_WRITEMASK]),
  ...parameters("int", [
    C.ACTIVE_TEXTURE,
    C.ALPHA_BITS,
    C.BLEND_DST_ALPHA,
    C.BLEND_DST_RGB,
    C.BLEND_EQUATION_ALPHA,
    C.BLEND_EQUATION_RGB,
    C.BLEND_SRC_ALPHA,
    C.BLEND_SRC_RGB,
    C.BLUE_BITS,
    C.CULL_FACE_MODE,
    C.DEPTH_BITS,
    C.DEPTH_FUNC,
    C.FRONT_FACE,
    C.GENERATE_MIPMAP_HINT,
    C.GREEN_BITS,
    C.IMPLEMENTATION_COLOR_READ_FORMAT,
    C.IMPLEMENTATION_COLOR_READ_TYPE,
    C.MAX_COMBINED_TEXTURE_IMAGE_UNITS,
    C.MAX_CUBE_MAP_TEXTURE_SIZE,
    C.MAX_FRAGMENT_UNIFORM_VECTORS,
    C.MAX_RENDERBUFFER_SIZE,
    C.MAX_TEXTURE_IMAGE_UNITS,
    C.MAX_TEXTURE_SIZE,
    C.MAX_VARYING_VECTORS,
    C.MAX_VERTEX_ATTRIBS,
    C.MAX_VERTEX_TEXTURE_IMAGE_UNITS,
    C.MAX_VERTEX_UNIFORM_VECTORS,
    C.RED_BITS,
    C.SAMPLE_BUFFERS,
    C.SAMPLES,
    C.STENCIL_BACK_FAIL,
    C.STENCIL_BACK_FUNC,
    C.STENCIL_BACK_PASS_DEPTH_FAIL,
    C.STENCIL_BACK_PASS_DEPTH_PASS,
    C.STENCIL_BACK_REF,
    C.STENCIL_BITS,
    C.STENCIL_CLEAR_VALUE,
    C.STENCIL_FAIL,
    C.STENCIL_FUNC,
    C.STENCIL_PASS_DEPTH_FAIL,
    C.STENCIL_PASS_DEPTH_PASS,
    C.STENCIL_REF,
    C.SUBPIXEL_BITS,
  ]),
  ...parameters("uint", [
    C.STENCIL_BACK_VALUE_MASK,
    C.STENCIL_BACK_WRITEMASK,
    C.STENCIL_VALUE_MASK,
    C.STENCIL_WRITEMASK,
  ]),
  ...parameters("float", [
    C.DEPTH_CLEAR_VALUE,
    C.LINE_WIDTH,
    C.POLYGON_OFFSET_FACTOR,
    C.POLYGON_OFFSET_UNITS,
    C.SAMPLE_COVERAGE_VALUE,
  ]),
  ...parameters("float2", [C.ALIASED_LINE_WIDTH_RANGE, C.ALIASED_POINT_SIZE_RANGE, C.DEPTH_RANGE]),
  ...parameters("float4", [C.BLEND_COLOR, C.COLOR_CLEAR_VALUE]),
  ...parameters("int2", [C.MAX_VIEWPORT_DIMS]),
  ...parameters("int4", [C.SCISSOR_BOX, C.VIEWPORT]),
]);

const STRINGS_WEBGL2: ReadonlyMap<number, string> = new Map([
  [0x1f00, "WebKit"],
  [0x1f01, "WebKit WebGL"],
  [0x1f02, "WebGL 2.0 (OpenGL ES 3.0 ANGLE)"],
  [0x8b8c, "WebGL GLSL ES 3.00 (OpenGL ES GLSL ES 3.0 ANGLE)"],
]);

/** WebGL2's extensions. What WebGL2 makes core has no extension any more;
 *  EXT_color_buffer_float (float and half-float colour attachments) is the
 *  one a browser offers that WebGL2 programs commonly render through. */
const WEBGL2_EXTENSIONS: ReadonlyMap<string, string | null> = new Map([
  ["EXT_color_buffer_float", "GL_EXT_color_buffer_float"],
  ["WEBGL_lose_context", null],
]);

/** WebGL2's one capability beyond WebGL 1's. */
const RASTERIZER_DISCARD = 0x8c89;

const STRINGS: ReadonlyMap<number, string> = new Map([
  [C.VENDOR, "WebKit"],
  [C.RENDERER, "WebKit WebGL"],
  [C.VERSION, "WebGL 1.0 (OpenGL ES 2.0 ANGLE)"],
  [C.SHADING_LANGUAGE_VERSION, "WebGL GLSL ES 1.0 (OpenGL ES GLSL ES 1.0 ANGLE)"],
]);

/** Active-uniform type → [component count, how getUniform returns it]. */
const UNIFORM_TYPES: ReadonlyMap<number, readonly [number, "float" | "int" | "bool"]> = new Map([
  [C.FLOAT, [1, "float"]],
  [C.FLOAT_VEC2, [2, "float"]],
  [C.FLOAT_VEC3, [3, "float"]],
  [C.FLOAT_VEC4, [4, "float"]],
  [C.FLOAT_MAT2, [4, "float"]],
  [C.FLOAT_MAT3, [9, "float"]],
  [C.FLOAT_MAT4, [16, "float"]],
  [C.INT, [1, "int"]],
  [C.INT_VEC2, [2, "int"]],
  [C.INT_VEC3, [3, "int"]],
  [C.INT_VEC4, [4, "int"]],
  [C.SAMPLER_2D, [1, "int"]],
  [C.SAMPLER_CUBE, [1, "int"]],
  [C.BOOL, [1, "bool"]],
  [C.BOOL_VEC2, [2, "bool"]],
  [C.BOOL_VEC3, [3, "bool"]],
  [C.BOOL_VEC4, [4, "bool"]],
]);

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();
const CString: new (address: number) => { toString(): string } = runtimeFFI.CString;
const cString = (value: string) => ENCODER.encode(`${value}\0`);
const extensionNames = (address: number): Set<string> =>
  new Set(address ? String(new CString(address)).split(/\s+/).filter(Boolean) : []);
const glBool = (value: boolean | number) => (value ? 1 : 0);

// ---------------------------------------------------------------------------
// Pixel arithmetic

/** Bytes per pixel of a client-side image, or 0 for a combination WebGL 1
 *  (with this context's extensions) does not accept. */
function bytesPerPixel(format: number, type: number): number {
  if (format === C.DEPTH_COMPONENT)
    return type === C.UNSIGNED_SHORT ? 2 : type === C.UNSIGNED_INT ? 4 : 0;
  if (format === C.DEPTH_STENCIL) return type === UNSIGNED_INT_24_8_WEBGL ? 4 : 0;
  const components =
    format === C.ALPHA || format === C.LUMINANCE
      ? 1
      : format === C.LUMINANCE_ALPHA
        ? 2
        : format === C.RGB
          ? 3
          : format === C.RGBA
            ? 4
            : 0;
  switch (type) {
    case C.UNSIGNED_BYTE:
      return components;
    case C.FLOAT:
      return components * 4;
    case HALF_FLOAT_OES:
      return components * 2;
    case C.UNSIGNED_SHORT_5_6_5:
      return format === C.RGB ? 2 : 0;
    case C.UNSIGNED_SHORT_4_4_4_4:
    case C.UNSIGNED_SHORT_5_5_5_1:
      return format === C.RGBA ? 2 : 0;
    default:
      return 0;
  }
}

/** WebGL 1 §5.14.8: the view type must match `type`. */
function viewMatchesType(view: ArrayBufferView, type: number): boolean {
  switch (type) {
    case C.UNSIGNED_BYTE:
      return view instanceof Uint8Array || view instanceof Uint8ClampedArray;
    case C.FLOAT:
      return view instanceof Float32Array;
    case C.UNSIGNED_SHORT:
    case C.UNSIGNED_SHORT_5_6_5:
    case C.UNSIGNED_SHORT_4_4_4_4:
    case C.UNSIGNED_SHORT_5_5_5_1:
    case HALF_FLOAT_OES:
      return view instanceof Uint16Array;
    case C.UNSIGNED_INT:
    case UNSIGNED_INT_24_8_WEBGL:
      return view instanceof Uint32Array;
    default:
      return false;
  }
}

const alignUp = (value: number, alignment: number) => Math.ceil(value / alignment) * alignment;

/** GL's client-image size: every row padded to the alignment but the last. */

/** The parts of an ImageData a native worker can upload. */
interface ImageDataLike {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

function imageDataOf(source: object): ImageDataLike {
  if ("data" in source && "width" in source && "height" in source) {
    const { data, width, height } = source;
    if (
      data instanceof Uint8ClampedArray &&
      typeof width === "number" &&
      typeof height === "number" &&
      Number.isInteger(width) &&
      Number.isInteger(height) &&
      width >= 0 &&
      height >= 0 &&
      data.length >= width * height * 4
    )
      return { data, width, height };
  }
  throw new TypeError("TexImageSource is not available in a native worker");
}

// ---------------------------------------------------------------------------
// Objects

/** One context generation: a restore starts a new one and orphans the old objects. */
// Identity/prototype marker objects are part of the native WebGL object model.
// oxlint-disable-next-line typescript/no-extraneous-class
class Generation {}

abstract class NativeWebGLObject {
  deleted = false;
  /** Has been bound at least once (GL's is* semantics). */
  bound = false;
  constructor(
    readonly generation: Generation,
    /** Kept separate from guest properties: Emscripten assigns `object.name`
     * as its own resource ID, which need not match the underlying GL name. */
    readonly glName: number,
  ) {}
}

export class NativeWebGLBuffer extends NativeWebGLObject implements WebGLBuffer {
  /** ARRAY_BUFFER or ELEMENT_ARRAY_BUFFER once first bound; WebGL forbids switching. */
  target = 0;
}
export class NativeWebGLTexture extends NativeWebGLObject implements WebGLTexture {
  target = 0;
}
export class NativeWebGLFramebuffer extends NativeWebGLObject implements WebGLFramebuffer {}
export class NativeWebGLRenderbuffer extends NativeWebGLObject implements WebGLRenderbuffer {
  /** The format the program asked for (ANGLE may store a different one). */
  internalFormat: number = C.RGBA4;
}
export class NativeWebGLShader extends NativeWebGLObject implements WebGLShader {
  source = "";
  attachCount = 0;
  constructor(
    generation: Generation,
    name: number,
    readonly type: number,
  ) {
    super(generation, name);
  }
}

interface ActiveUniform {
  readonly name: string;
  readonly type: number;
}

export class NativeWebGLProgram extends NativeWebGLObject implements WebGLProgram {
  readonly shaders = new Set<NativeWebGLShader>();
  /** Bumped by every linkProgram: uniform locations are valid for one link. */
  linkCount = 0;
  uniforms: readonly ActiveUniform[] | null = null;
}
export class NativeWebGLVertexArrayObject
  extends NativeWebGLObject
  implements WebGLVertexArrayObjectOES {}
/** A WebGL2 sampler object (ES 3.0 glGenSamplers). */
export class NativeWebGLSampler extends NativeWebGLObject implements WebGLSampler {}
/** A WebGL2 query object (ES 3.0 glGenQueries). */
export class NativeWebGLQuery extends NativeWebGLObject implements WebGLQuery {}
/** A WebGL2 transform feedback object (ES 3.0 glGenTransformFeedbacks). */
export class NativeWebGLTransformFeedback
  extends NativeWebGLObject
  implements WebGLTransformFeedback {}
/** A WebGL2 fence sync object (ES 3.0 glFenceSync; opaque GLsync pointer). */
export class NativeWebGLSync implements WebGLSync {
  deleted = false;
  constructor(
    readonly generation: Generation,
    readonly handle: number,
  ) {}
}

export class NativeWebGLUniformLocation implements WebGLUniformLocation {
  constructor(
    readonly generation: Generation,
    readonly program: NativeWebGLProgram,
    readonly linkCount: number,
    readonly location: number,
    readonly type: number,
  ) {}
}

export class NativeWebGLActiveInfo implements WebGLActiveInfo {
  constructor(
    readonly name: string,
    readonly size: number,
    readonly type: number,
  ) {}
}

export class NativeWebGLShaderPrecisionFormat implements WebGLShaderPrecisionFormat {
  constructor(
    readonly rangeMin: number,
    readonly rangeMax: number,
    readonly precision: number,
  ) {}
}

type Constructor<T> = abstract new (...args: never[]) => T;

/** WebGL IDL conversion: a nullable object argument must be the right wrapper. */
function expect<T>(value: object | null | undefined, type: Constructor<T>, what: string): T | null {
  if (value === null || value === undefined) return null;
  if (!(value instanceof type)) throw new TypeError(`parameter is not a ${what}`);
  return value;
}
function required<T>(value: object | null | undefined, type: Constructor<T>, what: string): T {
  const checked = expect(value, type, what);
  if (checked === null) throw new TypeError(`parameter is not a ${what}`);
  return checked;
}

// ---------------------------------------------------------------------------
// Extensions

interface InstancedArraysOps {
  drawArrays(mode: number, first: number, count: number, primcount: number): void;
  drawElements(mode: number, count: number, type: number, offset: number, primcount: number): void;
  divisor(index: number, divisor: number): void;
}

class NativeAngleInstancedArrays implements ANGLE_instanced_arrays {
  readonly VERTEX_ATTRIB_ARRAY_DIVISOR_ANGLE = 0x88fe;
  readonly #ops: InstancedArraysOps;
  constructor(ops: InstancedArraysOps) {
    this.#ops = ops;
  }
  drawArraysInstancedANGLE(mode: GLenum, first: GLint, count: GLsizei, primcount: GLsizei): void {
    this.#ops.drawArrays(mode, first, count, primcount);
  }
  drawElementsInstancedANGLE(
    mode: GLenum,
    count: GLsizei,
    type: GLenum,
    offset: GLintptr,
    primcount: GLsizei,
  ): void {
    this.#ops.drawElements(mode, count, type, offset, primcount);
  }
  vertexAttribDivisorANGLE(index: GLuint, divisor: GLuint): void {
    this.#ops.divisor(index, divisor);
  }
}

interface VertexArrayOps {
  create(): NativeWebGLVertexArrayObject | null;
  delete(array: NativeWebGLVertexArrayObject | null): void;
  is(array: NativeWebGLVertexArrayObject | null): boolean;
  bind(array: NativeWebGLVertexArrayObject | null): void;
}

class NativeOesVertexArrayObject implements OES_vertex_array_object {
  readonly VERTEX_ARRAY_BINDING_OES = 0x85b5;
  readonly #ops: VertexArrayOps;
  constructor(ops: VertexArrayOps) {
    this.#ops = ops;
  }
  createVertexArrayOES(): WebGLVertexArrayObjectOES {
    // Null only while the context is lost, as WebGL specifies.
    return this.#ops.create() as WebGLVertexArrayObjectOES;
  }
  deleteVertexArrayOES(arrayObject: WebGLVertexArrayObjectOES | null): void {
    this.#ops.delete(
      expect(arrayObject, NativeWebGLVertexArrayObject, "WebGLVertexArrayObjectOES"),
    );
  }
  isVertexArrayOES(arrayObject: WebGLVertexArrayObjectOES | null): GLboolean {
    return this.#ops.is(
      expect(arrayObject, NativeWebGLVertexArrayObject, "WebGLVertexArrayObjectOES"),
    );
  }
  bindVertexArrayOES(arrayObject: WebGLVertexArrayObjectOES | null): void {
    this.#ops.bind(expect(arrayObject, NativeWebGLVertexArrayObject, "WebGLVertexArrayObjectOES"));
  }
}

class NativeExtBlendMinmax implements EXT_blend_minmax {
  readonly MIN_EXT = 0x8007;
  readonly MAX_EXT = 0x8008;
}
class NativeOesStandardDerivatives implements OES_standard_derivatives {
  readonly FRAGMENT_SHADER_DERIVATIVE_HINT_OES = 0x8b8b;
}
// Identity/prototype marker objects are part of the native WebGL object model.
// oxlint-disable-next-line typescript/no-extraneous-class
class NativeOesElementIndexUint implements OES_element_index_uint {}
// Identity/prototype marker objects are part of the native WebGL object model.
// oxlint-disable-next-line typescript/no-extraneous-class
class NativeOesTextureFloat implements OES_texture_float {}

// Identity/prototype marker objects are part of the native WebGL object model.
// oxlint-disable-next-line typescript/no-extraneous-class
class NativeExtColorBufferFloat implements EXT_color_buffer_float {}

class NativeWebGLLoseContext implements WEBGL_lose_context {
  readonly #lose: () => void;
  readonly #restore: () => void;
  constructor(lose: () => void, restore: () => void) {
    this.#lose = lose;
    this.#restore = restore;
  }
  loseContext(): void {
    this.#lose();
  }
  restoreContext(): void {
    this.#restore();
  }
}

type Extension =
  | NativeAngleInstancedArrays
  | NativeOesVertexArrayObject
  | NativeExtBlendMinmax
  | NativeOesStandardDerivatives
  | NativeOesElementIndexUint
  | NativeOesTextureFloat
  | NativeExtColorBufferFloat
  | NativeWebGLLoseContext;

// ---------------------------------------------------------------------------
// The context

type ParameterValue =
  | number
  | boolean
  | string
  | null
  | boolean[]
  | Float32Array
  | Int32Array
  | Uint32Array
  | NativeWebGLObject;

type BufferSource = AllowSharedBufferSource;

type TexImage2DArgs =
  | [
      target: number,
      level: number,
      internalformat: number,
      width: number,
      height: number,
      border: number,
      format: number,
      type: number,
      /** WebGL2: a byte offset into the bound PIXEL_UNPACK_BUFFER. */
      pixels: ArrayBufferView | number | null,
    ]
  | [
      target: number,
      level: number,
      internalformat: number,
      width: number,
      height: number,
      border: number,
      format: number,
      type: number,
      /** WebGL2: the image starts at element `srcOffset` of the view. */
      srcData: ArrayBufferView,
      srcOffset: number,
    ]
  | [
      target: number,
      level: number,
      internalformat: number,
      format: number,
      type: number,
      source: object,
    ];

type CompressedTexImage2DArgs =
  | [
      target: number,
      level: number,
      internalformat: number,
      width: number,
      height: number,
      border: number,
      data: ArrayBufferView,
      /** WebGL2: the image's first element and, if not 0, its length. */
      srcOffset?: number,
      srcLengthOverride?: number,
    ]
  | [
      target: number,
      level: number,
      internalformat: number,
      width: number,
      height: number,
      border: number,
      /** WebGL2, from PIXEL_UNPACK_BUFFER: the image's size and byte offset. */
      imageSize: number,
      offset: number,
    ];

type TexSubImage2DArgs =
  | [
      target: number,
      level: number,
      xoffset: number,
      yoffset: number,
      width: number,
      height: number,
      format: number,
      type: number,
      /** WebGL2: a byte offset into the bound PIXEL_UNPACK_BUFFER. */
      pixels: ArrayBufferView | number | null,
    ]
  | [
      target: number,
      level: number,
      xoffset: number,
      yoffset: number,
      format: number,
      type: number,
      source: object,
    ];

class NativeWebGLRenderingContext {
  readonly #buffer: NativeDrawingBuffer;
  readonly #gl: GlesSymbols;
  /** 2: an ES 3.0 context presented as WebGL2's core subset (vertex array
   *  objects, GLSL ES 3.00); its other WebGL2 entry points are absent. */
  readonly #version: 1 | 2;
  #generation = new Generation();
  #lost = false;
  /** CONTEXT_LOST_WEBGL still owed to getError for the current loss. */
  #lostErrorPending = false;
  /** Errors synthesized in JavaScript, reported before GL's own. */
  #errors: number[] = [];
  #glErrors: number[] = [];
  #availableExtensions = new Map<string, string | null>();
  #enabledExtensions = new Set<string>();
  #restoreHandler: (() => void) | null = null;

  // Bindings mirrored in JavaScript.
  #framebuffer: NativeWebGLFramebuffer | null = null;
  /** WebGL2's read framebuffer (WebGL 1 has one binding for both). */
  #readFramebuffer: NativeWebGLFramebuffer | null = null;
  /** WebGL2: the PIXEL_UNPACK_BUFFER, whose offsets an upload may name. */
  #unpackBuffer: NativeWebGLBuffer | null = null;
  #unpackRowLength = 0;
  #unpackSkipRows = 0;
  #unpackSkipPixels = 0;
  #unpackImageHeight = 0;
  #unpackSkipImages = 0;
  #packRowLength = 0;
  #packSkipRows = 0;
  #packSkipPixels = 0;
  #renderbuffer: NativeWebGLRenderbuffer | null = null;
  #arrayBuffer: NativeWebGLBuffer | null = null;
  #program: NativeWebGLProgram | null = null;
  #vertexArray: NativeWebGLVertexArrayObject | null = null;
  #maxVertexAttribs = 0;

  // Pixel store.
  #flipY = false;
  #premultiplyAlpha = false;
  #colorspaceConversion: number = C.BROWSER_DEFAULT_WEBGL;
  #packAlignment = 4;
  #unpackAlignment = 4;

  // GL name → wrapper, for the *_BINDING queries. Entries are replaced when GL
  // reuses a name; a deleted object stays findable (a VAO may still name it).
  #buffers = new Map<number, NativeWebGLBuffer>();
  #textures = new Map<number, NativeWebGLTexture>();
  #framebuffers = new Map<number, NativeWebGLFramebuffer>();
  #renderbuffers = new Map<number, NativeWebGLRenderbuffer>();

  #extensions = new Map<string, Extension>();
  readonly #loseContext: NativeWebGLLoseContext;

  // Out-parameter scratch; never handed to a caller.
  readonly #i32 = new Int32Array(16);
  readonly #f32 = new Float32Array(16);
  readonly #u8 = new Uint8Array(4);
  readonly #u32 = new Uint32Array(1);
  readonly #u64 = new BigUint64Array(1);
  readonly #outLength = new Int32Array(1);
  readonly #outSize = new Int32Array(1);
  readonly #outType = new Uint32Array(1);

  constructor(buffer: NativeDrawingBuffer, gl: GlesSymbols, version: 1 | 2 = 1) {
    this.#buffer = buffer;
    this.#gl = gl;
    this.#version = version;
    this.#loseContext = new NativeWebGLLoseContext(
      () => {
        // A second loseContext while lost would be INVALID_OPERATION, which a
        // lost context does not report.
        if (this.#lost) return;
        this.#buffer.lose();
        this.#markLost();
      },
      () => {
        if (!this.#lost) {
          this.#error(C.INVALID_OPERATION);
          return;
        }
        this.#restoreHandler?.();
      },
    );
    if (buffer.isLost()) this.#markLost();
    else this.#initialize();
  }

  // --- module-internal hooks (statics may read private state) -------------

  static restore(gl: NativeWebGLRenderingContext): void {
    gl.#buffer.restore();
    gl.#generation = new Generation();
    gl.#lost = false;
    gl.#lostErrorPending = false;
    gl.#errors = [];
    gl.#glErrors = [];
    gl.#framebuffer = null;
    gl.#readFramebuffer = null;
    gl.#unpackBuffer = null;
    gl.#unpackRowLength = 0;
    gl.#unpackSkipRows = 0;
    gl.#unpackSkipPixels = 0;
    gl.#unpackImageHeight = 0;
    gl.#unpackSkipImages = 0;
    gl.#packRowLength = 0;
    gl.#packSkipRows = 0;
    gl.#packSkipPixels = 0;
    gl.#renderbuffer = null;
    gl.#arrayBuffer = null;
    gl.#program = null;
    gl.#vertexArray = null;
    gl.#maxVertexAttribs = 0;
    gl.#flipY = false;
    gl.#premultiplyAlpha = false;
    gl.#colorspaceConversion = C.BROWSER_DEFAULT_WEBGL;
    gl.#packAlignment = 4;
    gl.#unpackAlignment = 4;
    gl.#buffers = new Map();
    gl.#textures = new Map();
    gl.#framebuffers = new Map();
    gl.#renderbuffers = new Map();
    gl.#extensions = new Map();
    gl.#initialize();
  }
  static drawingBuffer(gl: NativeWebGLRenderingContext): NativeDrawingBuffer {
    return gl.#buffer;
  }
  static setRestoreHandler(gl: NativeWebGLRenderingContext, handler: (() => void) | null): void {
    gl.#restoreHandler = handler;
  }
  /** What the WebGL2 subclass needs of this context's private state. */
  static es3(gl: NativeWebGLRenderingContext): Es3Access {
    return {
      gles: gl.#gl,
      live: () => !gl.#lost,
      generation: () => gl.#generation,
      error: (code) => {
        gl.#error(code);
      },
      integer: (pname) => gl.#integer(pname),
      defaultFramebufferBound: () => gl.#framebuffer === null,
      readFramebufferDefault: () => gl.#readFramebuffer === null,
      read: (run) => gl.#read(run),
      programName: (program) => (gl.#programUsable(program) ? program.glName : null),
      usable: (object) => gl.#usable(object),
      deletable: (object): object is NativeWebGLObject => gl.#deletable(object),
      isOwned: (object) => gl.#isOwned(object),
      deleteName: (fn, name) => {
        gl.#deleteName(fn, name);
      },
      attachable: (target, attachment) => gl.#attachable(target, attachment),
      bufferByName: (name) => gl.#buffers.get(name) ?? null,
      renderbufferBound: () => gl.#renderbuffer,
      bindIndexedBuffer: (target, index, buffer, offset, size) => {
        if (gl.#lost) return;
        if (
          target !== 0x8a11 /* UNIFORM_BUFFER */ &&
          target !== 0x8c8e /* TRANSFORM_FEEDBACK_BUFFER */
        ) {
          gl.#error(C.INVALID_ENUM);
          return;
        }
        if (buffer) {
          if (!gl.#usable(buffer)) return;
          if (buffer.target !== 0 && buffer.target !== C.ARRAY_BUFFER) {
            gl.#error(C.INVALID_OPERATION);
            return;
          }
          buffer.target = C.ARRAY_BUFFER;
          buffer.bound = true;
        }
        if (offset !== undefined && size !== undefined) {
          if (offset < 0 || size < 0) {
            gl.#error(C.INVALID_VALUE);
            return;
          }
          gl.#gl.glBindBufferRange(target, index, buffer ? buffer.glName : 0, offset, size);
        } else {
          gl.#gl.glBindBufferBase(target, index, buffer ? buffer.glName : 0);
        }
      },
      unpackOffset: (offset) => gl.#unpackOffset(offset),
      unpack3D: (pixels, width, height, depth, format, type) =>
        gl.#unpack3D(pixels, width, height, depth, format, type),
      uniformMatrix: (location, transpose, values, size, call, srcOffset, srcLength) => {
        gl.#uniformMatrix(location, transpose, values, size, call, srcOffset, srcLength);
      },
    };
  }
  /** WebGL2's core vertex array objects. */
  static vertexArrays(gl: NativeWebGLRenderingContext): VertexArrayOps {
    return gl.#vertexArrayOps(() => !gl.#lost, true);
  }
  /** WebGL2's sampler objects. */
  static samplers(gl: NativeWebGLRenderingContext): SamplerOps {
    const gles = gl.#gl;
    return {
      create: () => {
        if (gl.#lost) return null;
        gl.#u32[0] = 0;
        gles.glGenSamplers(1, gl.#u32);
        return new NativeWebGLSampler(gl.#generation, gl.#u32[0]);
      },
      delete: (sampler) => {
        // GL unbinds a deleted sampler from every unit itself.
        if (gl.#deletable(sampler)) gl.#deleteName(gles.glDeleteSamplers, sampler.glName);
      },
      is: (sampler) => gl.#isOwned(sampler),
      bind: (unit, sampler) => {
        if (gl.#lost || (sampler && !gl.#usable(sampler))) return;
        gles.glBindSampler(unit, sampler ? sampler.glName : 0);
        if (sampler) sampler.bound = true;
      },
      parameteri: (sampler, pname, param) => {
        if (!gl.#lost && gl.#usable(sampler))
          gles.glSamplerParameteri(sampler.glName, pname, param);
      },
      parameterf: (sampler, pname, param) => {
        if (!gl.#lost && gl.#usable(sampler))
          gles.glSamplerParameterf(sampler.glName, pname, param);
      },
      getParameter: (sampler, pname) => {
        if (gl.#lost || !gl.#usable(sampler)) return null;
        if (pname === 0x813a /* TEXTURE_MIN_LOD */ || pname === 0x813b /* TEXTURE_MAX_LOD */) {
          gl.#f32[0] = 0;
          gles.glGetSamplerParameterfv(sampler.glName, pname, gl.#f32);
          return gl.#f32[0];
        }
        gl.#i32[0] = 0;
        gles.glGetSamplerParameteriv(sampler.glName, pname, gl.#i32);
        return gl.#i32[0];
      },
    };
  }

  #extensionTable(): ReadonlyMap<string, string | null> {
    return this.#availableExtensions;
  }

  #capability(cap: number): boolean {
    return CAPABILITIES.has(cap) || (this.#version === 2 && cap === RASTERIZER_DISCARD);
  }

  #vertexArrayOps(live: () => boolean, core: boolean): VertexArrayOps {
    const gl = this.#gl;
    const generate = (n: number, out: Uint32Array) => {
      if (core) gl.glGenVertexArrays(n, out);
      else gl.glGenVertexArraysOES(n, out);
    };
    const remove = (n: number, names: Uint32Array) => {
      if (core) gl.glDeleteVertexArrays(n, names);
      else gl.glDeleteVertexArraysOES(n, names);
    };
    const bind = (name: number) => {
      if (core) gl.glBindVertexArray(name);
      else gl.glBindVertexArrayOES(name);
    };
    return {
      create: () => {
        if (!live()) return null;
        generate(1, this.#u32);
        return new NativeWebGLVertexArrayObject(
          this.#generation,
          glOutput(this.#u32, 0, "Vertex array name"),
        );
      },
      delete: (array) => {
        if (!array || !live() || array.deleted) return;
        if (array.generation !== this.#generation) {
          this.#error(C.INVALID_OPERATION);
          return;
        }
        array.deleted = true;
        if (this.#vertexArray === array) this.#vertexArray = null;
        this.#u32[0] = array.glName;
        remove(1, this.#u32);
      },
      is: (array) => this.#isOwned(array) && array !== null && array.bound,
      bind: (array) => {
        if (!live() || (array && !this.#usable(array))) return;
        bind(array ? array.glName : 0);
        if (array) array.bound = true;
        this.#vertexArray = array;
      },
    };
  }

  /** GL state WebGL defines that a surfaceless ANGLE context does not have. */
  #initialize(): void {
    const enabled = extensionNames(this.#gl.glGetString(0x1f03 /* GL_EXTENSIONS */));
    this.#enabledExtensions = enabled;
    const requestable = extensionNames(this.#gl.glGetString(GL_REQUESTABLE_EXTENSIONS_ANGLE));
    const table = this.#version === 2 ? WEBGL2_EXTENSIONS : EXTENSIONS;
    this.#availableExtensions = new Map(
      [...table].filter(([, name]) => !name || enabled.has(name) || requestable.has(name)),
    );
    const { width, height } = this.#buffer;
    this.#gl.glBindFramebuffer(C.FRAMEBUFFER, this.#buffer.defaultFramebuffer());
    this.#gl.glViewport(0, 0, width, height);
    this.#gl.glScissor(0, 0, width, height);
  }

  #markLost(): void {
    this.#lost = true;
    this.#lostErrorPending = true;
    this.#errors = [];
  }

  #error(code: number): void {
    if (!this.#lost && !this.#errors.includes(code)) this.#errors.push(code);
  }

  /** A buffer/texture/framebuffer/renderbuffer/VAO argument may be used. */
  #usable(object: NativeWebGLObject): boolean {
    if (object.generation !== this.#generation || object.deleted) {
      this.#error(C.INVALID_OPERATION);
      return false;
    }
    return true;
  }

  /** Programs and shaders outlive deleteX while in use or attached (GL
   *  semantics); after that their names may be reused, so they are gone. */
  #programUsable(program: NativeWebGLProgram): boolean {
    if (program.generation !== this.#generation) {
      this.#error(C.INVALID_OPERATION);
      return false;
    }
    if (program.deleted && program !== this.#program) {
      this.#error(C.INVALID_VALUE);
      return false;
    }
    return true;
  }
  #shaderUsable(shader: NativeWebGLShader): boolean {
    if (shader.generation !== this.#generation) {
      this.#error(C.INVALID_OPERATION);
      return false;
    }
    if (shader.deleted && shader.attachCount === 0) {
      this.#error(C.INVALID_VALUE);
      return false;
    }
    return true;
  }

  /** A program that was deleted while current is gone once it is not. */
  #release(program: NativeWebGLProgram): void {
    for (const shader of program.shaders) shader.attachCount--;
    program.shaders.clear();
  }

  #isOwned(object: NativeWebGLObject | null): boolean {
    return (
      !this.#lost && object !== null && object.generation === this.#generation && !object.deleted
    );
  }

  #integer(pname: number): number {
    this.#gl.glGetIntegerv(pname, this.#i32);
    return glOutput(this.#i32, 0, "Integer query");
  }

  #extensionEnabled(name: string): boolean {
    return this.#extensions.has(name);
  }

  // --- attributes ------------------------------------------------------------

  get canvas(): null {
    return null;
  }
  get drawingBufferWidth(): number {
    return this.#buffer.width;
  }
  get drawingBufferHeight(): number {
    return this.#buffer.height;
  }
  get drawingBufferColorSpace(): PredefinedColorSpace {
    return "srgb";
  }
  set drawingBufferColorSpace(_space: PredefinedColorSpace) {
    // Only "srgb" exists natively; anything else is ignored.
  }
  get unpackColorSpace(): PredefinedColorSpace {
    return "srgb";
  }
  set unpackColorSpace(_space: PredefinedColorSpace) {
    // Only "srgb" exists natively; anything else is ignored.
  }
  get [Symbol.toStringTag](): string {
    return "WebGLRenderingContext";
  }

  getContextAttributes(): WebGLContextAttributes | null {
    if (this.#lost) return null;
    return {
      ...this.#buffer.attributes,
      failIfMajorPerformanceCaveat: false,
      powerPreference: "default",
      desynchronized: false,
    };
  }

  isContextLost(): boolean {
    if (!this.#lost && this.#buffer.isLost()) this.#markLost();
    return this.#lost;
  }

  getError(): number {
    if (this.#lost) {
      if (!this.#lostErrorPending) return C.NO_ERROR;
      this.#lostErrorPending = false;
      return C.CONTEXT_LOST_WEBGL;
    }
    const queued = this.#errors.shift();
    if (queued !== undefined) return queued;
    const error = this.#glErrors.shift() ?? this.#gl.glGetError();
    if (error === GL_CONTEXT_LOST) {
      this.#markLost();
      this.#lostErrorPending = false;
      return C.CONTEXT_LOST_WEBGL;
    }
    return error;
  }

  // --- extensions ------------------------------------------------------------

  getSupportedExtensions(): string[] | null {
    return this.#lost ? null : [...this.#extensionTable().keys()];
  }

  getExtension(name: unknown): Extension | null {
    if (this.#lost) return null;
    const wanted = String(name).toLowerCase();
    const table = this.#extensionTable();
    const canonical = [...table.keys()].find((key) => key.toLowerCase() === wanted);
    if (canonical === undefined) return null;
    if (canonical === "WEBGL_lose_context") return this.#loseContext;
    const enabled = this.#extensions.get(canonical);
    if (enabled) return enabled;
    const glName = table.get(canonical);
    if (glName && !this.#enabledExtensions.has(glName)) {
      // Preserve errors from the program before checking this request's result.
      for (let error = this.#gl.glGetError(); error !== C.NO_ERROR; error = this.#gl.glGetError()) {
        if (error === GL_CONTEXT_LOST) {
          this.#markLost();
          return null;
        }
        this.#glErrors.push(error);
      }
      this.#gl.glRequestExtensionANGLE(cString(glName));
      let refused = false;
      for (let error = this.#gl.glGetError(); error !== C.NO_ERROR; error = this.#gl.glGetError()) {
        if (error === GL_CONTEXT_LOST) {
          this.#markLost();
          return null;
        }
        refused = true;
      }
      if (refused) {
        this.#availableExtensions.delete(canonical);
        return null;
      }
      this.#enabledExtensions.add(glName);
    }
    const extension = this.#createExtension(canonical);
    this.#extensions.set(canonical, extension);
    return extension;
  }

  #createExtension(name: string): Extension {
    const generation = this.#generation;
    /** An extension object from before a restore is inert. */
    const live = (): boolean => {
      if (this.#lost) return false;
      if (generation === this.#generation) return true;
      this.#error(C.INVALID_OPERATION);
      return false;
    };
    switch (name) {
      case "ANGLE_instanced_arrays":
        return new NativeAngleInstancedArrays({
          drawArrays: (mode, first, count, primcount) => {
            if (live()) this.#gl.glDrawArraysInstancedANGLE(mode, first, count, primcount);
          },
          drawElements: (mode, count, type, offset, primcount) => {
            if (!live()) return;
            if (offset < 0) {
              this.#error(C.INVALID_VALUE);
              return;
            }
            this.#gl.glDrawElementsInstancedANGLE(mode, count, type, offset || null, primcount);
          },
          divisor: (index, divisor) => {
            if (live()) this.#gl.glVertexAttribDivisorANGLE(index, divisor);
          },
        });
      case "OES_vertex_array_object":
        return new NativeOesVertexArrayObject(this.#vertexArrayOps(live, false));
      case "EXT_blend_minmax":
        return new NativeExtBlendMinmax();
      case "OES_standard_derivatives":
        return new NativeOesStandardDerivatives();
      case "OES_element_index_uint":
        return new NativeOesElementIndexUint();
      case "EXT_color_buffer_float":
        return new NativeExtColorBufferFloat();
      default:
        return new NativeOesTextureFloat();
    }
  }

  // --- state queries -----------------------------------------------------------

  getParameter(pname: number): ParameterValue {
    if (this.#lost) return null;
    const text = (this.#version === 2 ? STRINGS_WEBGL2 : STRINGS).get(pname);
    if (text !== undefined) return text;
    const gl = this.#gl;
    switch (pname) {
      case C.UNPACK_FLIP_Y_WEBGL:
        return this.#flipY;
      case C.UNPACK_PREMULTIPLY_ALPHA_WEBGL:
        return this.#premultiplyAlpha;
      case C.UNPACK_COLORSPACE_CONVERSION_WEBGL:
        return this.#colorspaceConversion;
      case C.PACK_ALIGNMENT:
        return this.#packAlignment;
      case C.UNPACK_ALIGNMENT:
        return this.#unpackAlignment;
      case C.ARRAY_BUFFER_BINDING:
        return this.#arrayBuffer;
      case C.ELEMENT_ARRAY_BUFFER_BINDING:
        return this.#buffers.get(this.#integer(pname)) ?? null;
      case C.CURRENT_PROGRAM:
        return this.#program;
      case C.FRAMEBUFFER_BINDING:
        return this.#framebuffer;
      case READ_FRAMEBUFFER_BINDING:
        if (this.#version === 2) return this.#readFramebuffer;
        break;
      case C.RENDERBUFFER_BINDING:
        return this.#renderbuffer;
      case C.TEXTURE_BINDING_2D:
      case C.TEXTURE_BINDING_CUBE_MAP:
        return this.#textures.get(this.#integer(pname)) ?? null;
      case C.COMPRESSED_TEXTURE_FORMATS:
        return new Uint32Array(0);
      case C.ALPHA_BITS:
        // The drawing buffer is RGBA8 even when the program asked for no alpha.
        if (this.#framebuffer === null && !this.#buffer.attributes.alpha) return 0;
        break;
      case FRAGMENT_SHADER_DERIVATIVE_HINT_OES:
        if (this.#extensionEnabled("OES_standard_derivatives")) return this.#integer(pname);
        break;
      case VERTEX_ARRAY_BINDING_OES:
        if (this.#version === 2 || this.#extensionEnabled("OES_vertex_array_object"))
          return this.#vertexArray;
        break;
    }
    switch (PARAMETERS.get(pname)) {
      case "bool":
        gl.glGetBooleanv(pname, this.#u8);
        return this.#u8[0] !== 0;
      case "bool4":
        gl.glGetBooleanv(pname, this.#u8);
        return Array.from(this.#u8, (value) => value !== 0);
      case "int":
        return this.#integer(pname);
      case "uint":
        return this.#integer(pname) >>> 0;
      case "float":
        gl.glGetFloatv(pname, this.#f32);
        return glOutput(this.#f32, 0, "Float query");
      case "float2":
        gl.glGetFloatv(pname, this.#f32);
        return this.#f32.slice(0, 2);
      case "float4":
        gl.glGetFloatv(pname, this.#f32);
        return this.#f32.slice(0, 4);
      case "int2":
        gl.glGetIntegerv(pname, this.#i32);
        return this.#i32.slice(0, 2);
      case "int4":
        gl.glGetIntegerv(pname, this.#i32);
        return this.#i32.slice(0, 4);
      default:
        this.#error(C.INVALID_ENUM);
        return null;
    }
  }

  isEnabled(cap: number): boolean {
    if (this.#lost) return false;
    if (!this.#capability(cap)) {
      this.#error(C.INVALID_ENUM);
      return false;
    }
    return this.#gl.glIsEnabled(cap) !== 0;
  }

  getBufferParameter(target: number, pname: number): number | null {
    if (this.#lost) return null;
    if (target !== C.ARRAY_BUFFER && target !== C.ELEMENT_ARRAY_BUFFER) {
      this.#error(C.INVALID_ENUM);
      return null;
    }
    if (pname !== C.BUFFER_SIZE && pname !== C.BUFFER_USAGE) {
      this.#error(C.INVALID_ENUM);
      return null;
    }
    const bound =
      target === C.ARRAY_BUFFER
        ? this.#arrayBuffer !== null
        : this.#integer(C.ELEMENT_ARRAY_BUFFER_BINDING) !== 0;
    if (!bound) {
      this.#error(C.INVALID_OPERATION);
      return null;
    }
    this.#gl.glGetBufferParameteriv(target, pname, this.#i32);
    return glOutput(this.#i32, 0, "Buffer query");
  }

  getFramebufferAttachmentParameter(
    target: number,
    attachment: number,
    pname: number,
  ): ParameterValue {
    if (this.#lost) return null;
    if (target !== C.FRAMEBUFFER || !ATTACHMENTS.has(attachment)) {
      this.#error(C.INVALID_ENUM);
      return null;
    }
    // WebGL 1 has no queries on the default framebuffer.
    if (this.#framebuffer === null) {
      this.#error(C.INVALID_OPERATION);
      return null;
    }
    const gl = this.#gl;
    gl.glGetFramebufferAttachmentParameteriv(
      target,
      attachment,
      C.FRAMEBUFFER_ATTACHMENT_OBJECT_TYPE,
      this.#i32,
    );
    const type = glOutput(this.#i32, 0, "Framebuffer attachment type");
    if (pname === C.FRAMEBUFFER_ATTACHMENT_OBJECT_TYPE) return type;
    if (pname === C.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME) {
      if (type === C.NONE) return null;
      gl.glGetFramebufferAttachmentParameteriv(target, attachment, pname, this.#i32);
      const name = glOutput(this.#i32, 0, "Framebuffer attachment name");
      return (
        (type === C.TEXTURE ? this.#textures.get(name) : this.#renderbuffers.get(name)) ?? null
      );
    }
    if (
      type === C.TEXTURE &&
      (pname === C.FRAMEBUFFER_ATTACHMENT_TEXTURE_LEVEL ||
        pname === C.FRAMEBUFFER_ATTACHMENT_TEXTURE_CUBE_MAP_FACE)
    ) {
      gl.glGetFramebufferAttachmentParameteriv(target, attachment, pname, this.#i32);
      return glOutput(this.#i32, 0, "Framebuffer texture parameter");
    }
    this.#error(C.INVALID_ENUM);
    return null;
  }

  getRenderbufferParameter(target: number, pname: number): number | null {
    if (this.#lost) return null;
    if (target !== C.RENDERBUFFER) {
      this.#error(C.INVALID_ENUM);
      return null;
    }
    const renderbuffer = this.#renderbuffer;
    if (renderbuffer === null) {
      this.#error(C.INVALID_OPERATION);
      return null;
    }
    switch (pname) {
      case C.RENDERBUFFER_INTERNAL_FORMAT:
        return renderbuffer.internalFormat;
      case C.RENDERBUFFER_WIDTH:
      case C.RENDERBUFFER_HEIGHT:
      case C.RENDERBUFFER_RED_SIZE:
      case C.RENDERBUFFER_GREEN_SIZE:
      case C.RENDERBUFFER_BLUE_SIZE:
      case C.RENDERBUFFER_ALPHA_SIZE:
      case C.RENDERBUFFER_DEPTH_SIZE:
      case C.RENDERBUFFER_STENCIL_SIZE:
        this.#gl.glGetRenderbufferParameteriv(target, pname, this.#i32);
        return glOutput(this.#i32, 0, "Renderbuffer parameter");
      default:
        this.#error(C.INVALID_ENUM);
        return null;
    }
  }

  getTexParameter(target: number, pname: number): number | null {
    if (this.#lost) return null;
    const binding =
      target === C.TEXTURE_2D
        ? C.TEXTURE_BINDING_2D
        : target === C.TEXTURE_CUBE_MAP
          ? C.TEXTURE_BINDING_CUBE_MAP
          : 0;
    if (
      !binding ||
      (pname !== C.TEXTURE_MAG_FILTER &&
        pname !== C.TEXTURE_MIN_FILTER &&
        pname !== C.TEXTURE_WRAP_S &&
        pname !== C.TEXTURE_WRAP_T)
    ) {
      this.#error(C.INVALID_ENUM);
      return null;
    }
    if (this.#integer(binding) === 0) {
      this.#error(C.INVALID_OPERATION);
      return null;
    }
    this.#gl.glGetTexParameteriv(target, pname, this.#i32);
    return glOutput(this.#i32, 0, "Texture parameter");
  }

  #vertexAttribIndex(index: number): boolean {
    if (this.#maxVertexAttribs === 0) this.#maxVertexAttribs = this.#integer(C.MAX_VERTEX_ATTRIBS);
    if (index >= 0 && index < this.#maxVertexAttribs) return true;
    this.#error(C.INVALID_VALUE);
    return false;
  }

  getVertexAttrib(index: number, pname: number): ParameterValue {
    if (this.#lost) return null;
    const gl = this.#gl;
    const integer = () => {
      gl.glGetVertexAttribiv(index, pname, this.#i32);
      return glOutput(this.#i32, 0, "Vertex attribute parameter");
    };
    switch (pname) {
      case C.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING:
        if (!this.#vertexAttribIndex(index)) return null;
        return this.#buffers.get(integer()) ?? null;
      case C.VERTEX_ATTRIB_ARRAY_ENABLED:
      case C.VERTEX_ATTRIB_ARRAY_NORMALIZED:
        if (!this.#vertexAttribIndex(index)) return null;
        return integer() !== 0;
      case C.VERTEX_ATTRIB_ARRAY_SIZE:
      case C.VERTEX_ATTRIB_ARRAY_STRIDE:
      case C.VERTEX_ATTRIB_ARRAY_TYPE:
        if (!this.#vertexAttribIndex(index)) return null;
        return integer();
      case C.CURRENT_VERTEX_ATTRIB:
        if (!this.#vertexAttribIndex(index)) return null;
        gl.glGetVertexAttribfv(index, pname, this.#f32);
        return this.#f32.slice(0, 4);
      case VERTEX_ATTRIB_ARRAY_DIVISOR_ANGLE:
        if (this.#extensionEnabled("ANGLE_instanced_arrays")) {
          if (!this.#vertexAttribIndex(index)) return null;
          return integer();
        }
        break;
    }
    this.#error(C.INVALID_ENUM);
    return null;
  }

  getVertexAttribOffset(index: number, pname: number): number {
    if (this.#lost) return 0;
    if (pname !== C.VERTEX_ATTRIB_ARRAY_POINTER) {
      this.#error(C.INVALID_ENUM);
      return 0;
    }
    if (!this.#vertexAttribIndex(index)) return 0;
    this.#u64[0] = 0n;
    this.#gl.glGetVertexAttribPointerv(index, pname, this.#u64);
    return Number(this.#u64[0]);
  }

  // --- object creation and deletion ------------------------------------------

  #generate(gen: (n: number, out: GlPointer) => void): number | null {
    if (this.#lost) return null;
    this.#u32[0] = 0;
    gen(1, this.#u32);
    return this.#u32[0];
  }

  createBuffer(): NativeWebGLBuffer | null {
    const name = this.#generate(this.#gl.glGenBuffers);
    if (name === null) return null;
    const object = new NativeWebGLBuffer(this.#generation, name);
    this.#buffers.set(name, object);
    return object;
  }
  createTexture(): NativeWebGLTexture | null {
    const name = this.#generate(this.#gl.glGenTextures);
    if (name === null) return null;
    const object = new NativeWebGLTexture(this.#generation, name);
    this.#textures.set(name, object);
    return object;
  }
  createFramebuffer(): NativeWebGLFramebuffer | null {
    const name = this.#generate(this.#gl.glGenFramebuffers);
    if (name === null) return null;
    const object = new NativeWebGLFramebuffer(this.#generation, name);
    this.#framebuffers.set(name, object);
    return object;
  }
  createRenderbuffer(): NativeWebGLRenderbuffer | null {
    const name = this.#generate(this.#gl.glGenRenderbuffers);
    if (name === null) return null;
    const object = new NativeWebGLRenderbuffer(this.#generation, name);
    this.#renderbuffers.set(name, object);
    return object;
  }
  createProgram(): NativeWebGLProgram | null {
    if (this.#lost) return null;
    const name = this.#gl.glCreateProgram();
    return name ? new NativeWebGLProgram(this.#generation, name) : null;
  }
  createShader(type: number): NativeWebGLShader | null {
    if (this.#lost) return null;
    if (type !== C.VERTEX_SHADER && type !== C.FRAGMENT_SHADER) {
      this.#error(C.INVALID_ENUM);
      return null;
    }
    const name = this.#gl.glCreateShader(type);
    return name ? new NativeWebGLShader(this.#generation, name, type) : null;
  }

  /** deleteX's shared prologue: null and repeated deletes are no-ops. */
  #deletable(object: NativeWebGLObject | null): object is NativeWebGLObject {
    if (this.#lost || object === null || object.deleted) return false;
    if (object.generation !== this.#generation) {
      this.#error(C.INVALID_OPERATION);
      return false;
    }
    object.deleted = true;
    return true;
  }

  #deleteName(remove: (n: number, names: GlPointer) => void, name: number): void {
    this.#u32[0] = name;
    remove(1, this.#u32);
  }

  deleteBuffer(buffer: WebGLBuffer | null): void {
    const object = expect(buffer, NativeWebGLBuffer, "WebGLBuffer");
    if (!this.#deletable(object)) return;
    if (this.#arrayBuffer === object) this.#arrayBuffer = null;
    // GL unbinds a deleted buffer; an offset must then never reach GL, which
    // would read it as a pointer into this process.
    if (this.#unpackBuffer === object) this.#unpackBuffer = null;
    this.#deleteName(this.#gl.glDeleteBuffers, object.glName);
  }
  deleteTexture(texture: WebGLTexture | null): void {
    const object = expect(texture, NativeWebGLTexture, "WebGLTexture");
    if (!this.#deletable(object)) return;
    this.#deleteName(this.#gl.glDeleteTextures, object.glName);
  }
  deleteFramebuffer(framebuffer: WebGLFramebuffer | null): void {
    const object = expect(framebuffer, NativeWebGLFramebuffer, "WebGLFramebuffer");
    if (!this.#deletable(object)) return;
    this.#deleteName(this.#gl.glDeleteFramebuffers, object.glName);
    if (this.#framebuffer === object) {
      // GL falls back to name 0, which is no framebuffer here; WebGL's
      // fallback is the drawing buffer.
      this.#framebuffer = null;
      this.#gl.glBindFramebuffer(
        this.#version === 2 ? DRAW_FRAMEBUFFER : C.FRAMEBUFFER,
        this.#buffer.defaultFramebuffer(),
      );
    }
    if (this.#readFramebuffer === object) {
      this.#readFramebuffer = null;
      if (this.#version === 2)
        this.#gl.glBindFramebuffer(READ_FRAMEBUFFER, this.#buffer.defaultFramebuffer());
    }
  }
  deleteRenderbuffer(renderbuffer: WebGLRenderbuffer | null): void {
    const object = expect(renderbuffer, NativeWebGLRenderbuffer, "WebGLRenderbuffer");
    if (!this.#deletable(object)) return;
    if (this.#renderbuffer === object) this.#renderbuffer = null;
    this.#deleteName(this.#gl.glDeleteRenderbuffers, object.glName);
  }
  deleteProgram(program: WebGLProgram | null): void {
    const object = expect(program, NativeWebGLProgram, "WebGLProgram");
    if (!this.#deletable(object)) return;
    this.#gl.glDeleteProgram(object.glName);
    if (this.#program !== object) this.#release(object);
  }
  deleteShader(shader: WebGLShader | null): void {
    const object = expect(shader, NativeWebGLShader, "WebGLShader");
    if (!this.#deletable(object)) return;
    this.#gl.glDeleteShader(object.glName);
  }

  isBuffer(buffer: WebGLBuffer | null): boolean {
    const object = expect(buffer, NativeWebGLBuffer, "WebGLBuffer");
    return this.#isOwned(object) && object !== null && object.bound;
  }
  isTexture(texture: WebGLTexture | null): boolean {
    const object = expect(texture, NativeWebGLTexture, "WebGLTexture");
    return this.#isOwned(object) && object !== null && object.bound;
  }
  isFramebuffer(framebuffer: WebGLFramebuffer | null): boolean {
    const object = expect(framebuffer, NativeWebGLFramebuffer, "WebGLFramebuffer");
    return this.#isOwned(object) && object !== null && object.bound;
  }
  isRenderbuffer(renderbuffer: WebGLRenderbuffer | null): boolean {
    const object = expect(renderbuffer, NativeWebGLRenderbuffer, "WebGLRenderbuffer");
    return this.#isOwned(object) && object !== null && object.bound;
  }
  isProgram(program: WebGLProgram | null): boolean {
    return this.#isOwned(expect(program, NativeWebGLProgram, "WebGLProgram"));
  }
  isShader(shader: WebGLShader | null): boolean {
    return this.#isOwned(expect(shader, NativeWebGLShader, "WebGLShader"));
  }

  // --- binding -----------------------------------------------------------------

  bindBuffer(target: number, buffer: WebGLBuffer | null): void {
    const object = expect(buffer, NativeWebGLBuffer, "WebGLBuffer");
    if (this.#lost) return;
    const v2 = this.#version === 2 && WEBGL2_BUFFER_TARGETS.has(target);
    if (target !== C.ARRAY_BUFFER && target !== C.ELEMENT_ARRAY_BUFFER && !v2) {
      this.#error(C.INVALID_ENUM);
      return;
    }
    // WebGL 1 fixes a buffer to its first target; WebGL2 only keeps element
    // array buffers apart from every other kind.
    const kind = target === C.ELEMENT_ARRAY_BUFFER ? target : C.ARRAY_BUFFER;
    if (object) {
      if (!this.#usable(object)) return;
      const fixed = this.#version === 2 ? kind : target;
      if (object.target !== 0 && object.target !== fixed) {
        this.#error(C.INVALID_OPERATION);
        return;
      }
    }
    this.#gl.glBindBuffer(target, object ? object.glName : 0);
    if (object) {
      if (object.target === 0) object.target = this.#version === 2 ? kind : target;
      object.bound = true;
    }
    if (target === C.ARRAY_BUFFER) this.#arrayBuffer = object;
    if (target === PIXEL_UNPACK_BUFFER) this.#unpackBuffer = object;
  }

  bindFramebuffer(target: number, framebuffer: WebGLFramebuffer | null): void {
    const object = expect(framebuffer, NativeWebGLFramebuffer, "WebGLFramebuffer");
    if (this.#lost) return;
    if (!this.#framebufferTarget(target)) {
      this.#error(C.INVALID_ENUM);
      return;
    }
    if (object && !this.#usable(object)) return;
    this.#gl.glBindFramebuffer(target, object ? object.glName : this.#buffer.defaultFramebuffer());
    if (object) object.bound = true;
    if (target !== READ_FRAMEBUFFER) this.#framebuffer = object;
    if (target !== DRAW_FRAMEBUFFER) this.#readFramebuffer = object;
  }

  #framebufferTarget(target: number): boolean {
    return (
      target === C.FRAMEBUFFER ||
      (this.#version === 2 && (target === READ_FRAMEBUFFER || target === DRAW_FRAMEBUFFER))
    );
  }

  /** The framebuffer bound at `target` (WebGL2 binds reads and draws apart). */
  #boundFramebuffer(target: number): NativeWebGLFramebuffer | null {
    return target === READ_FRAMEBUFFER ? this.#readFramebuffer : this.#framebuffer;
  }

  bindRenderbuffer(target: number, renderbuffer: WebGLRenderbuffer | null): void {
    const object = expect(renderbuffer, NativeWebGLRenderbuffer, "WebGLRenderbuffer");
    if (this.#lost) return;
    if (target !== C.RENDERBUFFER) {
      this.#error(C.INVALID_ENUM);
      return;
    }
    if (object && !this.#usable(object)) return;
    this.#gl.glBindRenderbuffer(target, object ? object.glName : 0);
    if (object) object.bound = true;
    this.#renderbuffer = object;
  }

  bindTexture(target: number, texture: WebGLTexture | null): void {
    const object = expect(texture, NativeWebGLTexture, "WebGLTexture");
    if (this.#lost) return;
    if (
      target !== C.TEXTURE_2D &&
      target !== C.TEXTURE_CUBE_MAP &&
      !(this.#version === 2 && WEBGL2_TEXTURE_TARGETS.has(target))
    ) {
      this.#error(C.INVALID_ENUM);
      return;
    }
    if (object) {
      if (!this.#usable(object)) return;
      if (object.target !== 0 && object.target !== target) {
        this.#error(C.INVALID_OPERATION);
        return;
      }
    }
    this.#gl.glBindTexture(target, object ? object.glName : 0);
    if (object) {
      object.target = target;
      object.bound = true;
    }
  }

  // --- framebuffers and renderbuffers -----------------------------------------

  checkFramebufferStatus(target: number): number {
    if (this.#lost) return C.FRAMEBUFFER_UNSUPPORTED;
    if (!this.#framebufferTarget(target)) {
      this.#error(C.INVALID_ENUM);
      return 0;
    }
    return this.#gl.glCheckFramebufferStatus(target);
  }

  /** Attachment changes apply to a program framebuffer, never the drawing buffer. */
  #attachable(target: number, attachment: number): boolean {
    const known =
      ATTACHMENTS.has(attachment) || (this.#version === 2 && isColorAttachment2(attachment));
    if (!this.#framebufferTarget(target) || !known) {
      this.#error(C.INVALID_ENUM);
      return false;
    }
    if (this.#boundFramebuffer(target) === null) {
      this.#error(C.INVALID_OPERATION);
      return false;
    }
    return true;
  }

  framebufferRenderbuffer(
    target: number,
    attachment: number,
    renderbuffertarget: number,
    renderbuffer: WebGLRenderbuffer | null,
  ): void {
    const object = expect(renderbuffer, NativeWebGLRenderbuffer, "WebGLRenderbuffer");
    if (this.#lost || !this.#attachable(target, attachment)) return;
    if (renderbuffertarget !== C.RENDERBUFFER) {
      this.#error(C.INVALID_ENUM);
      return;
    }
    if (object && !this.#usable(object)) return;
    this.#gl.glFramebufferRenderbuffer(
      target,
      attachment,
      renderbuffertarget,
      object ? object.glName : 0,
    );
  }

  framebufferTexture2D(
    target: number,
    attachment: number,
    textarget: number,
    texture: WebGLTexture | null,
    level: number,
  ): void {
    const object = expect(texture, NativeWebGLTexture, "WebGLTexture");
    if (this.#lost || !this.#attachable(target, attachment)) return;
    if (object && !this.#usable(object)) return;
    this.#gl.glFramebufferTexture2D(
      target,
      attachment,
      textarget,
      object ? object.glName : 0,
      level,
    );
  }

  renderbufferStorage(target: number, internalformat: number, width: number, height: number): void {
    if (this.#lost) return;
    // WebGL2's sized formats are many; ANGLE validates them.
    if (
      target !== C.RENDERBUFFER ||
      (this.#version !== 2 && !RENDERBUFFER_FORMATS.has(internalformat))
    ) {
      this.#error(C.INVALID_ENUM);
      return;
    }
    const renderbuffer = this.#renderbuffer;
    if (renderbuffer === null) {
      this.#error(C.INVALID_OPERATION);
      return;
    }
    if (width < 0 || height < 0) {
      this.#error(C.INVALID_VALUE);
      return;
    }
    this.#gl.glRenderbufferStorage(target, internalformat, width, height);
    renderbuffer.internalFormat = internalformat;
  }

  // --- buffers -----------------------------------------------------------------

  /** WebGL2 adds (target, srcData, usage, srcOffset, length = 0): elements of
   *  a view, which is how Emscripten passes a range of the wasm heap. */
  bufferData(
    target: number,
    data: number | BufferSource | null | undefined,
    usage: number,
    srcOffset?: number,
    length?: number,
  ): void {
    if (this.#lost) return;
    if (typeof data === "number") {
      if (data < 0) {
        this.#error(C.INVALID_VALUE);
        return;
      }
      {
        this.#gl.glBufferData(target, data, null, usage);
        return;
      }
    }
    if (data === null || data === undefined) {
      this.#error(C.INVALID_VALUE);
      return;
    }
    const bytes = this.#sourceBytes(data, srcOffset, length);
    if (bytes === null) {
      this.#error(C.INVALID_VALUE);
      return;
    }
    this.#gl.glBufferData(target, bytes.byteLength, bytes, usage);
  }

  /** WebGL2 adds (target, dstByteOffset, srcData, srcOffset, length = 0). */
  bufferSubData(
    target: number,
    offset: number,
    data: BufferSource | null | undefined,
    srcOffset?: number,
    length?: number,
  ): void {
    if (data === null || data === undefined) throw new TypeError("bufferSubData needs data");
    if (this.#lost) return;
    if (offset < 0) {
      this.#error(C.INVALID_VALUE);
      return;
    }
    const bytes = this.#sourceBytes(data, srcOffset, length);
    if (bytes === null) {
      this.#error(C.INVALID_VALUE);
      return;
    }
    this.#gl.glBufferSubData(target, offset, bytes.byteLength, bytes);
  }

  /** A buffer upload's bytes: the whole source, or (WebGL2, a view with a
   *  srcOffset) its element range. Null: the range leaves the view. */
  #sourceBytes(
    data: BufferSource,
    srcOffset: number | undefined,
    length: number | undefined,
  ): ArrayBufferView | null {
    if (!ArrayBuffer.isView(data)) return new Uint8Array(data);
    if (this.#version !== 2 || srcOffset === undefined) return data;
    return elementRange(data, srcOffset, length ?? 0);
  }

  // --- programs and shaders --------------------------------------------------

  attachShader(program: WebGLProgram, shader: WebGLShader): void {
    const p = required(program, NativeWebGLProgram, "WebGLProgram");
    const s = required(shader, NativeWebGLShader, "WebGLShader");
    if (this.#lost || !this.#programUsable(p) || !this.#shaderUsable(s)) return;
    for (const attached of p.shaders)
      if (attached === s || attached.type === s.type) {
        this.#error(C.INVALID_OPERATION);
        return;
      }
    this.#gl.glAttachShader(p.glName, s.glName);
    p.shaders.add(s);
    s.attachCount++;
  }

  detachShader(program: WebGLProgram, shader: WebGLShader): void {
    const p = required(program, NativeWebGLProgram, "WebGLProgram");
    const s = required(shader, NativeWebGLShader, "WebGLShader");
    if (this.#lost || !this.#programUsable(p) || !this.#shaderUsable(s)) return;
    if (!p.shaders.has(s)) {
      this.#error(C.INVALID_OPERATION);
      return;
    }
    this.#gl.glDetachShader(p.glName, s.glName);
    p.shaders.delete(s);
    s.attachCount--;
  }

  getAttachedShaders(program: WebGLProgram): WebGLShader[] | null {
    const p = required(program, NativeWebGLProgram, "WebGLProgram");
    if (this.#lost || !this.#programUsable(p)) return null;
    return [...p.shaders];
  }

  shaderSource(shader: WebGLShader, source: unknown): void {
    const s = required(shader, NativeWebGLShader, "WebGLShader");
    if (this.#lost || !this.#shaderUsable(s)) return;
    s.source = String(source);
  }

  getShaderSource(shader: WebGLShader): string | null {
    const s = required(shader, NativeWebGLShader, "WebGLShader");
    if (this.#lost || !this.#shaderUsable(s)) return null;
    return s.source;
  }

  compileShader(shader: WebGLShader): void {
    const s = required(shader, NativeWebGLShader, "WebGLShader");
    if (this.#lost || !this.#shaderUsable(s)) return;
    // glShaderSource takes char**: one pointer to the bytes, with an explicit
    // length; the terminator keeps the pointer valid for an empty source.
    const bytes = cString(s.source);
    const strings = BigUint64Array.of(BigInt(ptr(bytes)));
    const lengths = Int32Array.of(bytes.length - 1);
    this.#gl.glShaderSource(s.glName, 1, strings, lengths);
    this.#gl.glCompileShader(s.glName);
  }

  linkProgram(program: WebGLProgram): void {
    const p = required(program, NativeWebGLProgram, "WebGLProgram");
    if (this.#lost || !this.#programUsable(p)) return;
    this.#gl.glLinkProgram(p.glName);
    p.linkCount++;
    p.uniforms = null;
  }

  validateProgram(program: WebGLProgram): void {
    const p = required(program, NativeWebGLProgram, "WebGLProgram");
    if (this.#lost || !this.#programUsable(p)) return;
    this.#gl.glValidateProgram(p.glName);
  }

  #programInteger(program: NativeWebGLProgram, pname: number): number {
    this.#gl.glGetProgramiv(program.glName, pname, this.#i32);
    return glOutput(this.#i32, 0, "Program parameter");
  }

  useProgram(program: WebGLProgram | null): void {
    const p = expect(program, NativeWebGLProgram, "WebGLProgram");
    if (this.#lost) return;
    if (p) {
      if (!this.#programUsable(p)) return;
      if (!this.#programInteger(p, C.LINK_STATUS)) {
        this.#error(C.INVALID_OPERATION);
        return;
      }
    }
    this.#gl.glUseProgram(p ? p.glName : 0);
    const previous = this.#program;
    this.#program = p;
    if (previous && previous !== p && previous.deleted) this.#release(previous);
  }

  getProgramParameter(program: WebGLProgram, pname: number): number | boolean | null {
    const p = required(program, NativeWebGLProgram, "WebGLProgram");
    if (this.#lost || !this.#programUsable(p)) return null;
    switch (pname) {
      case C.DELETE_STATUS:
        return p.deleted;
      case C.LINK_STATUS:
      case C.VALIDATE_STATUS:
        return this.#programInteger(p, pname) !== 0;
      case C.ATTACHED_SHADERS:
      case C.ACTIVE_ATTRIBUTES:
      case C.ACTIVE_UNIFORMS:
        return this.#programInteger(p, pname);
      case ACTIVE_UNIFORM_BLOCKS:
      case TRANSFORM_FEEDBACK_BUFFER_MODE:
      case TRANSFORM_FEEDBACK_VARYINGS:
        if (this.#version === 2) return this.#programInteger(p, pname);
        this.#error(C.INVALID_ENUM);
        return null;
      default:
        this.#error(C.INVALID_ENUM);
        return null;
    }
  }

  getShaderParameter(shader: WebGLShader, pname: number): number | boolean | null {
    const s = required(shader, NativeWebGLShader, "WebGLShader");
    if (this.#lost || !this.#shaderUsable(s)) return null;
    switch (pname) {
      case C.DELETE_STATUS:
        return s.deleted;
      case C.SHADER_TYPE:
        return s.type;
      case C.COMPILE_STATUS:
        this.#gl.glGetShaderiv(s.glName, pname, this.#i32);
        return this.#i32[0] !== 0;
      default:
        this.#error(C.INVALID_ENUM);
        return null;
    }
  }

  #infoLog(
    name: number,
    query: (object: number, pname: number, out: GlPointer) => void,
    read: (object: number, size: number, length: GlPointer, log: GlPointer) => void,
  ): string {
    query(name, GL_INFO_LOG_LENGTH, this.#i32);
    const size = glOutput(this.#i32, 0, "Info log length");
    if (size <= 0) return "";
    const log = new Uint8Array(size);
    this.#outLength[0] = 0;
    read(name, size, this.#outLength, log);
    return DECODER.decode(
      log.subarray(0, Math.min(glOutput(this.#outLength, 0, "Info log result length"), size)),
    );
  }

  getShaderInfoLog(shader: WebGLShader): string | null {
    const s = required(shader, NativeWebGLShader, "WebGLShader");
    if (this.#lost || !this.#shaderUsable(s)) return null;
    return this.#infoLog(s.glName, this.#gl.glGetShaderiv, this.#gl.glGetShaderInfoLog);
  }

  getProgramInfoLog(program: WebGLProgram): string | null {
    const p = required(program, NativeWebGLProgram, "WebGLProgram");
    if (this.#lost || !this.#programUsable(p)) return null;
    return this.#infoLog(p.glName, this.#gl.glGetProgramiv, this.#gl.glGetProgramInfoLog);
  }

  getShaderPrecisionFormat(
    shadertype: number,
    precisiontype: number,
  ): NativeWebGLShaderPrecisionFormat | null {
    if (this.#lost) return null;
    if (
      (shadertype !== C.VERTEX_SHADER && shadertype !== C.FRAGMENT_SHADER) ||
      precisiontype < C.LOW_FLOAT ||
      precisiontype > C.HIGH_INT
    ) {
      this.#error(C.INVALID_ENUM);
      return null;
    }
    const range = this.#i32.subarray(0, 2);
    const precision = this.#i32.subarray(2, 3);
    range.fill(0);
    precision.fill(0);
    this.#gl.glGetShaderPrecisionFormat(shadertype, precisiontype, range, precision);
    return new NativeWebGLShaderPrecisionFormat(
      glOutput(range, 0, "Shader precision range minimum"),
      glOutput(range, 1, "Shader precision range maximum"),
      glOutput(precision, 0, "Shader precision"),
    );
  }

  #activeInfo(
    program: NativeWebGLProgram,
    index: number,
    countPname: number,
    lengthPname: number,
    read: (
      program: number,
      index: number,
      bufSize: number,
      length: GlPointer,
      size: GlPointer,
      type: GlPointer,
      name: GlPointer,
    ) => void,
  ): NativeWebGLActiveInfo | null {
    if (index < 0 || index >= this.#programInteger(program, countPname)) {
      this.#error(C.INVALID_VALUE);
      return null;
    }
    const capacity = Math.max(1, this.#programInteger(program, lengthPname));
    const name = new Uint8Array(capacity);
    this.#outLength[0] = 0;
    this.#outSize[0] = 0;
    this.#outType[0] = 0;
    read(program.glName, index, capacity, this.#outLength, this.#outSize, this.#outType, name);
    const length = Math.min(this.#outLength[0], capacity);
    return new NativeWebGLActiveInfo(
      DECODER.decode(name.subarray(0, length)),
      this.#outSize[0],
      this.#outType[0],
    );
  }

  getActiveAttrib(program: WebGLProgram, index: number): NativeWebGLActiveInfo | null {
    const p = required(program, NativeWebGLProgram, "WebGLProgram");
    if (this.#lost || !this.#programUsable(p)) return null;
    return this.#activeInfo(
      p,
      index,
      C.ACTIVE_ATTRIBUTES,
      GL_ACTIVE_ATTRIBUTE_MAX_LENGTH,
      this.#gl.glGetActiveAttrib,
    );
  }

  getActiveUniform(program: WebGLProgram, index: number): NativeWebGLActiveInfo | null {
    const p = required(program, NativeWebGLProgram, "WebGLProgram");
    if (this.#lost || !this.#programUsable(p)) return null;
    return this.#activeInfo(
      p,
      index,
      C.ACTIVE_UNIFORMS,
      GL_ACTIVE_UNIFORM_MAX_LENGTH,
      this.#gl.glGetActiveUniform,
    );
  }

  bindAttribLocation(program: WebGLProgram, index: number, name: unknown): void {
    const p = required(program, NativeWebGLProgram, "WebGLProgram");
    if (this.#lost || !this.#programUsable(p)) return;
    this.#gl.glBindAttribLocation(p.glName, index, cString(String(name)));
  }

  getAttribLocation(program: WebGLProgram, name: unknown): number {
    const p = required(program, NativeWebGLProgram, "WebGLProgram");
    if (this.#lost || !this.#programUsable(p)) return -1;
    return this.#gl.glGetAttribLocation(p.glName, cString(String(name)));
  }

  /** The program's active uniforms, read once per link. */
  #uniformsOf(program: NativeWebGLProgram): readonly ActiveUniform[] {
    if (program.uniforms) return program.uniforms;
    const uniforms: ActiveUniform[] = [];
    const count = this.#programInteger(program, C.ACTIVE_UNIFORMS);
    for (let index = 0; index < count; index++) {
      const info = this.#activeInfo(
        program,
        index,
        C.ACTIVE_UNIFORMS,
        GL_ACTIVE_UNIFORM_MAX_LENGTH,
        this.#gl.glGetActiveUniform,
      );
      if (info) uniforms.push({ name: info.name, type: info.type });
    }
    program.uniforms = uniforms;
    return uniforms;
  }

  getUniformLocation(program: WebGLProgram, name: unknown): NativeWebGLUniformLocation | null {
    const p = required(program, NativeWebGLProgram, "WebGLProgram");
    if (this.#lost || !this.#programUsable(p)) return null;
    if (!this.#programInteger(p, C.LINK_STATUS)) {
      this.#error(C.INVALID_OPERATION);
      return null;
    }
    const text = String(name);
    const location = this.#gl.glGetUniformLocation(p.glName, cString(text));
    if (location < 0) return null;
    // "a", "a[0]" and "a[3]" all name an array uniform GL lists as "a[0]".
    const base = text.replace(/\[\d+\]$/, "");
    const uniform = this.#uniformsOf(p).find(
      (candidate) => candidate.name === text || candidate.name === `${base}[0]`,
    );
    return new NativeWebGLUniformLocation(
      this.#generation,
      p,
      p.linkCount,
      location,
      uniform?.type ?? C.FLOAT,
    );
  }

  getUniform(program: WebGLProgram, location: WebGLUniformLocation): ParameterValue {
    const p = required(program, NativeWebGLProgram, "WebGLProgram");
    const l = required(location, NativeWebGLUniformLocation, "WebGLUniformLocation");
    if (this.#lost || !this.#programUsable(p)) return null;
    if (l.generation !== this.#generation || l.program !== p || l.linkCount !== p.linkCount) {
      this.#error(C.INVALID_OPERATION);
      return null;
    }
    const [count, kind] = UNIFORM_TYPES.get(l.type) ?? [1, "float"];
    if (kind === "float") {
      this.#f32.fill(0);
      this.#gl.glGetUniformfv(p.glName, l.location, this.#f32);
      return count === 1 ? glOutput(this.#f32, 0, "Uniform float") : this.#f32.slice(0, count);
    }
    this.#i32.fill(0);
    this.#gl.glGetUniformiv(p.glName, l.location, this.#i32);
    if (kind === "bool")
      return count === 1
        ? glOutput(this.#i32, 0, "Uniform boolean") !== 0
        : Array.from(this.#i32.subarray(0, count), Boolean);
    return count === 1 ? glOutput(this.#i32, 0, "Uniform integer") : this.#i32.slice(0, count);
  }

  // --- uniforms ------------------------------------------------------------

  /** The GL location for a uniform call, or null to skip it. A null location
   *  is silently ignored; one from another program or link is an error. */
  #uniform(location: WebGLUniformLocation | null): number | null {
    const l = expect(location, NativeWebGLUniformLocation, "WebGLUniformLocation");
    if (this.#lost || l === null) return null;
    const program = this.#program;
    if (
      l.generation !== this.#generation ||
      program === null ||
      l.program !== program ||
      l.linkCount !== program.linkCount
    ) {
      this.#error(C.INVALID_OPERATION);
      return null;
    }
    return l.location;
  }

  #floats(values: Iterable<number>, size: number): Float32Array | null {
    const array = values instanceof Float32Array ? values : Float32Array.from(values);
    if (array.length === 0 || array.length % size !== 0) {
      this.#error(C.INVALID_VALUE);
      return null;
    }
    return array;
  }

  #ints(values: Iterable<number>, size: number): Int32Array | null {
    const array = values instanceof Int32Array ? values : Int32Array.from(values);
    if (array.length === 0 || array.length % size !== 0) {
      this.#error(C.INVALID_VALUE);
      return null;
    }
    return array;
  }

  uniform1f(location: WebGLUniformLocation | null, x: number): void {
    const l = this.#uniform(location);
    if (l !== null) this.#gl.glUniform1f(l, x);
  }
  uniform2f(location: WebGLUniformLocation | null, x: number, y: number): void {
    const l = this.#uniform(location);
    if (l !== null) this.#gl.glUniform2f(l, x, y);
  }
  uniform3f(location: WebGLUniformLocation | null, x: number, y: number, z: number): void {
    const l = this.#uniform(location);
    if (l !== null) this.#gl.glUniform3f(l, x, y, z);
  }
  uniform4f(
    location: WebGLUniformLocation | null,
    x: number,
    y: number,
    z: number,
    w: number,
  ): void {
    const l = this.#uniform(location);
    if (l !== null) this.#gl.glUniform4f(l, x, y, z, w);
  }
  uniform1i(location: WebGLUniformLocation | null, x: number): void {
    const l = this.#uniform(location);
    if (l !== null) this.#gl.glUniform1i(l, x);
  }
  uniform2i(location: WebGLUniformLocation | null, x: number, y: number): void {
    const l = this.#uniform(location);
    if (l !== null) this.#gl.glUniform2i(l, x, y);
  }
  uniform3i(location: WebGLUniformLocation | null, x: number, y: number, z: number): void {
    const l = this.#uniform(location);
    if (l !== null) this.#gl.glUniform3i(l, x, y, z);
  }
  uniform4i(
    location: WebGLUniformLocation | null,
    x: number,
    y: number,
    z: number,
    w: number,
  ): void {
    const l = this.#uniform(location);
    if (l !== null) this.#gl.glUniform4i(l, x, y, z, w);
  }

  /** WebGL2's (srcOffset, srcLength = 0) take a range of the values: how
   *  Emscripten passes a uniform array straight out of the wasm heap. */
  #range<T extends Float32Array | Int32Array>(
    values: T,
    srcOffset: number | undefined,
    srcLength: number | undefined,
  ): T | null {
    if (this.#version !== 2 || srcOffset === undefined) return values;
    const range = uniformRange(values, srcOffset, srcLength ?? 0);
    if (range === null) this.#error(C.INVALID_VALUE);
    return range;
  }

  #uniformfv(
    location: WebGLUniformLocation | null,
    values: Iterable<number>,
    size: number,
    call: (location: number, count: number, values: GlPointer) => void,
    srcOffset?: number,
    srcLength?: number,
  ): void {
    const l = this.#uniform(location);
    if (l === null) return;
    const all = values instanceof Float32Array ? values : Float32Array.from(values);
    const range = this.#range(all, srcOffset, srcLength);
    const array = range && this.#floats(range, size);
    if (array) call(l, array.length / size, array);
  }
  #uniformiv(
    location: WebGLUniformLocation | null,
    values: Iterable<number>,
    size: number,
    call: (location: number, count: number, values: GlPointer) => void,
    srcOffset?: number,
    srcLength?: number,
  ): void {
    const l = this.#uniform(location);
    if (l === null) return;
    const all = values instanceof Int32Array ? values : Int32Array.from(values);
    const range = this.#range(all, srcOffset, srcLength);
    const array = range && this.#ints(range, size);
    if (array) call(l, array.length / size, array);
  }

  uniform1fv(
    location: WebGLUniformLocation | null,
    v: Iterable<number>,
    srcOffset?: number,
    srcLength?: number,
  ): void {
    this.#uniformfv(location, v, 1, this.#gl.glUniform1fv, srcOffset, srcLength);
  }
  uniform2fv(
    location: WebGLUniformLocation | null,
    v: Iterable<number>,
    srcOffset?: number,
    srcLength?: number,
  ): void {
    this.#uniformfv(location, v, 2, this.#gl.glUniform2fv, srcOffset, srcLength);
  }
  uniform3fv(
    location: WebGLUniformLocation | null,
    v: Iterable<number>,
    srcOffset?: number,
    srcLength?: number,
  ): void {
    this.#uniformfv(location, v, 3, this.#gl.glUniform3fv, srcOffset, srcLength);
  }
  uniform4fv(
    location: WebGLUniformLocation | null,
    v: Iterable<number>,
    srcOffset?: number,
    srcLength?: number,
  ): void {
    this.#uniformfv(location, v, 4, this.#gl.glUniform4fv, srcOffset, srcLength);
  }
  uniform1iv(
    location: WebGLUniformLocation | null,
    v: Iterable<number>,
    srcOffset?: number,
    srcLength?: number,
  ): void {
    this.#uniformiv(location, v, 1, this.#gl.glUniform1iv, srcOffset, srcLength);
  }
  uniform2iv(
    location: WebGLUniformLocation | null,
    v: Iterable<number>,
    srcOffset?: number,
    srcLength?: number,
  ): void {
    this.#uniformiv(location, v, 2, this.#gl.glUniform2iv, srcOffset, srcLength);
  }
  uniform3iv(
    location: WebGLUniformLocation | null,
    v: Iterable<number>,
    srcOffset?: number,
    srcLength?: number,
  ): void {
    this.#uniformiv(location, v, 3, this.#gl.glUniform3iv, srcOffset, srcLength);
  }
  uniform4iv(
    location: WebGLUniformLocation | null,
    v: Iterable<number>,
    srcOffset?: number,
    srcLength?: number,
  ): void {
    this.#uniformiv(location, v, 4, this.#gl.glUniform4iv, srcOffset, srcLength);
  }

  #uniformMatrix(
    location: WebGLUniformLocation | null,
    transpose: boolean,
    values: Iterable<number>,
    size: number,
    call: (location: number, count: number, transpose: number, values: GlPointer) => void,
    srcOffset?: number,
    srcLength?: number,
  ): void {
    const l = this.#uniform(location);
    if (l === null) return;
    // WebGL 1: transpose must be false. WebGL2 passes it to GL.
    if (transpose && this.#version !== 2) {
      this.#error(C.INVALID_VALUE);
      return;
    }
    const all = values instanceof Float32Array ? values : Float32Array.from(values);
    const range = this.#range(all, srcOffset, srcLength);
    const array = range && this.#floats(range, size);
    if (array) call(l, array.length / size, glBool(transpose), array);
  }

  uniformMatrix2fv(
    location: WebGLUniformLocation | null,
    transpose: boolean,
    value: Iterable<number>,
    srcOffset?: number,
    srcLength?: number,
  ): void {
    const call = this.#gl.glUniformMatrix2fv;
    this.#uniformMatrix(location, transpose, value, 4, call, srcOffset, srcLength);
  }
  uniformMatrix3fv(
    location: WebGLUniformLocation | null,
    transpose: boolean,
    value: Iterable<number>,
    srcOffset?: number,
    srcLength?: number,
  ): void {
    const call = this.#gl.glUniformMatrix3fv;
    this.#uniformMatrix(location, transpose, value, 9, call, srcOffset, srcLength);
  }
  uniformMatrix4fv(
    location: WebGLUniformLocation | null,
    transpose: boolean,
    value: Iterable<number>,
    srcOffset?: number,
    srcLength?: number,
  ): void {
    const call = this.#gl.glUniformMatrix4fv;
    this.#uniformMatrix(location, transpose, value, 16, call, srcOffset, srcLength);
  }

  // --- vertex attributes -------------------------------------------------------

  vertexAttrib1f(index: number, x: number): void {
    if (!this.#lost) this.#gl.glVertexAttrib1f(index, x);
  }
  vertexAttrib2f(index: number, x: number, y: number): void {
    if (!this.#lost) this.#gl.glVertexAttrib2f(index, x, y);
  }
  vertexAttrib3f(index: number, x: number, y: number, z: number): void {
    if (!this.#lost) this.#gl.glVertexAttrib3f(index, x, y, z);
  }
  vertexAttrib4f(index: number, x: number, y: number, z: number, w: number): void {
    if (!this.#lost) this.#gl.glVertexAttrib4f(index, x, y, z, w);
  }

  #vertexAttribv(
    index: number,
    values: Iterable<number>,
    size: number,
    call: (index: number, values: GlPointer) => void,
  ): void {
    if (this.#lost) return;
    const array = values instanceof Float32Array ? values : Float32Array.from(values);
    if (array.length < size) {
      this.#error(C.INVALID_VALUE);
      return;
    }
    call(index, array);
  }

  vertexAttrib1fv(index: number, values: Iterable<number>): void {
    this.#vertexAttribv(index, values, 1, this.#gl.glVertexAttrib1fv);
  }
  vertexAttrib2fv(index: number, values: Iterable<number>): void {
    this.#vertexAttribv(index, values, 2, this.#gl.glVertexAttrib2fv);
  }
  vertexAttrib3fv(index: number, values: Iterable<number>): void {
    this.#vertexAttribv(index, values, 3, this.#gl.glVertexAttrib3fv);
  }
  vertexAttrib4fv(index: number, values: Iterable<number>): void {
    this.#vertexAttribv(index, values, 4, this.#gl.glVertexAttrib4fv);
  }

  vertexAttribPointer(
    index: number,
    size: number,
    type: number,
    normalized: boolean,
    stride: number,
    offset: number,
  ): void {
    if (this.#lost) return;
    if (offset < 0) {
      this.#error(C.INVALID_VALUE);
      return;
    }
    // The offset travels as the pointer value; ANGLE's WebGL mode refuses
    // client-side arrays, so it is always an offset into ARRAY_BUFFER.
    this.#gl.glVertexAttribPointer(index, size, type, glBool(normalized), stride, offset || null);
  }

  enableVertexAttribArray(index: number): void {
    if (!this.#lost) this.#gl.glEnableVertexAttribArray(index);
  }
  disableVertexAttribArray(index: number): void {
    if (!this.#lost) this.#gl.glDisableVertexAttribArray(index);
  }

  // --- drawing -----------------------------------------------------------------

  drawArrays(mode: number, first: number, count: number): void {
    if (!this.#lost) this.#gl.glDrawArrays(mode, first, count);
  }

  drawElements(mode: number, count: number, type: number, offset: number): void {
    if (this.#lost) return;
    if (offset < 0) {
      this.#error(C.INVALID_VALUE);
      return;
    }
    this.#gl.glDrawElements(mode, count, type, offset || null);
  }

  clear(mask: number): void {
    if (!this.#lost) this.#gl.glClear(mask);
  }
  finish(): void {
    if (!this.#lost) this.#gl.glFinish();
  }
  flush(): void {
    if (!this.#lost) this.#gl.glFlush();
  }

  // --- fixed-function state ----------------------------------------------------

  activeTexture(texture: number): void {
    if (!this.#lost) this.#gl.glActiveTexture(texture);
  }
  blendColor(red: number, green: number, blue: number, alpha: number): void {
    if (!this.#lost) this.#gl.glBlendColor(red, green, blue, alpha);
  }
  blendEquation(mode: number): void {
    if (!this.#lost) this.#gl.glBlendEquation(mode);
  }
  blendEquationSeparate(modeRGB: number, modeAlpha: number): void {
    if (!this.#lost) this.#gl.glBlendEquationSeparate(modeRGB, modeAlpha);
  }
  blendFunc(sfactor: number, dfactor: number): void {
    if (!this.#lost) this.#gl.glBlendFunc(sfactor, dfactor);
  }
  blendFuncSeparate(srcRGB: number, dstRGB: number, srcAlpha: number, dstAlpha: number): void {
    if (!this.#lost) this.#gl.glBlendFuncSeparate(srcRGB, dstRGB, srcAlpha, dstAlpha);
  }
  clearColor(red: number, green: number, blue: number, alpha: number): void {
    if (!this.#lost) this.#gl.glClearColor(red, green, blue, alpha);
  }
  clearDepth(depth: number): void {
    if (!this.#lost) this.#gl.glClearDepthf(depth);
  }
  clearStencil(s: number): void {
    if (!this.#lost) this.#gl.glClearStencil(s);
  }
  colorMask(red: boolean, green: boolean, blue: boolean, alpha: boolean): void {
    if (!this.#lost) this.#gl.glColorMask(glBool(red), glBool(green), glBool(blue), glBool(alpha));
  }
  cullFace(mode: number): void {
    if (!this.#lost) this.#gl.glCullFace(mode);
  }
  depthFunc(func: number): void {
    if (!this.#lost) this.#gl.glDepthFunc(func);
  }
  depthMask(flag: boolean): void {
    if (!this.#lost) this.#gl.glDepthMask(glBool(flag));
  }
  depthRange(zNear: number, zFar: number): void {
    if (!this.#lost) this.#gl.glDepthRangef(zNear, zFar);
  }
  disable(cap: number): void {
    if (this.#lost) return;
    if (!this.#capability(cap)) {
      this.#error(C.INVALID_ENUM);
      return;
    }
    this.#gl.glDisable(cap);
  }
  enable(cap: number): void {
    if (this.#lost) return;
    if (!this.#capability(cap)) {
      this.#error(C.INVALID_ENUM);
      return;
    }
    this.#gl.glEnable(cap);
  }
  frontFace(mode: number): void {
    if (!this.#lost) this.#gl.glFrontFace(mode);
  }
  generateMipmap(target: number): void {
    if (!this.#lost) this.#gl.glGenerateMipmap(target);
  }
  hint(target: number, mode: number): void {
    if (!this.#lost) this.#gl.glHint(target, mode);
  }
  lineWidth(width: number): void {
    if (!this.#lost) this.#gl.glLineWidth(width);
  }
  polygonOffset(factor: number, units: number): void {
    if (!this.#lost) this.#gl.glPolygonOffset(factor, units);
  }
  sampleCoverage(value: number, invert: boolean): void {
    if (!this.#lost) this.#gl.glSampleCoverage(value, glBool(invert));
  }
  scissor(x: number, y: number, width: number, height: number): void {
    if (!this.#lost) this.#gl.glScissor(x, y, width, height);
  }
  viewport(x: number, y: number, width: number, height: number): void {
    if (!this.#lost) this.#gl.glViewport(x, y, width, height);
  }
  stencilFunc(func: number, ref: number, mask: number): void {
    if (!this.#lost) this.#gl.glStencilFunc(func, ref, mask >>> 0);
  }
  stencilFuncSeparate(face: number, func: number, ref: number, mask: number): void {
    if (!this.#lost) this.#gl.glStencilFuncSeparate(face, func, ref, mask >>> 0);
  }
  stencilMask(mask: number): void {
    if (!this.#lost) this.#gl.glStencilMask(mask >>> 0);
  }
  stencilMaskSeparate(face: number, mask: number): void {
    if (!this.#lost) this.#gl.glStencilMaskSeparate(face, mask >>> 0);
  }
  stencilOp(fail: number, zfail: number, zpass: number): void {
    if (!this.#lost) this.#gl.glStencilOp(fail, zfail, zpass);
  }
  stencilOpSeparate(face: number, fail: number, zfail: number, zpass: number): void {
    if (!this.#lost) this.#gl.glStencilOpSeparate(face, fail, zfail, zpass);
  }

  pixelStorei(pname: number, param: number | boolean): void {
    if (this.#lost) return;
    const value = Number(param);
    switch (pname) {
      case C.UNPACK_FLIP_Y_WEBGL:
        this.#flipY = value !== 0;
        return;
      case C.UNPACK_PREMULTIPLY_ALPHA_WEBGL:
        this.#premultiplyAlpha = value !== 0;
        return;
      case C.UNPACK_COLORSPACE_CONVERSION_WEBGL:
        if (value !== C.NONE && value !== C.BROWSER_DEFAULT_WEBGL) {
          this.#error(C.INVALID_VALUE);
          return;
        }
        this.#colorspaceConversion = value;
        return;
      case C.PACK_ALIGNMENT:
      case C.UNPACK_ALIGNMENT:
        if (value !== 1 && value !== 2 && value !== 4 && value !== 8) {
          this.#error(C.INVALID_VALUE);
          return;
        }
        this.#gl.glPixelStorei(pname, value);
        if (pname === C.PACK_ALIGNMENT) this.#packAlignment = value;
        else this.#unpackAlignment = value;
        return;
      default:
        if (this.#version === 2 && WEBGL2_PIXEL_STORE.has(pname)) {
          // As a GLint (NaN is 0), so the bounds checks size what GL uses.
          const value = Number(param) | 0;
          if (value < 0) {
            this.#error(C.INVALID_VALUE);
            return;
          }
          this.#gl.glPixelStorei(pname, value);
          if (pname === UNPACK_ROW_LENGTH) this.#unpackRowLength = value;
          else if (pname === UNPACK_SKIP_ROWS) this.#unpackSkipRows = value;
          else if (pname === UNPACK_SKIP_PIXELS) this.#unpackSkipPixels = value;
          else if (pname === UNPACK_IMAGE_HEIGHT) this.#unpackImageHeight = value;
          else if (pname === UNPACK_SKIP_IMAGES) this.#unpackSkipImages = value;
          else if (pname === PACK_ROW_LENGTH) this.#packRowLength = value;
          else if (pname === PACK_SKIP_ROWS) this.#packSkipRows = value;
          else if (pname === PACK_SKIP_PIXELS) this.#packSkipPixels = value;
          return;
        }
        this.#error(C.INVALID_ENUM);
    }
  }

  // --- textures ----------------------------------------------------------------

  texParameterf(target: number, pname: number, param: number): void {
    if (!this.#lost) this.#gl.glTexParameterf(target, pname, param);
  }
  texParameteri(target: number, pname: number, param: number): void {
    if (!this.#lost) this.#gl.glTexParameteri(target, pname, param);
  }

  /** Validates a client image and applies FLIP_Y / PREMULTIPLY_ALPHA in a
   *  scratch copy. Returns undefined after recording an error. */
  #unpack(
    pixels: ArrayBufferView,
    width: number,
    height: number,
    format: number,
    type: number,
  ): ArrayBufferView | undefined {
    const v2 = this.#version === 2;
    const bpp = bytesPerPixel(format, type) || (v2 ? bytesPerPixel2(format, type) : 0);
    if (bpp === 0) {
      this.#error(C.INVALID_ENUM);
      return undefined;
    }
    if (!viewMatchesType(pixels, type) && !(v2 && viewMatchesType2(pixels, type))) {
      this.#error(C.INVALID_OPERATION);
      return undefined;
    }
    // WebGL2's row length and skips place the rectangle inside a larger image.
    const rowLength = this.#unpackRowLength || width;
    if (rowLength < width) {
      this.#error(C.INVALID_OPERATION);
      return undefined;
    }
    const size = placedImageBytes(
      width,
      height,
      bpp,
      this.#unpackAlignment,
      rowLength,
      this.#unpackSkipRows,
      this.#unpackSkipPixels,
    );
    if (pixels.byteLength < size) {
      this.#error(C.INVALID_OPERATION);
      return undefined;
    }
    if (rowLength !== width || this.#unpackSkipRows || this.#unpackSkipPixels) return pixels;
    const premultiply =
      this.#premultiplyAlpha &&
      type === C.UNSIGNED_BYTE &&
      (format === C.RGBA || format === C.LUMINANCE_ALPHA);
    const flip = this.#flipY && height > 1;
    if (!flip && !premultiply) return pixels;
    const rowBytes = width * bpp;
    const stride = alignUp(rowBytes, this.#unpackAlignment);
    const source = new Uint8Array(pixels.buffer, pixels.byteOffset, size);
    const out = new Uint8Array(size);
    for (let row = 0; row < height; row++) {
      const from = (flip ? height - 1 - row : row) * stride;
      out.set(source.subarray(from, from + rowBytes), row * stride);
    }
    if (premultiply) {
      for (let row = 0; row < height; row++) {
        const end = row * stride + rowBytes;
        for (let i = row * stride; i < end; i += bpp) {
          const alpha = glOutput(out, i + bpp - 1, "Pixel alpha");
          for (let c = 0; c < bpp - 1; c++) {
            const component = glOutput(out, i + c, "Pixel component");
            out[i + c] = Math.round((component * alpha) / 255);
          }
        }
      }
    }
    return out;
  }

  /** Validates a client image for texImage3D: the view's type, and its size
   *  against the image GL will read (row length, image height and skips
   *  included). WebGL2 forbids FLIP_Y and PREMULTIPLY_ALPHA for 3D uploads
   *  from a view. Returns undefined after recording an error. */
  #unpack3D(
    pixels: ArrayBufferView,
    width: number,
    height: number,
    depth: number,
    format: number,
    type: number,
  ): ArrayBufferView | undefined {
    const bpp = bytesPerPixel(format, type) || bytesPerPixel2(format, type);
    if (bpp === 0) {
      this.#error(C.INVALID_ENUM);
      return undefined;
    }
    if (!viewMatchesType(pixels, type) && !viewMatchesType2(pixels, type)) {
      this.#error(C.INVALID_OPERATION);
      return undefined;
    }
    const rowLength = this.#unpackRowLength || width;
    const imageHeight = this.#unpackImageHeight || height;
    if (this.#flipY || this.#premultiplyAlpha || rowLength < width || imageHeight < height) {
      this.#error(C.INVALID_OPERATION);
      return undefined;
    }
    const imageBytes = alignUp(rowLength * bpp, this.#unpackAlignment) * imageHeight;
    const size =
      width === 0 || height === 0 || depth === 0
        ? 0
        : imageBytes * (this.#unpackSkipImages + depth - 1) +
          placedImageBytes(
            width,
            height,
            bpp,
            this.#unpackAlignment,
            rowLength,
            this.#unpackSkipRows,
            this.#unpackSkipPixels,
          );
    if (pixels.byteLength < size) {
      this.#error(C.INVALID_OPERATION);
      return undefined;
    }
    return pixels;
  }

  /** WebGL2: an upload's source is an offset into PIXEL_UNPACK_BUFFER. */
  #unpackOffset(offset: number): boolean {
    if (this.#version !== 2 || this.#unpackBuffer === null) {
      this.#error(C.INVALID_OPERATION);
      return false;
    }
    if (offset < 0) {
      this.#error(C.INVALID_VALUE);
      return false;
    }
    return true;
  }

  /** An ImageData-shaped source, converted to `format`/`type` rows padded to
   *  UNPACK_ALIGNMENT, with FLIP_Y and PREMULTIPLY_ALPHA applied. */
  #convertImageData(
    image: ImageDataLike,
    format: number,
    type: number,
  ): ArrayBufferView | undefined {
    const bpp = bytesPerPixel(format, type);
    const components =
      format === C.RGBA
        ? 4
        : format === C.RGB
          ? 3
          : format === C.LUMINANCE_ALPHA
            ? 2
            : format === C.LUMINANCE || format === C.ALPHA
              ? 1
              : 0;
    if (bpp === 0 || components === 0 || type === HALF_FLOAT_OES) {
      this.#error(C.INVALID_ENUM);
      return undefined;
    }
    const { width, height, data } = image;
    const stride = alignUp(width * bpp, this.#unpackAlignment);
    const bytes = new ArrayBuffer(stride * height);
    const packed =
      type === C.UNSIGNED_SHORT_5_6_5 ||
      type === C.UNSIGNED_SHORT_4_4_4_4 ||
      type === C.UNSIGNED_SHORT_5_5_5_1;
    const u8 = new Uint8Array(bytes);
    const u16 = packed ? new Uint16Array(bytes) : null;
    const f32 = type === C.FLOAT ? new Float32Array(bytes) : null;
    for (let row = 0; row < height; row++) {
      const sourceRow = (this.#flipY ? height - 1 - row : row) * width * 4;
      for (let x = 0; x < width; x++) {
        const s = sourceRow + x * 4;
        const a = glOutput(data, s + 3, "Pixel alpha");
        let r = glOutput(data, s, "Pixel red"),
          g = glOutput(data, s + 1, "Pixel green"),
          b = glOutput(data, s + 2, "Pixel blue");
        if (this.#premultiplyAlpha) {
          r = Math.round((r * a) / 255);
          g = Math.round((g * a) / 255);
          b = Math.round((b * a) / 255);
        }
        const offset = row * stride + x * bpp;
        if (u16) {
          u16[offset >> 1] =
            type === C.UNSIGNED_SHORT_5_6_5
              ? ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)
              : type === C.UNSIGNED_SHORT_4_4_4_4
                ? ((r >> 4) << 12) | ((g >> 4) << 8) | ((b >> 4) << 4) | (a >> 4)
                : ((r >> 3) << 11) | ((g >> 3) << 6) | ((b >> 3) << 1) | (a >> 7);
          continue;
        }
        // Component order per format; luminance takes the red channel, as browsers do.
        const c0 = format === C.ALPHA ? a : r;
        const c1 = format === C.LUMINANCE_ALPHA ? a : g;
        if (f32) {
          const i = offset >> 2;
          f32[i] = c0 / 255;
          if (components > 1) f32[i + 1] = c1 / 255;
          if (components > 2) f32[i + 2] = b / 255;
          if (components > 3) f32[i + 3] = a / 255;
        } else {
          u8[offset] = c0;
          if (components > 1) u8[offset + 1] = c1;
          if (components > 2) u8[offset + 2] = b;
          if (components > 3) u8[offset + 3] = a;
        }
      }
    }
    return f32 ?? u16 ?? u8;
  }

  texImage2D(...args: TexImage2DArgs): void {
    if (args.length === 6) {
      const [target, level, internalformat, format, type, source] = args;
      const image = imageDataOf(source);
      if (this.#lost) return;
      const data = this.#convertImageData(image, format, type);
      if (data === undefined) return;
      this.#gl.glTexImage2D(
        target,
        level,
        internalformat,
        image.width,
        image.height,
        0,
        format,
        type,
        data,
      );
      return;
    }
    const [target, level, internalformat, width, height, border, format, type, source] = args;
    if (this.#lost) return;
    if (width < 0 || height < 0) {
      this.#error(C.INVALID_VALUE);
      return;
    }
    let pixels = source;
    if (args.length === 10 && this.#version === 2) {
      // (…, srcData, srcOffset): Emscripten names an image inside the wasm heap.
      const from = elementsFrom(args[8], args[9]);
      if (from === null) {
        this.#error(C.INVALID_VALUE);
        return;
      }
      pixels = from;
    }
    if (typeof pixels === "number") {
      if (!this.#unpackOffset(pixels)) return;
      {
        this.#gl.glTexImage2D(
          target,
          level,
          internalformat,
          width,
          height,
          border,
          format,
          type,
          pixels || null,
        );
        return;
      }
    }
    let data: ArrayBufferView | null = null;
    if (pixels) {
      const unpacked = this.#unpack(pixels, width, height, format, type);
      if (unpacked === undefined) return;
      data = unpacked;
    }
    this.#gl.glTexImage2D(target, level, internalformat, width, height, border, format, type, data);
  }

  texSubImage2D(...args: TexSubImage2DArgs): void {
    if (args.length === 7) {
      const [target, level, xoffset, yoffset, format, type, source] = args;
      const image = imageDataOf(source);
      if (this.#lost) return;
      const data = this.#convertImageData(image, format, type);
      if (data === undefined) return;
      this.#gl.glTexSubImage2D(
        target,
        level,
        xoffset,
        yoffset,
        image.width,
        image.height,
        format,
        type,
        data,
      );
      return;
    }
    const [target, level, xoffset, yoffset, width, height, format, type, pixels] = args;
    if (this.#lost) return;
    if (width < 0 || height < 0) {
      this.#error(C.INVALID_VALUE);
      return;
    }
    if (typeof pixels === "number") {
      if (!this.#unpackOffset(pixels)) return;
      {
        this.#gl.glTexSubImage2D(
          target,
          level,
          xoffset,
          yoffset,
          width,
          height,
          format,
          type,
          pixels || null,
        );
        return;
      }
    }
    if (!pixels) {
      this.#error(C.INVALID_VALUE);
      return;
    }
    const data = this.#unpack(pixels, width, height, format, type);
    if (data === undefined) return;
    this.#gl.glTexSubImage2D(target, level, xoffset, yoffset, width, height, format, type, data);
  }

  compressedTexImage2D(...args: CompressedTexImage2DArgs): void {
    const [target, level, internalformat, width, height, border, source] = args;
    if (this.#lost) return;
    if (typeof source === "number") {
      // WebGL2: (…, imageSize, offset) reads PIXEL_UNPACK_BUFFER.
      const offset = args[7] ?? 0;
      if (source < 0) {
        this.#error(C.INVALID_VALUE);
        return;
      }
      if (!this.#unpackOffset(offset)) return;
      {
        this.#gl.glCompressedTexImage2D(
          target,
          level,
          internalformat,
          width,
          height,
          border,
          source,
          offset || null,
        );
        return;
      }
    }
    let data: ArrayBufferView | null = source;
    if (this.#version === 2 && args[7] !== undefined) {
      data = elementRange(source, args[7], args[8] ?? 0);
      if (data === null) {
        this.#error(C.INVALID_VALUE);
        return;
      }
    }
    this.#gl.glCompressedTexImage2D(
      target,
      level,
      internalformat,
      width,
      height,
      border,
      data.byteLength,
      data,
    );
  }

  compressedTexSubImage2D(
    target: number,
    level: number,
    xoffset: number,
    yoffset: number,
    width: number,
    height: number,
    format: number,
    data: ArrayBufferView,
  ): void {
    if (this.#lost) return;
    this.#gl.glCompressedTexSubImage2D(
      target,
      level,
      xoffset,
      yoffset,
      width,
      height,
      format,
      data.byteLength,
      data,
    );
  }

  /** Run a read of the bound framebuffer; the drawing buffer is resolved first. */
  #read(read: () => unknown): unknown {
    if (this.#readFramebuffer !== null) return read();
    this.#buffer.readBegin();
    try {
      read();
    } finally {
      this.#buffer.readEnd();
    }
    return undefined;
  }

  copyTexImage2D(
    target: number,
    level: number,
    internalformat: number,
    x: number,
    y: number,
    width: number,
    height: number,
    border: number,
  ): void {
    if (this.#lost) return;
    this.#read(() => {
      this.#gl.glCopyTexImage2D(target, level, internalformat, x, y, width, height, border);
    });
  }

  copyTexSubImage2D(
    target: number,
    level: number,
    xoffset: number,
    yoffset: number,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void {
    if (this.#lost) return;
    this.#read(() => {
      this.#gl.glCopyTexSubImage2D(target, level, xoffset, yoffset, x, y, width, height);
    });
  }

  readPixels(
    x: number,
    y: number,
    width: number,
    height: number,
    format: number,
    type: number,
    pixels: ArrayBufferView | null,
  ): void {
    if (this.#lost) return;
    if (!pixels) {
      this.#error(C.INVALID_VALUE);
      return;
    }
    const bpp =
      format === C.DEPTH_COMPONENT || format === C.DEPTH_STENCIL ? 0 : bytesPerPixel(format, type);
    if (bpp === 0) {
      this.#error(C.INVALID_ENUM);
      return;
    }
    if (!viewMatchesType(pixels, type)) {
      this.#error(C.INVALID_OPERATION);
      return;
    }
    if (width < 0 || height < 0) {
      this.#error(C.INVALID_VALUE);
      return;
    }
    if (this.#packRowLength && this.#packRowLength < width) {
      this.#error(C.INVALID_OPERATION);
      return;
    }
    const size = placedImageBytes(
      width,
      height,
      bpp,
      this.#packAlignment,
      this.#packRowLength,
      this.#packSkipRows,
      this.#packSkipPixels,
    );
    if (pixels.byteLength < size) {
      this.#error(C.INVALID_OPERATION);
      return;
    }
    const fromDrawingBuffer = this.#readFramebuffer === null;
    this.#read(() => {
      this.#gl.glReadPixels(x, y, width, height, format, type, pixels);
    });
    // The drawing buffer keeps alpha even when the program asked for none;
    // WebGL reads such a buffer as opaque.
    if (
      fromDrawingBuffer &&
      !this.#buffer.attributes.alpha &&
      format === C.RGBA &&
      type === C.UNSIGNED_BYTE
    ) {
      const bytes = new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
      const stride = alignUp((this.#packRowLength || width) * 4, this.#packAlignment);
      for (let row = 0; row < height; row++) {
        const start = (this.#packSkipRows + row) * stride + this.#packSkipPixels * 4;
        for (let i = start + 3; i < start + width * 4; i += 4) bytes[i] = 255;
      }
    }
  }
}

for (const [name, value] of Object.entries(WEBGL_CONSTANTS)) {
  const property = { value, enumerable: true, writable: false, configurable: false };
  Object.defineProperty(NativeWebGLRenderingContext.prototype, name, property);
  Object.defineProperty(NativeWebGLRenderingContext, name, property);
}

interface Es3Access {
  readonly gles: GlesSymbols;
  live(): boolean;
  generation(): Generation;
  error(code: number): void;
  integer(pname: number): number;
  defaultFramebufferBound(): boolean;
  readFramebufferDefault(): boolean;
  /** Runs a read of the read framebuffer (the drawing buffer is resolved). */
  read(run: () => unknown): unknown;
  /** The program's GL name, or null after recording why it cannot be used. */
  programName(program: NativeWebGLProgram): number | null;
  usable(object: NativeWebGLObject): boolean;
  deletable(object: NativeWebGLObject | null): object is NativeWebGLObject;
  isOwned(object: NativeWebGLObject | null): boolean;
  deleteName(fn: (n: number, names: GlPointer) => void, name: number): void;
  attachable(target: number, attachment: number): boolean;
  bufferByName(name: number): NativeWebGLBuffer | null;
  renderbufferBound(): NativeWebGLRenderbuffer | null;
  bindIndexedBuffer(
    target: number,
    index: number,
    buffer: NativeWebGLBuffer | null,
    offset?: number,
    size?: number,
  ): void;
  /** An upload may read this offset of PIXEL_UNPACK_BUFFER (else an error). */
  unpackOffset(offset: number): boolean;
  /** A texImage3D view, validated and bounds-checked (undefined: an error). */
  unpack3D(
    pixels: ArrayBufferView,
    width: number,
    height: number,
    depth: number,
    format: number,
    type: number,
  ): ArrayBufferView | undefined;
  /** A uniformMatrix*fv call, with WebGL2's transpose and value range. */
  uniformMatrix(
    location: WebGLUniformLocation | null,
    transpose: boolean,
    values: Iterable<number>,
    size: number,
    call: (location: number, count: number, transpose: number, values: GlPointer) => void,
    srcOffset: number | undefined,
    srcLength: number | undefined,
  ): void;
}

interface SamplerOps {
  create(): NativeWebGLSampler | null;
  delete(sampler: NativeWebGLSampler | null): void;
  is(sampler: NativeWebGLSampler | null): boolean;
  bind(unit: number, sampler: NativeWebGLSampler | null): void;
  parameteri(sampler: NativeWebGLSampler, pname: number, param: number): void;
  parameterf(sampler: NativeWebGLSampler, pname: number, param: number): void;
  getParameter(sampler: NativeWebGLSampler, pname: number): number | null;
}

/** ES 3.0 limits WebGL2 reports through getParameter, each a GLint. */
const WEBGL2_INTEGERS: ReadonlySet<number> = new Set([
  0x8d57, // MAX_SAMPLES
  0x8073, // MAX_3D_TEXTURE_SIZE
  0x88ff, // MAX_ARRAY_TEXTURE_LAYERS
  0x8824, // MAX_DRAW_BUFFERS
  0x8cdf, // MAX_COLOR_ATTACHMENTS
  0x8a2b, // MAX_VERTEX_UNIFORM_BLOCKS
  0x8a2d, // MAX_FRAGMENT_UNIFORM_BLOCKS
  0x8a2e, // MAX_COMBINED_UNIFORM_BLOCKS
  0x8a2f, // MAX_UNIFORM_BUFFER_BINDINGS
  0x8a30, // MAX_UNIFORM_BLOCK_SIZE
  0x8a34, // UNIFORM_BUFFER_OFFSET_ALIGNMENT
  0x8b4b, // MAX_VARYING_COMPONENTS
  0x9122, // MAX_VERTEX_OUTPUT_COMPONENTS
  0x9125, // MAX_FRAGMENT_INPUT_COMPONENTS
  0x8904, // MIN_PROGRAM_TEXEL_OFFSET
  0x8905, // MAX_PROGRAM_TEXEL_OFFSET
  0x8c8a, // MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS
  0x8c8b, // MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS
  0x8c80, // MAX_TRANSFORM_FEEDBACK_SEPARATE_COMPONENTS
]);
const COLOR = 0x1800,
  DEPTH = 0x1801,
  STENCIL = 0x1802,
  BACK = 0x0405,
  INVALID_INDEX = 0xffffffff,
  UNIFORM_TYPE = 0x8a37,
  UNIFORM_SIZE = 0x8a38,
  UNIFORM_BLOCK_INDEX = 0x8a3a,
  UNIFORM_OFFSET = 0x8a3b,
  UNIFORM_ARRAY_STRIDE = 0x8a3c,
  UNIFORM_MATRIX_STRIDE = 0x8a3d,
  UNIFORM_IS_ROW_MAJOR = 0x8a3e,
  UNIFORM_BLOCK_BINDING = 0x8a3f,
  UNIFORM_BLOCK_DATA_SIZE = 0x8a40,
  UNIFORM_BLOCK_NAME_LENGTH = 0x8a41,
  UNIFORM_BLOCK_ACTIVE_UNIFORMS = 0x8a42,
  UNIFORM_BLOCK_ACTIVE_UNIFORM_INDICES = 0x8a43,
  UNIFORM_BLOCK_REFERENCED_BY_VERTEX_SHADER = 0x8a44,
  UNIFORM_BLOCK_REFERENCED_BY_FRAGMENT_SHADER = 0x8a46,
  UNIFORM_BUFFER = 0x8a11,
  UNIFORM_BUFFER_BINDING = 0x8a28,
  UNIFORM_BUFFER_START = 0x8a29,
  UNIFORM_BUFFER_SIZE = 0x8a2a,
  TRANSFORM_FEEDBACK = 0x8e22,
  TRANSFORM_FEEDBACK_BUFFER = 0x8c8e,
  TRANSFORM_FEEDBACK_BUFFER_BINDING = 0x8c8f,
  TRANSFORM_FEEDBACK_BUFFER_START = 0x8c84,
  TRANSFORM_FEEDBACK_BUFFER_SIZE = 0x8c85,
  TRANSFORM_FEEDBACK_VARYING_MAX_LENGTH = 0x8c76,
  CURRENT_QUERY = 0x8865,
  QUERY_RESULT = 0x8866,
  QUERY_RESULT_AVAILABLE = 0x8867,
  WAIT_FAILED = 0x911d,
  SYNC_GPU_COMMANDS_COMPLETE = 0x9117,
  SYNC_CONDITION = 0x9113,
  SYNC_STATUS = 0x9114,
  SYNC_FLAGS = 0x9115,
  OBJECT_TYPE = 0x9112,
  TIMEOUT_IGNORED = -1;

const WEBGL2_CONSTANTS: Record<string, number> = {
  VERTEX_ARRAY_BINDING: 0x85b5,
  RASTERIZER_DISCARD,
  READ_FRAMEBUFFER,
  DRAW_FRAMEBUFFER,
  READ_FRAMEBUFFER_BINDING,
  DRAW_FRAMEBUFFER_BINDING: 0x8ca6,
  PIXEL_PACK_BUFFER,
  PIXEL_UNPACK_BUFFER,
  COPY_READ_BUFFER: 0x8f36,
  COPY_WRITE_BUFFER: 0x8f37,
  TEXTURE_3D: 0x806f,
  TEXTURE_2D_ARRAY: 0x8c1a,
  TEXTURE_BINDING_3D: 0x806a,
  TEXTURE_BINDING_2D_ARRAY: 0x8c1d,
  TEXTURE_WRAP_R: 0x8072,
  MAX_3D_TEXTURE_SIZE: 0x8073,
  MAX_ARRAY_TEXTURE_LAYERS: 0x88ff,
  MAX_DRAW_BUFFERS: 0x8824,
  MAX_COLOR_ATTACHMENTS: 0x8cdf,
  MAX_SAMPLES: 0x8d57,
  COLOR,
  DEPTH,
  STENCIL,
  BACK,
  INVALID_INDEX,
  UNIFORM_BUFFER,
  UNIFORM_BUFFER_BINDING,
  UNIFORM_BUFFER_START,
  UNIFORM_BUFFER_SIZE,
  UNIFORM_BUFFER_OFFSET_ALIGNMENT: 0x8a34,
  MAX_VERTEX_UNIFORM_BLOCKS: 0x8a2b,
  MAX_FRAGMENT_UNIFORM_BLOCKS: 0x8a2d,
  MAX_COMBINED_UNIFORM_BLOCKS: 0x8a2e,
  MAX_UNIFORM_BUFFER_BINDINGS: 0x8a2f,
  MAX_UNIFORM_BLOCK_SIZE: 0x8a30,
  ACTIVE_UNIFORM_BLOCKS,
  UNIFORM_TYPE,
  UNIFORM_SIZE,
  UNIFORM_BLOCK_INDEX,
  UNIFORM_OFFSET,
  UNIFORM_ARRAY_STRIDE,
  UNIFORM_MATRIX_STRIDE,
  UNIFORM_IS_ROW_MAJOR,
  UNIFORM_BLOCK_BINDING,
  UNIFORM_BLOCK_DATA_SIZE,
  UNIFORM_BLOCK_NAME_LENGTH,
  UNIFORM_BLOCK_ACTIVE_UNIFORMS,
  UNIFORM_BLOCK_ACTIVE_UNIFORM_INDICES,
  UNIFORM_BLOCK_REFERENCED_BY_VERTEX_SHADER,
  UNIFORM_BLOCK_REFERENCED_BY_FRAGMENT_SHADER,
  OBJECT_TYPE,
  SYNC_CONDITION,
  SYNC_STATUS,
  SYNC_FLAGS,
  SYNC_FENCE: 0x9116,
  SYNC_GPU_COMMANDS_COMPLETE,
  UNSIGNALED: 0x9118,
  SIGNALED: 0x9119,
  ALREADY_SIGNALED: 0x911a,
  TIMEOUT_EXPIRED: 0x911b,
  CONDITION_SATISFIED: 0x911c,
  WAIT_FAILED,
  SYNC_FLUSH_COMMANDS_BIT: 0x00000001,
  TIMEOUT_IGNORED,
  ANY_SAMPLES_PASSED: 0x8c2f,
  ANY_SAMPLES_PASSED_CONSERVATIVE: 0x8d6a,
  TRANSFORM_FEEDBACK_PRIMITIVES_WRITTEN: 0x8c88,
  CURRENT_QUERY,
  QUERY_RESULT,
  QUERY_RESULT_AVAILABLE,
  TRANSFORM_FEEDBACK,
  TRANSFORM_FEEDBACK_BINDING: 0x8e25,
  TRANSFORM_FEEDBACK_BUFFER,
  TRANSFORM_FEEDBACK_BUFFER_BINDING,
  TRANSFORM_FEEDBACK_BUFFER_START,
  TRANSFORM_FEEDBACK_BUFFER_SIZE,
  TRANSFORM_FEEDBACK_BUFFER_MODE,
  TRANSFORM_FEEDBACK_VARYINGS,
  TRANSFORM_FEEDBACK_VARYING_MAX_LENGTH,
  TRANSFORM_FEEDBACK_PAUSED: 0x8e23,
  TRANSFORM_FEEDBACK_ACTIVE: 0x8e24,
  INTERLEAVED_ATTRIBS: 0x8c8c,
  SEPARATE_ATTRIBS: 0x8c8d,
  MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS: 0x8c8a,
  MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS: 0x8c8b,
  MAX_TRANSFORM_FEEDBACK_SEPARATE_COMPONENTS: 0x8c80,
  TEXTURE_MIN_LOD: 0x813a,
  TEXTURE_MAX_LOD: 0x813b,
  TEXTURE_BASE_LEVEL: 0x813c,
  TEXTURE_MAX_LEVEL: 0x813d,
  TEXTURE_COMPARE_MODE: 0x884c,
  TEXTURE_COMPARE_FUNC: 0x884d,
  COMPARE_REF_TO_TEXTURE: 0x884e,
  SAMPLER_BINDING: 0x8919,
  UNPACK_ROW_LENGTH,
  UNPACK_SKIP_ROWS,
  UNPACK_SKIP_PIXELS,
  UNPACK_IMAGE_HEIGHT,
  UNPACK_SKIP_IMAGES,
  PACK_ROW_LENGTH,
  PACK_SKIP_ROWS,
  PACK_SKIP_PIXELS,
};

function cStringPointerArray(names: readonly string[]): {
  readonly keepAlive: Uint8Array[];
  readonly pointers: BigUint64Array;
} {
  const keepAlive = names.map((name) => cString(name));
  const pointers = new BigUint64Array(keepAlive.length);
  for (let i = 0; i < keepAlive.length; i++) {
    const encoded = keepAlive[i];
    if (encoded) pointers[i] = BigInt(ptr(encoded));
  }
  return { keepAlive, pointers };
}

/** WebGL2 over an ES 3.0 context: WebGL 1 plus core VAOs, GLSL ES 3.00,
 *  samplers, instancing, integer attributes, draw/read/blit/invalidate
 *  framebuffers, 3D textures, UBOs, fence syncs, queries, and transform feedback. */
class NativeWebGL2RenderingContext extends NativeWebGLRenderingContext {
  readonly #arrays = NativeWebGLRenderingContext.vertexArrays(this);
  readonly #es3 = NativeWebGLRenderingContext.es3(this);
  readonly #samplers = NativeWebGLRenderingContext.samplers(this);
  readonly #queries = new Map<number, NativeWebGLQuery>();
  readonly #transformFeedbacks = new Map<number, NativeWebGLTransformFeedback>();
  #boundTransformFeedback: NativeWebGLTransformFeedback | null = null;
  #lastGeneration: Generation | null = null;

  #syncGeneration(): void {
    const current = this.#es3.generation();
    if (this.#lastGeneration !== current) {
      this.#lastGeneration = current;
      this.#queries.clear();
      this.#transformFeedbacks.clear();
      this.#boundTransformFeedback = null;
    }
  }

  #syncUsable(sync: NativeWebGLSync): boolean {
    if (sync.generation !== this.#es3.generation() || sync.deleted) {
      this.#es3.error(C.INVALID_OPERATION);
      return false;
    }
    return true;
  }

  override getParameter(pname: number): ParameterValue {
    this.#syncGeneration();
    if (pname === 0x8e25 /* TRANSFORM_FEEDBACK_BINDING */)
      return this.#es3.live() ? this.#boundTransformFeedback : null;
    if (!WEBGL2_INTEGERS.has(pname)) return super.getParameter(pname);
    return this.#es3.live() ? this.#es3.integer(pname) : null;
  }
  texStorage2D(
    target: number,
    levels: number,
    internalformat: number,
    width: number,
    height: number,
  ): void {
    if (!this.#es3.live()) return;
    if (levels < 1 || width < 1 || height < 1) {
      this.#es3.error(C.INVALID_VALUE);
      return;
    }
    this.#es3.gles.glTexStorage2D(target, levels, internalformat, width, height);
  }
  texStorage3D(
    target: number,
    levels: number,
    internalformat: number,
    width: number,
    height: number,
    depth: number,
  ): void {
    if (!this.#es3.live()) return;
    if (levels < 1 || width < 1 || height < 1 || depth < 1) {
      this.#es3.error(C.INVALID_VALUE);
      return;
    }
    this.#es3.gles.glTexStorage3D(target, levels, internalformat, width, height, depth);
  }
  vertexAttribDivisor(index: number, divisor: number): void {
    if (this.#es3.live()) this.#es3.gles.glVertexAttribDivisor(index, divisor);
  }
  vertexAttribIPointer(
    index: number,
    size: number,
    type: number,
    stride: number,
    offset: number,
  ): void {
    if (!this.#es3.live()) return;
    if (offset < 0) {
      this.#es3.error(C.INVALID_VALUE);
      return;
    }
    // As vertexAttribPointer: always an offset into ARRAY_BUFFER.
    this.#es3.gles.glVertexAttribIPointer(index, size, type, stride, offset || null);
  }
  drawArraysInstanced(mode: number, first: number, count: number, instances: number): void {
    if (this.#es3.live()) this.#es3.gles.glDrawArraysInstanced(mode, first, count, instances);
  }
  drawElementsInstanced(
    mode: number,
    count: number,
    type: number,
    offset: number,
    instances: number,
  ): void {
    if (!this.#es3.live()) return;
    if (offset < 0) {
      this.#es3.error(C.INVALID_VALUE);
      return;
    }
    this.#es3.gles.glDrawElementsInstanced(mode, count, type, offset || null, instances);
  }
  blitFramebuffer(
    srcX0: number,
    srcY0: number,
    srcX1: number,
    srcY1: number,
    dstX0: number,
    dstY0: number,
    dstX1: number,
    dstY1: number,
    mask: number,
    filter: number,
  ): void {
    if (!this.#es3.live()) return;
    this.#es3.read(() => {
      this.#es3.gles.glBlitFramebuffer(
        srcX0,
        srcY0,
        srcX1,
        srcY1,
        dstX0,
        dstY0,
        dstX1,
        dstY1,
        mask,
        filter,
      );
    });
  }
  #mapAttachments(attachments: Iterable<number>): Uint32Array {
    const list = [...attachments];
    const names = this.#es3.defaultFramebufferBound()
      ? list.map((a) =>
          a === COLOR
            ? C.COLOR_ATTACHMENT0
            : a === DEPTH
              ? C.DEPTH_ATTACHMENT
              : a === STENCIL
                ? C.STENCIL_ATTACHMENT
                : a,
        )
      : list;
    return new Uint32Array(names);
  }
  invalidateFramebuffer(target: number, attachments: Iterable<number>): void {
    if (!this.#es3.live()) return;
    const names = this.#mapAttachments(attachments);
    this.#es3.gles.glInvalidateFramebuffer(target, names.length, names);
  }
  invalidateSubFramebuffer(
    target: number,
    attachments: Iterable<number>,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void {
    if (!this.#es3.live()) return;
    if (width < 0 || height < 0) {
      this.#es3.error(C.INVALID_VALUE);
      return;
    }
    const names = this.#mapAttachments(attachments);
    this.#es3.gles.glInvalidateSubFramebuffer(target, names.length, names, x, y, width, height);
  }
  readBuffer(src: number): void {
    if (!this.#es3.live()) return;
    if (this.#es3.readFramebufferDefault()) {
      if (src !== BACK && src !== C.NONE) {
        this.#es3.error(C.INVALID_OPERATION);
        return;
      }
      this.#es3.gles.glReadBuffer(src === BACK ? C.COLOR_ATTACHMENT0 : C.NONE);
      return;
    }
    this.#es3.gles.glReadBuffer(src);
  }
  renderbufferStorageMultisample(
    target: number,
    samples: number,
    internalformat: number,
    width: number,
    height: number,
  ): void {
    if (!this.#es3.live()) return;
    if (target !== C.RENDERBUFFER) {
      this.#es3.error(C.INVALID_ENUM);
      return;
    }
    if (samples < 0 || width < 0 || height < 0) {
      this.#es3.error(C.INVALID_VALUE);
      return;
    }
    if (!this.#es3.renderbufferBound()) {
      this.#es3.error(C.INVALID_OPERATION);
      return;
    }
    this.#es3.gles.glRenderbufferStorageMultisample(target, samples, internalformat, width, height);
  }
  copyBufferSubData(
    readTarget: number,
    writeTarget: number,
    readOffset: number,
    writeOffset: number,
    size: number,
  ): void {
    if (!this.#es3.live()) return;
    if (readOffset < 0 || writeOffset < 0 || size < 0) {
      this.#es3.error(C.INVALID_VALUE);
      return;
    }
    this.#es3.gles.glCopyBufferSubData(readTarget, writeTarget, readOffset, writeOffset, size);
  }
  clearBufferfv(buffer: number, drawbuffer: number, values: Iterable<number>, srcOffset = 0): void {
    if (!this.#es3.live()) return;
    const array = values instanceof Float32Array ? values : new Float32Array(values);
    const slice = elementsFrom(array, srcOffset);
    if (!slice) {
      this.#es3.error(C.INVALID_VALUE);
      return;
    }
    this.#es3.gles.glClearBufferfv(buffer, drawbuffer, slice);
  }
  clearBufferiv(buffer: number, drawbuffer: number, values: Iterable<number>, srcOffset = 0): void {
    if (!this.#es3.live()) return;
    const array = values instanceof Int32Array ? values : new Int32Array(values);
    const slice = elementsFrom(array, srcOffset);
    if (!slice) {
      this.#es3.error(C.INVALID_VALUE);
      return;
    }
    this.#es3.gles.glClearBufferiv(buffer, drawbuffer, slice);
  }
  clearBufferuiv(
    buffer: number,
    drawbuffer: number,
    values: Iterable<number>,
    srcOffset = 0,
  ): void {
    if (!this.#es3.live()) return;
    const array = values instanceof Uint32Array ? values : new Uint32Array(values);
    const slice = elementsFrom(array, srcOffset);
    if (!slice) {
      this.#es3.error(C.INVALID_VALUE);
      return;
    }
    this.#es3.gles.glClearBufferuiv(buffer, drawbuffer, slice);
  }
  clearBufferfi(buffer: number, drawbuffer: number, depth: number, stencil: number): void {
    if (!this.#es3.live()) return;
    this.#es3.gles.glClearBufferfi(buffer, drawbuffer, depth, stencil);
  }
  createVertexArray(): WebGLVertexArrayObject | null {
    return this.#arrays.create();
  }
  deleteVertexArray(array: WebGLVertexArrayObject | null): void {
    this.#arrays.delete(expect(array, NativeWebGLVertexArrayObject, "WebGLVertexArrayObject"));
  }
  isVertexArray(array: WebGLVertexArrayObject | null): GLboolean {
    return this.#arrays.is(expect(array, NativeWebGLVertexArrayObject, "WebGLVertexArrayObject"));
  }
  bindVertexArray(array: WebGLVertexArrayObject | null): void {
    this.#arrays.bind(expect(array, NativeWebGLVertexArrayObject, "WebGLVertexArrayObject"));
  }
  createSampler(): WebGLSampler | null {
    return this.#samplers.create();
  }
  deleteSampler(sampler: WebGLSampler | null): void {
    this.#samplers.delete(expect(sampler, NativeWebGLSampler, "WebGLSampler"));
  }
  isSampler(sampler: WebGLSampler | null): GLboolean {
    return this.#samplers.is(expect(sampler, NativeWebGLSampler, "WebGLSampler"));
  }
  bindSampler(unit: number, sampler: WebGLSampler | null): void {
    this.#samplers.bind(unit, expect(sampler, NativeWebGLSampler, "WebGLSampler"));
  }
  samplerParameteri(sampler: WebGLSampler, pname: number, param: number): void {
    this.#samplers.parameteri(required(sampler, NativeWebGLSampler, "WebGLSampler"), pname, param);
  }
  samplerParameterf(sampler: WebGLSampler, pname: number, param: number): void {
    this.#samplers.parameterf(required(sampler, NativeWebGLSampler, "WebGLSampler"), pname, param);
  }
  getSamplerParameter(sampler: WebGLSampler, pname: number): number | null {
    return this.#samplers.getParameter(
      required(sampler, NativeWebGLSampler, "WebGLSampler"),
      pname,
    );
  }
  drawBuffers(buffers: Iterable<number>): void {
    if (!this.#es3.live()) return;
    // A copy: Emscripten hands over one scratch array it reuses.
    const list = Array.from(buffers, Number);
    let names = list;
    if (this.#es3.defaultFramebufferBound()) {
      // The drawing buffer is one colour attachment of a host framebuffer:
      // WebGL's BACK is its COLOR_ATTACHMENT0; only BACK or NONE are allowed.
      if (list.length !== 1 || (list[0] !== BACK && list[0] !== C.NONE)) {
        this.#es3.error(C.INVALID_OPERATION);
        return;
      }
      names = list[0] === BACK ? [C.COLOR_ATTACHMENT0] : list;
    }
    this.#es3.gles.glDrawBuffers(names.length, new Uint32Array(names));
  }
  texImage3D(
    target: number,
    level: number,
    internalformat: number,
    width: number,
    height: number,
    depth: number,
    border: number,
    format: number,
    type: number,
    source: ArrayBufferView | number | null | undefined,
    srcOffset?: number,
  ): void {
    if (typeof source === "object" && source !== null && !ArrayBuffer.isView(source))
      throw new TypeError("TexImageSource is not available in a native worker");
    if (!this.#es3.live()) return;
    if (width < 0 || height < 0 || depth < 0) {
      this.#es3.error(C.INVALID_VALUE);
      return;
    }
    const upload = (pixels: GlPointer) => {
      this.#es3.gles.glTexImage3D(
        target,
        level,
        internalformat,
        width,
        height,
        depth,
        border,
        format,
        type,
        pixels,
      );
    };
    if (typeof source === "number") {
      if (this.#es3.unpackOffset(source)) upload(source || null);
      return;
    }
    if (source === null || source === undefined) {
      upload(null);
      return;
    }
    const from = elementsFrom(source, srcOffset ?? 0);
    if (from === null) {
      this.#es3.error(C.INVALID_VALUE);
      return;
    }
    const pixels = this.#es3.unpack3D(from, width, height, depth, format, type);
    if (pixels !== undefined) upload(pixels);
  }
  texSubImage3D(
    target: number,
    level: number,
    xoffset: number,
    yoffset: number,
    zoffset: number,
    width: number,
    height: number,
    depth: number,
    format: number,
    type: number,
    source: ArrayBufferView | number | null,
    srcOffset?: number,
  ): void {
    if (typeof source === "object" && source !== null && !ArrayBuffer.isView(source))
      throw new TypeError("TexImageSource is not available in a native worker");
    if (!this.#es3.live()) return;
    if (width < 0 || height < 0 || depth < 0) {
      this.#es3.error(C.INVALID_VALUE);
      return;
    }
    const upload = (pixels: GlPointer) => {
      this.#es3.gles.glTexSubImage3D(
        target,
        level,
        xoffset,
        yoffset,
        zoffset,
        width,
        height,
        depth,
        format,
        type,
        pixels,
      );
    };
    if (typeof source === "number") {
      if (this.#es3.unpackOffset(source)) upload(source || null);
      return;
    }
    if (source === null) {
      this.#es3.error(C.INVALID_VALUE);
      return;
    }
    const from = elementsFrom(source, srcOffset ?? 0);
    if (from === null) {
      this.#es3.error(C.INVALID_VALUE);
      return;
    }
    const pixels = this.#es3.unpack3D(from, width, height, depth, format, type);
    if (pixels !== undefined) upload(pixels);
  }
  copyTexSubImage3D(
    target: number,
    level: number,
    xoffset: number,
    yoffset: number,
    zoffset: number,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void {
    if (!this.#es3.live()) return;
    if (width < 0 || height < 0) {
      this.#es3.error(C.INVALID_VALUE);
      return;
    }
    this.#es3.read(() => {
      this.#es3.gles.glCopyTexSubImage3D(
        target,
        level,
        xoffset,
        yoffset,
        zoffset,
        x,
        y,
        width,
        height,
      );
    });
  }
  compressedTexImage3D(
    target: number,
    level: number,
    internalformat: number,
    width: number,
    height: number,
    depth: number,
    border: number,
    source: ArrayBufferView | number,
    srcOffset?: number,
    srcLengthOverride?: number,
  ): void {
    if (!this.#es3.live()) return;
    if (typeof source === "number") {
      const offset = srcOffset ?? 0;
      if (source < 0) {
        this.#es3.error(C.INVALID_VALUE);
        return;
      }
      if (!this.#es3.unpackOffset(offset)) return;
      this.#es3.gles.glCompressedTexImage3D(
        target,
        level,
        internalformat,
        width,
        height,
        depth,
        border,
        source,
        offset || null,
      );
      return;
    }
    const data =
      srcOffset !== undefined ? elementRange(source, srcOffset, srcLengthOverride ?? 0) : source;
    if (data === null) {
      this.#es3.error(C.INVALID_VALUE);
      return;
    }
    this.#es3.gles.glCompressedTexImage3D(
      target,
      level,
      internalformat,
      width,
      height,
      depth,
      border,
      data.byteLength,
      data,
    );
  }
  compressedTexSubImage3D(
    target: number,
    level: number,
    xoffset: number,
    yoffset: number,
    zoffset: number,
    width: number,
    height: number,
    depth: number,
    format: number,
    source: ArrayBufferView | number,
    srcOffset?: number,
    srcLengthOverride?: number,
  ): void {
    if (!this.#es3.live()) return;
    if (typeof source === "number") {
      const offset = srcOffset ?? 0;
      if (source < 0) {
        this.#es3.error(C.INVALID_VALUE);
        return;
      }
      if (!this.#es3.unpackOffset(offset)) return;
      this.#es3.gles.glCompressedTexSubImage3D(
        target,
        level,
        xoffset,
        yoffset,
        zoffset,
        width,
        height,
        depth,
        format,
        source,
        offset || null,
      );
      return;
    }
    const data =
      srcOffset !== undefined ? elementRange(source, srcOffset, srcLengthOverride ?? 0) : source;
    if (data === null) {
      this.#es3.error(C.INVALID_VALUE);
      return;
    }
    this.#es3.gles.glCompressedTexSubImage3D(
      target,
      level,
      xoffset,
      yoffset,
      zoffset,
      width,
      height,
      depth,
      format,
      data.byteLength,
      data,
    );
  }
  framebufferTextureLayer(
    target: number,
    attachment: number,
    texture: WebGLTexture | null,
    level: number,
    layer: number,
  ): void {
    const object = expect(texture, NativeWebGLTexture, "WebGLTexture");
    if (!this.#es3.live() || !this.#es3.attachable(target, attachment)) return;
    if (object && !this.#es3.usable(object)) return;
    this.#es3.gles.glFramebufferTextureLayer(
      target,
      attachment,
      object ? object.glName : 0,
      level,
      layer,
    );
  }
  uniformMatrix3x4fv(
    location: WebGLUniformLocation | null,
    transpose: boolean,
    value: Iterable<number>,
    srcOffset?: number,
    srcLength?: number,
  ): void {
    const call = this.#es3.gles.glUniformMatrix3x4fv;
    this.#es3.uniformMatrix(location, transpose, value, 12, call, srcOffset, srcLength);
  }
  // --- Uniform Buffer Objects (UBOs) --------------------------------------
  getUniformBlockIndex(program: WebGLProgram, uniformBlockName: string): number {
    const p = required(program, NativeWebGLProgram, "WebGLProgram");
    if (!this.#es3.live()) return INVALID_INDEX;
    const name = this.#es3.programName(p);
    if (name === null) return INVALID_INDEX;
    return this.#es3.gles.glGetUniformBlockIndex(name, cString(uniformBlockName)) >>> 0;
  }
  uniformBlockBinding(
    program: WebGLProgram,
    uniformBlockIndex: number,
    uniformBlockBinding: number,
  ): void {
    const p = required(program, NativeWebGLProgram, "WebGLProgram");
    if (!this.#es3.live()) return;
    const name = this.#es3.programName(p);
    if (name === null) return;
    this.#es3.gles.glUniformBlockBinding(name, uniformBlockIndex, uniformBlockBinding);
  }
  getActiveUniformBlockParameter(
    program: WebGLProgram,
    uniformBlockIndex: number,
    pname: number,
  ): number | boolean | Uint32Array | null {
    const p = required(program, NativeWebGLProgram, "WebGLProgram");
    if (!this.#es3.live()) return null;
    const name = this.#es3.programName(p);
    if (name === null) return null;
    const gl = this.#es3.gles;
    const out = new Int32Array(1);
    if (
      pname === UNIFORM_BLOCK_BINDING ||
      pname === UNIFORM_BLOCK_DATA_SIZE ||
      pname === UNIFORM_BLOCK_ACTIVE_UNIFORMS
    ) {
      gl.glGetActiveUniformBlockiv(name, uniformBlockIndex, pname, out);
      return glOutput(out, 0, "Uniform block parameter") >>> 0;
    }
    if (
      pname === UNIFORM_BLOCK_REFERENCED_BY_VERTEX_SHADER ||
      pname === UNIFORM_BLOCK_REFERENCED_BY_FRAGMENT_SHADER
    ) {
      gl.glGetActiveUniformBlockiv(name, uniformBlockIndex, pname, out);
      return glOutput(out, 0, "Uniform block flag") !== 0;
    }
    if (pname === UNIFORM_BLOCK_ACTIVE_UNIFORM_INDICES) {
      gl.glGetActiveUniformBlockiv(name, uniformBlockIndex, UNIFORM_BLOCK_ACTIVE_UNIFORMS, out);
      const count = Math.max(0, glOutput(out, 0, "Uniform block active uniform count"));
      const indices = new Int32Array(count);
      if (count > 0) gl.glGetActiveUniformBlockiv(name, uniformBlockIndex, pname, indices);
      return Uint32Array.from(indices, (v) => v >>> 0);
    }
    this.#es3.error(C.INVALID_ENUM);
    return null;
  }
  getActiveUniformBlockName(program: WebGLProgram, index: number): string | null {
    const p = required(program, NativeWebGLProgram, "WebGLProgram");
    if (!this.#es3.live()) return null;
    const name = this.#es3.programName(p);
    if (name === null) return null;
    const gl = this.#es3.gles;
    const out = new Int32Array(1);
    gl.glGetProgramiv(name, ACTIVE_UNIFORM_BLOCKS, out);
    if (index < 0 || index >= glOutput(out, 0, "Active uniform block count")) {
      this.#es3.error(C.INVALID_VALUE);
      return null;
    }
    out[0] = 0;
    gl.glGetActiveUniformBlockiv(name, index, UNIFORM_BLOCK_NAME_LENGTH, out);
    const capacity = Math.max(1, glOutput(out, 0, "Active uniform block name length"));
    const bytes = new Uint8Array(capacity);
    const length = new Int32Array(1);
    gl.glGetActiveUniformBlockName(name, index, capacity, length, bytes);
    return DECODER.decode(
      bytes.subarray(0, Math.min(glOutput(length, 0, "Uniform block name length"), capacity)),
    );
  }
  getUniformIndices(program: WebGLProgram, uniformNames: Iterable<string>): number[] | null {
    const p = required(program, NativeWebGLProgram, "WebGLProgram");
    if (!this.#es3.live()) return null;
    const name = this.#es3.programName(p);
    if (name === null) return null;
    const list = [...uniformNames];
    if (list.length === 0) return [];
    const { keepAlive, pointers } = cStringPointerArray(list);
    const indices = new Uint32Array(list.length);
    this.#es3.gles.glGetUniformIndices(name, list.length, pointers, indices);
    void keepAlive.length;
    return Array.from(indices);
  }
  getActiveUniforms(
    program: WebGLProgram,
    uniformIndices: Iterable<number>,
    pname: number,
  ): number[] | boolean[] | null {
    const p = required(program, NativeWebGLProgram, "WebGLProgram");
    if (!this.#es3.live()) return null;
    const name = this.#es3.programName(p);
    if (name === null) return null;
    const list = Uint32Array.from(uniformIndices);
    const isBool = pname === UNIFORM_IS_ROW_MAJOR;
    const isInt =
      pname === UNIFORM_TYPE ||
      pname === UNIFORM_SIZE ||
      pname === UNIFORM_BLOCK_INDEX ||
      pname === UNIFORM_OFFSET ||
      pname === UNIFORM_ARRAY_STRIDE ||
      pname === UNIFORM_MATRIX_STRIDE;
    if (!isBool && !isInt) {
      this.#es3.error(C.INVALID_ENUM);
      return null;
    }
    if (list.length === 0) return [];
    const out = new Int32Array(list.length);
    this.#es3.gles.glGetActiveUniformsiv(name, list.length, list, pname, out);
    return isBool ? Array.from(out, (v) => v !== 0) : Array.from(out);
  }
  bindBufferBase(target: number, index: number, buffer: WebGLBuffer | null): void {
    this.#es3.bindIndexedBuffer(target, index, expect(buffer, NativeWebGLBuffer, "WebGLBuffer"));
  }
  bindBufferRange(
    target: number,
    index: number,
    buffer: WebGLBuffer | null,
    offset: number,
    size: number,
  ): void {
    this.#es3.bindIndexedBuffer(
      target,
      index,
      expect(buffer, NativeWebGLBuffer, "WebGLBuffer"),
      offset,
      size,
    );
  }
  getIndexedParameter(target: number, index: number): NativeWebGLBuffer | number | null {
    if (!this.#es3.live()) return null;
    if (index < 0) {
      this.#es3.error(C.INVALID_VALUE);
      return null;
    }
    if (target === UNIFORM_BUFFER_BINDING || target === TRANSFORM_FEEDBACK_BUFFER_BINDING) {
      const out = new Int32Array(1);
      this.#es3.gles.glGetIntegeri_v(target, index, out);
      const id = glOutput(out, 0, "Indexed buffer binding");
      return id ? this.#es3.bufferByName(id) : null;
    }
    if (
      target === UNIFORM_BUFFER_START ||
      target === UNIFORM_BUFFER_SIZE ||
      target === TRANSFORM_FEEDBACK_BUFFER_START ||
      target === TRANSFORM_FEEDBACK_BUFFER_SIZE
    ) {
      const out = new BigInt64Array(1);
      this.#es3.gles.glGetInteger64i_v(target, index, out);
      return Number(out[0] ?? 0n);
    }
    this.#es3.error(C.INVALID_ENUM);
    return null;
  }
  // --- Fence Sync Objects -------------------------------------------------
  fenceSync(condition: number, flags: number): WebGLSync | null {
    if (!this.#es3.live()) return null;
    if (condition !== SYNC_GPU_COMMANDS_COMPLETE) {
      this.#es3.error(C.INVALID_ENUM);
      return null;
    }
    if (flags !== 0) {
      this.#es3.error(C.INVALID_VALUE);
      return null;
    }
    const handle = this.#es3.gles.glFenceSync(condition, flags);
    if (!handle) return null;
    return new NativeWebGLSync(this.#es3.generation(), handle);
  }
  isSync(sync: WebGLSync | null): GLboolean {
    const object = expect(sync, NativeWebGLSync, "WebGLSync");
    if (
      !object ||
      !this.#es3.live() ||
      object.deleted ||
      object.generation !== this.#es3.generation()
    )
      return false;
    return this.#es3.gles.glIsSync(object.handle) !== 0;
  }
  deleteSync(sync: WebGLSync | null): void {
    const object = expect(sync, NativeWebGLSync, "WebGLSync");
    if (!object || !this.#es3.live() || object.deleted) return;
    if (object.generation !== this.#es3.generation()) {
      this.#es3.error(C.INVALID_OPERATION);
      return;
    }
    object.deleted = true;
    this.#es3.gles.glDeleteSync(object.handle);
  }
  clientWaitSync(sync: WebGLSync, flags: number, timeout: number): number {
    const object = required(sync, NativeWebGLSync, "WebGLSync");
    if (!this.#es3.live() || !this.#syncUsable(object)) return WAIT_FAILED;
    return (
      this.#es3.gles.glClientWaitSync(
        object.handle,
        flags,
        BigInt(Math.max(0, Math.trunc(timeout))),
      ) >>> 0
    );
  }
  waitSync(sync: WebGLSync, flags: number, timeout: number): void {
    const object = required(sync, NativeWebGLSync, "WebGLSync");
    if (!this.#es3.live() || !this.#syncUsable(object)) return;
    if (flags !== 0) {
      this.#es3.error(C.INVALID_VALUE);
      return;
    }
    this.#es3.gles.glWaitSync(
      object.handle,
      flags,
      timeout === TIMEOUT_IGNORED ? 0xffffffffffffffffn : BigInt(Math.max(0, Math.trunc(timeout))),
    );
  }
  getSyncParameter(sync: WebGLSync, pname: number): number | null {
    const object = required(sync, NativeWebGLSync, "WebGLSync");
    if (!this.#es3.live() || !this.#syncUsable(object)) return null;
    if (
      pname !== OBJECT_TYPE &&
      pname !== SYNC_STATUS &&
      pname !== SYNC_CONDITION &&
      pname !== SYNC_FLAGS
    ) {
      this.#es3.error(C.INVALID_ENUM);
      return null;
    }
    const length = new Int32Array(1);
    const out = new Int32Array(1);
    this.#es3.gles.glGetSynciv(object.handle, pname, 1, length, out);
    return glOutput(out, 0, "Sync parameter") >>> 0;
  }
  // --- Query Objects ------------------------------------------------------
  createQuery(): WebGLQuery | null {
    this.#syncGeneration();
    if (!this.#es3.live()) return null;
    const out = new Uint32Array(1);
    this.#es3.gles.glGenQueries(1, out);
    const name = glOutput(out, 0, "Query name");
    const query = new NativeWebGLQuery(this.#es3.generation(), name);
    this.#queries.set(name, query);
    return query;
  }
  deleteQuery(query: WebGLQuery | null): void {
    const object = expect(query, NativeWebGLQuery, "WebGLQuery");
    if (this.#es3.deletable(object)) {
      this.#queries.delete(object.glName);
      this.#es3.deleteName(this.#es3.gles.glDeleteQueries, object.glName);
    }
  }
  isQuery(query: WebGLQuery | null): GLboolean {
    const object = expect(query, NativeWebGLQuery, "WebGLQuery");
    if (!this.#es3.isOwned(object) || object === null) return false;
    return this.#es3.gles.glIsQuery(object.glName) !== 0;
  }
  beginQuery(target: number, query: WebGLQuery): void {
    const object = required(query, NativeWebGLQuery, "WebGLQuery");
    if (!this.#es3.live() || !this.#es3.usable(object)) return;
    object.bound = true;
    this.#es3.gles.glBeginQuery(target, object.glName);
  }
  endQuery(target: number): void {
    if (!this.#es3.live()) return;
    this.#es3.gles.glEndQuery(target);
  }
  getQuery(target: number, pname: number): WebGLQuery | null {
    this.#syncGeneration();
    if (!this.#es3.live()) return null;
    if (pname !== CURRENT_QUERY) {
      this.#es3.error(C.INVALID_ENUM);
      return null;
    }
    const out = new Int32Array(1);
    this.#es3.gles.glGetQueryiv(target, pname, out);
    const name = glOutput(out, 0, "Current query");
    return name ? (this.#queries.get(name) ?? null) : null;
  }
  getQueryParameter(query: WebGLQuery, pname: number): number | boolean | null {
    const object = required(query, NativeWebGLQuery, "WebGLQuery");
    if (!this.#es3.live() || !this.#es3.usable(object)) return null;
    if (pname !== QUERY_RESULT && pname !== QUERY_RESULT_AVAILABLE) {
      this.#es3.error(C.INVALID_ENUM);
      return null;
    }
    const out = new Uint32Array(1);
    this.#es3.gles.glGetQueryObjectuiv(object.glName, pname, out);
    const value = glOutput(out, 0, "Query parameter") >>> 0;
    return pname === QUERY_RESULT_AVAILABLE ? value !== 0 : value;
  }
  // --- Transform Feedback -------------------------------------------------
  createTransformFeedback(): WebGLTransformFeedback | null {
    this.#syncGeneration();
    if (!this.#es3.live()) return null;
    const out = new Uint32Array(1);
    this.#es3.gles.glGenTransformFeedbacks(1, out);
    const name = glOutput(out, 0, "Transform feedback name");
    const tf = new NativeWebGLTransformFeedback(this.#es3.generation(), name);
    this.#transformFeedbacks.set(name, tf);
    return tf;
  }
  deleteTransformFeedback(tf: WebGLTransformFeedback | null): void {
    this.#syncGeneration();
    const object = expect(tf, NativeWebGLTransformFeedback, "WebGLTransformFeedback");
    if (this.#es3.deletable(object)) {
      if (this.#boundTransformFeedback === object) this.#boundTransformFeedback = null;
      this.#transformFeedbacks.delete(object.glName);
      this.#es3.deleteName(this.#es3.gles.glDeleteTransformFeedbacks, object.glName);
    }
  }
  isTransformFeedback(tf: WebGLTransformFeedback | null): GLboolean {
    const object = expect(tf, NativeWebGLTransformFeedback, "WebGLTransformFeedback");
    if (!this.#es3.isOwned(object) || object === null) return false;
    return object.bound && this.#es3.gles.glIsTransformFeedback(object.glName) !== 0;
  }
  bindTransformFeedback(target: number, tf: WebGLTransformFeedback | null): void {
    this.#syncGeneration();
    const object = expect(tf, NativeWebGLTransformFeedback, "WebGLTransformFeedback");
    if (!this.#es3.live()) return;
    if (target !== TRANSFORM_FEEDBACK) {
      this.#es3.error(C.INVALID_ENUM);
      return;
    }
    if (object && !this.#es3.usable(object)) return;
    this.#es3.gles.glBindTransformFeedback(target, object ? object.glName : 0);
    if (object) object.bound = true;
    this.#boundTransformFeedback = object;
  }
  beginTransformFeedback(primitiveMode: number): void {
    if (!this.#es3.live()) return;
    this.#es3.gles.glBeginTransformFeedback(primitiveMode);
  }
  endTransformFeedback(): void {
    if (!this.#es3.live()) return;
    this.#es3.gles.glEndTransformFeedback();
  }
  transformFeedbackVaryings(
    program: WebGLProgram,
    varyings: Iterable<string>,
    bufferMode: number,
  ): void {
    const p = required(program, NativeWebGLProgram, "WebGLProgram");
    if (!this.#es3.live()) return;
    const name = this.#es3.programName(p);
    if (name === null) return;
    const list = [...varyings];
    const { keepAlive, pointers } = cStringPointerArray(list);
    this.#es3.gles.glTransformFeedbackVaryings(name, list.length, pointers, bufferMode);
    void keepAlive.length;
  }
  getTransformFeedbackVarying(program: WebGLProgram, index: number): WebGLActiveInfo | null {
    const p = required(program, NativeWebGLProgram, "WebGLProgram");
    if (!this.#es3.live()) return null;
    const name = this.#es3.programName(p);
    if (name === null) return null;
    const gl = this.#es3.gles;
    const count = new Int32Array(1);
    gl.glGetProgramiv(name, TRANSFORM_FEEDBACK_VARYINGS, count);
    if (index < 0 || index >= glOutput(count, 0, "Transform feedback varyings count")) {
      this.#es3.error(C.INVALID_VALUE);
      return null;
    }
    const maxLen = new Int32Array(1);
    gl.glGetProgramiv(name, TRANSFORM_FEEDBACK_VARYING_MAX_LENGTH, maxLen);
    const capacity = Math.max(1, glOutput(maxLen, 0, "Transform feedback varying max length"));
    const length = new Int32Array(1);
    const size = new Int32Array(1);
    const type = new Uint32Array(1);
    const bytes = new Uint8Array(capacity);
    gl.glGetTransformFeedbackVarying(name, index, capacity, length, size, type, bytes);
    const text = DECODER.decode(
      bytes.subarray(
        0,
        Math.min(glOutput(length, 0, "Transform feedback varying length"), capacity),
      ),
    );
    return new NativeWebGLActiveInfo(
      text,
      glOutput(size, 0, "Transform feedback varying size"),
      glOutput(type, 0, "Transform feedback varying type"),
    );
  }
  pauseTransformFeedback(): void {
    if (!this.#es3.live()) return;
    this.#es3.gles.glPauseTransformFeedback();
  }
  resumeTransformFeedback(): void {
    if (!this.#es3.live()) return;
    this.#es3.gles.glResumeTransformFeedback();
  }
}
for (const [name, value] of Object.entries(WEBGL2_CONSTANTS)) {
  const property = { value, enumerable: true, writable: false, configurable: false };
  Object.defineProperty(NativeWebGL2RenderingContext.prototype, name, property);
  Object.defineProperty(NativeWebGL2RenderingContext, name, property);
}

function context(gl: object, caller: string): NativeWebGLRenderingContext {
  if (gl instanceof NativeWebGLRenderingContext) return gl;
  throw new TypeError(`${caller}: not a native WebGL context`);
}

// ---------------------------------------------------------------------------
// Public API

/** A WebGL context over `buffer`, whose ANGLE context must be current:
 *  WebGL 1, or (`version` 2, over an ES 3.0 context) WebGL2's core subset. */
export function createNativeWebGL(
  buffer: NativeDrawingBuffer,
  gles?: GlesSymbols,
  version: 1 | 2 = 1,
): WebGLRenderingContext {
  const symbols = gles ?? openGles(buffer.glesLibrary);
  const gl =
    version === 2
      ? new NativeWebGL2RenderingContext(buffer, symbols, 2)
      : new NativeWebGLRenderingContext(buffer, symbols);
  // The class realizes WebGLRenderingContext; its constants are installed on
  // the prototype at run time, which the type system cannot see.
  return gl as object as WebGLRenderingContext;
}

/** True for a context made by createNativeWebGL. */
export function isNativeWebGL(gl: object): gl is WebGLRenderingContext {
  return gl instanceof NativeWebGLRenderingContext;
}

/** The drawing buffer under a native context (the presenting layer commits it). */
export function nativeWebGLBuffer(gl: WebGLRenderingContext): NativeDrawingBuffer {
  return NativeWebGLRenderingContext.drawingBuffer(context(gl, "nativeWebGLBuffer"));
}

/** Recreate a lost context: every object and extension from before is
 *  orphaned, and JavaScript-side state returns to its defaults. The caller
 *  dispatches webglcontextrestored afterwards. */
export function restoreNativeWebGL(gl: WebGLRenderingContext): void {
  NativeWebGLRenderingContext.restore(context(gl, "restoreNativeWebGL"));
}

/** Called when WEBGL_lose_context.restoreContext() asks for a restore; the
 *  handler schedules restoreNativeWebGL and the events around it. */
export function setNativeWebGLRestoreHandler(
  gl: WebGLRenderingContext,
  handler: (() => void) | null,
): void {
  NativeWebGLRenderingContext.setRestoreHandler(
    context(gl, "setNativeWebGLRestoreHandler"),
    handler,
  );
}
