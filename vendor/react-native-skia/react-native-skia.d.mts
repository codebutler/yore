import type { CanvasKit, Surface } from "./declarations/dependencies/canvaskit/index.cjs";
import type { Skia, SkSurface } from "./declarations/skia/types/index.js";
export * from "./declarations/skia/types/index.js";
export declare const JsiSkApi: (CanvasKit: CanvasKit) => Skia;
/** Actual maintained class; host-owned CanvasKit surface enters the shared direct API here. */
export declare const JsiSkSurface: new (CanvasKit: CanvasKit, ref: Surface) => SkSurface;
