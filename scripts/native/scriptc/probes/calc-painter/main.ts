import { readFileSync, writeFileSync } from "node:fs";
import { createStaticNativeSkia } from "../../skia/bindings.ts";
import { nativeYogaEngine } from "../../yoga/engine.ts";
import { CALC_FRAME_OPTIONS, mountCalc } from "../../../../../apps/calc/view.ts";
import { Engine } from "../../../../../apps/calc/engine.ts";
import { Window } from "../../../../../sdk/gui/internal/widgets/window.ts";
import { widgetKernel } from "../../../../../sdk/gui/internal/widget-kernel-access.ts";
import { windowFrameNode } from "../../../../../sdk/gui/internal/window-frame/frame-node.ts";
import { loadCoreFontAssets, WINDOW_TYPOGRAPHY } from "../../../../../sdk/platform/font-assets.ts";
import { EngineSceneLayout } from "../../../../../sdk/platform/renderer/scene-layout-core.ts";
import { RetainedScene } from "../../../../../sdk/platform/renderer/retained-scene.ts";
import { SkiaPainter } from "../../../../../sdk/platform/renderer/skia-painter.ts";
import { SkiaText } from "../../../../../sdk/platform/renderer/skia-text.ts";
import { themePalette } from "../../../../../sdk/platform/theme-palette.ts";

const assets = process.argv[2];
const output = process.argv[3];
if (!assets || !output) throw new Error("Expected repository asset root and output PNG path");
const fonts = await loadCoreFontAssets((path) =>
  Promise.resolve(new Uint8Array(readFileSync(`${assets}/${path}`)).buffer),
);
const native = createStaticNativeSkia();
const text = new SkiaText(native.kit, fonts);
const painter = new SkiaPainter(native.kit, text, themePalette("light"));
const root = new Window({ frame: CALC_FRAME_OPTIONS });
const engine = new Engine();
mountCalc(root, engine);

// This stage renders the actual detached initial view; mounted input is separate.
if (engine.display.get() !== "0") throw new Error("Unexpected initial Calc display");
const scene = new RetainedScene(widgetKernel(windowFrameNode(root)).snapshot());
const layout = new EngineSceneLayout(nativeYogaEngine);
const surface = native.kit.MakeSurface(320, 480);
if (!surface) throw new Error("Could not create native Calc surface");
try {
  layout.flush(scene, {
    metrics: {
      viewportWidth: 320,
      viewportHeight: 480,
      containingWidth: 320,
      containingHeight: 480,
      fontSize: 14,
      characterWidth: 7,
      safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
    },
    typography: WINDOW_TYPOGRAPHY,
    measureText: (value, style, width, styled, wrap) =>
      text.measure(value, style, width, styled ? { state: styled } : null, wrap),
  });
  const canvas = surface.getCanvas();
  canvas.clear(native.kit.Color(255, 255, 255, 1));
  painter.paint(canvas, scene, layout);
  surface.flush();
  let buttons = 0;
  scene.walk((node) => {
    if (node.kind === "button") buttons++;
  });
  const image = surface.makeImageSnapshot();
  try {
    const bytes = image.encodeToBytes();
    if (!bytes) throw new Error("Could not encode native Calc scene");
    writeFileSync(output, bytes);
    console.log("Calc", engine.display.get(), "buttons", buttons, "PNG", bytes.length);
  } finally {
    image.delete();
  }
} finally {
  surface.dispose();
  painter.dispose();
  layout.dispose();
  scene.dispose();
  root.dispose();
  text.dispose();
  native.dispose();
}
