// Brush — pure, DOM-free model: the tool/size catalogs the toolbox renders,
// the tool→label map for the statusbar, and the canvas-dimension constants +
// clamp. No widget, no `document` — importable headless under `bun test`
// (brush-model.test.ts) and by the no-DOM gate. The interactive chrome lives
// in view.ts; the canvas machinery in brush-window.ts.

export const SAVE_DEBOUNCE_MS = 600;
export const UNDO_LIMIT = 24;

// Default new-canvas dimensions (a fresh/blank image); a loaded file resizes
// to its own intrinsic size, and a shared board normalizes to SHARE_W×SHARE_H.
export const DEFAULT_W = 480;
export const DEFAULT_H = 320;
export const SHARE_W = 800;
export const SHARE_H = 500;

// Canvas resize bounds (the Artboard's handles clamp to them).
export const MIN_CANVAS_DIM = 8;
export const MAX_CANVAS_DIM = 4000;

export interface ToolSpec {
  id: string;
  /** Bare icon name — the same sprites the classic template used. */
  icon: string;
  label: string;
  /** Single-key shortcut (no modifier), shown in the palette tooltip. */
  shortcut: string;
}

// The 8 tools, in toolbox order (2-col grid).
export const TOOLS: ToolSpec[] = [
  { id: "pencil", icon: "pencil-hn", label: "Pencil", shortcut: "P" },
  { id: "brush", icon: "paint-brush", label: "Brush", shortcut: "B" },
  { id: "eraser", icon: "paint-eraser", label: "Eraser", shortcut: "E" },
  { id: "fill", icon: "fill-half", label: "Fill", shortcut: "F" },
  { id: "picker", icon: "paint-eyedropper", label: "Pick color", shortcut: "K" },
  { id: "line", icon: "paint-line", label: "Line", shortcut: "L" },
  { id: "rect", icon: "square", label: "Rectangle", shortcut: "R" },
  { id: "ellipse", icon: "circle", label: "Ellipse", shortcut: "O" },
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
export const TOOL_KEYS: Record<string, string> = Object.fromEntries(
  TOOLS.map((t) => [t.shortcut.toLowerCase(), t.id]),
);

const TOOL_LABELS: Record<string, string> = Object.fromEntries(TOOLS.map((t) => [t.id, t.label]));

export function toolLabel(tool: string): string {
  return TOOL_LABELS[tool] || "Brush";
}

const TOOL_ICONS: Record<string, string> = Object.fromEntries(TOOLS.map((t) => [t.id, t.icon]));

/** The History panel's name for one use of a tool: "Pencil stroke", "Line". */
export function toolStepLabel(tool: string): { label: string; icon?: string } {
  const freehand = tool === "pencil" || tool === "brush" || tool === "eraser";
  const label = freehand ? `${toolLabel(tool)} stroke` : toolLabel(tool);
  const icon = TOOL_ICONS[tool];
  return icon ? { label, icon } : { label };
}

// The window title = the file's basename with its extension stripped.
export function pathLabel(path: string | null | undefined): string {
  if (!path) return "Brush";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base.replace(/\.[^.]+$/, "") || "Brush";
}
