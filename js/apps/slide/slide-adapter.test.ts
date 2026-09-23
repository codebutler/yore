import { parseStack } from "./model.ts";
import { describe, expect, test } from "bun:test";
import {
  createSlideItemsOf,
  parseSlideObjectSurfaceId,
  slideDesignSurfaceEnabled,
  slideAuthorKeyCommand,
  slideModelSelectionId,
  slideObjectSurfaceId,
  isAllowedImageSource,
  isAllowedShapeColor,
  mapSlideDocument,
  mapSlideObject,
  mapSlideState,
} from "./slide-adapter.ts";
import type { SlideObj, SlideStack } from "./slide-types.ts";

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

test("duplicate and missing object ids keep distinct stable surface keys", () => {
  const duplicate: SlideStack = {
    version: 2,
    width: 100,
    height: 80,
    current: 0,
    backgrounds: [{ id: "bg", objects: [] }],
    cards: [
      {
        id: "c",
        bgId: "bg",
        transition: "none",
        objects: [
          { kind: "text", x: 0, y: 0, w: 10, h: 10, content: "A" } as SlideObj,
          { id: "object", kind: "text", x: 0, y: 0, w: 10, h: 10, content: "A" },
          {
            id: "bad",
            kind: "image",
            x: 0,
            y: 0,
            w: 1,
            h: 1,
            src: "https://example.com/x.png",
          },
          { id: "t", kind: "text", x: 4, y: 4, w: 10, h: 10, content: "B" },
        ],
      },
    ],
  };
  const itemsOf = createSlideItemsOf();
  const first = itemsOf(duplicate, "card").filter((item) => item.kind === "object");
  const again = itemsOf(duplicate, "card").filter((item) => item.kind === "object");
  expect(first.map((item) => item.id)).toEqual([
    slideObjectSurfaceId("card", 0, "object"),
    slideObjectSurfaceId("card", 1, "object"),
    slideObjectSurfaceId("card", 3, "t"),
  ]);
  expect(new Set(first.map((item) => item.id)).size).toBe(3);
  expect(first[0]).not.toBe(first[1]);
  expect(again[0]).toBe(first[0]);
  expect(again[1]).toBe(first[1]);
  expect(parseSlideObjectSurfaceId(first[1].id)).toEqual({
    layer: "card",
    index: 1,
    objectId: "object",
  });
  expect(parseSlideObjectSurfaceId("t")).toBeNull();
});

test("author items preserve identity across unchanged mutable-model syncs", () => {
  const stack = parseStack(
    JSON.stringify({
      version: 2,
      width: 640,
      height: 400,
      backgrounds: [{ id: "bg", objects: [] }],
      cards: [
        {
          id: "c",
          bgId: "bg",
          objects: [{ id: "t", kind: "text", x: 20, y: 20, w: 100, h: 30, content: "Hello" }],
        },
      ],
      current: 0,
    }),
  );
  const itemsOf = createSlideItemsOf();
  const first = itemsOf(stack, "card");
  const next = itemsOf(stack, "card");
  expect(next.every((item, index) => item === first[index])).toBe(true);
  stack.cards[0].objects[0].x += 10;
  const moved = itemsOf(stack, "card");
  expect(moved[0]).toBe(first[0]);
  expect(moved[1]).toBe(first[1]);
  expect(moved[2]).not.toBe(first[2]);
  expect(itemsOf(stack, "background")[2].selectable).toBe(false);
});

test("locking a read-only peer freezes objects without remounting the paint layer", () => {
  const stack = parseStack(
    JSON.stringify({
      version: 2,
      width: 640,
      height: 400,
      backgrounds: [{ id: "bg", objects: [] }],
      cards: [
        {
          id: "c",
          bgId: "bg",
          paint: "data:image/png;base64,AA==",
          objects: [{ id: "t", kind: "text", x: 20, y: 20, w: 100, h: 30, content: "Hello" }],
        },
      ],
      current: 0,
    }),
  );
  const itemsOf = createSlideItemsOf();
  const open = itemsOf(stack, "card");
  const locked = itemsOf(stack, "card", { locked: true });
  const again = itemsOf(stack, "card", { locked: true });
  const object = (items: readonly { kind: string; locked?: boolean }[]) =>
    items.find((item) => item.kind === "object");
  const paint = (items: readonly { kind: string; layer?: string }[]) =>
    items.find((item) => item.kind === "paint" && item.layer === "card");
  expect(object(open)?.locked).toBeUndefined();
  expect(object(locked)?.locked).toBe(true);
  expect(object(locked)).not.toBe(object(open));
  expect(object(again)).toBe(object(locked));
  expect(paint(locked)).toBe(paint(open));
  const unlocked = itemsOf(stack, "card");
  expect(object(unlocked)?.locked).toBeUndefined();
  expect(paint(unlocked)).toBe(paint(open));
});

test("a finished stroke keeps the paint item and publishes the new bitmap", () => {
  const base: SlideStack = { ...stack, current: 0 };
  const itemsOf = createSlideItemsOf();
  const before = itemsOf(base, "card");
  const cardPaint = before.find((item) => item.kind === "paint" && item.layer === "card");
  const backgroundPaint = before.find(
    (item) => item.kind === "paint" && item.layer === "background",
  );
  expect(cardPaint?.paint).toBe("data:image/png;base64,AA==");
  const stroked: SlideStack = {
    ...base,
    cards: [{ ...base.cards[0], paint: "data:image/png;base64,BB==" }, ...base.cards.slice(1)],
  };
  const after = itemsOf(stroked, "card");
  const nextCard = after.find((item) => item.kind === "paint" && item.layer === "card");
  const nextBackground = after.find((item) => item.kind === "paint" && item.layer === "background");
  expect(nextCard).toBe(cardPaint);
  expect(nextCard?.paint).toBe("data:image/png;base64,BB==");
  expect(nextBackground).toBe(backgroundPaint);
  expect(nextBackground?.paint).toBe("data:image/png;base64,AA==");
});

test("an out-of-range current keeps paint and objects on the same card", () => {
  const past: SlideStack = {
    ...stack,
    current: 9,
    cards: [stack.cards[0], { ...stack.cards[1], paint: "data:image/png;base64,CC==" }],
  };
  const items = createSlideItemsOf()(past, "card");
  const cardPaint = items.find((item) => item.kind === "paint" && item.layer === "card");
  const objects = items.filter((item) => item.kind === "object" && item.layer === "card");
  expect(cardPaint?.paint).toBe("data:image/png;base64,CC==");
  expect(objects.map((item) => parseSlideObjectSurfaceId(item.id)?.objectId)).toEqual(["image"]);
  expect(items.some((item) => item.id.includes(":text"))).toBe(false);
});

test("play selection is the model id inside a surface key", () => {
  expect(slideModelSelectionId(slideObjectSurfaceId("card", 0, "text"))).toBe("text");
  expect(slideModelSelectionId("paint:card:card-one")).toBeNull();
  expect(slideModelSelectionId(null)).toBeNull();
});

test("DesignSurface is the default author view; only the exact opt-out disables it", () => {
  for (const value of [null, "", "1", "true"]) expect(slideDesignSurfaceEnabled(value)).toBe(true);
  expect(slideDesignSurfaceEnabled("0")).toBe(false);
});

describe("author keyboard commands", () => {
  const key = (key: string, mods: Partial<Parameters<typeof slideAuthorKeyCommand>[0]> = {}) =>
    slideAuthorKeyCommand({
      key,
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
      inText: false,
      ...mods,
    });
  test("history chords on either platform modifier", () => {
    expect(key("z", { ctrl: true })).toEqual({ type: "undo" });
    expect(key("Z", { meta: true, shift: true })).toEqual({ type: "redo" });
    expect(key("y", { ctrl: true })).toEqual({ type: "redo" });
    expect(key("z")).toBeNull();
  });
  test("delete and arrows follow the geometry leaf's nudge rules", () => {
    expect(key("Delete")).toEqual({ type: "delete" });
    expect(key("Backspace")).toEqual({ type: "delete" });
    expect(key("ArrowLeft")).toEqual({ type: "nudge", dx: -1, dy: 0, resize: false, fine: false });
    expect(key("ArrowDown", { shift: true, ctrl: true })).toEqual({
      type: "nudge",
      dx: 0,
      dy: 1,
      resize: true,
      fine: true,
    });
  });
  test("typing, local controls and unrelated chords are never taken", () => {
    expect(key("Backspace", { inText: true })).toBeNull();
    expect(key("z", { ctrl: true, inText: true })).toBeNull();
    expect(key("ArrowRight", { inLocalControl: true })).toBeNull();
    expect(key("ArrowRight", { alt: true })).toBeNull();
    expect(key("ArrowRight", { meta: true })).toBeNull();
    expect(key("Delete", { ctrl: true })).toBeNull();
    expect(key("a")).toBeNull();
  });
});
