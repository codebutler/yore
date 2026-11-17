import { required as requireFixture } from "../../std/testing/required.ts";
// A `flow` container under the Skia renderer's layout (scene-layout.ts):
// floats placed against a side, text beside them wrapped (float-wrap.ts),
// full width below them, other boxes narrowed, the container reaching below
// its floats.

import { describe, expect, test } from "bun:test";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { RetainedScene } from "./retained-scene.ts";
import { SceneLayout, type SceneLayoutEnvironment } from "./scene-layout.ts";
import { wrapSegments, type WrapLine } from "./float-wrap.ts";

// Every character 10px wide, every line 20px tall, breaking anywhere.
const lines =
  (length: number) =>
  (width: number, from: number): WrapLine[] => {
    const perLine = Math.max(1, Math.floor(width / 10));
    const out: WrapLine[] = [];
    for (let start = from; start < length; start += perLine)
      out.push({ start, end: Math.min(length, start + perLine), height: 20 });
    return out;
  };

const environment: SceneLayoutEnvironment = {
  metrics: {
    viewportWidth: 800,
    viewportHeight: 800,
    containingWidth: 800,
    containingHeight: 800,
    fontSize: 20,
    characterWidth: 10,
    safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
  },
  typography: { family: "ui", size: 20 },
  measureText: (text, _style, width, _styled, wrap) => {
    const natural = text.length * 10;
    if (width === undefined) return { width: natural, height: 20 };
    const segments = wrapSegments(wrap ?? [], width, text.length, lines(text.length));
    return {
      width: Math.min(width, natural),
      height: segments.reduce((sum, segment) => sum + segment.height, 0),
    };
  },
};

const text = (chars: number) => "x".repeat(chars);

describe("flow layout", () => {
  test("text wraps beside a right float and runs full width below it", () => {
    // 290px of content (300 less padding); a 100×60 float with a 10px left
    // margin (110 wide).
    const float = new Box().w(100).h(60).mL(10).floatSide("right");
    // 45 characters: 18 a line beside the float (180px), 29 below it.
    const beside = new Text().text(text(45)).mB(10);
    const below = new Text().text(text(45));
    const root = new Box().textFlow().w(300).p(5).children([float, beside, below]);
    const scene = new RetainedScene(root.snapshot());
    const layout = new SceneLayout();
    try {
      layout.flush(scene, environment);
      const f = layout.get(float.id).rect;
      expect({ left: f.left, top: f.top, width: f.width, height: f.height }).toEqual({
        left: 195,
        top: 5,
        width: 100,
        height: 60,
      });
      const first = layout.get(beside.id);
      // Lines at 0, 20 and 40 start beside the float: 18 + 18 + 9 chars.
      expect(first.textWrap).toEqual([
        { top: 0, bottom: 60, left: 0, right: 110 },
        { top: 60, bottom: Infinity, left: 0, right: 0 },
      ]);
      expect(first.rect.height).toBe(60);
      const second = layout.get(below.id);
      // Starts at 70 — below the float's 60: no bands, 29 a line.
      expect(second.textWrap).toBeUndefined();
      expect(second.rect.top).toBe(5 + 70);
      expect(second.rect.height).toBe(40);
    } finally {
      layout.dispose();
    }
  });

  test("a paragraph that straddles the float's bottom gets its lines back", () => {
    const float = new Box().w(100).h(50).floatSide("right");
    // Beside: lines at 0, 20, 40 are 20 chars (200px); from 60, 30 chars.
    const paragraph = new Text().text(text(120));
    const root = new Box().textFlow().w(300).children([float, paragraph]);
    const scene = new RetainedScene(root.snapshot());
    const layout = new SceneLayout();
    try {
      layout.flush(scene, environment);
      // 60 chars in three short lines, then 60 in two full ones.
      expect(layout.get(paragraph.id).rect.height).toBe(100);
    } finally {
      layout.dispose();
    }
  });

  test("the container reaches below a float taller than its text", () => {
    const float = new Box().w(100).h(200).floatSide("left");
    const paragraph = new Text().text(text(10));
    const root = new Box().textFlow().w(300).children([float, paragraph]);
    const scene = new RetainedScene(root.snapshot());
    const layout = new SceneLayout();
    try {
      layout.flush(scene, environment);
      expect(layout.get(float.id).rect.left).toBe(0);
      expect(layout.get(paragraph.id).textWrap?.[0]).toMatchObject({ left: 100, right: 0 });
      expect(layout.get(root.id).rect.height).toBe(200);
    } finally {
      layout.dispose();
    }
  });

  test("floats that clear their side stack; a box beside them is narrowed", () => {
    const flag = new Box().w(100).h(40).floatSide("right");
    const map = new Box().w(150).h(40).floatSide("right").clearFloats("right");
    const rule = new Box().h(2).mB(8);
    const paragraph = new Text().text(text(10));
    const root = new Box().textFlow().w(300).children([flag, map, rule, paragraph]);
    const scene = new RetainedScene(root.snapshot());
    const layout = new SceneLayout();
    try {
      layout.flush(scene, environment);
      expect(layout.get(flag.id).rect).toMatchObject({ left: 200, top: 0 });
      expect(layout.get(map.id).rect).toMatchObject({ left: 150, top: 40 });
      // The rule sits beside the flag: 200 wide, not under it.
      expect(layout.get(rule.id).rect).toMatchObject({ left: 0, width: 200 });
      // The paragraph starts at 10, beside the flag, then the wider map.
      expect(layout.get(paragraph.id).textWrap).toEqual([
        { top: 0, bottom: 30, left: 0, right: 100 },
        { top: 30, bottom: 70, left: 0, right: 150 },
        { top: 70, bottom: Infinity, left: 0, right: 0 },
      ]);
    } finally {
      layout.dispose();
    }
  });

  test("many paragraphs beside one float settle in a few passes", () => {
    const float = new Box().w(100).h(400).floatSide("right");
    const paragraphs = Array.from({ length: 14 }, () => new Text().text(text(30)).mB(4));
    const root = new Box()
      .textFlow()
      .w(300)
      .children([float, ...paragraphs]);
    const scene = new RetainedScene(root.snapshot());
    const layout = new SceneLayout();
    try {
      layout.flush(scene, environment);
      // Each is 30 chars: two 20-char lines (40px) while it starts beside
      // the float, one 30-char line (20px) once it starts below it.
      let top = 0;
      for (const [index, paragraph] of paragraphs.entries()) {
        const item = layout.get(paragraph.id);
        expect(item.rect.top).toBe(top);
        expect(item.rect.height).toBe(top < 400 ? 40 : 20);
        top += item.rect.height + 4;
        if (index === 0) expect(item.textWrap).toBeDefined();
      }
      expect(
        layout.get(
          requireFixture(
            paragraphs.at(-1),
            "scene-layout-flow.test.ts:163: expected paragraphs.at(-1)",
          ).id,
        ).textWrap,
      ).toBeUndefined();
    } finally {
      layout.dispose();
    }
  });

  test("a flow without floats is a column", () => {
    const a = new Text().text(text(45)).mB(10);
    const b = new Text().text(text(10));
    const root = new Box().textFlow().w(300).children([a, b]);
    const scene = new RetainedScene(root.snapshot());
    const layout = new SceneLayout();
    try {
      layout.flush(scene, environment);
      expect(layout.get(a.id).rect).toMatchObject({ top: 0, width: 300, height: 40 });
      expect(layout.get(b.id).rect).toMatchObject({ top: 50, height: 20 });
      expect(layout.get(a.id).textWrap).toBeUndefined();
    } finally {
      layout.dispose();
    }
  });
});
