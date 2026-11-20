// Browser/Bun composition. Native hosts import the core and supply their layout engine.
import { SkiaWidgetRenderer as CoreSkiaWidgetRenderer } from "./skia-renderer-core.ts";
import type { SkiaTree } from "./skia-renderer-core.ts";
import { wasmYogaEngine } from "./yoga-wasm-engine.ts";
import {
  consoleSkiaDegradationSink,
  type SkiaDegradationSink,
} from "./skia-capability-admission.ts";
export * from "./skia-renderer-core.ts";

export class SkiaWidgetRenderer extends CoreSkiaWidgetRenderer {
  constructor(
    keyboardDelivery: "direct" | "broker" = "direct",
    fileDragRoots?: () => readonly SkiaTree[],
    degradations: SkiaDegradationSink = consoleSkiaDegradationSink,
  ) {
    super(
      { engine: wasmYogaEngine, threaded: true },
      keyboardDelivery,
      fileDragRoots,
      degradations,
    );
  }
}
