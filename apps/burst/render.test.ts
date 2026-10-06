import { expect, test } from "bun:test";
import { renderDoc, sceneColor } from "./render.ts";
import { createVectorSurface } from "./vector-surface.ts";
import type { BurstDoc } from "./burst-types.ts";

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
