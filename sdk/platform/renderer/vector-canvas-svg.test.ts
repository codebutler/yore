import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Color } from "../../std/color.ts";
import { resolveThemeColor, themePalette } from "../theme-palette.ts";
import type { ThemeColor } from "./types.ts";
import type { VectorCanvasState } from "./vector-canvas-contract.ts";
import {
  isSafeVectorCanvasImageSource,
  vectorCanvasSvg,
  vectorGeometryBounds,
  vectorSvgLayer,
  vectorTextStyleIssue,
} from "./vector-canvas-svg.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

/** The fixture scene, its colours spelled as `Color.parse` text. */
function scene(): VectorCanvasState {
  const revive = (value: unknown, key = ""): unknown => {
    if (key === "color" && typeof value === "string") return Color.parse(value);
    if (Array.isArray(value)) return value.map((item) => revive(item));
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, revive(v, k)]));
    return value;
  };
  return revive(JSON.parse(fixture("vector-canvas-scene.json"))) as VectorCanvasState;
}

const palette = themePalette("light");
const resolve = (color: ThemeColor) =>
  resolveThemeColor(color, palette, palette.foreground, "light");

test("the SVG export matches what the DOM renderer exported before it was shared", () => {
  // `fixtures/vector-canvas-export.svg` is origin/main's `exportSvg()` of the
  // fixture scene (browser XMLSerializer, light mode, the blue accent), with
  // one deliberate change: an image's link is `xlink:href` rather than the
  // serializer's `xmlns:ns1`/`ns1:href` alias of the same namespace.
  expect(vectorCanvasSvg(scene(), resolve)).toBe(fixture("vector-canvas-export.svg").trimEnd());
});

test("the export writes theme colours as they paint in the mode asked for", () => {
  const state: VectorCanvasState = {
    width: 10,
    height: 10,
    overlay: [],
    content: [
      {
        kind: "rectangle",
        x: 0,
        y: 0,
        width: 4,
        height: 4,
        paint: { type: "solid", color: Color.accent },
      },
    ],
  };
  const dark = themePalette("dark");
  const svg = vectorCanvasSvg(state, (color) =>
    resolveThemeColor(color, dark, dark.foreground, "dark"),
  );
  const [r, g, b] = dark.accent.rgb;
  expect(svg).toContain(`fill="rgb(${String(r)}, ${String(g)}, ${String(b)})"`);
});

test("a live layer keeps theme colours as retained paint and fixed ones as attributes", () => {
  const layer = vectorSvgLayer({ width: 20, height: 10 }, [
    {
      kind: "rectangle",
      key: "a",
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      paint: { type: "solid", color: Color.accent },
    },
    {
      kind: "ellipse",
      cx: 1,
      cy: 1,
      radiusX: 1,
      radiusY: 1,
      hit: { key: "nw", kind: "handle" },
      paint: { type: "solid", color: Color.hex("#102030") },
    },
  ]);
  expect([...layer.attributes]).toEqual([
    ["tabindex", "-1"],
    ["width", "20"],
    ["height", "10"],
    ["viewBox", "0 0 20 10"],
  ]);
  const [defs, rect, ellipse] = layer.children;
  expect(typeof defs !== "string" && defs.tag).toBe("defs");
  if (typeof rect === "string" || typeof ellipse === "string") throw new Error("elements expected");
  expect(rect.key).toBe("a");
  expect(rect.attributes.has("fill")).toBe(false);
  expect(rect.colors.get("fill")).toEqual({ token: "accent", opacity: 1 });
  expect(ellipse.attributes.get("fill")).toBe("#102030");
  expect(ellipse.hit).toEqual({ key: "nw", kind: "handle" });
});

test("styled text ranges become tspans; plain text is unchanged", () => {
  const state: VectorCanvasState = {
    width: 100,
    height: 40,
    overlay: [],
    content: [
      {
        kind: "text",
        x: 2,
        y: 3,
        value: "Hi bold\nsoft & <it>",
        fontFamily: "Georgia, serif",
        fontSize: 10,
        styled: {
          text: "Hi bold\nsoft & <it>",
          links: [],
          ranges: [
            { start: 3, end: 10, format: { weight: "bold", underline: true, strike: true } },
            {
              start: 13,
              end: 18,
              format: { italic: true, scale: 1.5, foreground: { rgb: [255, 0, 0], opacity: 1 } },
            },
          ],
        },
      },
    ],
  };
  expect(vectorCanvasSvg(state, resolve)).toContain(
    '<text x="2" y="13" font-family="Georgia, serif" font-size="10">' +
      '<tspan x="2">Hi <tspan font-weight="700" text-decoration="underline line-through">bold</tspan></tspan>' +
      '<tspan x="2" dy="12"><tspan font-weight="700" text-decoration="underline line-through">so</tspan>' +
      'ft <tspan font-style="italic" font-size="15" fill="#ff0000">&amp; &lt;it</tspan>&gt;</tspan></text>',
  );
});

test("vector text refuses run features a drawing cannot carry", () => {
  const base = { text: "x", links: [] };
  expect(vectorTextStyleIssue(undefined)).toBeNull();
  expect(
    vectorTextStyleIssue({ ...base, ranges: [{ start: 0, end: 1, format: { weight: "bold" } }] }),
  ).toBeNull();
  expect(
    vectorTextStyleIssue({ ...base, ranges: [{ start: 0, end: 1, format: { chip: true } }] }),
  ).toBe("backgrounds");
  expect(
    vectorTextStyleIssue({ ...base, ranges: [{ start: 0, end: 1, format: {}, icon: "x" }] }),
  ).toBe("inline icons");
  expect(vectorTextStyleIssue({ text: "x", ranges: [], links: [{ href: "x:" }] })).toBe("links");
});

test("only embedded images are shown", () => {
  expect(isSafeVectorCanvasImageSource("https://evil.invalid/image.png")).toBe(false);
  expect(isSafeVectorCanvasImageSource("data:text/html;base64,PHNjcmlwdD4=")).toBe(false);
  expect(isSafeVectorCanvasImageSource("data:image/png;base64,iVBORw0KGgo=")).toBe(true);
});

test("a run's opacity fades its fill and its outline alike", () => {
  const svg = vectorCanvasSvg(
    {
      width: 10,
      height: 10,
      overlay: [],
      content: [
        {
          kind: "text",
          x: 0,
          y: 0,
          value: "ab",
          fontFamily: "VT323",
          fontSize: 10,
          stroke: { color: Color.hex("#000000"), width: 1 },
          styled: {
            text: "ab",
            links: [],
            ranges: [{ start: 1, end: 2, format: { opacity: 0.4 } }],
          },
        },
      ],
    },
    resolve,
  );
  expect(svg).toContain('a<tspan fill-opacity="0.4" stroke-opacity="0.4">b</tspan>');
});

test("a line-top text puts the font's ascent edge at y", () => {
  const svg = vectorCanvasSvg(
    {
      width: 10,
      height: 10,
      content: [
        {
          kind: "text",
          x: 1,
          y: 2,
          value: "a",
          fontFamily: "VT323",
          fontSize: 18,
          verticalOrigin: "line-top",
        },
      ],
    },
    resolve,
  );
  expect(svg).toContain(
    '<text x="1" y="2" font-family="VT323" font-size="18" dominant-baseline="text-before-edge">a</text>',
  );
});

test("a curved path's box is the curve's extent, not its anchors'", () => {
  // Anchors (0,0) and (100,0); the curve bows up to y = -75 (handles at -100).
  const bounds = vectorGeometryBounds({
    kind: "path",
    points: [
      { x: 0, y: 0, handleOut: [0, -100] },
      { x: 100, y: 0, handleIn: [100, -100] },
    ],
  });
  expect(bounds).toEqual({ x: 0, y: -75, width: 100, height: 75 });
  // Straight rings are their points.
  expect(
    vectorGeometryBounds({
      kind: "path",
      rings: [
        [
          { x: 1, y: 2 },
          { x: 5, y: 9 },
          { x: 3, y: 4 },
        ],
      ],
    }),
  ).toEqual({ x: 1, y: 2, width: 4, height: 7 });
});

test("bevel, inner shadow and contrast emit SVG filter chains", () => {
  const svg = vectorCanvasSvg(
    {
      width: 100,
      height: 100,
      content: [
        {
          kind: "rectangle",
          key: "inner-bevel",
          x: 10,
          y: 10,
          width: 40,
          height: 40,
          paint: { type: "solid", color: Color.hex("#4a90d9") },
          effects: [{ type: "bevel", mode: "inner", depth: 4, soft: 1, angle: 135 }],
        },
        {
          kind: "rectangle",
          key: "outer-bevel",
          x: 50,
          y: 10,
          width: 40,
          height: 40,
          paint: { type: "solid", color: Color.hex("#4a90d9") },
          effects: [{ type: "bevel", mode: "outer", depth: 3, soft: 1 }],
        },
        {
          kind: "rectangle",
          key: "inner-shadow",
          x: 10,
          y: 55,
          width: 40,
          height: 30,
          paint: { type: "solid", color: Color.hex("#4a90d9") },
          effects: [
            { type: "shadow", color: Color.hex("#000000"), blur: 2, dx: 2, dy: 2, inner: true },
            { type: "adjust", brightness: 1, contrast: 1.4, saturation: 1 },
          ],
        },
      ],
    },
    resolve,
  );
  expect(svg).toContain('id="vector-effect-inner-bevel"');
  expect(svg).toContain('operator="atop"');
  expect(svg).toContain('id="vector-effect-outer-bevel"');
  expect(svg).toContain("<feMerge");
  expect(svg).toContain('id="vector-effect-inner-shadow"');
  expect(svg).toContain('operator="out"');
  expect(svg).toContain('intercept="-0.2"');
});
