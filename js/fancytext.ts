// FancyText — picker dialog + 30-style SVG renderer. Shared across the
// document apps that embed decorative headline text (Write/Page and
// Sheet); lives at js/ rather than under one app so neither has to reach
// across into the other's folder.
//
// Each preset is a recipe that turns plain text into a self-contained
// <svg> element. The SVG has class="fancytext" plus data-style and
// data-text so it round-trips through the VFS verbatim and can be
// re-rendered (or re-edited) later from just those two attributes.
//
// Style families (5 × 6 = 30):
//   1–6   Solid color + thin outline
//   7–12  Gradient fills (vertical / horizontal / radial / rainbow)
//   13–18 Thick outline + drop shadow
//   19–24 3D extrude (layered offset for depth)
//   25–30 Curved / warped (SVG textPath along arcs and waves)

import { customDialog } from "./dialog.ts";
import {
  Box,
  Button,
  Input,
  Span,
  VectorCanvas,
  type VectorCanvasState,
  type VectorCanvasSvgNode,
} from "../sdk/gui/toolkit.ts";

const SVG_NS = "http://www.w3.org/2000/svg";
const DEFAULT_TEXT = "FancyText";

// Per-style render returns the SVG element. The renderer estimates a
// reasonable width from the text length and the chosen font, so longer
// text grows the canvas rather than overflowing it.
function makeSvg(width: string | number, height: string | number) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("xmlns", SVG_NS);
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.style.display = "inline-block";
  svg.style.verticalAlign = "middle";
  svg.style.cursor = "var(--cursor-pointer)";
  svg.style.userSelect = "none";
  return svg;
}

function svgEl(name: string, attrs: Record<string, unknown> = {}) {
  const el = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

// Rough text-width heuristic. Different families have different glyph
// widths — Impact is dense, serifs are wider. Good enough to size the
// SVG viewBox; the actual layout uses text-anchor centering.
function estimateWidth(text: string, fontSize: number, family: string) {
  const t = text || DEFAULT_TEXT;
  const factor = /Impact/.test(family)
    ? 0.5
    : /Courier|Mono/.test(family)
      ? 0.62
      : /Times|Georgia|serif/.test(family)
        ? 0.55
        : 0.55;
  return Math.max(160, Math.round(t.length * fontSize * factor) + 40);
}

// ── Family 1: Solid + thin outline ───────────────────────────────────

function solid(text: string, fill: string, stroke: string | null) {
  const fontSize = 60,
    h = 90,
    family = "Impact, Haettenschweiler, sans-serif";
  const w = estimateWidth(text, fontSize, family);
  const svg = makeSvg(w, h);
  const t = svgEl("text", {
    x: w / 2,
    y: h * 0.72,
    "text-anchor": "middle",
    "font-family": family,
    "font-size": fontSize,
    "font-weight": "900",
    fill,
    stroke,
    "stroke-width": stroke ? 1.5 : 0,
    "paint-order": "stroke",
  });
  t.textContent = text || DEFAULT_TEXT;
  svg.appendChild(t);
  return svg;
}

// ── Family 2: Gradient fills ─────────────────────────────────────────

let gradSeq = 0;
function nextGradId() {
  return "ft-g-" + ++gradSeq + "-" + Math.random().toString(36).slice(2, 6);
}

function linearGradient(id: string, stops: string[][], dir = "vertical") {
  const g = svgEl("linearGradient", {
    id,
    ...(dir === "horizontal"
      ? { x1: 0, y1: 0, x2: 1, y2: 0 }
      : dir === "diagonal"
        ? { x1: 0, y1: 0, x2: 1, y2: 1 }
        : { x1: 0, y1: 0, x2: 0, y2: 1 }),
  });
  for (const [offset, color] of stops) {
    g.appendChild(svgEl("stop", { offset, "stop-color": color }));
  }
  return g;
}

function radialGradientNode(id: string, stops: string[][]) {
  const g = svgEl("radialGradient", { id, cx: "50%", cy: "50%", r: "50%" });
  for (const [offset, color] of stops) {
    g.appendChild(svgEl("stop", { offset, "stop-color": color }));
  }
  return g;
}

function gradientText(text: string, gradStops: string[][], dir: string, outline: string) {
  const fontSize = 60,
    h = 90,
    family = "Impact, Haettenschweiler, sans-serif";
  const w = estimateWidth(text, fontSize, family);
  const svg = makeSvg(w, h);
  const id = nextGradId();
  const defs = svgEl("defs");
  defs.appendChild(
    dir === "radial" ? radialGradientNode(id, gradStops) : linearGradient(id, gradStops, dir),
  );
  svg.appendChild(defs);
  const t = svgEl("text", {
    x: w / 2,
    y: h * 0.72,
    "text-anchor": "middle",
    "font-family": family,
    "font-size": fontSize,
    "font-weight": "900",
    fill: `url(#${id})`,
    stroke: outline || "none",
    "stroke-width": outline ? 1.2 : 0,
    "paint-order": "stroke",
  });
  t.textContent = text || DEFAULT_TEXT;
  svg.appendChild(t);
  return svg;
}

// ── Family 3: Thick outline + drop shadow ────────────────────────────

function outlineShadow(text: string, fill: string, outline: string, shadowColor: string) {
  const fontSize = 60,
    h = 110,
    family = "Impact, Haettenschweiler, sans-serif";
  const w = estimateWidth(text, fontSize, family) + 12;
  const svg = makeSvg(w, h);
  // Shadow: offset duplicate text behind the front face.
  const shadow = svgEl("text", {
    x: w / 2 + 5,
    y: h * 0.68 + 5,
    "text-anchor": "middle",
    "font-family": family,
    "font-size": fontSize,
    "font-weight": "900",
    fill: shadowColor,
    opacity: 0.45,
  });
  shadow.textContent = text || DEFAULT_TEXT;
  svg.appendChild(shadow);
  const t = svgEl("text", {
    x: w / 2,
    y: h * 0.68,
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
  t.textContent = text || DEFAULT_TEXT;
  svg.appendChild(t);
  return svg;
}

// ── Family 4: 3D extrude ─────────────────────────────────────────────

function extrude3d(text: string, fill: string, sideColor: string, depth = 6) {
  const fontSize = 60,
    h = 110,
    family = "Impact, Haettenschweiler, sans-serif";
  const w = estimateWidth(text, fontSize, family) + depth + 8;
  const svg = makeSvg(w, h);
  // Stack offset clones from back to front for the depth illusion.
  for (let i = depth; i >= 1; i--) {
    const layer = svgEl("text", {
      x: w / 2 + i,
      y: h * 0.68 + i,
      "text-anchor": "middle",
      "font-family": family,
      "font-size": fontSize,
      "font-weight": "900",
      fill: sideColor,
    });
    layer.textContent = text || DEFAULT_TEXT;
    svg.appendChild(layer);
  }
  const front = svgEl("text", {
    x: w / 2,
    y: h * 0.68,
    "text-anchor": "middle",
    "font-family": family,
    "font-size": fontSize,
    "font-weight": "900",
    fill,
    stroke: "#222",
    "stroke-width": 1.2,
    "paint-order": "stroke",
  });
  front.textContent = text || DEFAULT_TEXT;
  svg.appendChild(front);
  return svg;
}

// ── Family 5: Curved / warped via textPath ───────────────────────────

let pathSeq = 0;
function nextPathId() {
  return "ft-p-" + ++pathSeq + "-" + Math.random().toString(36).slice(2, 6);
}

function curvedText(
  text: string,
  pathD: string,
  viewBoxW: number,
  viewBoxH: number,
  fill: string,
  stroke: string | null,
  fontSize = 42,
) {
  const family = "Impact, Haettenschweiler, sans-serif";
  const svg = makeSvg(viewBoxW, viewBoxH);
  const id = nextPathId();
  const defs = svgEl("defs");
  defs.appendChild(svgEl("path", { id, d: pathD, fill: "none" }));
  svg.appendChild(defs);
  const t = svgEl("text", {
    "font-family": family,
    "font-size": fontSize,
    "font-weight": "900",
    fill,
    stroke: stroke || "none",
    "stroke-width": stroke ? 1.2 : 0,
    "paint-order": "stroke",
  });
  const tp = svgEl("textPath", { href: "#" + id, startOffset: "50%", "text-anchor": "middle" });
  tp.textContent = text || DEFAULT_TEXT;
  t.appendChild(tp);
  svg.appendChild(t);
  return svg;
}

function curvedAuto(
  text: string,
  pathBuilder: (w: number) => string,
  fixedH: number,
  fill: string,
  stroke: string,
  fontSize = 42,
) {
  // pathBuilder(w) → path-d string. Width scales with text length.
  const w = Math.max(200, (text || DEFAULT_TEXT).length * 28 + 60);
  return curvedText(text, pathBuilder(w), w, fixedH, fill, stroke, fontSize);
}

// Concrete path builders for the warped variations.
const archUpPath = (w: number) => `M 20 ${100} Q ${w / 2} ${-20}, ${w - 20} ${100}`;
const archDownPath = (w: number) => `M 20 ${20}  Q ${w / 2} ${140},  ${w - 20} ${20}`;
const wavePath = (w: number) =>
  `M 20 ${60} Q ${w * 0.25} ${10}, ${w * 0.5} ${60} T ${w - 20} ${60}`;
const slantUpPath = (w: number) => `M 20 ${90} L ${w - 20} ${30}`;
const slantDnPath = (w: number) => `M 20 ${30} L ${w - 20} ${90}`;
const buttonPath = (w: number) => `M 20 ${80} Q ${w / 2} ${20}, ${w - 20} ${80}`;

// ── 30 styles ────────────────────────────────────────────────────────

/** One preset's renderer: plain text in, a self-contained `<svg>` out. */
type FancyTextRenderFn = (t: string) => SVGSVGElement;

interface FancyTextStyle {
  id: number;
  family: string;
  name: string;
  render: FancyTextRenderFn;
}

export const FANCY_TEXT_STYLES: FancyTextStyle[] = [
  // 1–6 solid + thin outline
  {
    id: 1,
    family: "solid",
    name: "Solid Red",
    render: (t: string) => solid(t, "#cc1f1f", "#3a0000"),
  },
  {
    id: 2,
    family: "solid",
    name: "Solid Blue",
    render: (t: string) => solid(t, "#1f5ecc", "#001a3a"),
  },
  {
    id: 3,
    family: "solid",
    name: "Solid Purple",
    render: (t: string) => solid(t, "#7a1fcc", "#1c003a"),
  },
  {
    id: 4,
    family: "solid",
    name: "Solid Green",
    render: (t: string) => solid(t, "#1f9c2f", "#003a04"),
  },
  {
    id: 5,
    family: "solid",
    name: "Solid Gold",
    render: (t: string) => solid(t, "#e0a020", "#3a2400"),
  },
  { id: 6, family: "solid", name: "Solid Black", render: (t: string) => solid(t, "#111111", null) },

  // 7–12 gradients
  {
    id: 7,
    family: "gradient",
    name: "Gold→Orange",
    render: (t: string) =>
      gradientText(
        t,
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
    render: (t: string) =>
      gradientText(
        t,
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
    render: (t: string) =>
      gradientText(
        t,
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
    render: (t: string) =>
      gradientText(
        t,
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
    render: (t: string) =>
      gradientText(
        t,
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
    render: (t: string) =>
      gradientText(
        t,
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

  // 13–18 thick outline + shadow
  {
    id: 13,
    family: "shadow",
    name: "White on Red",
    render: (t: string) => outlineShadow(t, "#ffffff", "#cc1f1f", "#3a0000"),
  },
  {
    id: 14,
    family: "shadow",
    name: "White on Blue",
    render: (t: string) => outlineShadow(t, "#ffffff", "#1f5ecc", "#001a3a"),
  },
  {
    id: 15,
    family: "shadow",
    name: "Black + White Outline",
    render: (t: string) => outlineShadow(t, "#111111", "#ffffff", "#888888"),
  },
  {
    id: 16,
    family: "shadow",
    name: "Yellow Marquee",
    render: (t: string) => outlineShadow(t, "#ffe600", "#222222", "#000000"),
  },
  {
    id: 17,
    family: "shadow",
    name: "Silver Plate",
    render: (t: string) => {
      const svg = outlineShadow(t, "url(#ft-silver)", "#333", "#222");
      const id = "ft-silver-" + Math.random().toString(36).slice(2, 6);
      const defs = svg.querySelector("defs") || svg.insertBefore(svgEl("defs"), svg.firstChild);
      defs.appendChild(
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
      const front = svg.querySelectorAll("text")[1];
      if (front) front.setAttribute("fill", `url(#${id})`);
      return svg;
    },
  },
  {
    id: 18,
    family: "shadow",
    name: "Cyan / Magenta",
    render: (t: string) => outlineShadow(t, "#33e8ff", "#cc1f9c", "#1a0033"),
  },

  // 19–24 3D extrude
  {
    id: 19,
    family: "extrude",
    name: "3D Red",
    render: (t: string) => extrude3d(t, "#ff4040", "#7a0000", 7),
  },
  {
    id: 20,
    family: "extrude",
    name: "3D Blue",
    render: (t: string) => extrude3d(t, "#5095ff", "#003070", 7),
  },
  {
    id: 21,
    family: "extrude",
    name: "3D Green",
    render: (t: string) => extrude3d(t, "#52d960", "#0a4a14", 7),
  },
  {
    id: 22,
    family: "extrude",
    name: "3D Gold",
    render: (t: string) => extrude3d(t, "#ffd24a", "#7a4a00", 7),
  },
  {
    id: 23,
    family: "extrude",
    name: "3D Black",
    render: (t: string) => extrude3d(t, "#1c1c1c", "#555555", 7),
  },
  {
    id: 24,
    family: "extrude",
    name: "3D Deep",
    render: (t: string) => extrude3d(t, "#ffffff", "#3a3a8a", 12),
  },

  // 25–30 curved / warped
  {
    id: 25,
    family: "curved",
    name: "Arch Up",
    render: (t: string) => curvedAuto(t, archUpPath, 130, "#cc1f1f", "#3a0000"),
  },
  {
    id: 26,
    family: "curved",
    name: "Arch Down",
    render: (t: string) => curvedAuto(t, archDownPath, 160, "#1f5ecc", "#001a3a"),
  },
  {
    id: 27,
    family: "curved",
    name: "Wave",
    render: (t: string) => curvedAuto(t, wavePath, 110, "#7a1fcc", "#1c003a"),
  },
  {
    id: 28,
    family: "curved",
    name: "Slant Up",
    render: (t: string) => curvedAuto(t, slantUpPath, 110, "#1f9c2f", "#003a04"),
  },
  {
    id: 29,
    family: "curved",
    name: "Slant Down",
    render: (t: string) => curvedAuto(t, slantDnPath, 110, "#e0a020", "#3a2400"),
  },
  {
    id: 30,
    family: "curved",
    name: "Button",
    render: (t: string) => curvedAuto(t, buttonPath, 110, "#111111", "#dddddd"),
  },
];

// ── Public render ────────────────────────────────────────────────────

export function renderFancyText(text: string, styleId: number | string) {
  const style = FANCY_TEXT_STYLES.find((s) => s.id === Number(styleId));
  if (!style) return null;
  const svg = style.render(text || DEFAULT_TEXT);
  svg.classList.add("fancytext");
  svg.setAttribute("data-style", String(style.id));
  svg.setAttribute("data-text", text || DEFAULT_TEXT);
  return svg;
}

/** The same FancyText as MARKUP rather than a live `SVGElement` — the door a
 *  DOM-free caller needs (#627 Phase 5 stage 2): `RichTextSurface` takes
 *  embeds as strings, so Page can no longer receive an element. Returns null
 *  for an unknown style id, exactly like `renderFancyText`.
 *
 *  The serialized attributes (`class="fancytext"`, `data-style`, `data-text`)
 *  are the ones this module has always written, and are what makes a saved
 *  document round-trip verbatim through the VFS — do not add or reorder any. */
export function renderFancyTextMarkup(text: string, styleId: number | string): string | null {
  return renderFancyText(text, styleId)?.outerHTML ?? null;
}

// ── Picker dialog ────────────────────────────────────────────────────

function svgNodeToVector(node: SVGElement): VectorCanvasSvgNode | null {
  const attrs: Record<string, string> = {};
  for (const name of node.getAttributeNames()) attrs[name] = node.getAttribute(name) ?? "";
  const children: VectorCanvasSvgNode[] = [];
  for (const child of Array.from(node.children)) {
    const converted = svgNodeToVector(child as SVGElement);
    if (converted) children.push(converted);
  }
  const text =
    node.childNodes.length === 1 && node.firstChild?.nodeType === Node.TEXT_NODE
      ? (node.textContent ?? "")
      : undefined;
  return {
    tag: node.localName as VectorCanvasSvgNode["tag"],
    attrs,
    children,
    ...(text === undefined ? {} : { text }),
  };
}

function previewScene(style: FancyTextStyle, text: string): VectorCanvasState {
  const svg = style.render(text || DEFAULT_TEXT);
  const viewBox = svg.getAttribute("viewBox")?.split(/\s+/).map(Number) ?? [0, 0, 200, 100];
  const root = svgNodeToVector(svg);
  const sourceWidth = viewBox[2] || 200;
  const sourceHeight = viewBox[3] || 100;
  const width = 300;
  const height = (sourceHeight / sourceWidth) * width;
  return {
    width,
    height,
    viewBox: { x: viewBox[0] || 0, y: viewBox[1] || 0, width: sourceWidth, height: sourceHeight },
    appearance: "plain",
    content: root?.children ?? [],
    overlay: [],
  };
}

export async function openFancyTextPicker({ initialText = "", initialStyle = null } = {}) {
  const wrap = new Box().controlId("ft-picker").block().w(406);
  const label = new Span("Your Text").controlId("ft-label");
  const input = new Input()
    .controlId("ft-text")
    .value(initialText || "")
    .placeholder(DEFAULT_TEXT)
    .flat()
    .inlineBlock()
    .w(139)
    .h(24);
  const grid = new Box().controlId("ft-grid").block();
  wrap.children([label, input, grid]);

  let selectedId = Number(initialStyle) || FANCY_TEXT_STYLES[0].id;
  let acceptDialog = () => {};
  const tiles = new Map<number, Button>();

  function buildTile(style: FancyTextStyle) {
    const scene = previewScene(style, input.getValue());
    const canvas = new VectorCanvas(scene).flexNone().w(scene.width).h(scene.height);
    const tile = new Button()
      .controlId(`ft-tile-${style.id}`)
      .tooltip(style.name)
      .minW(0)
      .vAlign("top");
    tile.child(canvas);
    tile.onPress(() => selectTile(style.id));
    canvas.onVectorDoubleClick(() => {
      selectTile(style.id);
      acceptDialog();
    });
    grid.child(tile);
    tiles.set(style.id, tile);
  }

  function selectTile(id: number) {
    selectedId = id;
  }

  for (const style of FANCY_TEXT_STYLES) buildTile(style);

  input.onInput((value) => {
    for (const style of FANCY_TEXT_STYLES) {
      const tile = tiles.get(style.id);
      const canvas = tile?.childNodes[0];
      if (canvas instanceof VectorCanvas) {
        const scene = previewScene(style, value);
        canvas.scene(scene).w(scene.width).h(scene.height);
      }
    }
  });

  const dialog = customDialog({ title: "Insert FancyText", body: wrap });
  acceptDialog = dialog.primary.accept;
  const ok = await dialog;
  if (!ok) return null;
  return { text: input.getValue() || DEFAULT_TEXT, styleId: selectedId };
}
