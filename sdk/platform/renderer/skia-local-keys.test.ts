import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { mountView } from "../../gui/view.ts";
import { ToolPalette } from "../../gui/internal/widgets/tool-palette.ts";
import type { Widget } from "../../gui/internal/widgets/widget.ts";
import { Window, windowSystem } from "../../gui/internal/widgets/window.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

test("a focused tool-palette cell keeps its own keys but lets a plain command chord through", () => {
  const surface = kit.MakeSurface(160, 104)!;
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const root = new Window({
    frame: { name: "palette-keys", noTitlebar: true, noResize: true, width: 160, height: 104 },
  });
  const palette = new ToolPalette<string>()
    .groups([
      {
        items: [
          { id: "pencil", icon: "pencil", label: "Pencil" },
          { id: "brush", icon: "paint-brush", label: "Brush" },
        ],
      },
    ])
    .value("pencil")
    .onPick(() => {});
  root.child(palette);
  const invoked: string[] = [];
  root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 160,
        viewportHeight: 104,
        containingWidth: 160,
        containingHeight: 104,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const view = mountView(root, (cx) => {
    cx.action("pick-o", () => invoked.push("o"));
    cx.action("delete", () => invoked.push("delete"));
    cx.action("right", () => invoked.push("right"));
    cx.bindKeys({ o: "pick-o", delete: "delete", arrowright: "right" });
    return { root };
  });
  try {
    windowSystem(root).selectInputLead(true);
    windowSystem(root).reveal(false);
    const cell = palette.childNodes[0].childNodes[0].childNodes[0] as unknown as Widget;
    cell.focus();
    const tree = renderer.tree(windowSystem(root).frameId());
    renderer.key(tree, "o");
    renderer.key(tree, "Delete");
    expect(invoked).toEqual(["o", "delete"]);
    // The palette's own roving key is the palette's, not the window's.
    renderer.key(tree, "ArrowRight");
    expect(invoked).toEqual(["o", "delete"]);
  } finally {
    view.dispose();
    text.dispose();
    surface.dispose();
  }
});
