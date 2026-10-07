import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Button } from "../../gui/internal/widgets/button.ts";
import { Column } from "../../gui/internal/widgets/column.ts";
import { GhostButton } from "../../gui/internal/widgets/ghost-button.ts";
import { Icon } from "../../gui/internal/widgets/icon.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { ToolButton } from "../../gui/internal/widgets/tool-button.ts";
import { rgbColor } from "../../gui/internal/widgets/widget.ts";
import type { Widget } from "../../gui/internal/widgets/widget.ts";
import { themePalette } from "../theme-palette.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { colorPaint } from "../../gui/canvas-surface.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const uiFont = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;

function fixture(children: readonly Widget[]) {
  const root = new Column().w(360).h(240).children(children);
  const surface = kit.MakeSurface(360, 240)!;
  const text = new SkiaText(kit, { ui: uiFont, mono: uiFont });
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 360,
        viewportHeight: 240,
        containingWidth: 360,
        containingHeight: 240,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.id);
  return {
    root,
    renderer,
    tree,
    style: (widget: Widget) => {
      tree.flush();
      return tree.layout.get(widget.id);
    },
    dispose: () => {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("Tool, Tint, and Ghost project their portable measured geometry and paint", () => {
  const tool = new ToolButton("Tool").w(122);
  const tint = new Button("Tint").tint().w(122);
  const ghost = new GhostButton("Ghost").w(122);
  const host = fixture([tool, tint, ghost]);
  try {
    expect(host.style(tool)).toMatchObject({
      rect: { width: 122, height: 22 },
      layout: {
        mode: "row",
        inline: true,
        minWidth: { unit: "px", value: 0 },
        padding: { top: 3, right: 10, bottom: 3, left: 10 },
      },
      paint: {
        background: { token: "button" },
        typography: { family: "ui", size: 14, lineHeight: { unit: "px", value: 14 } },
      },
    });
    expect(host.style(tint)).toMatchObject({
      rect: { width: 122, height: 23 },
      layout: {
        minWidth: { unit: "px", value: 0 },
        padding: { top: 4, right: 12, bottom: 4, left: 12 },
      },
      paint: {
        background: { token: "accent", opacity: 0.08 },
        typography: { family: "ui", size: 13, lineHeight: "normal" },
      },
    });
    expect(host.style(ghost)).toMatchObject({
      rect: { width: 122, height: 26 },
      layout: {
        minWidth: { unit: "px", value: 0 },
        padding: { top: 3, right: 12, bottom: 3, left: 12 },
      },
      paint: {
        background: { rgb: [0, 0, 0], opacity: 0 },
        cursor: "pointer",
        typography: { family: "ui", size: 14, lineHeight: { unit: "px", value: 18 } },
      },
    });
    expect(host.style(ghost).paint.pointerEvents).toBeUndefined();
    tool.enabled(false);
    tint.enabled(false);
    ghost.enabled(false);
    ghost.flush();
    expect(host.style(tool).paint).toMatchObject({ opacity: 0.4, cursor: "default" });
    expect(host.style(tint).paint).toMatchObject({ opacity: 0.4, cursor: "not-allowed" });
    expect(host.style(ghost).paint).toMatchObject({
      opacity: 0.45,
      cursor: "pointer",
    });
    expect(host.style(ghost).paint.pointerEvents).toBeUndefined();
  } finally {
    host.dispose();
  }
});

test("Tool transient press, semantic press, and authored states retain distinct precedence", () => {
  const label = new ToolButton("Tool");
  const iconTool = new ToolButton().icon("play");
  const selected = new ToolButton("Selected").paint({
    states: { selected: { background: colorPaint(rgbColor(9, 8, 7)) } },
  });
  const host = fixture([label, iconTool, selected]);
  try {
    label.semantics({ selected: true });
    label.flush();
    expect(host.style(label).paint.background).toEqual({ token: "button" });
    label.semantics({ selected: false, pressed: true });
    label.flush();
    expect(host.style(label).paint.background).toEqual({ token: "accent", opacity: 0.22 });
    label.semantics({ pressed: false });
    label.flush();
    const labelRect = host.style(label).rect;
    host.renderer.pointer(host.tree, {
      type: "move",
      x: labelRect.left + labelRect.width / 2,
      y: labelRect.top + labelRect.height / 2,
      pointerId: 1,
    });
    host.tree.pressed = label.id;
    expect(host.style(label).paint.background).toEqual({ token: "accent", opacity: 0.2 });
    host.tree.pressed = null;

    const iconRect = host.style(iconTool).rect;
    host.renderer.pointer(host.tree, {
      type: "move",
      x: iconRect.left + iconRect.width / 2,
      y: iconRect.top + iconRect.height / 2,
      pointerId: 2,
    });
    host.tree.pressed = iconTool.id;
    expect(host.style(iconTool).paint).toMatchObject({
      background: { token: "accent", opacity: 0.12 },
      border: { color: { token: "accent", opacity: 0.55 } },
    });
    host.tree.pressed = null;
    host.renderer.pointerLeave(host.tree, 2);
    iconTool.semantics({ pressed: true });
    iconTool.flush();
    expect(host.style(iconTool).paint.background).toEqual({ rgb: [0, 0, 0], opacity: 0 });

    selected.enabled(false).semantics({ selected: true });
    selected.flush();
    expect(host.style(selected).paint.background).toEqual(colorPaint(rgbColor(9, 8, 7)));
  } finally {
    host.dispose();
  }
});

test("disabled Tool direct-icon projection follows exact attached nonempty immediate children", () => {
  const icon = new Icon("play");
  const direct = new ToolButton()
    .enabled(false)
    .children([icon, new Text("Direct").style("inline")]);
  const nestedIcon = new Icon("play");
  const nested = new ToolButton().enabled(false).child(new Column().child(nestedIcon));
  const host = fixture([direct, nested]);
  try {
    expect(host.style(direct).paint.background).toEqual({ token: "button" });
    expect(host.style(nested).paint.background).toEqual({ token: "button" });
    nested.background(rgbColor(1, 2, 3)).flush();
    expect(host.style(nested).paint.background).toEqual(colorPaint(rgbColor(1, 2, 3)));

    direct.background(rgbColor(4, 5, 6)).flush();
    expect(host.style(direct).paint.background).toEqual({ token: "button" });
    icon.name("").flush();
    expect(host.style(direct).paint.background).toEqual(colorPaint(rgbColor(4, 5, 6)));
    icon.name("play").flush();
    expect(host.style(direct).paint.background).toEqual({ token: "button" });
    direct.remove(icon);
    direct.flush();
    expect(host.style(direct).paint.background).toEqual(colorPaint(rgbColor(4, 5, 6)));
    direct.insert(icon, 0);
    direct.flush();
    expect(host.style(direct).paint.background).toEqual({ token: "button" });

    direct.paint({ states: { selected: { background: colorPaint(rgbColor(7, 8, 9)) } } });
    direct.semantics({ selected: true }).flush();
    expect(host.style(direct).paint.background).toEqual(colorPaint(rgbColor(7, 8, 9)));
  } finally {
    host.dispose();
  }
});
