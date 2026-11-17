import { writeFileSync } from "node:fs";
import { createStaticNativeSkia } from "../../skia/bindings.ts";
import { nativeYogaEngine } from "../../yoga/engine.ts";
import { EngineSceneLayout } from "../../../../../sdk/platform/renderer/scene-layout-core.ts";
import { RetainedScene } from "../../../../../sdk/platform/renderer/retained-scene.ts";
import { SkiaPainter } from "../../../../../sdk/platform/renderer/skia-painter.ts";
import { SkiaText } from "../../../../../sdk/platform/renderer/skia-text.ts";
import { themePalette } from "../../../../../sdk/platform/theme-palette.ts";
import type { RenderSnapshot, WidgetId } from "../../../../../sdk/platform/renderer/types.ts";
const id = 1 as WidgetId;
const snapshot: RenderSnapshot = {
  id,
  kind: "box",
  state: {
    layout: { width: { unit: "px", value: 180 }, height: { unit: "px", value: 90 } },
    paint: { background: { rgb: [40, 70, 140], opacity: 1 } },
    content: {},
    control: {},
    semantics: {},
    interactions: {},
  },
  children: [],
};
const native = createStaticNativeSkia();
const text = new SkiaText(native.kit, {});
const painter = new SkiaPainter(native.kit, text, themePalette("light"));
const scene = new RetainedScene(snapshot);
const layout = new EngineSceneLayout(nativeYogaEngine);
const surface = native.kit.MakeSurface(240, 160);
if (!surface) throw new Error("Could not create native Skia surface");
try {
  layout.flush(scene, {
    metrics: {
      viewportWidth: 240,
      viewportHeight: 160,
      containingWidth: 240,
      containingHeight: 160,
      fontSize: 16,
      characterWidth: 8,
      safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
    },
    typography: { family: "ui", size: 16 },
    measureText() {
      throw new Error("No text in this scene");
    },
  });
  const canvas = surface.getCanvas();
  canvas.clear(native.kit.Color(255, 255, 255, 1));
  painter.paint(canvas, scene, layout);
  surface.flush();
  const image = surface.makeImageSnapshot();
  try {
    const bytes = image.encodeToBytes();
    if (!bytes) throw new Error("Could not encode native scene");
    writeFileSync(process.argv[2] ?? "scene.png", bytes);
    console.log("painted", layout.get(id).rect.width, layout.get(id).rect.height, bytes.length);
  } finally {
    image.delete();
  }
} finally {
  surface.dispose();
  painter.dispose();
  layout.dispose();
  scene.dispose();
  text.dispose();
  native.dispose();
}
