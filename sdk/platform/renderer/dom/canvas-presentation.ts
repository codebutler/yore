import type {
  CanvasKit,
  GrDirectContext,
  Surface,
} from "../../../../vendor/canvaskit/canvaskit.cjs";
import { GpuFrameTimer } from "./gpu-frame-timer.ts";

export type CanvasKitLoader = () => Promise<CanvasKit>;

const diagnostics = new WeakMap<
  HTMLCanvasElement,
  () => {
    gpu: boolean;
    renderer: string | null;
    width: number;
    height: number;
  }
>();

/** Read only on diagnostic request; identifies the actual backing, including fallback. */
export function canvasPresentationInfo(canvas: HTMLCanvasElement) {
  return diagnostics.get(canvas)?.() ?? null;
}

type CanvasKitInitializer = (options: { locateFile(name: string): string }) => Promise<CanvasKit>;

/** One explicit browser-composition loader. The vendor's classic bundle
 * publishes its initializer on Window; only this owner observes that global
 * and every renderer receives the resulting CanvasKit instance explicitly. */
export function createBrowserCanvasKitLoader(document: Document): CanvasKitLoader {
  const source = document.defaultView as (Window & { CanvasKitInit?: CanvasKitInitializer }) | null;
  if (!source) throw new Error("CanvasKit loader requires a browser Window");
  let pending: Promise<CanvasKit> | null = null;
  return () => {
    if (pending) return pending;
    pending = (async () => {
      if (!source.CanvasKitInit) {
        await new Promise<void>((resolve, reject) => {
          const script = document.createElement("script");
          script.src = new URL("../../../../vendor/canvaskit/canvaskit.cjs", import.meta.url).href;
          script.onload = () => resolve();
          script.onerror = () => reject(new Error("CanvasKit script failed to load"));
          document.head.append(script);
        });
      }
      const initialize = source.CanvasKitInit;
      if (!initialize) throw new Error("CanvasKit initializer was not published");
      return initialize({
        locateFile: (name) => new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url).href,
      });
    })().catch((error) => {
      pending = null;
      throw error;
    });
    return pending;
  };
}

/** Renderer-private backing canvas; the host's input element is never replaced. */
export function createCanvasPresentation(
  canvas: HTMLCanvasElement,
  kit: CanvasKit,
  mode: "auto" | "software",
  events: { lost(event: Event): void; restored(): void },
  size: { readonly width: number; readonly height: number } = canvas,
): {
  surface: Surface;
  /** WebGL-backed. A CPU fallback draws everything but meshes (window effects). */
  gpu: boolean;
  present(): void;
  /** A TIME_ELAPSED timer over this backing's WebGL2 context (gpu-frame-timer.ts),
   * made on first call and disposed with the presentation; null without
   * WebGL2 or `EXT_disjoint_timer_query_webgl2`. */
  gpuTimer(
    deliver: (key: number, ms: number) => void,
    log?: (line: string) => void,
  ): GpuFrameTimer | null;
  dispose(): void;
} {
  const output = canvas.getContext("2d");
  if (!output) throw new Error("Canvas host requires an available presentation context");
  const makeBacking = () => {
    const backing = canvas.ownerDocument.createElement("canvas");
    backing.width = size.width;
    backing.height = size.height;
    return backing;
  };
  let backing = makeBacking();
  let handle = 0;
  let context: GrDirectContext | null = null;
  let surface: Surface | null = null;
  const releaseGpu = () => {
    try {
      context?.delete();
    } finally {
      context = null;
      if (handle > 0) kit.deleteContext(handle);
      handle = 0;
    }
  };
  if (mode === "auto") {
    try {
      handle = kit.GetWebGLContext(backing, { preserveDrawingBuffer: 1 });
      if (handle > 0) context = kit.MakeWebGLContext(handle);
      if (context)
        surface = kit.MakeOnScreenGLSurface(
          context,
          backing.width,
          backing.height,
          kit.ColorSpace.SRGB,
        );
    } catch {
      // Context acquisition and GPU surface creation can both fail. The fresh
      // CPU backing below has never acquired a WebGL context.
    }
    if (!surface) {
      releaseGpu();
      backing = makeBacking();
    }
  }
  if (!surface) surface = kit.MakeSWCanvasSurface(backing);
  if (!surface) {
    releaseGpu();
    throw new Error("Unable to create canvas presentation surface");
  }
  if (context) {
    backing.addEventListener("webglcontextlost", events.lost);
    backing.addEventListener("webglcontextrestored", events.restored);
  }
  let disposed = false;
  const describe = () => {
    const gl = context ? (backing.getContext("webgl2") ?? backing.getContext("webgl")) : null;
    const debug = gl?.getExtension("WEBGL_debug_renderer_info");
    return {
      gpu: context !== null,
      renderer: gl ? String(gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)) : null,
      width: backing.width,
      height: backing.height,
    };
  };
  diagnostics.set(canvas, describe);
  let timer: GpuFrameTimer | null | undefined;
  return {
    surface,
    gpu: context !== null,
    present() {
      if (disposed) return;
      output.clearRect(0, 0, canvas.width, canvas.height);
      output.drawImage(backing, 0, 0, canvas.width, canvas.height);
    },
    gpuTimer(deliver, log) {
      if (timer !== undefined || disposed) return timer ?? null;
      // CanvasKit made this context; asking again returns it, or null when
      // it is WebGL1.
      const gl = context ? backing.getContext("webgl2") : null;
      const ext = gl?.getExtension("EXT_disjoint_timer_query_webgl2");
      timer = gl && ext ? new GpuFrameTimer(gl, ext, deliver, log) : null;
      return timer;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      timer?.dispose();
      if (diagnostics.get(canvas) === describe) diagnostics.delete(canvas);
      backing.removeEventListener("webglcontextlost", events.lost);
      backing.removeEventListener("webglcontextrestored", events.restored);
      try {
        surface.dispose();
      } finally {
        releaseGpu();
      }
    },
  };
}
