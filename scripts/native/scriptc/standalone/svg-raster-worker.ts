// A Bun-built packaged app's SVG raster worker (build-app.ts bundles it as
// svg-raster-worker.mjs and compiles it into the executable): SVG images
// drawn to pixels off the drawing thread (sdk/platform/svg-raster-thread.ts),
// on the bundle's own Skia library through FFI.
import { serveSvgRaster } from "../../../../sdk/platform/native/skia/svg-raster-worker.ts";
import type {
  SvgRasterReply,
  SvgRasterRequest,
} from "../../../../sdk/platform/svg-raster-thread.ts";
import { userInitiatedThread } from "../../../../sdk/platform/native/macos/thread-qos.ts";
import { nodeWorkerScope } from "../../node-worker.ts";

// The frame that shows an image waits for this thread's answer.
userInitiatedThread();
serveSvgRaster(nodeWorkerScope<SvgRasterRequest, SvgRasterReply>());
