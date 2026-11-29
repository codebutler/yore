// A paint surface (a Canvas, a Shape) is what its class declares with
// `@wren-paint-surface`, read from its designer metadata, and what its
// widget answers through the toolkit's paint-surface access: never its name.
// Each test uses a widget under another name to show nothing reads one.

import { describe, expect, test } from "bun:test";
import { Canvas, Text } from "../../gui/toolkit.ts";
import { Drawn } from "../../gui/internal/widgets/drawn.ts";
import { paintSurfaceAccess } from "../../gui/internal/widgets/paint-surface.ts";
import type { PictureCommand } from "../../platform/drawing/surfaces.ts";
import { defineClass } from "../bindings/define.ts";
import type { ClassDesc } from "../bindings/define.ts";
import { DESIGNER_CONTROLS } from "../generated/designer/index.ts";
import { Canvas as CanvasDesc } from "../generated/gui/pictures/Canvas.ts";
import { BUILTIN_CONTROLS } from "./controls/registry.ts";
import { paintEventWire, paintSurfaceNames, paintSurfaceOf } from "./paint-surface.ts";
import { required as requireFixture } from "../../std/testing/required.ts";

const designOf = (name: string) =>
  requireFixture(
    DESIGNER_CONTROLS.find((d) => d.widget === name),
    "paint-surface.test.ts:18: expected DESIGNER_CONTROLS.find((d) => d.widget === name)",
  );

/** A Canvas under another name. */
class Sketch extends Canvas {}

/** A widget that paints itself, under another name than any toolkit's. */
class Blot extends Drawn {
  protected override picture(width: number, height: number): PictureCommand[] {
    return [
      { op: "clear", color: `${String(width)}x${String(height)}` } as unknown as PictureCommand,
    ];
  }
}

describe("a paint surface is a declaration, not a name", () => {
  test("a Canvas under another name that declares one is painted like a Canvas; without it, it is not", () => {
    const declared = { ...designOf("Canvas"), widget: "Sketch" };
    const sketch = new Sketch();
    const surface = requireFixture(
      paintSurfaceOf(declared, sketch),
      "paint-surface.test.ts:37: expected paintSurfaceOf(declared, sketch)",
    );
    expect(surface.declared).toEqual({ event: "Paint", painter: "painter", update: "Update" });
    expect(surface.access.backing()).toBeNull();
    sketch.backing(20, 10);
    expect(surface.access.backing()).toEqual({ width: 20, height: 10 });
    // Nothing painted yet: nothing shown.
    expect(surface.access.picture(20, 10)).toBeNull();
    const { paintSurface: _, ...plain } = declared;
    expect(paintSurfaceOf(plain, sketch)).toBeNull();
    // A widget that is no paint surface is none, whatever its metadata says.
    const text = new Text("hi");
    expect(paintSurfaceOf(declared, text)).toBeNull();
    for (const w of [sketch, text]) w.dispose();
  });

  test("a widget under another name that paints itself shows its picture at the size asked", () => {
    const declared = { ...designOf("Shape"), widget: "Blot" };
    const blot = new Blot();
    const surface = requireFixture(
      paintSurfaceOf(declared, blot),
      "paint-surface.test.ts:55: expected paintSurfaceOf(declared, blot)",
    );
    expect(surface.declared).toEqual({});
    expect(surface.access.picture(30, 20)).toEqual([
      { op: "clear", color: "30x20" } as unknown as PictureCommand,
    ]);
    expect(surface.access.backing()).toBeNull();
    const { paintSurface: _, ...plain } = declared;
    expect(paintSurfaceOf(plain, blot)).toBeNull();
    blot.dispose();
  });

  test("the paint event's wire is the class's that declares the event", () => {
    const SketchDesc = defineClass("Sketch", {
      description: "A canvas under another name.",
      module: "kit",
      wire: "kit.Sketch",
      extends: CanvasDesc,
    }) as unknown as ClassDesc;
    expect(paintEventWire(SketchDesc, "Paint")).toBe("gui/pictures.Canvas.onPaint");
    expect(paintEventWire(CanvasDesc as unknown as ClassDesc, "Paint")).toBe(
      "gui/pictures.Canvas.onPaint",
    );
    expect(paintEventWire(SketchDesc, "Splash")).toBeNull();
  });

  test("messages name the controls that declare one, in the order given", () => {
    const sketch = { ...designOf("Canvas"), widget: "Sketch" };
    const blot = { ...designOf("Shape"), widget: "Blot" };
    const lamp = { ...designOf("Spacer"), widget: "Lamp" };
    expect(paintSurfaceNames([lamp, blot, sketch])).toEqual({
      painted: ["Sketch"],
      drawn: ["Blot", "Sketch"],
    });
    expect(paintSurfaceNames(DESIGNER_CONTROLS)).toEqual({
      painted: ["Canvas"],
      drawn: ["Canvas", "Shape"],
    });
  });

  test("every control that declares one is one, and no other control's widget is", () => {
    for (const design of DESIGNER_CONTROLS) {
      if (design.tray) continue;
      const type = BUILTIN_CONTROLS.type(design.widget);
      const built = type.build("design", type.defaultProps("x"));
      try {
        // The widget answers the access exactly when its class declares one.
        expect({
          widget: design.widget,
          surface: paintSurfaceAccess(built.widget) !== null,
        }).toEqual({ widget: design.widget, surface: design.paintSurface !== undefined });
        if (design.paintSurface?.event !== undefined)
          expect(paintEventWire(type.desc, design.paintSurface.event)).not.toBeNull();
      } finally {
        built.dispose();
      }
    }
  });
});
