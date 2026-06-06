// Win95 Paint's 28-colour palette — 14 [dark, light] pairs rendered as two
// stacked rows (dark on top, light below), matching the original ordering.
// Pure data (port of legacy/apps/paint/palette.js).
export const PALETTE: ReadonlyArray<readonly [string, string]> = [
  ["#000000", "#ffffff"],
  ["#808080", "#c0c0c0"],
  ["#800000", "#ff0000"],
  ["#808000", "#ffff00"],
  ["#008000", "#00ff00"],
  ["#008080", "#00ffff"],
  ["#000080", "#0000ff"],
  ["#800080", "#ff00ff"],
  ["#808040", "#ffff80"],
  ["#004040", "#00ff80"],
  ["#0080ff", "#80ffff"],
  ["#004080", "#8080ff"],
  ["#8000ff", "#ff0080"],
  ["#804000", "#ff8040"],
];

// Flattened column-major swatch order (dark row then light row per column),
// matching the v1 grid (grid-template-rows: 2, grid-auto-flow: column).
export const SWATCHES: readonly string[] = [
  ...PALETTE.map(([dark]) => dark),
  ...PALETTE.map(([, light]) => light),
];

export interface ToolDef {
  id: string;
  label: string;
  icon: string;
}

// The 8 tools, in v1 toolbox order (2-column grid). `icon` is the v2 Icon name
// (the v1 glyphs — aliased in recipes/icon.ts where they live outside the default
// pixelarticons set).
export const TOOLS: readonly ToolDef[] = [
  { id: "pencil", label: "Pencil", icon: "pencil-hn" },
  { id: "brush", label: "Brush", icon: "paint-brush" },
  { id: "eraser", label: "Eraser", icon: "paint-eraser" },
  { id: "fill", label: "Fill", icon: "fill-half" },
  { id: "picker", label: "Pick color", icon: "paint-eyedropper" },
  { id: "line", label: "Line", icon: "paint-line" },
  { id: "rect", label: "Rectangle", icon: "square" },
  { id: "ellipse", label: "Ellipse", icon: "circle" },
];

export const SIZES: readonly number[] = [1, 3, 5, 8];
