// Paint — pure, DOM-free model: the tool/size catalogs the toolbox renders,
// the tool→label map for the statusbar, and the canvas-dimension constants +
// clamp. No widget, no `document` — importable headless under `bun test`
// (paint-model.test.ts) and by the no-DOM gate. The interactive chrome lives
// in view.ts; the canvas machinery in paint-window.ts.

export const SAVE_DEBOUNCE_MS = 600;
export const UNDO_LIMIT = 24;

// Default new-canvas dimensions (a fresh/blank image); a loaded file resizes
// to its own intrinsic size, and a shared board normalizes to SHARE_W×SHARE_H.
export const DEFAULT_W = 480;
export const DEFAULT_H = 320;
export const SHARE_W = 800;
export const SHARE_H = 500;

// Canvas resize bounds + the geometry constants the handles/outline align to
// (matches the 1px inset the base canvas paints at inside the wrap's bevel).
export const MIN_CANVAS_DIM = 8;
export const MAX_CANVAS_DIM = 4000;
export const CANVAS_INSET = 1;
export const HANDLE_HALF = 4; // half of a 7px handle + 1px border
export const HANDLE_NEAR_PX = 28; // show a handle when the pointer is this close

export interface ToolSpec {
  id: string;
  glyph: string;
  label: string;
}

// The 8 tools, in toolbox order (2-col grid). Glyphs are the same px- sprites
// the classic template used.
export const TOOLS: ToolSpec[] = [
  { id: "pencil", glyph: "px-pencil-hn", label: "Pencil" },
  { id: "brush", glyph: "px-paint-brush", label: "Brush" },
  { id: "eraser", glyph: "px-paint-eraser", label: "Eraser" },
  { id: "fill", glyph: "px-fill-half", label: "Fill" },
  { id: "picker", glyph: "px-paint-eyedropper", label: "Pick color" },
  { id: "line", glyph: "px-paint-line", label: "Line" },
  { id: "rect", glyph: "px-square", label: "Rectangle" },
  { id: "ellipse", glyph: "px-circle", label: "Ellipse" },
];

export interface SizeSpec {
  size: number;
  bar: number; // px height of the preview bar in the pip
  label: string;
}

// The 4 brush-size pips (under the tools). `bar` is the inner bar's px height.
export const SIZES: SizeSpec[] = [
  { size: 1, bar: 2, label: "Thin" },
  { size: 3, bar: 4, label: "Medium" },
  { size: 5, bar: 6, label: "Thick" },
  { size: 8, bar: 9, label: "Extra thick" },
];

// Single-key tool shortcuts (no modifier), matching the classic onKey switch.
export const TOOL_KEYS: Record<string, string> = {
  p: "pencil",
  b: "brush",
  e: "eraser",
  f: "fill",
  k: "picker",
  l: "line",
  r: "rect",
  o: "ellipse",
};

const TOOL_LABELS: Record<string, string> = Object.fromEntries(TOOLS.map((t) => [t.id, t.label]));

export function toolLabel(tool: string): string {
  return TOOL_LABELS[tool] || "Paint";
}

// The window title = the file's basename with its extension stripped.
export function pathLabel(path: string | null | undefined): string {
  if (!path) return "Paint";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base.replace(/\.[^.]+$/, "") || "Paint";
}

export function clampDim(v: number): number {
  return Math.max(MIN_CANVAS_DIM, Math.min(MAX_CANVAS_DIM, Math.round(v)));
}
