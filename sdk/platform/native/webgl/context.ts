// Explicit, used GLES subset for the ANGLE prototype; not a WebGL polyfill.
// @ts-expect-error -- Bun FFI is available only in the native runtime.
import * as runtimeFFI from "bun:ffi";
type FfiType = "u32" | "i32" | "u8" | "f32" | "usize" | "ptr" | "cstring" | "void";
type Argument<T> = T extends "cstring" ? Uint8Array : T extends "ptr" ? number | null : number;
type Arguments<T extends readonly FfiType[]> = { -readonly [K in keyof T]: Argument<T[K]> };
type Signature = { args: readonly FfiType[]; returns: FfiType };
const dlopen: <const T extends Record<string, Signature>>(
  path: string,
  definitions: T,
) => {
  symbols: {
    [K in keyof T]: (
      ...args: Arguments<T[K]["args"]>
    ) => T[K]["returns"] extends "cstring"
      ? string
      : T[K]["returns"] extends "void"
        ? void
        : number;
  };
  close(): void;
} = runtimeFFI.dlopen;
const ptr: (view: ArrayBufferView) => number = runtimeFFI.ptr;

export function createAngleContext(libraryPath: string, angleDirectory: string) {
  const bridge = dlopen(libraryPath, {
    yw_error: { args: [], returns: "cstring" },
    yw_create: { args: ["cstring"], returns: "u32" },
    yw_begin: { args: ["u32", "i32", "i32"], returns: "i32" },
    yw_finish: { args: ["u32"], returns: "u32" },
    yw_close: { args: ["u32"], returns: "i32" },
  });
  const s = bridge.symbols;
  function checked(value: number) {
    if (!value) throw new Error(String(s.yw_error()));
    return value;
  }
  let context = 0;
  const lib = (() => {
    try {
      return dlopen(`${angleDirectory}/libGLESv2.dylib`, {
        glCreateShader: { args: ["u32"], returns: "u32" },
        glShaderSource: { args: ["u32", "i32", "ptr", "ptr"], returns: "void" },
        glCompileShader: { args: ["u32"], returns: "void" },
        glGetShaderiv: { args: ["u32", "u32", "ptr"], returns: "void" },
        glGetShaderInfoLog: { args: ["u32", "i32", "ptr", "ptr"], returns: "void" },
        glCreateProgram: { args: [], returns: "u32" },
        glAttachShader: { args: ["u32", "u32"], returns: "void" },
        glLinkProgram: { args: ["u32"], returns: "void" },
        glGetProgramiv: { args: ["u32", "u32", "ptr"], returns: "void" },
        glGetProgramInfoLog: { args: ["u32", "i32", "ptr", "ptr"], returns: "void" },
        glUseProgram: { args: ["u32"], returns: "void" },
        glGenBuffers: { args: ["i32", "ptr"], returns: "void" },
        glBindBuffer: { args: ["u32", "u32"], returns: "void" },
        glBufferData: { args: ["u32", "usize", "ptr", "u32"], returns: "void" },
        glGetAttribLocation: { args: ["u32", "cstring"], returns: "i32" },
        glEnableVertexAttribArray: { args: ["u32"], returns: "void" },
        glVertexAttribPointer: { args: ["u32", "i32", "u32", "u8", "i32", "ptr"], returns: "void" },
        glGetUniformLocation: { args: ["u32", "cstring"], returns: "i32" },
        glUniform3f: { args: ["i32", "f32", "f32", "f32"], returns: "void" },
        glUniformMatrix4fv: { args: ["i32", "i32", "u8", "ptr"], returns: "void" },
        glUniformMatrix3fv: { args: ["i32", "i32", "u8", "ptr"], returns: "void" },
        glEnable: { args: ["u32"], returns: "void" },
        glDisable: { args: ["u32"], returns: "void" },
        glClearColor: { args: ["f32", "f32", "f32", "f32"], returns: "void" },
        glViewport: { args: ["i32", "i32", "i32", "i32"], returns: "void" },
        glClear: { args: ["u32"], returns: "void" },
        glDrawElements: { args: ["u32", "i32", "u32", "ptr"], returns: "void" },
      });
    } catch (error) {
      bridge.close();
      throw error;
    }
  })();
  const g = lib.symbols;
  const encode = (value: string) => new TextEncoder().encode(value + "\0");
  function parameter(fn: typeof g.glGetShaderiv, object: number, parameter: number) {
    const out = new Int32Array(1);
    fn(object, parameter, ptr(out));
    return out[0];
  }
  function info(fn: typeof g.glGetShaderInfoLog, object: number) {
    const out = new Uint8Array(8192),
      length = new Int32Array(1);
    fn(object, out.length, ptr(length), ptr(out));
    return new TextDecoder().decode(out.subarray(0, length[0]));
  }
  try {
    context = checked(s.yw_create(encode(angleDirectory)));
  } catch (error) {
    lib.close();
    bridge.close();
    throw error;
  }
  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    DEPTH_TEST: 0xb71,
    CULL_FACE: 0xb44,
    COLOR_BUFFER_BIT: 0x4000,
    DEPTH_BUFFER_BIT: 0x100,
    TRIANGLES: 4,
    UNSIGNED_SHORT: 0x1403,
    createShader: g.glCreateShader,
    shaderSource(shader: number, source: string) {
      const text = encode(source),
        pointers = new BigUint64Array([BigInt(ptr(text))]);
      g.glShaderSource(shader, 1, ptr(pointers), null);
    },
    compileShader: g.glCompileShader,
    getShaderParameter: (shader: number, p: number) => parameter(g.glGetShaderiv, shader, p),
    getShaderInfoLog: (shader: number) => info(g.glGetShaderInfoLog, shader),
    createProgram: g.glCreateProgram,
    attachShader: g.glAttachShader,
    linkProgram: g.glLinkProgram,
    getProgramParameter: (program: number, p: number) => parameter(g.glGetProgramiv, program, p),
    getProgramInfoLog: (program: number) => info(g.glGetProgramInfoLog, program),
    useProgram: g.glUseProgram,
    createBuffer() {
      const out = new Uint32Array(1);
      g.glGenBuffers(1, ptr(out));
      return out[0];
    },
    bindBuffer: (target: number, buffer: number | null) => g.glBindBuffer(target, buffer ?? 0),
    bufferData(target: number, data: Float32Array | Uint16Array, usage: number) {
      g.glBufferData(target, data.byteLength, ptr(data), usage);
    },
    getAttribLocation: (program: number, name: string) =>
      g.glGetAttribLocation(program, encode(name)),
    enableVertexAttribArray: g.glEnableVertexAttribArray,
    vertexAttribPointer(
      index: number,
      size: number,
      type: number,
      normalized: boolean,
      stride: number,
      offset: number,
    ) {
      g.glVertexAttribPointer(index, size, type, Number(normalized), stride, offset || null);
    },
    getUniformLocation(program: number, name: string) {
      const location = g.glGetUniformLocation(program, encode(name));
      return location < 0 ? null : location;
    },
    uniform3f: g.glUniform3f,
    uniformMatrix4fv(location: number, transpose: boolean, data: Float32Array) {
      g.glUniformMatrix4fv(location, 1, Number(transpose), ptr(data));
    },
    uniformMatrix3fv(location: number, transpose: boolean, data: Float32Array) {
      g.glUniformMatrix3fv(location, 1, Number(transpose), ptr(data));
    },
    enable: g.glEnable,
    disable: g.glDisable,
    clearColor: g.glClearColor,
    viewport: g.glViewport,
    clear: g.glClear,
    drawElements(mode: number, count: number, type: number, offset: number) {
      g.glDrawElements(mode, count, type, offset || null);
    },
  };
  return {
    gl: Object.fromEntries(
      Object.entries(gl).map(([name, value]) => [
        name,
        typeof value === "function"
          ? (...args: unknown[]) => {
              if (!context) throw new Error("ANGLE context is disposed");
              return Reflect.apply(value, gl, args);
            }
          : value,
      ]),
    ) as unknown as typeof gl,
    begin(width: number, height: number) {
      if (!context) throw new Error("ANGLE context is disposed");
      checked(s.yw_begin(context, width, height));
    },
    finish() {
      if (!context) throw new Error("ANGLE context is disposed");
      return checked(s.yw_finish(context));
    },
    dispose() {
      if (!context) return;
      checked(s.yw_close(context));
      context = 0;
      lib.close();
      bridge.close();
    },
  };
}
