// The FancyText semantic value: its SVG markup and a closed vector scene for
// previews. The markup is built as data and serialized as a browser's
// `outerHTML` would write it (attribute order, escaping), with no DOM, so
// every renderer inserts the same bytes.

import { Color } from "../../std/color.ts";
import type { VectorCanvasNode, VectorCanvasState } from "./vector-canvas-contract.ts";

const SVG_NS = "http://www.w3.org/2000/svg";
const DEFAULT_TEXT = "FancyText";

export interface FancyTextStyle {
  readonly id: number;
  readonly family: string;
  readonly name: string;
}

export interface FancyTextRender {
  readonly markup: string;
  readonly preview: VectorCanvasState;
}

/** An SVG element as data: attributes in the order they were set, with the
 * root's inline style serialized after them (where a browser writes it). */
interface SvgNode {
  readonly name: string;
  readonly attrs: [string, string][];
  children: (SvgNode | string)[];
  style?: readonly string[];
}

function setAttr(node: SvgNode, name: string, value: string): void {
  const existing = node.attrs.find(([key]) => key === name);
  if (existing) existing[1] = value;
  else node.attrs.push([name, value]);
}

function makeSvg(width: string | number, height: string | number): SvgNode {
  const svg = svgEl("svg", {
    xmlns: SVG_NS,
    viewBox: `0 0 ${width} ${height}`,
    width: String(width),
    height: String(height),
  });
  svg.style = [
    "display: inline-block",
    "vertical-align: middle",
    "cursor: var(--cursor-pointer)",
    "user-select: none",
  ];
  return svg;
}

function svgEl(name: string, attrs: Record<string, unknown> = {}): SvgNode {
  return {
    name,
    attrs: Object.entries(attrs).map(([key, value]) => [key, String(value)]),
    children: [],
  };
}

const escapeText = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\u00a0/g, "&nbsp;");
const escapeAttr = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\u00a0/g, "&nbsp;");

function serialize(node: SvgNode | string): string {
  if (typeof node === "string") return escapeText(node);
  const attrs = [...node.attrs];
  if (node.style) attrs.push(["style", node.style.map((part) => `${part};`).join(" ")]);
  const open = attrs.map(([key, value]) => ` ${key}="${escapeAttr(value)}"`).join("");
  return `<${node.name}${open}>${node.children.map(serialize).join("")}</${node.name}>`;
}

const elements = (node: SvgNode): SvgNode[] =>
  node.children.filter((child): child is SvgNode => typeof child !== "string");
const textOf = (node: SvgNode): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");

function estimateWidth(text: string, fontSize: number, family: string): number {
  const value = text || DEFAULT_TEXT;
  const factor = /Impact/.test(family)
    ? 0.5
    : /Courier|Mono/.test(family)
      ? 0.62
      : /Times|Georgia|serif/.test(family)
        ? 0.55
        : 0.55;
  return Math.max(160, Math.round(value.length * fontSize * factor) + 40);
}

function solid(text: string, fill: string, stroke: string | null): SvgNode {
  const fontSize = 60;
  const height = 90;
  const family = "Impact, Haettenschweiler, sans-serif";
  const width = estimateWidth(text, fontSize, family);
  const svg = makeSvg(width, height);
  const node = svgEl("text", {
    x: width / 2,
    y: height * 0.72,
    "text-anchor": "middle",
    "font-family": family,
    "font-size": fontSize,
    "font-weight": "900",
    fill,
    stroke,
    "stroke-width": stroke ? 1.5 : 0,
    "paint-order": "stroke",
  });
  node.children = [text || DEFAULT_TEXT];
  svg.children.push(node);
  return svg;
}

function linearGradient(id: string, stops: string[][], direction = "vertical"): SvgNode {
  const gradient = svgEl("linearGradient", {
    id,
    ...(direction === "horizontal"
      ? { x1: 0, y1: 0, x2: 1, y2: 0 }
      : direction === "diagonal"
        ? { x1: 0, y1: 0, x2: 1, y2: 1 }
        : { x1: 0, y1: 0, x2: 0, y2: 1 }),
  });
  for (const [offset, color] of stops)
    gradient.children.push(svgEl("stop", { offset, "stop-color": color }));
  return gradient;
}

function radialGradientNode(id: string, stops: string[][]): SvgNode {
  const gradient = svgEl("radialGradient", { id, cx: "50%", cy: "50%", r: "50%" });
  for (const [offset, color] of stops)
    gradient.children.push(svgEl("stop", { offset, "stop-color": color }));
  return gradient;
}

let gradientSequence = 0;
function nextGradientId(): string {
  return `ft-g-${++gradientSequence}-${Math.random().toString(36).slice(2, 6)}`;
}

function gradientText(
  text: string,
  stops: string[][],
  direction: string,
  outline: string,
): SvgNode {
  const fontSize = 60;
  const height = 90;
  const family = "Impact, Haettenschweiler, sans-serif";
  const width = estimateWidth(text, fontSize, family);
  const svg = makeSvg(width, height);
  const id = nextGradientId();
  const defs = svgEl("defs");
  defs.children.push(
    direction === "radial" ? radialGradientNode(id, stops) : linearGradient(id, stops, direction),
  );
  svg.children.push(defs);
  const node = svgEl("text", {
    x: width / 2,
    y: height * 0.72,
    "text-anchor": "middle",
    "font-family": family,
    "font-size": fontSize,
    "font-weight": "900",
    fill: `url(#${id})`,
    stroke: outline || "none",
    "stroke-width": outline ? 1.2 : 0,
    "paint-order": "stroke",
  });
  node.children = [text || DEFAULT_TEXT];
  svg.children.push(node);
  return svg;
}

function outlineShadow(text: string, fill: string, outline: string, shadowColor: string): SvgNode {
  const fontSize = 60;
  const height = 110;
  const family = "Impact, Haettenschweiler, sans-serif";
  const width = estimateWidth(text, fontSize, family) + 12;
  const svg = makeSvg(width, height);
  const shadow = svgEl("text", {
    x: width / 2 + 5,
    y: height * 0.68 + 5,
    "text-anchor": "middle",
    "font-family": family,
    "font-size": fontSize,
    "font-weight": "900",
    fill: shadowColor,
    opacity: 0.45,
  });
  shadow.children = [text || DEFAULT_TEXT];
  svg.children.push(shadow);
  const front = svgEl("text", {
    x: width / 2,
    y: height * 0.68,
    "text-anchor": "middle",
    "font-family": family,
    "font-size": fontSize,
    "font-weight": "900",
    fill,
    stroke: outline,
    "stroke-width": 4,
    "paint-order": "stroke",
    "stroke-linejoin": "round",
  });
  front.children = [text || DEFAULT_TEXT];
  svg.children.push(front);
  return svg;
}

function extrude3d(text: string, fill: string, sideColor: string, depth = 6): SvgNode {
  const fontSize = 60;
  const height = 110;
  const family = "Impact, Haettenschweiler, sans-serif";
  const width = estimateWidth(text, fontSize, family) + depth + 8;
  const svg = makeSvg(width, height);
  for (let index = depth; index >= 1; index--) {
    const layer = svgEl("text", {
      x: width / 2 + index,
      y: height * 0.68 + index,
      "text-anchor": "middle",
      "font-family": family,
      "font-size": fontSize,
      "font-weight": "900",
      fill: sideColor,
    });
    layer.children = [text || DEFAULT_TEXT];
    svg.children.push(layer);
  }
  const front = svgEl("text", {
    x: width / 2,
    y: height * 0.68,
    "text-anchor": "middle",
    "font-family": family,
    "font-size": fontSize,
    "font-weight": "900",
    fill,
    stroke: "#222",
    "stroke-width": 1.2,
    "paint-order": "stroke",
  });
  front.children = [text || DEFAULT_TEXT];
  svg.children.push(front);
  return svg;
}

let pathSequence = 0;
function nextPathId(): string {
  return `ft-p-${++pathSequence}-${Math.random().toString(36).slice(2, 6)}`;
}

function curvedText(
  text: string,
  pathD: string,
  viewBoxWidth: number,
  viewBoxHeight: number,
  fill: string,
  stroke: string | null,
  fontSize = 42,
): SvgNode {
  const family = "Impact, Haettenschweiler, sans-serif";
  const svg = makeSvg(viewBoxWidth, viewBoxHeight);
  const id = nextPathId();
  const defs = svgEl("defs");
  defs.children.push(svgEl("path", { id, d: pathD, fill: "none" }));
  svg.children.push(defs);
  const textNode = svgEl("text", {
    "font-family": family,
    "font-size": fontSize,
    "font-weight": "900",
    fill,
    stroke: stroke || "none",
    "stroke-width": stroke ? 1.2 : 0,
    "paint-order": "stroke",
  });
  const textPath = svgEl("textPath", {
    href: `#${id}`,
    startOffset: "50%",
    "text-anchor": "middle",
  });
  textPath.children = [text || DEFAULT_TEXT];
  textNode.children.push(textPath);
  svg.children.push(textNode);
  return svg;
}

function curvedAuto(
  text: string,
  pathBuilder: (width: number) => string,
  fixedHeight: number,
  fill: string,
  stroke: string,
  fontSize = 42,
): SvgNode {
  const width = Math.max(200, (text || DEFAULT_TEXT).length * 28 + 60);
  return curvedText(text, pathBuilder(width), width, fixedHeight, fill, stroke, fontSize);
}

const archUpPath = (width: number) => `M 20 ${100} Q ${width / 2} ${-20}, ${width - 20} ${100}`;
const archDownPath = (width: number) => `M 20 ${20}  Q ${width / 2} ${140},  ${width - 20} ${20}`;
const wavePath = (width: number) =>
  `M 20 ${60} Q ${width * 0.25} ${10}, ${width * 0.5} ${60} T ${width - 20} ${60}`;
const slantUpPath = (width: number) => `M 20 ${90} L ${width - 20} ${30}`;
const slantDownPath = (width: number) => `M 20 ${30} L ${width - 20} ${90}`;
const buttonPath = (width: number) => `M 20 ${80} Q ${width / 2} ${20}, ${width - 20} ${80}`;

type StyleRecipe = FancyTextStyle & { readonly render: (text: string) => SvgNode };

const STYLE_RECIPES: readonly StyleRecipe[] = [
  {
    id: 1,
    family: "solid",
    name: "Solid Red",
    render: (text) => solid(text, "#cc1f1f", "#3a0000"),
  },
  {
    id: 2,
    family: "solid",
    name: "Solid Blue",
    render: (text) => solid(text, "#1f5ecc", "#001a3a"),
  },
  {
    id: 3,
    family: "solid",
    name: "Solid Purple",
    render: (text) => solid(text, "#7a1fcc", "#1c003a"),
  },
  {
    id: 4,
    family: "solid",
    name: "Solid Green",
    render: (text) => solid(text, "#1f9c2f", "#003a04"),
  },
  {
    id: 5,
    family: "solid",
    name: "Solid Gold",
    render: (text) => solid(text, "#e0a020", "#3a2400"),
  },
  { id: 6, family: "solid", name: "Solid Black", render: (text) => solid(text, "#111111", null) },
  {
    id: 7,
    family: "gradient",
    name: "Gold→Orange",
    render: (text) =>
      gradientText(
        text,
        [
          ["0%", "#ffe27a"],
          ["100%", "#cc5a00"],
        ],
        "vertical",
        "#5a2200",
      ),
  },
  {
    id: 8,
    family: "gradient",
    name: "Sky→Cyan",
    render: (text) =>
      gradientText(
        text,
        [
          ["0%", "#aee7ff"],
          ["100%", "#0066b3"],
        ],
        "vertical",
        "#002a4a",
      ),
  },
  {
    id: 9,
    family: "gradient",
    name: "Red→Pink",
    render: (text) =>
      gradientText(
        text,
        [
          ["0%", "#c91a1a"],
          ["100%", "#ff9ad0"],
        ],
        "horizontal",
        "#3a0010",
      ),
  },
  {
    id: 10,
    family: "gradient",
    name: "Lime→Yellow",
    render: (text) =>
      gradientText(
        text,
        [
          ["0%", "#1fa01f"],
          ["100%", "#fff700"],
        ],
        "horizontal",
        "#1a3a00",
      ),
  },
  {
    id: 11,
    family: "gradient",
    name: "Purple Glow",
    render: (text) =>
      gradientText(
        text,
        [
          ["0%", "#ffa8f0"],
          ["100%", "#5a1180"],
        ],
        "radial",
        "#1c003a",
      ),
  },
  {
    id: 12,
    family: "gradient",
    name: "Rainbow",
    render: (text) =>
      gradientText(
        text,
        [
          ["0%", "#ff2a2a"],
          ["25%", "#ffaa00"],
          ["50%", "#3ad03a"],
          ["75%", "#1f80ff"],
          ["100%", "#a830ff"],
        ],
        "horizontal",
        "#1a1a1a",
      ),
  },
  {
    id: 13,
    family: "shadow",
    name: "White on Red",
    render: (text) => outlineShadow(text, "#ffffff", "#cc1f1f", "#3a0000"),
  },
  {
    id: 14,
    family: "shadow",
    name: "White on Blue",
    render: (text) => outlineShadow(text, "#ffffff", "#1f5ecc", "#001a3a"),
  },
  {
    id: 15,
    family: "shadow",
    name: "Black + White Outline",
    render: (text) => outlineShadow(text, "#111111", "#ffffff", "#888888"),
  },
  {
    id: 16,
    family: "shadow",
    name: "Yellow Marquee",
    render: (text) => outlineShadow(text, "#ffe600", "#222222", "#000000"),
  },
  {
    id: 17,
    family: "shadow",
    name: "Silver Plate",
    render: (text) => {
      const svg = outlineShadow(text, "url(#ft-silver)", "#333", "#222");
      const id = `ft-silver-${Math.random().toString(36).slice(2, 6)}`;
      let defs = elements(svg).find((child) => child.name === "defs");
      if (!defs) {
        defs = svgEl("defs");
        svg.children.unshift(defs);
      }
      defs.children.push(
        linearGradient(
          id,
          [
            ["0%", "#f0f0f0"],
            ["50%", "#a8a8a8"],
            ["100%", "#f0f0f0"],
          ],
          "vertical",
        ),
      );
      const front = elements(svg).filter((child) => child.name === "text")[1];
      if (front) setAttr(front, "fill", `url(#${id})`);
      return svg;
    },
  },
  {
    id: 18,
    family: "shadow",
    name: "Cyan / Magenta",
    render: (text) => outlineShadow(text, "#33e8ff", "#cc1f9c", "#1a0033"),
  },
  {
    id: 19,
    family: "extrude",
    name: "3D Red",
    render: (text) => extrude3d(text, "#ff4040", "#7a0000", 7),
  },
  {
    id: 20,
    family: "extrude",
    name: "3D Blue",
    render: (text) => extrude3d(text, "#5095ff", "#003070", 7),
  },
  {
    id: 21,
    family: "extrude",
    name: "3D Green",
    render: (text) => extrude3d(text, "#52d960", "#0a4a14", 7),
  },
  {
    id: 22,
    family: "extrude",
    name: "3D Gold",
    render: (text) => extrude3d(text, "#ffd24a", "#7a4a00", 7),
  },
  {
    id: 23,
    family: "extrude",
    name: "3D Black",
    render: (text) => extrude3d(text, "#1c1c1c", "#555555", 7),
  },
  {
    id: 24,
    family: "extrude",
    name: "3D Deep",
    render: (text) => extrude3d(text, "#ffffff", "#3a3a8a", 12),
  },
  {
    id: 25,
    family: "curved",
    name: "Arch Up",
    render: (text) => curvedAuto(text, archUpPath, 130, "#cc1f1f", "#3a0000"),
  },
  {
    id: 26,
    family: "curved",
    name: "Arch Down",
    render: (text) => curvedAuto(text, archDownPath, 160, "#1f5ecc", "#001a3a"),
  },
  {
    id: 27,
    family: "curved",
    name: "Wave",
    render: (text) => curvedAuto(text, wavePath, 110, "#7a1fcc", "#1c003a"),
  },
  {
    id: 28,
    family: "curved",
    name: "Slant Up",
    render: (text) => curvedAuto(text, slantUpPath, 110, "#1f9c2f", "#003a04"),
  },
  {
    id: 29,
    family: "curved",
    name: "Slant Down",
    render: (text) => curvedAuto(text, slantDownPath, 110, "#e0a020", "#3a2400"),
  },
  {
    id: 30,
    family: "curved",
    name: "Button",
    render: (text) => curvedAuto(text, buttonPath, 110, "#111111", "#dddddd"),
  },
];

export const FANCY_TEXT_STYLES: readonly FancyTextStyle[] = STYLE_RECIPES.map(
  ({ id, family, name }) => ({ id, family, name }),
);

function svgNodeToVector(node: SvgNode): VectorCanvasNode | null {
  const attr = (name: string): string | null =>
    node.attrs.find(([key]) => key === name)?.[1] ?? null;
  const numberAttr = (name: string, fallback = 0): number => Number(attr(name) ?? fallback);
  const children = elements(node)
    .map(svgNodeToVector)
    .filter((child): child is VectorCanvasNode => child !== null);
  const fill = attr("fill");
  const stroke = attr("stroke");
  const fillColor = fill ? Color.parse(fill) : null;
  const strokeColor = stroke ? Color.parse(stroke) : null;
  const paint =
    fill === "none"
      ? { type: "none" as const }
      : fillColor
        ? { type: "solid" as const, color: fillColor }
        : undefined;
  const outline = strokeColor
    ? { color: strokeColor, width: numberAttr("stroke-width", 1) }
    : undefined;
  const base = { ...(paint ? { paint } : {}), ...(outline ? { stroke: outline } : {}) };
  switch (node.name) {
    case "g":
      return { kind: "group", children, ...base };
    case "rect":
      return {
        kind: "rectangle",
        x: numberAttr("x"),
        y: numberAttr("y"),
        width: numberAttr("width"),
        height: numberAttr("height"),
        ...base,
      };
    case "circle":
      return {
        kind: "ellipse",
        cx: numberAttr("cx"),
        cy: numberAttr("cy"),
        radiusX: numberAttr("r"),
        radiusY: numberAttr("r"),
        ...base,
      };
    case "ellipse":
      return {
        kind: "ellipse",
        cx: numberAttr("cx"),
        cy: numberAttr("cy"),
        radiusX: numberAttr("rx"),
        radiusY: numberAttr("ry"),
        ...base,
      };
    case "line":
      return {
        kind: "line",
        x1: numberAttr("x1"),
        y1: numberAttr("y1"),
        x2: numberAttr("x2"),
        y2: numberAttr("y2"),
        ...base,
      };
    case "text":
      return {
        kind: "text",
        x: numberAttr("x"),
        y: numberAttr("y") - numberAttr("font-size", 16),
        value: textOf(node),
        fontFamily: attr("font-family") ?? "sans-serif",
        fontSize: numberAttr("font-size", 16),
        ...(attr("font-weight") ? { fontWeight: numberAttr("font-weight") } : {}),
        ...(attr("text-anchor") === "middle"
          ? { alignment: "center" as const }
          : attr("text-anchor") === "end"
            ? { alignment: "right" as const }
            : {}),
        ...base,
      };
    default:
      return null;
  }
}

function previewScene(svg: SvgNode): VectorCanvasState {
  const viewBox = svg.attrs
    .find(([key]) => key === "viewBox")?.[1]
    .split(/\s+/)
    .map(Number) ?? [0, 0, 200, 100];
  const children = elements(svg)
    .map(svgNodeToVector)
    .filter((child): child is VectorCanvasNode => child !== null);
  const sourceWidth = viewBox[2] || 200;
  const sourceHeight = viewBox[3] || 100;
  const width = 300;
  const height = (sourceHeight / sourceWidth) * width;
  return {
    width,
    height,
    viewBox: { x: viewBox[0] || 0, y: viewBox[1] || 0, width: sourceWidth, height: sourceHeight },
    appearance: "plain",
    content: children,
    overlay: [],
  };
}

export function renderFancyText(text: string, styleId: number | string): FancyTextRender | null {
  const style = STYLE_RECIPES.find((candidate) => candidate.id === Number(styleId));
  if (!style) return null;
  const svg = style.render(text || DEFAULT_TEXT);
  setAttr(svg, "class", "fancytext");
  setAttr(svg, "data-style", String(style.id));
  setAttr(svg, "data-text", text || DEFAULT_TEXT);
  return { markup: serialize(svg), preview: previewScene(svg) };
}
