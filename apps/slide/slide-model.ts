// Slide — pure, DOM-free model: the tool/paint-tool catalogs the toolbars
// render, the save-debounce constant, the window-title helper, the undo
// navigation-normalizer, and the jump-menu label truncator. No widget, no
// `document` — importable headless under `bun test` (slide-model.test.ts) and
// by the no-DOM gate. The interactive chrome lives in view.ts; all the card
// authoring/paint/play DOM machinery in slide-window.ts. The stack data model
// (parse/serialize/mutations) stays in model.js (already pure, JS-tested there).

export const SAVE_DEBOUNCE_MS = 400;
export const UNDO_MAX = 100;

// Slide canvas defaults (a fresh stack); a loaded file keeps its own size.
export const DEFAULT_W = 640;
export const DEFAULT_H = 400;

// Stack size bounds for the author view's resize handles (HyperCard's Stack
// Info ▸ Resize). Proposals snap to the desktop's 10px cell.
export const STACK_MIN = { width: 160, height: 120 };
export const STACK_MAX = { width: 1920, height: 1200 };
export const STACK_SNAP = 10;

export interface ToolSpec {
  id: string;
  glyph: string;
  label: string;
}

// The main authoring tools (data-tool in the classic template), in toolbar
// order. `paint` toggles the paint sub-toolbar; the rest place/select objects.
// Glyphs are the exact px- sprites the classic template used.
// Glyph names are bare (no `px-` prefix) — the toolkit's `.icon()`/`Icon`
// prepends `px-`, matching the classic template's `px-cursor` etc.
export const TOOLS: ToolSpec[] = [
  { id: "pointer", glyph: "cursor", label: "Pointer" },
  { id: "text", glyph: "text-box", label: "Text" },
  { id: "button", glyph: "square-cursor", label: "Button" },
  { id: "image", glyph: "image", label: "Image" },
  { id: "shape", glyph: "shapes", label: "Shape" },
  { id: "paint", glyph: "edit", label: "Paint" },
];

// The 7 paint sub-tools (data-ptool in the classic template), in order. They
// share one palette with TOOLS, so no glyph repeats across the two lists; the
// paint glyphs are Brush's, so the same tool reads the same in both apps.
export const PAINT_TOOLS: ToolSpec[] = [
  { id: "pencil", glyph: "pencil-hn", label: "Pencil" },
  { id: "brush", glyph: "paint-brush", label: "Brush" },
  { id: "eraser", glyph: "paint-eraser", label: "Eraser" },
  { id: "line", glyph: "paint-line", label: "Line" },
  { id: "rect", glyph: "square", label: "Rect" },
  { id: "ellipse", glyph: "circle", label: "Ellipse" },
  { id: "fill", glyph: "fill-half", label: "Fill" },
];

// The window title = the file's basename (no extension stripping — Slide
// stacks show their full name, matching the classic pathLabel).
export function pathLabel(path: string | null | undefined): string {
  if (!path) return "Slide";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base || "Slide";
}

// Undo equality: the serialized stack carries `current` (which card is shown),
// but plain navigation isn't an undoable edit. Normalize it out so the history
// only records a step when actual content changed.
export function stripSlideNav(json: string): string {
  return json.replace(/"current":\s*\d+/, '"current":0');
}

// Collapse whitespace + clip a text preview for the jump menu's card labels.
export function truncate(s: unknown, n: number): string {
  const str = String(s).replace(/\s+/g, " ").trim();
  return str.length > n ? str.slice(0, n - 1) + "…" : str;
}

const OBJECT_KIND_NAMES: Record<string, string> = {
  text: "Text",
  button: "Button",
  image: "Image",
  shape: "Shape",
};

// The History panel's name for one card object: "Button “Next”", "Shape".
export function slideObjectName(object: { kind: string; label?: string }): string {
  const kind = OBJECT_KIND_NAMES[object.kind] ?? "Object";
  const label = object.kind === "button" ? truncate(object.label ?? "", 16) : "";
  // A new button's label is "Button" — naming it twice says nothing.
  return label && label !== kind ? `${kind} “${label}”` : kind;
}

// …and for a selection: the one object's name, or "3 objects".
export function slideObjectsName(objects: readonly { kind: string; label?: string }[]): string {
  if (objects.length === 1) {
    const only = objects[0];
    if (only === undefined) throw new Error("Single slide selection is empty");
    return slideObjectName(only);
  }
  return `${String(objects.length)} objects`;
}
