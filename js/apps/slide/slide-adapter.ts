// DOM-free boundary between Slide's persisted model and the public Slide
// widget.  The renderer only receives closed, render-ready values: links stay
// in the app model (button presses carry an id), and unsafe image/color data
// is rejected before it can reach native DOM/SVG rendering.

import type {
  DesignItem,
  SlideBackground as RenderBackground,
  SlideCard as RenderCard,
  SlideDocument,
  SlideLayer,
  SlideMode,
  SlideObject as RenderObject,
  SlidePaintTool,
  SlideState,
  SlideTextRun,
  SlideTool,
} from "../../../sdk/gui/toolkit.ts";
import type {
  SlideBackground as ModelBackground,
  SlideCard as ModelCard,
  SlideLink,
  SlideObj as ModelObject,
  SlideStack,
} from "./slide-types.ts";

const DEFAULT_WIDTH = 640;
const DEFAULT_HEIGHT = 400;
const DEFAULT_STROKE = "#000000";
const DEFAULT_FILL = "none";
const DEFAULT_SHAPE = "rect";

/**
 * Image data accepted by the renderer.  Slide's insertion paths create
 * self-contained data URLs; rejecting every other scheme prevents persisted
 * stacks from causing network fetches or script-bearing URL navigations.
 */
export function isAllowedImageSource(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match =
    /^data:image\/(?:png|jpeg|gif|webp|avif|bmp|x-icon|svg\+xml);base64,([A-Za-z0-9+/]*={0,2})$/i.exec(
      value,
    );
  if (!match) return false;
  if (!value.toLowerCase().startsWith("data:image/svg+xml;")) return true;

  // SVG is still displayed through <img>, but the encoded document can carry
  // external references.  Keep bundled/self-contained SVGs while rejecting
  // active elements, event attributes, CSS, and non-fragment references.
  let source: string;
  try {
    source = atob(match[1]);
  } catch {
    return false;
  }
  return !(
    /<!\s*(?:doctype|entity)\b/i.test(source) ||
    /<\s*(?:script|foreignObject|iframe|object|embed)\b/i.test(source) ||
    /\bon[a-z][\w:-]*\s*=/i.test(source) ||
    /\bstyle\s*=/i.test(source) ||
    /\b(?:href|src|xlink:href)\s*=\s*["'](?!#)/i.test(source) ||
    /\b(?:javascript|vbscript|data):/i.test(source) ||
    /\burl\s*\(\s*(?!#)/i.test(source)
  );
}

/** Shape colors are intentionally narrower than arbitrary CSS colors. */
export function isAllowedShapeColor(value: unknown): value is string {
  return (
    value === "none" ||
    (typeof value === "string" && /^#[0-9a-f]{3,4}(?:[0-9a-f]{2})?$/i.test(value))
  );
}

interface ModelRichRun {
  text?: unknown;
  b?: unknown;
  i?: unknown;
  u?: unknown;
}

function finite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function string(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function mapRuns(value: unknown): readonly SlideTextRun[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const runs: SlideTextRun[] = [];
  let formatted = false;
  for (const candidate of value) {
    if (!candidate || typeof candidate !== "object") continue;
    const raw = candidate as ModelRichRun;
    if (typeof raw.text !== "string") continue;
    const bold = Boolean(raw.b);
    const italic = Boolean(raw.i);
    const underline = Boolean(raw.u);
    formatted ||= bold || italic || underline;
    runs.push({
      text: raw.text,
      ...(bold ? { bold: true } : {}),
      ...(italic ? { italic: true } : {}),
      ...(underline ? { underline: true } : {}),
    });
  }
  // The renderer uses plain content when rich text has no formatting. Omitting
  // runs here preserves that exact behavior for legacy unformatted records.
  return formatted && runs.length ? runs : undefined;
}

function mapGeometry(object: ModelObject) {
  return {
    id: string(object.id, "object"),
    x: finite(object.x, 0),
    y: finite(object.y, 0),
    width: finite(object.w, 1),
    height: finite(object.h, 1),
  };
}

/** Map one persisted object; unsupported or unsafe objects are omitted. */
export function mapSlideObject(object: ModelObject): RenderObject | null {
  const geometry = mapGeometry(object);
  switch (object.kind) {
    case "text": {
      const runs = mapRuns(object.rich);
      return {
        ...geometry,
        kind: "text",
        text: string(object.content),
        ...(runs ? { runs } : {}),
      };
    }
    case "button":
      return { ...geometry, kind: "button", label: string(object.label, "Button") || "Button" };
    case "image": {
      if (!isAllowedImageSource(object.src)) return null;
      return { ...geometry, kind: "image", src: object.src, alt: "" };
    }
    case "shape": {
      const stroke = isAllowedShapeColor(object.stroke) ? object.stroke : DEFAULT_STROKE;
      const fill = isAllowedShapeColor(object.fill) ? object.fill : DEFAULT_FILL;
      const shape =
        object.shape === "ellipse" || object.shape === "line" ? object.shape : DEFAULT_SHAPE;
      return {
        ...geometry,
        kind: "shape",
        shape,
        stroke,
        strokeWidth: finite(object.strokeWidth, 2),
        fill,
      };
    }
    default:
      return null;
  }
}

function mapObjects(objects: readonly ModelObject[]): readonly RenderObject[] {
  return objects.flatMap((object) => {
    const mapped = mapSlideObject(object);
    return mapped ? [mapped] : [];
  });
}

function mapBackground(background: ModelBackground, fallbackId: string): RenderBackground {
  return {
    id: string(background.id, fallbackId),
    ...(isAllowedImageSource(background.paint) ? { paint: background.paint } : {}),
    objects: mapObjects(background.objects),
  };
}

function mapCard(
  card: ModelCard,
  index: number,
  backgroundIds: ReadonlySet<string>,
  fallbackBackgroundId: string,
): RenderCard {
  const id = string(card.id, `card-${index + 1}`);
  const backgroundId =
    typeof card.bgId === "string" && backgroundIds.has(card.bgId)
      ? card.bgId
      : fallbackBackgroundId;
  return {
    id,
    backgroundId,
    ...(isAllowedImageSource(card.paint) ? { paint: card.paint } : {}),
    transition: string(card.transition, "none"),
    objects: mapObjects(card.objects),
  };
}

/** Convert the complete app stack while retaining card/background order. */
export function mapSlideDocument(stack: SlideStack): SlideDocument {
  const sourceBackgrounds = stack.backgrounds.length
    ? stack.backgrounds
    : [{ id: "bg-default", objects: [] }];
  const backgrounds = sourceBackgrounds.map((background, index) =>
    mapBackground(background, `bg-${index + 1}`),
  );
  const backgroundIds = new Set(backgrounds.map((background) => background.id));
  const fallbackBackgroundId = backgrounds[0].id;
  const cards = stack.cards.length
    ? stack.cards.map((card, index) => mapCard(card, index, backgroundIds, fallbackBackgroundId))
    : [
        {
          id: "card-default",
          backgroundId: fallbackBackgroundId,
          transition: "none",
          objects: [],
        },
      ];
  return {
    version: finite(stack.version, 2),
    width: finite(stack.width, DEFAULT_WIDTH),
    height: finite(stack.height, DEFAULT_HEIGHT),
    backgrounds,
    cards,
  };
}

export interface SlideStateOptions {
  readonly layer?: SlideLayer | "bg";
  readonly mode?: SlideMode;
  readonly tool?: SlideTool;
  readonly paintTool?: SlidePaintTool;
  readonly paintColor?: string;
  readonly paintSize?: number;
  readonly selectedId?: string | null;
  readonly editable?: boolean;
}

/** Map app state plus transient editor state into the public widget shape. */
export function mapSlideState(stack: SlideStack, options: SlideStateOptions = {}): SlideState {
  const document = mapSlideDocument(stack);
  const card = Math.max(
    0,
    Math.min(Math.floor(finite(stack.current, 0)), document.cards.length - 1),
  );
  return {
    document,
    card,
    layer: options.layer === "bg" ? "background" : (options.layer ?? "card"),
    mode: options.mode ?? "author",
    tool: options.tool ?? "pointer",
    paintTool: options.paintTool ?? "pencil",
    paintColor: options.paintColor ?? "#000000",
    paintSize: Math.max(1, finite(options.paintSize, 1)),
    selectedId: options.selectedId ?? null,
    editable: options.editable ?? true,
  };
}

// Kept as a type-only reference so this adapter documents that links remain
// app policy and cannot accidentally become renderer object fields.
export type SlideModelLink = SlideLink;

export type SlideDesignItem = DesignItem &
  (
    | { readonly kind: "object"; readonly layer: SlideLayer; readonly object: RenderObject }
    | { readonly kind: "paint"; readonly layer: SlideLayer; readonly paint?: string }
  );

export interface SlideObjectSurfaceRef {
  readonly layer: SlideLayer;
  readonly index: number;
  readonly objectId: string;
}

/** DesignSurface identity for one model object. Unique even when persisted ids collide. */
export function slideObjectSurfaceId(layer: SlideLayer, index: number, objectId: string): string {
  return `object:${layer}:${index}:${objectId}`;
}

export function parseSlideObjectSurfaceId(id: string): SlideObjectSurfaceRef | null {
  const match = /^object:(background|card):(\d+):(.*)$/.exec(id);
  if (!match) return null;
  const index = Number(match[2]);
  if (!Number.isInteger(index)) return null;
  return { layer: match[1] as SlideLayer, index, objectId: match[3] };
}

/** The Slide widget selects a persisted object id. DesignSurface keys do not. */
export function slideModelSelectionId(surfaceId: string | null): string | null {
  if (surfaceId === null) return null;
  return parseSlideObjectSurfaceId(surfaceId)?.objectId ?? null;
}

/** Bitmap bytes are content. Geometry and id are what keep the canvas mounted. */
function slideItemIdentity(item: SlideDesignItem): string {
  if (item.kind !== "paint") return JSON.stringify(item);
  const { paint: _paint, ...rest } = item;
  return JSON.stringify(rest);
}

function writePaint(item: SlideDesignItem & { kind: "paint" }, paint: string | undefined): void {
  if (item.paint === paint) return;
  (item as { paint?: string }).paint = paint;
}

/** One reconciler per editor; mutable model objects need value comparison. */
export function createSlideItemsOf(): (
  stack: SlideStack,
  layer: SlideLayer,
  options?: { readonly locked?: boolean },
) => readonly SlideDesignItem[] {
  let previous = new Map<string, { key: string; item: SlideDesignItem }>();
  return (stack, layer, options) => {
    const locked = options?.locked === true;
    const document = mapSlideDocument(stack);
    // current can sit past the last card. Paint and objects must come from
    // the same clamped card; an unclamped lookup falls back to card 0.
    const cardIndex = Math.max(0, Math.min(stack.current, Math.max(0, stack.cards.length - 1)));
    const card = document.cards[cardIndex] ?? document.cards[0];
    const background = document.backgrounds.find(
      (background) => background.id === card.backgroundId,
    )!;
    const next = new Map<string, { key: string; item: SlideDesignItem }>();
    const retain = (item: SlideDesignItem): SlideDesignItem => {
      // The bitmap is content. Including it in the key minted a new object
      // after every stroke, and DesignSurface (keyed by object reference)
      // tore down the live canvas to load that bitmap back in.
      const key = slideItemIdentity(item);
      const old = previous.get(item.id);
      const entry = old?.key === key ? old : { key, item };
      if (entry === old && item.kind === "paint" && entry.item.kind === "paint") {
        writePaint(entry.item, item.paint);
      }
      next.set(item.id, entry);
      return entry.item;
    };
    const modelCard = stack.cards[cardIndex] ?? stack.cards[0];
    const modelBackground =
      stack.backgrounds.find((candidate) => candidate.id === modelCard?.bgId) ??
      stack.backgrounds[0];
    const items: SlideDesignItem[] = [];
    for (const [model, source, itemLayer] of [
      [modelBackground, background, "background"],
      [modelCard, card, "card"],
    ] as const) {
      items.push(
        retain({
          id: `paint:${itemLayer}:${source.id}`,
          kind: "paint",
          layer: itemLayer,
          x: 0,
          y: 0,
          width: document.width,
          height: document.height,
          selectable: false,
          paint: source.paint,
        }),
      );
      // Index into the persisted array, not the filtered render list, so a
      // duplicate or missing id still points at one model object.
      model?.objects.forEach((candidate, index) => {
        const object = mapSlideObject(candidate);
        if (!object) return;
        items.push(
          retain({
            id: slideObjectSurfaceId(itemLayer, index, object.id),
            x: object.x,
            y: object.y,
            width: object.width,
            height: object.height,
            selectable: itemLayer === layer,
            // A read-only peer locks every object. Omitting the field while
            // editing keeps the identity key stable for the unlocked path.
            ...(locked ? { locked: true } : {}),
            kind: "object",
            layer: itemLayer,
            object,
          }),
        );
      });
    }
    previous = next;
    return items;
  };
}

/**
 * The composed DesignSurface author view is the default (S4). The original
 * author path stays reachable with `localStorage["yore.slide.designSurface"]="0"`
 * until S5 deletes it.
 */
export function slideDesignSurfaceEnabled(value: string | null): boolean {
  return value !== "0";
}

/** The author view's keyboard commands, as values the driver can apply. */
export type SlideAuthorKeyCommand =
  | { readonly type: "undo" }
  | { readonly type: "redo" }
  | { readonly type: "delete" }
  | {
      readonly type: "nudge";
      readonly dx: number;
      readonly dy: number;
      readonly resize: boolean;
      readonly fine: boolean;
    };

export interface SlideAuthorKey {
  readonly key: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly inText: boolean;
  readonly inLocalControl?: boolean;
}

const ARROWS: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * Typing always wins: nothing here fires while a text field, an in-place text
 * edit or a control that owns its own keys (a slider) has the input. Arrows
 * follow the geometry leaf's nudge rules: one grid step, Shift resizes from
 * the south-east corner, Ctrl forces one pixel.
 */
export function slideAuthorKeyCommand(event: SlideAuthorKey): SlideAuthorKeyCommand | null {
  if (event.inText || event.inLocalControl || event.alt) return null;
  const mod = event.ctrl || event.meta;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (mod && key === "z") return { type: event.shift ? "redo" : "undo" };
  if (mod && key === "y") return { type: "redo" };
  if (event.meta) return null;
  if (!mod && (key === "Delete" || key === "Backspace")) return { type: "delete" };
  const arrow = ARROWS[key];
  if (arrow)
    return { type: "nudge", dx: arrow[0], dy: arrow[1], resize: event.shift, fine: event.ctrl };
  return null;
}
