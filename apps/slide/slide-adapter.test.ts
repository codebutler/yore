import { describe, expect, test } from "bun:test";
import {
  isAllowedImageSource,
  isAllowedShapeColor,
  mapSlideDocument,
  mapSlideObject,
  mapSlideState,
} from "./slide-adapter.ts";
import type { SlideStack } from "./slide-types.ts";

const svg = (source: string) =>
  "data:image/svg+xml;base64," + Buffer.from(source, "utf8").toString("base64");

const stack: SlideStack = {
  version: 2,
  width: 640,
  height: 400,
  current: 1,
  backgrounds: [
    {
      id: "bg-one",
      paint: "data:image/png;base64,AA==",
      objects: [
        {
          id: "bg-text",
          kind: "text",
          x: 3,
          y: 4,
          w: 100,
          h: 20,
          content: "Background",
          rich: [{ text: "Back" }, { text: "ground", b: true }],
        },
      ],
    },
    { id: "bg-two", objects: [] },
  ],
  cards: [
    {
      id: "card-one",
      bgId: "bg-one",
      transition: "wipe",
      paint: "data:image/png;base64,AA==",
      objects: [
        { id: "text", kind: "text", x: 1, y: 2, w: 3, h: 4, content: "Hello" },
        { id: "button", kind: "button", x: 5, y: 6, w: 70, h: 24, label: "Go" },
        {
          id: "shape",
          kind: "shape",
          x: 7,
          y: 8,
          w: 90,
          h: 50,
          shape: "ellipse",
          stroke: "#123456",
          strokeWidth: 3,
          fill: "#abcdef",
        },
      ],
    },
    {
      id: "card-two",
      bgId: "bg-two",
      transition: "iris",
      objects: [
        {
          id: "image",
          kind: "image",
          x: 10,
          y: 11,
          w: 120,
          h: 90,
          src: "data:image/png;base64,AA==",
        },
      ],
    },
  ],
};

describe("Slide adapter", () => {
  test("maps dimensions, order, layers, text runs, and visual fields", () => {
    const document = mapSlideDocument(stack);
    expect(document.width).toBe(640);
    expect(document.height).toBe(400);
    expect(document.backgrounds.map((background) => background.id)).toEqual(["bg-one", "bg-two"]);
    expect(document.cards.map((card) => card.id)).toEqual(["card-one", "card-two"]);
    expect(document.cards[0].backgroundId).toBe("bg-one");
    expect(document.cards[0].transition).toBe("wipe");
    expect(document.cards[0].objects).toMatchObject([
      { id: "text", kind: "text", x: 1, y: 2, width: 3, height: 4, text: "Hello" },
      { id: "button", kind: "button", label: "Go" },
      {
        id: "shape",
        kind: "shape",
        shape: "ellipse",
        stroke: "#123456",
        strokeWidth: 3,
        fill: "#abcdef",
      },
    ]);
    expect(document.backgrounds[0].objects[0]).toMatchObject({
      kind: "text",
      text: "Background",
      runs: [{ text: "Back" }, { text: "ground", bold: true }],
    });
    expect(document.cards[1].objects[0]).toMatchObject({
      kind: "image",
      src: "data:image/png;base64,AA==",
      alt: "",
    });
  });

  test("maps transient state and converts the background layer name", () => {
    expect(
      mapSlideState(stack, {
        layer: "bg",
        mode: "present",
        tool: "paint",
        paintTool: "ellipse",
        paintColor: "#ff00ff",
        paintSize: 5,
        selectedId: "bg-text",
        editable: false,
      }),
    ).toMatchObject({
      card: 1,
      layer: "background",
      mode: "present",
      tool: "paint",
      paintTool: "ellipse",
      paintColor: "#ff00ff",
      paintSize: 5,
      selectedId: "bg-text",
      editable: false,
    });
  });

  test("rejects remote, active, malformed, and external-reference image data", () => {
    expect(isAllowedImageSource("data:image/png;base64,AA==")).toBe(true);
    expect(isAllowedImageSource(svg('<svg><path d="M0 0"/></svg>'))).toBe(true);
    expect(isAllowedImageSource("https://example.com/image.png")).toBe(false);
    expect(isAllowedImageSource("javascript:alert(1)")).toBe(false);
    expect(isAllowedImageSource("data:image/png,not-base64")).toBe(false);
    expect(isAllowedImageSource(svg("<svg><script>alert(1)</script></svg>"))).toBe(false);
    expect(isAllowedImageSource(svg('<svg><image href="https://example.com/x"/></svg>'))).toBe(
      false,
    );

    const unsafe = {
      id: "bad-image",
      kind: "image" as const,
      x: 0,
      y: 0,
      w: 20,
      h: 20,
      src: "https://example.com/x.png",
    };
    expect(mapSlideObject(unsafe)).toBeNull();

    const document = mapSlideDocument({
      ...stack,
      backgrounds: [{ ...stack.backgrounds[0], paint: "https://example.com/background.png" }],
      cards: [{ ...stack.cards[0], paint: svg("<svg><script>alert(1)</script></svg>") }],
    });
    expect(document.backgrounds[0].paint).toBeUndefined();
    expect(document.cards[0].paint).toBeUndefined();
  });

  test("keeps shapes renderable while replacing unsafe colors", () => {
    expect(isAllowedShapeColor("#abc")).toBe(true);
    expect(isAllowedShapeColor("#aabbcc")).toBe(true);
    expect(isAllowedShapeColor("none")).toBe(true);
    expect(isAllowedShapeColor("url(https://example.com/x)")).toBe(false);
    expect(isAllowedShapeColor("red")).toBe(false);

    expect(
      mapSlideObject({
        id: "unsafe-shape",
        kind: "shape",
        x: 1,
        y: 2,
        w: 30,
        h: 40,
        shape: "line",
        stroke: "url(https://example.com/x)",
        strokeWidth: 4,
        fill: "expression(alert(1))",
      }),
    ).toMatchObject({
      kind: "shape",
      shape: "line",
      stroke: "#000000",
      strokeWidth: 4,
      fill: "none",
    });
  });

  test("does not let invalid object kinds disturb valid layer order", () => {
    const document = mapSlideDocument({
      ...stack,
      cards: [
        {
          ...stack.cards[0],
          objects: [
            stack.cards[0].objects[0],
            { id: "unknown", kind: "video", x: 0, y: 0, w: 1, h: 1 },
            stack.cards[0].objects[1],
          ],
        },
      ],
    });
    expect(document.cards[0].objects.map((object) => object.id)).toEqual(["text", "button"]);
  });
});
