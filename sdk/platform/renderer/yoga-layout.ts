// Browser/Bun entry point. The shared layout implementation does not load Wasm.
import { EngineLayoutBox, layoutBoxLiveCount } from "./yoga-layout-core.ts";
import { wasmYogaEngine } from "./yoga-wasm-engine.ts";
export { resolveLayoutLength, type LayoutMetrics } from "./yoga-layout-core.ts";

export class YogaLayoutBox extends EngineLayoutBox {
  static get liveCount(): number {
    return layoutBoxLiveCount();
  }
  constructor() {
    super(wasmYogaEngine);
  }
}
