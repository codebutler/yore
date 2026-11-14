import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Button } from "../../gui/internal/widgets/button.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Icon } from "../../gui/internal/widgets/icon.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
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
  const root = new Box().flow("column").w(360).h(240).children(children);
  const surface = requireFixture(
    kit.MakeSurface(360, 240),
    "skia-button-recipes.test.ts:27: expected kit.MakeSurface(360, 240)",
  );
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
  const tool = new Button("Tool").look("tool").w(122);
  const tint = new Button("Tint").tint().w(122);
  const ghost = new Button("Ghost").look("ghost").w(122);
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
  const label = new Button("Tool").look("tool");
  const iconTool = new Button().look("tool").icon("play");
  const selected = new Button("Selected").look("tool").paint({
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
    // The glyph face washes over its clear fill (the same pixels as before).
    expect(host.style(iconTool).paint).toMatchObject({
      background: { rgb: [0, 0, 0], opacity: 0 },
      overlay: { token: "accent", opacity: 0.12 },
      border: { color: { token: "accent", opacity: 0.55 } },
    });
    host.tree.pressed = null;
    host.renderer.pointerLeave(host.tree, 2);
    iconTool.semantics({ pressed: true });
    iconTool.flush();
    // Latched: the face's clear fill stays and the accent wash paints over it.
    expect(host.style(iconTool).paint).toMatchObject({
      background: { rgb: [0, 0, 0], opacity: 0 },
      overlay: { token: "accent", opacity: 0.22 },
    });

    selected.enabled(false).semantics({ selected: true });
    selected.flush();
    expect(host.style(selected).paint.background).toEqual(colorPaint(rgbColor(9, 8, 7)));
  } finally {
    host.dispose();
  }
});

test("disabled Tool direct-icon projection follows exact attached nonempty immediate children", () => {
  const icon = new Icon("play");
  const direct = new Button()
    .look("tool")
    .enabled(false)
    .children([icon, new Text("Direct").style("inline")]);
  const nestedIcon = new Icon("play");
  const nested = new Button()
    .look("tool")
    .enabled(false)
    .child(new Box().flow("column").child(nestedIcon));
  const host = fixture([direct, nested]);
  try {
    expect(host.style(direct).paint.background).toEqual({ rgb: [0, 0, 0], opacity: 0 });
    expect(host.style(nested).paint.background).toEqual({ token: "button" });
    nested.background(rgbColor(1, 2, 3)).flush();
    expect(host.style(nested).paint.background).toEqual(colorPaint(rgbColor(1, 2, 3)));

    direct.background(rgbColor(4, 5, 6)).flush();
    expect(host.style(direct).paint.background).toEqual({ rgb: [0, 0, 0], opacity: 0 });
    icon.name("").flush();
    expect(host.style(direct).paint.background).toEqual(colorPaint(rgbColor(4, 5, 6)));
    icon.name("play").flush();
    expect(host.style(direct).paint.background).toEqual({ rgb: [0, 0, 0], opacity: 0 });
    direct.remove(icon);
    direct.flush();
    expect(host.style(direct).paint.background).toEqual(colorPaint(rgbColor(4, 5, 6)));
    direct.insert(icon, 0);
    direct.flush();
    expect(host.style(direct).paint.background).toEqual({ rgb: [0, 0, 0], opacity: 0 });

    direct.paint({ states: { selected: { background: colorPaint(rgbColor(7, 8, 9)) } } });
    direct.semantics({ selected: true }).flush();
    expect(host.style(direct).paint.background).toEqual(colorPaint(rgbColor(7, 8, 9)));
  } finally {
    host.dispose();
  }
});

test("an icon tool button holds down while its menu is open, as the DOM's rule does", () => {
  const iconTool = new Button().look("tool").icon("play");
  const host = fixture([iconTool]);
  try {
    iconTool.semantics({ hasPopup: "menu", expanded: false });
    iconTool.flush();
    expect(host.style(iconTool).paint.background).toEqual({ rgb: [0, 0, 0], opacity: 0 });
    iconTool.semantics({ hasPopup: "menu", expanded: true });
    iconTool.flush();
    expect(host.style(iconTool).paint).toMatchObject({
      background: { token: "accent", opacity: 0.22 },
      border: { color: { token: "accent", opacity: 0.7 } },
    });
  } finally {
    host.dispose();
  }
});
