// Browser/Bun composition. The shared scene layout does not import a Wasm loader.
import { EngineSceneLayout } from "./scene-layout-core.ts";
import { wasmYogaEngine } from "./yoga-wasm-engine.ts";
export { textFieldLineStyle } from "./scene-layout-core.ts";
export type {
  SceneLayoutEnvironment,
  SceneLayoutChanges,
  LaidOutScene,
  LaidOutNode,
  InlineParagraphGeometry,
} from "./scene-layout-core.ts";

export class SceneLayout extends EngineSceneLayout {
  constructor() {
    super(wasmYogaEngine);
  }
}
