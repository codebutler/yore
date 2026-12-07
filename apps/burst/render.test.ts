import { expect, test } from "bun:test";
import { drawSelection, renderDoc, renderObject, sceneColor } from "./render.ts";
import { createVectorSurface } from "./vector-surface.ts";
import { createPolygon, newDoc } from "./model.ts";
import type { BurstDoc, BurstObj } from "./burst-types.ts";

test("a document colour reaches the scene as a live Color, not a frozen hex", () => {
  expect(String(sceneColor("accent"))).toBe("accent");
  expect(sceneColor("accent").isTheme).toBe(true);
  expect(String(sceneColor("window"))).toBe("window");
  expect(String(sceneColor("#336699/#88aadd"))).toBe("#336699/#88aadd");
  expect(String(sceneColor("#123456"))).toBe("#123456");
  // Not a colour value (`none`): paints nothing.
  expect(sceneColor("none").opacity).toBe(0);
});

test("fills, strokes, effects and the background keep their theme colours", () => {
  const doc = {
    width: 100,
    height: 100,
    bg: "background",
    layers: [
      {
        visible: true,
        objects: [
          {
            id: 1,
            kind: "rect",
            x: 0,
            y: 0,
            w: 10,
            h: 10,
            fill: { type: "solid", color: "accent" },
            stroke: { color: "#000000/#ffffff", width: 2 },
            effects: [{ type: "shadow", color: "danger", blur: 2, dx: 1, dy: 1 }],
          },
        ],
      },
    ],
  } as unknown as BurstDoc;
  const surface = createVectorSurface();
  renderDoc(surface, doc);
  const [bg, rect] = surface.content.nodes as unknown as Array<Record<string, unknown>>;
  const text = (paint: unknown) => String((paint as { color: unknown }).color);
  expect(text(bg.paint)).toBe("background");
  expect(text(rect.paint)).toBe("accent");
  expect(text(rect.stroke)).toBe("#000000/#ffffff");
  expect(text((rect.effects as unknown[])[0])).toBe("danger");
});

test("a text object is drawn from its box: its top, and the edge or centre its alignment names", () => {
  const text = (align: "left" | "center" | "right") =>
    renderObject({
      id: 7,
      kind: "text",
      x: 40,
      y: 100,
      w: 80,
      h: 18,
      text: "Hello",
      font: "VT323, monospace",
      size: 18,
      align,
    } as BurstObj);
  // The canvas measures a "line-top" text's box at its own x/y, so the box a
  // commit stores (x, y, w, h) draws back in the same place: no drift.
  expect(text("left")).toMatchObject({ kind: "text", x: 40, y: 100, verticalOrigin: "line-top" });
  expect(text("center")).toMatchObject({ x: 80, y: 100 });
  expect(text("right")).toMatchObject({ x: 120, y: 100 });
});

test("bevel, inner shadow, contrast, disabled effects, polygons and guides render cleanly", () => {
  const doc = newDoc(64, 64);
  const star = createPolygon(doc, 8, 8, 40, 40, 5, true, 0.45);
  star.effects = [
    { type: "bevel", mode: "inner", depth: 4, soft: 2, angle: 135 },
    { type: "shadow", color: "#000000", blur: 2, dx: 1, dy: 1, inner: true },
    { type: "blur", amount: 3, enabled: false },
    { type: "adjust", brightness: 1, contrast: 1.2, saturation: 1 },
  ];
  const node = renderObject(star);
  expect(node).toMatchObject({
    kind: "path",
    closed: true,
    effects: [
      { type: "bevel", mode: "inner", depth: 4, soft: 2, angle: 135 },
      { type: "shadow", blur: 2, dx: 1, dy: 1, inner: true },
      { type: "adjust", brightness: 1, contrast: 1.2, saturation: 1 },
    ],
  });

  const surface = createVectorSurface();
  drawSelection(surface, doc, [], null, 4, null, [{ axis: "x", at: 32, from: 0, to: 64 }], true);
  // Overlay contains pixel grid lines + the magenta guide line.
  expect(surface.overlay.nodes.length).toBeGreaterThan(100);
  expect(
    surface.overlay.nodes.some(
      (n) =>
        n.kind === "line" && n.x1 === 32 && n.x2 === 32 && String(n.stroke?.color) === "#ff2e93",
    ),
  ).toBe(true);
});
