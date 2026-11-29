import { readEmbeddedAsset } from "../fonts/embedded.ts";
import { createStaticNativeSkia } from "../skia/bindings.ts";
import { nativeYogaEngine } from "../yoga/engine.ts";
import { runCalc } from "./app.ts";
const native = createStaticNativeSkia();
try {
  await runCalc(native, { engine: nativeYogaEngine, threaded: false }, readEmbeddedAsset);
} finally {
  native.dispose();
}
