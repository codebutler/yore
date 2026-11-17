import { requiredItem } from "../../std/array.ts";

// Pure FancyText scene recipes and SVG serialization. The closed scene holds
// text layers, paint and baselines; no browser nodes are created or traversed.
export interface FancyTextStyle {
  readonly id: number;
  readonly family: string;
  readonly name: string;
}
type GradientDirection = "vertical" | "horizontal" | "diagonal" | "radial";
type Paint = string | { direction: GradientDirection; stops: string[][] };
interface TextLayer {
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly fill: Paint;
  readonly stroke?: string | null;
  readonly strokeWidth?: number;
  readonly rounded?: boolean;
  readonly opacity?: number;
  readonly curve?: string;
}
interface FancyTextScene {
  readonly width: number;
  readonly height: number;
  readonly layers: readonly TextLayer[];
}
export interface FancyTextRender {
  readonly markup: string;
  readonly width: number;
  readonly height: number;
}
const DEFAULT_TEXT = "FancyText";
const FAMILY = "Impact, Haettenschweiler, sans-serif";
const estimateWidth = (text: string) =>
  Math.max(160, Math.round((text || DEFAULT_TEXT).length * 30) + 40);
function solid(text: string, fill: Paint, stroke: string | null): FancyTextScene {
  const width = estimateWidth(text);
  return {
    width,
    height: 90,
    layers: [{ x: width / 2, y: 64.8, size: 60, fill, stroke, strokeWidth: stroke ? 1.5 : 0 }],
  };
}
function gradientText(
  text: string,
  stops: string[][],
  direction: GradientDirection,
  outline: string,
): FancyTextScene {
  const width = estimateWidth(text);
  return {
    width,
    height: 90,
    layers: [
      {
        x: width / 2,
        y: 64.8,
        size: 60,
        fill: { stops, direction },
        stroke: outline,
        strokeWidth: 1.2,
      },
    ],
  };
}
function outlineShadow(
  text: string,
  fill: Paint,
  outline: string,
  shadowColor: string,
): FancyTextScene {
  const width = estimateWidth(text) + 12;
  return {
    width,
    height: 110,
    layers: [
      { x: width / 2 + 5, y: 79.8, size: 60, fill: shadowColor, opacity: 0.45 },
      { x: width / 2, y: 74.8, size: 60, fill, stroke: outline, strokeWidth: 4, rounded: true },
    ],
  };
}
function extrude3d(text: string, fill: string, sideColor: string, depth = 6): FancyTextScene {
  const width = estimateWidth(text) + depth + 8;
  const layers: TextLayer[] = [];
  for (let i = depth; i >= 1; i--)
    layers.push({ x: width / 2 + i, y: 74.8 + i, size: 60, fill: sideColor });
  layers.push({ x: width / 2, y: 74.8, size: 60, fill, stroke: "#222", strokeWidth: 1.2 });
  return { width, height: 110, layers };
}
function curvedAuto(
  text: string,
  pathBuilder: (width: number) => string,
  height: number,
  fill: string,
  stroke: string,
  size = 42,
): FancyTextScene {
  const width = Math.max(200, (text || DEFAULT_TEXT).length * 28 + 60);
  return {
    width,
    height,
    layers: [{ x: 0, y: 0, size, fill, stroke, strokeWidth: 1.2, curve: pathBuilder(width) }],
  };
}
const archUpPath = (w: number) => `M 20 100 Q ${String(w / 2)} -20, ${String(w - 20)} 100`;
const archDownPath = (w: number) => `M 20 20 Q ${String(w / 2)} 140, ${String(w - 20)} 20`;
const wavePath = (w: number) =>
  `M 20 60 Q ${String(w * 0.25)} 10, ${String(w * 0.5)} 60 T ${String(w - 20)} 60`;
const slantUpPath = (w: number) => `M 20 90 L ${String(w - 20)} 30`;
const slantDownPath = (w: number) => `M 20 30 L ${String(w - 20)} 90`;
const buttonPath = (w: number) => `M 20 80 Q ${String(w / 2)} 20, ${String(w - 20)} 80`;
type StyleRecipe = FancyTextStyle & { readonly render: (text: string) => FancyTextScene };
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
    render: (text) =>
      outlineShadow(
        text,
        {
          direction: "vertical",
          stops: [
            ["0%", "#f0f0f0"],
            ["50%", "#a8a8a8"],
            ["100%", "#f0f0f0"],
          ],
        },
        "#333",
        "#222",
      ),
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

// IDs must remain unique when several artworks are inserted into one Page.
let sequence = 0;
function escape(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );
}
function attributes(values: Record<string, string | number>): string {
  return Object.entries(values)
    .map(([name, value]) => `${name}="${escape(String(value))}"`)
    .join(" ");
}
function writeSvg(scene: FancyTextScene, text: string, styleId: number): string {
  const prefix = `ft-${String(++sequence)}-${Math.random().toString(36).slice(2, 8)}`;
  const defs: string[] = [];
  const layers = scene.layers.map((layer, i) => {
    let fill: string;
    if (typeof layer.fill === "string") fill = layer.fill;
    else {
      const id = `${prefix}-g${String(i)}`;
      const { direction, stops } = layer.fill;
      const tag = direction === "radial" ? "radialGradient" : "linearGradient";
      const coordinates =
        direction === "radial"
          ? 'cx="50%" cy="50%" r="50%"'
          : `x1="0" y1="0" x2="${String(direction === "horizontal" || direction === "diagonal" ? 1 : 0)}" y2="${String(direction === "horizontal" ? 0 : 1)}"`;
      defs.push(
        `<${tag} id="${id}" ${coordinates}>${stops.map((stop) => `<stop offset="${escape(requiredItem(stop, 0))}" stop-color="${escape(requiredItem(stop, 1))}"/>`).join("")}</${tag}>`,
      );
      fill = `url(#${id})`;
    }
    let content = escape(text);
    if (layer.curve) {
      const id = `${prefix}-p${String(i)}`;
      defs.push(`<path id="${id}" d="${escape(layer.curve)}" fill="none"/>`);
      content = `<textPath href="#${id}" startOffset="50%" text-anchor="middle">${content}</textPath>`;
    }
    return `<text${layer.curve ? "" : ` x="${String(layer.x)}" y="${String(layer.y)}" text-anchor="middle"`} font-family="${FAMILY}" font-size="${String(layer.size)}" font-weight="900" fill="${escape(fill)}" stroke="${escape(layer.stroke || "none")}" stroke-width="${String(layer.strokeWidth || 0)}" paint-order="stroke"${layer.rounded ? ' stroke-linejoin="round"' : ""}${layer.opacity === undefined ? "" : ` opacity="${String(layer.opacity)}"`}>${content}</text>`;
  });
  // Persisted Page document metadata belongs to the serialized artwork.
  const root = attributes({
    xmlns: "http://www.w3.org/2000/svg",
    viewBox: `0 0 ${String(scene.width)} ${String(scene.height)}`,
    width: scene.width,
    height: scene.height,
    class: "fancytext",
    "data-style": styleId,
    "data-text": text,
  });
  return `<svg ${root}><defs>${defs.join("")}</defs>${layers.join("")}</svg>`;
}
export function renderFancyText(text: string, styleId: number | string): FancyTextRender | null {
  const style = STYLE_RECIPES.find((candidate) => candidate.id === Number(styleId));
  if (!style) return null;
  const value = text || DEFAULT_TEXT;
  const scene = style.render(value);
  return { markup: writeSvg(scene, value, style.id), width: scene.width, height: scene.height };
}
