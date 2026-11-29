import {
  EngineSceneLayout,
  type SceneLayoutEnvironment,
} from "../../../../../sdk/platform/renderer/scene-layout-core.ts";
import { RetainedScene } from "../../../../../sdk/platform/renderer/retained-scene.ts";
import { layoutBoxLiveCount } from "../../../../../sdk/platform/renderer/yoga-layout-core.ts";
import type { LayoutYogaEngine } from "../../../../../sdk/platform/renderer/yoga-engine.ts";
import type { RenderSnapshot, WidgetId } from "../../../../../sdk/platform/renderer/types.ts";

/** Real retained-scene layout, shared by the native and Wasm composition roots. */
export function runSceneScenario(engine: LayoutYogaEngine): void {
  const baseline = layoutBoxLiveCount();
  const rootId = 1 as WidgetId,
    firstId = 2 as WidgetId,
    secondId = 3 as WidgetId;
  const first: RenderSnapshot = {
    id: firstId,
    kind: "box",
    state: {
      layout: { width: { unit: "px", value: 50 }, height: { unit: "px", value: 20 } },
      paint: {},
      content: {},
      control: {},
      semantics: {},
      interactions: {},
    },
    children: [],
  };
  const second: RenderSnapshot = {
    id: secondId,
    kind: "box",
    state: {
      layout: { width: { unit: "px", value: 70 }, height: { unit: "px", value: 30 } },
      paint: {},
      content: {},
      control: {},
      semantics: {},
      interactions: {},
    },
    children: [],
  };
  const root: RenderSnapshot = {
    id: rootId,
    kind: "row",
    state: {
      layout: {
        mode: "row",
        align: "start",
        width: { unit: "px", value: 300 },
        height: { unit: "px", value: 100 },
      },
      paint: {},
      content: {},
      control: {},
      semantics: {},
      interactions: {},
    },
    children: [first, second],
  };
  const scene = new RetainedScene(root),
    layout = new EngineSceneLayout(engine);
  const environment: SceneLayoutEnvironment = {
    metrics: {
      viewportWidth: 800,
      viewportHeight: 600,
      containingWidth: 800,
      containingHeight: 600,
      fontSize: 16,
      characterWidth: 8,
      safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
    },
    typography: { family: "ui", size: 16 },
    measureText() {
      throw new Error("Geometry-only scenario has no text nodes");
    },
  };
  try {
    layout.flush(scene, environment);
    console.log(
      "row",
      layout.get(firstId).rect.width,
      layout.get(secondId).rect.left,
      layout.get(secondId).rect.height,
    );
    scene.apply([{ type: "children", id: rootId, children: [second, first] }]);
    layout.flush(scene, environment);
    console.log("reorder", layout.get(firstId).rect.left, layout.get(secondId).rect.left);
    scene.apply([{ type: "layout", id: firstId, changes: { width: { unit: "px", value: 90 } } }]);
    layout.flush(scene, environment);
    console.log("resize", layout.get(firstId).rect.width, layout.get(firstId).rect.left);
    scene.apply([{ type: "layout", id: rootId, changes: { mode: "grid", columns: 2 } }]);
    layout.flush(scene, environment);
    console.log("grid", layout.get(secondId).rect.left, layout.get(firstId).rect.left);
  } finally {
    layout.dispose();
    layout.dispose();
    scene.dispose();
  }
  console.log("released", layoutBoxLiveCount() === baseline);
}
