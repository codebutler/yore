/**
 * A worker-owned drawing surface on a renderer without OffscreenCanvas.
 *
 * The browser hands a worker its Canvas as a transferred `OffscreenCanvas`.
 * A native renderer instead opens a host surface and hands the worker this
 * plain, structured-cloneable descriptor; the worker binds a GPU context to it
 * (`sdk/lib/webgl.ts`) and publishes frames the renderer presents on
 * the next commit. No native handle crosses the boundary: the numbers name
 * entries in the host's own surface registry.
 */
export interface NativeWebGLWorkerSurface {
  readonly type: "native-webgl-surface";
  /** Host registry token of the surface. */
  readonly surface: number;
  readonly width: number;
  readonly height: number;
  /** The host library that owns the surface registry (loaded by the worker). */
  readonly library: string;
  /** The verified ANGLE installation the worker's context uses. */
  readonly angleDirectory: string;
  /** URL of the module that realizes WebGL on this surface, chosen by the
   *  host that opened it (a worker has no composition root of its own).
   *  It exports `openNativeWorkerWebGL` (`NativeWorkerWebGLModule`). */
  readonly module: string;
  /** The WebGL version the worker's context realizes (1 when absent). */
  readonly version?: 1 | 2;
}

/** A worker-owned software surface whose copied RGBA frames cross a private
 * MessagePort. The descriptor contains no renderer or native objects. */
export interface NativePixelWorkerSurface {
  readonly type: "native-pixel-surface";
  readonly width: number;
  readonly height: number;
}

export type NativeWorkerSurface = NativeWebGLWorkerSurface | NativePixelWorkerSurface;

/** What a worker receives for its canvas: the browser's transferred canvas,
 *  or a native surface descriptor. */
export type WorkerSurfaceValue = OffscreenCanvas | NativeWorkerSurface;

export function isNativeWorkerSurface(value: unknown): value is NativeWorkerSurface {
  return (
    typeof value === "object" &&
    value !== null &&
    ((value as { type?: unknown }).type === "native-webgl-surface" ||
      (value as { type?: unknown }).type === "native-pixel-surface")
  );
}

export function isNativeWebGLWorkerSurface(value: unknown): value is NativeWebGLWorkerSurface {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { type?: unknown }).type === "native-webgl-surface"
  );
}

/** What a worker asks of its WebGL context beyond the context attributes. */
export interface WorkerWebGLOptions {
  /** 2 asks for a real WebGL2 context, or null when the host has none.
   *  1 (the default) is a WebGL 1 context. */
  readonly version?: 1 | 2;
}

/** A WebGL context bound to a worker surface (see sdk/lib/webgl.ts). */
export interface WorkerWebGL {
  readonly gl: WebGLRenderingContext;
  /** 2 when `gl` is a WebGL2 context (what `getContext("webgl2")` gives). */
  readonly version?: 1 | 2;
  /** The drawing buffer's size in device pixels. */
  readonly width: number;
  readonly height: number;
  resize(width: number, height: number): void;
  /** The frame is complete: publish it. Returns false when the context is
   *  lost and nothing was published. */
  commit(): boolean;
  isContextLost(): boolean;
  /** The context was lost; GL calls are no-ops until it is restored. */
  onContextLost(handler: () => void): void;
  /** A lost context came back with a fresh drawing buffer and no objects. */
  onContextRestored(handler: () => void): void;
  /** Release the context (the worker is finishing). */
  dispose(): void;
}
