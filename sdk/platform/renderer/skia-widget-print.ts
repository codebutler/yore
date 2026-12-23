// A widget and everything under it as a paged document: the Skia renderer's
// half of `Widget.print` where a host prints a PDF. The subtree is laid out
// again on its own, as wide as the page and as tall as it needs, in ink on
// paper — what the DOM's print sheet (`dom/print-styles.ts`) does to the live
// page — and drawn once per page (`document-pages.ts`). The scene on screen is
// not touched.
//
// Pure over values: the renderer makes the copy's tree and draws it.

import type { PageLink, PageSpan } from "./document-pages.ts";
import type { Rect } from "./geometry-contract.ts";
import type { TypographyState } from "./paint-contract.ts";
import type { LaidOutNode } from "./scene-layout-core.ts";
import type { SkiaLineMetrics } from "./skia-api.ts";
import type { LayoutState } from "./layout-state.ts";
import type { RenderSnapshot, WidgetKind, WidgetState } from "./types.ts";
import type { StyledParagraph } from "./skia-paragraph.ts";
import type { WidgetId } from "./widget-id-contract.ts";

export interface PrintedScene {
  get(id: WidgetId): {
    readonly id: WidgetId;
    readonly kind: WidgetKind;
    readonly state: WidgetState;
    readonly children: readonly WidgetId[];
  };
}

/** What only draws with something the copy cannot have: its content is held
 *  by an editor, a page or a player that belongs to the widget on screen. */
const NOT_PRINTED: ReadonlySet<WidgetKind> = new Set<WidgetKind>([
  "rich-text-editor",
  "code-editor",
  "terminal-surface",
  "web-view",
  "media-player",
  "engine-surface",
]);

/** What stops a widget from growing with its content, or places it somewhere
 *  in a window: paper has neither. */
function released(layout: LayoutState): LayoutState {
  const {
    position: _position,
    inset: _inset,
    top: _top,
    right: _right,
    bottom: _bottom,
    left: _left,
    centerLeft: _centerLeft,
    centerTop: _centerTop,
    height: _height,
    minHeight: _minHeight,
    maxHeight: _maxHeight,
    grow: _grow,
    shrink: _shrink,
    basis: _basis,
    ...rest
  } = layout;
  return { ...rest, position: "relative", overflowX: "visible", overflowY: "visible" };
}

/** The part of a widget's type that what is inside it takes on. */
export function inheritedTypography(style: TypographyState): TypographyState {
  const { family, size, weight, lineHeight, italic, fontStyle, letterSpacing } = style;
  return {
    ...(family === undefined ? {} : { family }),
    ...(size === undefined ? {} : { size }),
    ...(weight === undefined ? {} : { weight }),
    ...(lineHeight === undefined ? {} : { lineHeight }),
    ...(italic === undefined ? {} : { italic }),
    ...(fontStyle === undefined ? {} : { fontStyle }),
    ...(letterSpacing === undefined ? {} : { letterSpacing }),
  };
}

/** `id` and all under it as a tree of its own, under `rootId`: `width` CSS px
 *  wide, in the type it inherits where it is. */
export function printedSnapshot(
  scene: PrintedScene,
  id: WidgetId,
  root: {
    readonly id: WidgetId;
    readonly width: number;
    readonly typography: TypographyState | undefined;
  },
): RenderSnapshot {
  const copy = (at: WidgetId): RenderSnapshot => {
    const { kind, state, children } = scene.get(at);
    if (NOT_PRINTED.has(kind)) throw new Error(`Printing a ${kind} is not available here`);
    // Paper is light: a subtree pinned to light is already right, and pinning
    // it again would give it the screen's light palette, not ink.
    const { colorScheme, ...paint } = state.paint;
    const light = colorScheme === "light" ? { ...state, paint } : state;
    return {
      id: at,
      kind,
      state: at === id ? { ...light, layout: released(state.layout) } : light,
      children: children.map(copy),
    };
  };
  const printed = copy(id);
  return {
    id: root.id,
    kind: "box",
    state: {
      ...printed.state,
      layout: { mode: "block", width: { unit: "px", value: root.width } },
      paint: root.typography ? { typography: root.typography } : {},
      content: {},
      control: {},
      semantics: {},
      interactions: {},
    } as WidgetState,
    children: [printed],
  };
}

/** The laid-out copy, and how it shapes text. */
export interface PrintedLayout {
  readonly scene: PrintedScene;
  layout(id: WidgetId): LaidOutNode;
  /** The lines `text` sets in, and where its ranges sit in them. */
  shape<T>(
    text: string,
    style: TypographyState,
    width: number,
    styled: StyledParagraph["state"] | null,
    read: (lines: readonly SkiaLineMetrics[], ranges: (from: number, to: number) => Box[]) => T,
  ): T;
}
type Box = Readonly<{ left: number; top: number; width: number; height: number }>;

/** What holds others and may be cut anywhere between them. */
const CONTAINERS: ReadonlySet<WidgetKind> = new Set<WidgetKind>([
  "application-window",
  "window-body",
  "surface",
  "box",
  "row",
  "column",
  "grid",
  "stack",
  "scroll-view",
  "list",
  "tree",
]);
/** A text no taller than this many of its type sizes is one line. */
const ONE_LINE = 2;

export interface PrintedPages {
  readonly width: number;
  readonly height: number;
  readonly unbreakable: readonly PageSpan[];
  readonly breaks: readonly number[];
  readonly links: readonly PageLink[];
  /** Whether `id` and all in it ends before a new page that was asked for
   *  at `top`: its shadow does not go on there. */
  endsBefore(id: WidgetId, top: number): boolean;
}

const absolute = (href: string): string | null => (URL.canParse(href) ? new URL(href).href : null);

/** How large the printed widget is, where a page may end, where one must
 *  start, and what is a link. `width` is the page's; what sticks out of it is
 *  counted, and the whole drawn smaller, as a browser fits a page. */
export function printedPages(at: PrintedLayout, id: WidgetId, width: number): PrintedPages {
  const unbreakable: PageSpan[] = [];
  const breaks: number[] = [];
  const links: PageLink[] = [];
  const ends = new Map<WidgetId, number>();
  let right = width;
  let bottom = 0;
  const text = (node: LaidOutNode, value: string, styled: StyledParagraph["state"] | null) => {
    const style = node.paint.typography ?? {};
    const box: Rect = node.textRect ?? node.contentRect;
    const size = typeof style.size === "number" ? style.size : 14;
    const linked = styled?.links.length ? styled : null;
    if (box.height <= size * ONE_LINE && !linked) {
      unbreakable.push({ top: box.top, bottom: box.bottom });
      return;
    }
    // Text set around a float is not shaped the same way again here: its
    // lines and links are left out rather than put in the wrong place.
    if (node.textWrap?.length) return;
    at.shape(value, style, box.width, styled, (lines, ranges) => {
      for (const line of lines)
        unbreakable.push({
          top: box.top + line.baseline - line.ascent,
          bottom: box.top + line.baseline + line.descent,
        });
      linked?.links.forEach(({ href }, index) => {
        const address = absolute(href);
        if (address === null) return;
        const rects = linked.ranges
          .filter((range) => range.link === index)
          .flatMap((range) => ranges(range.start, range.end))
          .map((rect) => ({
            left: box.left + rect.left,
            right: box.left + rect.left + rect.width,
            top: box.top + rect.top,
            bottom: box.top + rect.top + rect.height,
          }));
        if (rects.length) links.push({ href: address, rects });
      });
    });
  };
  /** Where the boxes of `child` and all in it end. */
  const end = (child: WidgetId): number => {
    const { rect, layout } = at.layout(child);
    if (layout.hidden) return -Infinity;
    let last = rect.bottom;
    for (const each of at.scene.get(child).children) last = Math.max(last, end(each));
    ends.set(child, last);
    return last;
  };
  const visit = (child: WidgetId, clip: Rect | null) => {
    const { kind, state, children } = at.scene.get(child);
    const node = at.layout(child);
    if (node.layout.hidden) return;
    const { rect } = node;
    right = Math.max(right, Math.min(rect.right, clip?.right ?? Infinity));
    bottom = Math.max(bottom, Math.min(rect.bottom, clip?.bottom ?? Infinity));
    if (clip && (rect.top >= clip.bottom || rect.bottom <= clip.top)) return;
    if (state.layout.pageBreakBefore && rect.top > 0) breaks.push(rect.top);
    const { linkHref } = state.content;
    const href = linkHref === undefined ? null : absolute(linkHref);
    if (href !== null) links.push({ href, rects: [rect] });
    if (state.paint.recipe === "list-row") unbreakable.push(rect);
    if (node.inlineParagraph) {
      const { text: value, styled } = node.inlineParagraph;
      text(node, value, styled.state);
    } else if (node.text !== null && !node.inlineTextPainted)
      text(node, node.text, node.styledText);
    else if (!CONTAINERS.has(kind) && !children.length) unbreakable.push(rect);
    const clipped = [node.layout.overflowX, node.layout.overflowY].some(
      (overflow) => overflow !== undefined && overflow !== "visible",
    );
    for (const each of children) visit(each, clipped ? rect : clip);
  };
  visit(id, null);
  if (breaks.length) end(id);
  return {
    width: right,
    height: bottom,
    unbreakable,
    breaks,
    links,
    // Pages are cut at half pixels.
    endsBefore: (child, top) =>
      breaks.some((at) => Math.abs(at - top) <= 0.5) && (ends.get(child) ?? Infinity) <= top + 0.5,
  };
}
