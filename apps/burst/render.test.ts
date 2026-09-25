import { expect, test } from "bun:test";
import { renderDoc, sceneColor } from "./render.ts";
import { createVectorSurface } from "./vector-surface.ts";
import type { BurstDoc } from "./burst-types.ts";

test("a document colour reaches the scene as a live paint, not a frozen hex", () => {
  expect(sceneColor("accent")).toEqual({ token: "accent", opacity: 1 });
  expect(sceneColor("window")).toEqual({ token: "window" });
  expect(sceneColor("#336699/#88aadd")).toEqual({
    light: { rgb: [0x33, 0x66, 0x99], opacity: 1 },
    dark: { rgb: [0x88, 0xaa, 0xdd], opacity: 1 },
  });
  expect(sceneColor("#123456")).toEqual({ rgb: [0x12, 0x34, 0x56], opacity: 1 });
  // Not a colour value: passed through as the CSS literal it always was.
  expect(sceneColor("none")).toBe("none");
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
  expect(bg.paint).toEqual({ type: "solid", color: { token: "background", opacity: 1 } });
  expect(rect.paint).toEqual({ type: "solid", color: { token: "accent", opacity: 1 } });
  expect((rect.stroke as { color: unknown }).color).toEqual({
    light: { rgb: [0, 0, 0], opacity: 1 },
    dark: { rgb: [255, 255, 255], opacity: 1 },
  });
  expect((rect.effects as Array<{ color: unknown }>)[0].color).toEqual({
    token: "danger",
    opacity: 1,
  });
});
