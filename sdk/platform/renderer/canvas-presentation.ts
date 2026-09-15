import type { CanvasKit, GrDirectContext, Surface } from "../../../vendor/canvaskit/canvaskit.cjs";

/** Renderer-private backing canvas; the host's input element is never replaced. */
export function createCanvasPresentation(
  canvas: HTMLCanvasElement,
  kit: CanvasKit,
  mode: "auto" | "software",
  events: { lost(event: Event): void; restored(): void },
): { surface: Surface; present(): void; dispose(): void } {
  const output = canvas.getContext("2d");
  if (!output) throw new Error("Canvas host requires an available presentation context");
  const makeBacking = () => {
    const backing = canvas.ownerDocument.createElement("canvas");
    backing.width = canvas.width;
    backing.height = canvas.height;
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
  return {
    surface,
    present() {
      if (disposed) return;
      output.clearRect(0, 0, canvas.width, canvas.height);
      output.drawImage(backing, 0, 0);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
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
