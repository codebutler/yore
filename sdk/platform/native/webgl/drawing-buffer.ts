// Worker side of one native WebGL drawing buffer (sdk/platform/native/yore-native/src/webgl.rs).
// The worker that owns a WebGL surface creates exactly one of these; it binds
// an ANGLE context to the desktop-opened surface and owns every GL call.
// @ts-expect-error -- Bun FFI is available only in the native runtime.
import * as runtimeFFI from "bun:ffi";

type FfiType = "u32" | "i32" | "cstring" | "void";
type Signature = { args: readonly FfiType[]; returns: FfiType };
type FfiValue<T extends FfiType> = T extends "cstring" ? string | Uint8Array : number;
type FfiArgs<A extends readonly FfiType[]> = A extends readonly [...infer Values]
  ? { [I in keyof Values]: Values[I] extends FfiType ? FfiValue<Values[I]> : never }
  : FfiValue<A[number]>[];
const dlopen: <const T extends Record<string, Signature>>(
  path: string,
  definitions: T,
) => {
  symbols: {
    [K in keyof T]: (
      ...args: FfiArgs<T[K]["args"]>
    ) => T[K]["returns"] extends "cstring" ? string : number;
  };
  close(): void;
} = runtimeFFI.dlopen;

/** The drawing-buffer attributes the host realizes (WebGLContextAttributes). */
export interface DrawingBufferAttributes {
  readonly alpha: boolean;
  readonly depth: boolean;
  readonly stencil: boolean;
  readonly antialias: boolean;
  readonly premultipliedAlpha: boolean;
  readonly preserveDrawingBuffer: boolean;
}

/** What a WebGL implementation needs from the drawing buffer under it. */
export interface NativeDrawingBuffer {
  /** `libGLESv2` of the verified ANGLE installation the context uses. */
  readonly glesLibrary: string;
  readonly attributes: DrawingBufferAttributes;
  readonly width: number;
  readonly height: number;
  /** The GL name standing for WebGL's default framebuffer (`null` binding). */
  defaultFramebuffer(): number;
  /** Make the context current on this worker (no-op when it already is). */
  makeCurrent(): void;
  /** Bracket a read (readPixels, copyTex*) from the default framebuffer: an
   *  antialiased drawing buffer is resolved into a single-sample copy first. */
  readBegin(): void;
  readEnd(): void;
  /** True after a real reset or a simulated loss; GL calls must stop. */
  isLost(): boolean;
  /** WEBGL_lose_context: release the GL context. */
  lose(): void;
  /** Recreate a lost context with a fresh drawing buffer. Every GL object
   *  from before the loss is gone. */
  restore(): void;
  resize(width: number, height: number): void;
  /** Publish the drawing buffer to the desktop. Returns false when lost. */
  commit(): boolean;
  dispose(): void;
}

export function openDrawingBuffer(options: {
  library: string;
  /** ANGLE's libEGL/libGLESv2 directory, or "" where ANGLE is linked into
   *  `library` (a single-file executable). */
  angleDirectory: string;
  surface: number;
  /** The size the desktop opened the surface with. */
  width: number;
  height: number;
  attributes: DrawingBufferAttributes;
  /** An ES 3.0 context, for WebGL2. */
  es3?: boolean;
}): NativeDrawingBuffer {
  const bridge = dlopen(options.library, {
    yw_error: { args: [], returns: "cstring" },
    yw_create: { args: ["cstring", "u32", "u32"], returns: "u32" },
    yw_resize: { args: ["u32", "i32", "i32"], returns: "i32" },
    yw_default_framebuffer: { args: ["u32"], returns: "u32" },
    yw_make_current: { args: ["u32"], returns: "i32" },
    yw_commit: { args: ["u32"], returns: "i32" },
    yw_read_begin: { args: ["u32"], returns: "i32" },
    yw_read_end: { args: ["u32"], returns: "i32" },
    yw_status: { args: ["u32"], returns: "i32" },
    yw_lose: { args: ["u32"], returns: "i32" },
    yw_restore: { args: ["u32"], returns: "i32" },
    yw_close: { args: ["u32"], returns: "i32" },
  });
  const s = bridge.symbols;
  const checked = (value: number): number => {
    if (!value) throw new Error(s.yw_error() || "native WebGL failure");
    return value;
  };
  const a = options.attributes;
  const flags =
    (a.alpha ? 1 : 0) |
    (a.depth ? 2 : 0) |
    (a.stencil ? 4 : 0) |
    (a.antialias ? 8 : 0) |
    (a.preserveDrawingBuffer ? 16 : 0) |
    (options.es3 ? 32 : 0);
  let token = 0,
    fbo = 0;
  try {
    token = checked(
      s.yw_create(new TextEncoder().encode(options.angleDirectory + "\0"), options.surface, flags),
    );
    fbo = checked(s.yw_default_framebuffer(token));
  } catch (error) {
    if (token) s.yw_close(token);
    bridge.close();
    throw error;
  }
  let width = options.width,
    height = options.height;
  const live = () => {
    if (!token) throw new Error("WebGL drawing buffer is disposed");
    return token;
  };
  const buffer: NativeDrawingBuffer = {
    // An empty ANGLE directory: ANGLE is linked into the bridge library.
    glesLibrary: options.angleDirectory
      ? `${options.angleDirectory}/libGLESv2.${runtimeFFI.suffix}`
      : options.library,
    attributes: a,
    get width() {
      return width;
    },
    get height() {
      return height;
    },
    defaultFramebuffer: () => fbo,
    makeCurrent: () => void checked(s.yw_make_current(live())),
    readBegin: () => void checked(s.yw_read_begin(live())),
    readEnd: () => void checked(s.yw_read_end(live())),
    isLost() {
      const status = s.yw_status(live());
      if (status < 0) throw new Error(s.yw_error());
      return status === 1;
    },
    lose: () => void checked(s.yw_lose(live())),
    restore() {
      checked(s.yw_restore(live()));
      fbo = checked(s.yw_default_framebuffer(token));
    },
    resize(w, h) {
      checked(s.yw_resize(live(), w, h));
      width = w;
      height = h;
    },
    commit: () => checked(s.yw_commit(live())) === 1,
    dispose() {
      if (!token) return;
      const closing = token;
      token = 0;
      try {
        checked(s.yw_close(closing));
      } finally {
        bridge.close();
      }
    },
  };
  return buffer;
}
