// The one lowering from typed layout and paint values to CSS declarations.
// The DOM renderer writes them as a widget's inline style (`applyLayout`,
// `applyPaint`), and the recipe stylesheet writes a recipe's typed defaults
// with the same function (`recipe-css.ts`), so a value means one thing in
// both places. A declaration whose value is `undefined` clears the property:
// inline, that removes an earlier value; in a rule it is left out.
//
// Pure and headless: no document at load, so recipe tests run under bun.

import { isBoldWeight } from "../../font-assets.ts";
import type { BorderState, LayoutState, Length, PaintState } from "../types.ts";
import { cssColor as color } from "./css-color.ts";
import { cssCursor } from "./css-cursor.ts";
import { domFontFamily, fauxBoldFaceCss } from "./dom-fonts.ts";
import { CHECKERBOARD_SURFACE } from "../checkerboard-surface.ts";
import {
  alignContent,
  alignItems,
  borderRadius,
  boxShadows,
  gridLineBackground,
  insets,
  justifyContent,
  length,
  linearGradient,
  radialGradient,
  repeatingLinearGradient,
  ruledBackground,
  spinKeyframes,
  transform,
} from "./paint-css.ts";

export type Declaration = readonly [property: string, value: string | undefined];

function px(value: number | undefined): string | undefined {
  return value === undefined ? undefined : `${String(value)}px`;
}

function rule(value: BorderState | undefined): string | undefined {
  return value && `${String(value.width)}px ${value.pattern} ${color(value.color)}`;
}

/** `selectableText` as `user-select`. */
export function userSelectCss(selectable: boolean | undefined): string | undefined {
  return selectable === undefined ? undefined : selectable ? "text" : "none";
}

/** Keep the classic WebKit scrollbar skin authoritative for the compact
 * variant. Chromium gives a non-auto `scrollbar-width` declaration precedence
 * over `::-webkit-scrollbar`, which turns our custom 10px rail into the native
 * overlay scrollbar. The semantic data marker still selects the exact compact
 * dimensions in the scrollbar sheet. `none` remains native too for engines
 * that do not expose the WebKit pseudo-elements. */
export function scrollbarWidthStyleValue(
  value: PaintState["scrollbar"],
): "auto" | "none" | undefined {
  return value === "thin" ? undefined : value;
}

const LENGTHS: ReadonlyArray<readonly [keyof LayoutState, string]> = [
  ["top", "top"],
  ["right", "right"],
  ["bottom", "bottom"],
  ["left", "left"],
  ["width", "width"],
  ["height", "height"],
  ["minWidth", "min-width"],
  ["minHeight", "min-height"],
  ["maxWidth", "max-width"],
  ["maxHeight", "max-height"],
];

/** How the element realizing a layout sizes itself. */
export interface LayoutElementTraits {
  /** False for an element whose CSS intrinsic size is not content: a
   *  `<canvas>`'s is its backing store, the box times the display density.
   *  A min-content floor there lowers to zero, as a Yoga canvas leaf (no
   *  measure) resolves it; otherwise a Fill canvas at density 2 grows by
   *  its backing on every resize until the backing caps (#2325 turned every
   *  Fill floor into min-content, and the desktop layer's savers and
   *  wallpapers drew a picture six times the screen). */
  readonly contentMinimum?: boolean;
}

/** Every layout key a widget or recipe may carry, lowered. `verticalAlignment`
 *  and `hidden` are left to the renderer: they depend on the element. */
export function layoutDeclarations(
  changes: Partial<LayoutState>,
  traits: LayoutElementTraits = {},
): Declaration[] {
  const out: Declaration[] = [];
  if ("boxSizing" in changes) out.push(["box-sizing", changes.boxSizing]);
  if ("mode" in changes) {
    const mode = changes.mode;
    out.push([
      "display",
      mode === undefined
        ? undefined
        : mode === "row" || mode === "column"
          ? changes.inline
            ? "inline-flex"
            : "flex"
          : mode === "grid"
            ? "grid"
            : mode === "flow"
              ? // A block formatting context: it contains its floats.
                changes.inline
                ? "inline-block"
                : "flow-root"
              : changes.inline
                ? "inline-block"
                : "block",
    ]);
    out.push(["flex-direction", mode === "row" ? "row" : mode === "column" ? "column" : undefined]);
    if (mode === "stack") out.push(["position", "relative"]);
  }
  if ("position" in changes) out.push(["position", changes.position]);
  if ("float" in changes) out.push(["float", changes.float]);
  if ("clear" in changes) out.push(["clear", changes.clear]);
  if ("inset" in changes) out.push(["inset", changes.inset && insets(changes.inset)]);
  for (const [key, property] of LENGTHS) {
    if (key in changes) {
      const value = changes[key] as Length | undefined;
      const floorless =
        traits.contentMinimum === false &&
        value?.unit === "min-content" &&
        (key === "minWidth" || key === "minHeight");
      out.push([property, floorless ? "0px" : value && length(value)]);
    }
  }
  // Placed from the frame's middle: half its padding box plus the offset, on
  // a whole pixel (the Yoga layout rounds the same way). After `left`/`top`,
  // which the renderer writes again with it (LAYOUT_GROUPS), so it wins.
  if (changes.centerLeft !== undefined)
    out.push(["left", `round(nearest, calc(50% + ${String(changes.centerLeft)}px), 1px)`]);
  if (changes.centerTop !== undefined)
    out.push(["top", `round(nearest, calc(50% + ${String(changes.centerTop)}px), 1px)`]);
  if ("grow" in changes) out.push(["flex-grow", changes.grow?.toString()]);
  if ("shrink" in changes) out.push(["flex-shrink", changes.shrink?.toString()]);
  if ("basis" in changes) out.push(["flex-basis", changes.basis && length(changes.basis)]);
  if ("gap" in changes) out.push(["gap", px(changes.gap)]);
  if ("rowGap" in changes) out.push(["row-gap", px(changes.rowGap)]);
  if ("columnGap" in changes) out.push(["column-gap", px(changes.columnGap)]);
  if ("padding" in changes) out.push(["padding", changes.padding && insets(changes.padding)]);
  if ("paddingTop" in changes) out.push(["padding-top", px(changes.paddingTop)]);
  if ("paddingRight" in changes) out.push(["padding-right", px(changes.paddingRight)]);
  if ("paddingBottom" in changes) out.push(["padding-bottom", px(changes.paddingBottom)]);
  if ("paddingLeft" in changes) out.push(["padding-left", px(changes.paddingLeft)]);
  if ("paddingTopSafeArea" in changes) {
    const base = changes.paddingTopSafeArea;
    out.push([
      "padding-top",
      base === undefined ? undefined : `calc(${String(base)}px + env(safe-area-inset-top))`,
    ]);
  }
  if ("paddingBottomSafeArea" in changes) {
    const base = changes.paddingBottomSafeArea;
    out.push([
      "padding-bottom",
      base === undefined ? undefined : `calc(${String(base)}px + env(safe-area-inset-bottom))`,
    ]);
  }
  if ("paddingRightSafeArea" in changes) {
    const base = changes.paddingRightSafeArea;
    out.push([
      "padding-right",
      base === undefined ? undefined : `calc(${String(base)}px + env(safe-area-inset-right))`,
    ]);
  }
  if ("paddingLeftSafeArea" in changes) {
    const base = changes.paddingLeftSafeArea;
    out.push([
      "padding-left",
      base === undefined ? undefined : `calc(${String(base)}px + env(safe-area-inset-left))`,
    ]);
  }
  if ("margin" in changes) out.push(["margin", changes.margin && insets(changes.margin)]);
  if ("marginLeft" in changes)
    out.push(["margin-left", changes.marginLeft && length(changes.marginLeft)]);
  if ("marginRight" in changes)
    out.push(["margin-right", changes.marginRight && length(changes.marginRight)]);
  if ("align" in changes) out.push(["align-items", changes.align && alignItems(changes.align)]);
  if ("alignSelf" in changes)
    out.push([
      "align-self",
      changes.alignSelf === "start" || changes.alignSelf === "end"
        ? `flex-${changes.alignSelf}`
        : changes.alignSelf,
    ]);
  if ("justify" in changes)
    out.push(["justify-content", changes.justify && justifyContent(changes.justify)]);
  if ("contentAlign" in changes)
    out.push(["align-content", changes.contentAlign && alignContent(changes.contentAlign)]);
  if ("wrap" in changes)
    out.push([
      "flex-wrap",
      changes.wrap === undefined ? undefined : changes.wrap ? "wrap" : "nowrap",
    ]);
  if (
    "columns" in changes ||
    "columnTracks" in changes ||
    "columnSubgrid" in changes ||
    "autoColumnsMin" in changes ||
    "autoFillColumnWidth" in changes
  ) {
    out.push([
      "grid-template-columns",
      changes.columnSubgrid
        ? "subgrid"
        : changes.columnTracks !== undefined
          ? changes.columnTracks.map(length).join(" ")
          : changes.autoFillColumnWidth !== undefined
            ? `repeat(auto-fill, ${String(changes.autoFillColumnWidth)}px)`
            : changes.autoColumnsMin !== undefined
              ? `repeat(auto-fill, minmax(${String(changes.autoColumnsMin)}px, 1fr))`
              : changes.columns !== undefined
                ? `repeat(${String(changes.columns)}, minmax(0, 1fr))`
                : undefined,
    ]);
  }
  if ("rowTracks" in changes)
    out.push(["grid-template-rows", changes.rowTracks?.map(length).join(" ")]);
  if ("autoRowTrack" in changes) {
    const track = changes.autoRowTrack;
    out.push([
      "grid-auto-rows",
      typeof track === "string" || track === undefined ? track : length(track),
    ]);
  }
  if ("columnSpan" in changes)
    out.push([
      "grid-column",
      changes.columnSpan === undefined ? undefined : `span ${String(changes.columnSpan)}`,
    ]);
  if ("overflowX" in changes) out.push(["overflow-x", changes.overflowX]);
  if ("overflowY" in changes) out.push(["overflow-y", changes.overflowY]);
  if ("contentVisibility" in changes) out.push(["content-visibility", changes.contentVisibility]);
  if ("intrinsicWidth" in changes || "intrinsicHeight" in changes)
    out.push([
      "contain-intrinsic-size",
      changes.intrinsicWidth === undefined || changes.intrinsicHeight === undefined
        ? undefined
        : `${String(changes.intrinsicWidth)}px ${String(changes.intrinsicHeight)}px`,
    ]);
  if ("containLayout" in changes)
    out.push(["contain", changes.containLayout ? "layout" : undefined]);
  if ("pageBreakBefore" in changes)
    out.push(["break-before", changes.pageBreakBefore ? "page" : undefined]);
  if ("resize" in changes) out.push(["resize", changes.resize]);
  if ("aspectRatio" in changes) out.push(["aspect-ratio", changes.aspectRatio?.toString()]);
  if ("zIndex" in changes) out.push(["z-index", changes.zIndex?.toString()]);
  if ("stickyTop" in changes) {
    out.push(["position", changes.stickyTop === undefined ? undefined : "sticky"]);
    out.push(["top", px(changes.stickyTop)]);
  }
  if ("lineAlign" in changes)
    out.push([
      "vertical-align",
      typeof changes.lineAlign === "number" ? `${String(changes.lineAlign)}em` : changes.lineAlign,
    ]);
  return out;
}

const MOTION_PROPERTIES = {
  width: "width",
  height: "height",
  minWidth: "min-width",
  minHeight: "min-height",
  maxWidth: "max-width",
  maxHeight: "max-height",
  padding: "padding",
  margin: "margin",
  marginLeft: "margin-left",
  marginRight: "margin-right",
  opacity: "opacity",
  brightness: "filter",
  transform: "transform",
  background: "background-color",
  foreground: "color",
  border: "border-color",
  borderTop: "border-top",
  borderRight: "border-right",
  borderBottom: "border-bottom",
  borderLeft: "border-left",
  shadow: "box-shadow",
} as const;

const CHECKERBOARD = `repeating-conic-gradient(rgb(var(--c-accent) / ${String(CHECKERBOARD_SURFACE.opacity)}) 0 25%, transparent 0 50%) 0 0 / ${String(CHECKERBOARD_SURFACE.square * 2)}px ${String(CHECKERBOARD_SURFACE.square * 2)}px`;

/** Every paint key that lowers to a declaration of its own. Left to the
 *  renderer, because they set attributes or read other properties:
 *  `animation`'s kind marker, `colorScheme`, `brightness`/`saturation`
 *  (one composed filter), `menuCaret`, the scrollbar markers, bold's marker,
 *  `states` and `recipe`. */
export function paintDeclarations(changes: Partial<PaintState>): Declaration[] {
  const out: Declaration[] = [];
  if ("foreground" in changes) out.push(["color", changes.foreground && color(changes.foreground)]);
  if ("ruledLines" in changes && changes.ruledLines)
    out.push([
      "background",
      ruledBackground(changes.ruledLines, changes.typography?.lineHeight, changes.background),
    ]);
  else if ("background" in changes)
    out.push(["background-color", changes.background && color(changes.background)]);
  const imageKey =
    "gridLines" in changes ||
    "linearGradient" in changes ||
    "repeatingLinearGradient" in changes ||
    "radialGradient" in changes;
  // A ruled-lines fill writes the `background` shorthand, whose layers any
  // second image write would replace or strip: with no image key of its own
  // changing, the overlay leaves it (and its output) alone.
  if (imageKey || ("overlay" in changes && !changes.ruledLines)) {
    // The overlay wash is the top image layer, a flat two-stop gradient over
    // the fill.
    const wash = changes.overlay && !changes.ruledLines ? color(changes.overlay) : undefined;
    const grid = changes.gridLines && gridLineBackground(changes.gridLines);
    const image =
      radialGradient(changes.radialGradient) ??
      repeatingLinearGradient(changes.repeatingLinearGradient) ??
      linearGradient(changes.linearGradient) ??
      grid?.image;
    out.push([
      "background-image",
      wash ? [`linear-gradient(${wash}, ${wash})`, image].filter(Boolean).join(", ") : image,
    ]);
    // Sizes cycle across the layers: the wash fills its box, the grid tiles.
    if ("gridLines" in changes)
      out.push([
        "background-size",
        grid && (wash ? `auto, ${grid.size}, ${grid.size}` : grid.size),
      ]);
  }
  if ("border" in changes) out.push(["border", rule(changes.border)]);
  if ("borderTop" in changes) out.push(["border-top", rule(changes.borderTop)]);
  if ("borderRight" in changes) out.push(["border-right", rule(changes.borderRight)]);
  if ("borderBottom" in changes) out.push(["border-bottom", rule(changes.borderBottom)]);
  if ("borderLeft" in changes) out.push(["border-left", rule(changes.borderLeft)]);
  if ("shadow" in changes) {
    const shadow = changes.shadow;
    out.push([
      "box-shadow",
      shadow &&
        `${shadow.inset ? "inset " : ""}${String(shadow.offsetX)}px ${String(shadow.offsetY)}px ${String(shadow.blur)}px ${String(shadow.spread)}px ${color(shadow.color)}`,
    ]);
  }
  if ("shadows" in changes)
    out.push(["box-shadow", changes.shadows && boxShadows(changes.shadows)]);
  if ("outline" in changes) {
    const outline = changes.outline;
    out.push([
      "outline",
      outline === "none"
        ? "none"
        : outline &&
          `${String(outline.width)}px ${outline.pattern ?? "solid"} ${color(outline.color)}`,
    ]);
    out.push([
      "outline-offset",
      outline && outline !== "none" ? `${String(outline.offset)}px` : undefined,
    ]);
  }
  if ("transform" in changes) {
    const value = changes.transform;
    out.push(["transform", transform(value)]);
    out.push([
      "transform-origin",
      value?.originX !== undefined || value?.originY !== undefined
        ? `${typeof value.originX === "number" ? `${String(value.originX * 100)}%` : (value.originX ?? "center")} ${typeof value.originY === "number" ? `${String(value.originY * 100)}%` : (value.originY ?? "center")}`
        : undefined,
    ]);
  }
  if ("animation" in changes) {
    const animation = changes.animation;
    out.push([
      "--yore-animation-from",
      animation?.kind === "background-pulse" ? color(animation.from) : undefined,
    ]);
    out.push([
      "--yore-animation-to",
      animation?.kind === "background-pulse" ? color(animation.to) : undefined,
    ]);
    out.push([
      "--yore-spin-perspective",
      animation?.kind === "spin" && animation.axis === "y"
        ? `${String(animation.perspective)}px`
        : undefined,
    ]);
    out.push([
      "--yore-spin-tilt",
      animation?.kind === "spin" && animation.axis === "y"
        ? `${String(animation.tiltXDegrees)}deg`
        : undefined,
    ]);
    out.push([
      "animation",
      animation?.kind === "marquee"
        ? `yore-retained-marquee ${String(animation.durationMs)}ms steps(${String(animation.steps)}) infinite`
        : animation?.kind === "pulse"
          ? `yore-retained-pulse ${String(animation.durationMs)}ms ease-in-out infinite`
          : animation?.kind === "attention"
            ? `yore-widget-attention ${String(animation.durationMs)}ms ease-in-out infinite`
            : animation?.kind === "background-pulse"
              ? `yore-widget-background-pulse ${String(animation.durationMs)}ms ease-in-out infinite`
              : animation?.kind === "spin"
                ? `${spinKeyframes(animation.axis)} ${String(animation.durationMs)}ms linear infinite`
                : undefined,
    ]);
  }
  if ("motion" in changes) {
    const motion = changes.motion;
    out.push([
      "transition",
      motion &&
        motion.properties
          .map(
            (property) =>
              `${MOTION_PROPERTIES[property]} ${String(motion.durationMs)}ms ${motion.easing} ${String(motion.delayMs ?? 0)}ms`,
          )
          .join(", "),
    ]);
  }
  if ("radius" in changes) out.push(["border-radius", borderRadius(changes.radius)]);
  if ("opacity" in changes) out.push(["opacity", changes.opacity?.toString()]);
  if ("visibility" in changes) out.push(["visibility", changes.visibility]);
  if ("backdropBlur" in changes)
    out.push([
      "backdrop-filter",
      changes.backdropBlur === undefined ? undefined : `blur(${String(changes.backdropBlur)}px)`,
    ]);
  if ("texture" in changes)
    out.push(["background", changes.texture === "checkerboard" ? CHECKERBOARD : undefined]);
  if ("cursor" in changes) out.push(["cursor", cssCursor(changes.cursor)]);
  if ("pointerEvents" in changes) out.push(["pointer-events", changes.pointerEvents]);
  if ("ownsTouch" in changes) out.push(["touch-action", changes.ownsTouch ? "none" : undefined]);
  if ("selectableText" in changes) out.push(["user-select", userSelectCss(changes.selectableText)]);
  if ("imageRendering" in changes) out.push(["image-rendering", changes.imageRendering]);
  if ("objectFit" in changes) out.push(["object-fit", changes.objectFit]);
  if ("willChange" in changes) out.push(["will-change", changes.willChange]);
  if ("maskImage" in changes) {
    const mask = changes.maskImage
      ? `url(${encodeURI(changes.maskImage)}) center/contain no-repeat`
      : undefined;
    out.push(["background-color", changes.maskImage ? "currentColor" : undefined]);
    out.push(["-webkit-mask", mask], ["mask", mask]);
  }
  if ("scrollbar" in changes)
    out.push(["scrollbar-width", scrollbarWidthStyleValue(changes.scrollbar)]);
  if ("typography" in changes) out.push(...typographyDeclarations(changes.typography));
  return out;
}

function typographyDeclarations(typography: PaintState["typography"]): Declaration[] {
  const out: Declaration[] = [];
  out.push(["font-family", domFontFamily(typography?.family)]);
  const faux = fauxBoldFaceCss(typography?.family);
  out.push(
    ["--yore-faux-bold", faux.find(([name]) => name === "--yore-faux-bold")?.[1]],
    ["--yore-font-synthesis", faux.find(([name]) => name === "--yore-font-synthesis")?.[1]],
  );
  out.push([
    "font-size",
    typeof typography?.size === "number"
      ? px(typography.size)
      : typography?.size === "inherit"
        ? "inherit"
        : typography?.size && length(typography.size),
  ]);
  out.push([
    "font-weight",
    typography?.weight === "medium" ? "500" : typography?.weight?.toString(),
  ]);
  out.push([
    "line-height",
    typeof typography?.lineHeight === "number"
      ? typography.lineHeight.toString()
      : typography?.lineHeight === "normal"
        ? "normal"
        : typography?.lineHeight && length(typography.lineHeight),
  ]);
  out.push(["text-align", typography?.align]);
  out.push([
    "text-transform",
    typography?.uppercase === undefined ? undefined : typography.uppercase ? "uppercase" : "none",
  ]);
  out.push([
    "white-space",
    typography?.pre
      ? "pre"
      : typography?.preLine
        ? "pre-line"
        : typography?.preWrap
          ? "pre-wrap"
          : typography?.nowrap === undefined
            ? undefined
            : typography.nowrap
              ? "nowrap"
              : "normal",
  ]);
  out.push(["word-break", typography?.wordBreak]);
  if (typography && ("strike" in typography || "underline" in typography)) {
    const decorations = [
      typography.strike ? "line-through" : null,
      typography.underline ? "underline" : null,
    ].filter(Boolean);
    out.push(["text-decoration", decorations.join(" ") || "none"]);
  }
  out.push([
    "text-decoration-color",
    typography?.underlineColor && color(typography.underlineColor),
  ]);
  out.push([
    "overflow-wrap",
    typography?.wrapAnywhere === undefined
      ? undefined
      : typography.wrapAnywhere
        ? "anywhere"
        : "normal",
  ]);
  out.push([
    "font-style",
    typography?.fontStyle ??
      (typography?.italic === undefined ? undefined : typography.italic ? "italic" : "normal"),
  ]);
  out.push([
    "letter-spacing",
    typography?.letterSpacing === undefined
      ? undefined
      : typography.letterSpacing === "inherit"
        ? "inherit"
        : `${String(typography.letterSpacing)}em`,
  ]);
  const textShadow = typography?.textShadow;
  // Bold in a face with no bold cut is the glyph doubled one pixel to the
  // right (font-assets.ts FAUX_BOLD_ROLES), as Skia draws it. The face says
  // whether it has one through the inherited --yore-faux-bold (1 by default:
  // VT323), set wherever a font role is. Keep authored shadows in a custom
  // property so a bold inline run can compose its copy with the widget shadow.
  const bold = boldTypography(typography);
  const authoredShadow = textShadow
    ? `${String(textShadow.offsetX)}px ${String(textShadow.offsetY)}px ${String(textShadow.blur)}px ${color(textShadow.color)}`
    : undefined;
  out.push(["--yore-authored-text-shadow", authoredShadow]);
  out.push([
    "text-shadow",
    bold
      ? authoredShadow
        ? `${FAUX_BOLD_SHADOW}, ${authoredShadow}`
        : `${FAUX_BOLD_SHADOW}, var(--yore-authored-text-shadow, 0 0 0 transparent)`
      : authoredShadow,
  ]);
  out.push(["font-synthesis-weight", bold ? FAUX_BOLD_SYNTHESIS : undefined]);
  out.push([
    "text-overflow",
    typography?.ellipsis === undefined ? undefined : typography.ellipsis ? "ellipsis" : "clip",
  ]);
  out.push([
    "writing-mode",
    typography?.vertical === undefined
      ? undefined
      : typography.vertical
        ? "vertical-rl"
        : "horizontal-tb",
  ]);
  out.push([
    "font-variant-numeric",
    typography?.tabularNumbers === undefined
      ? undefined
      : typography.tabularNumbers
        ? "tabular-nums"
        : "normal",
  ]);
  if (typography?.ellipsis !== undefined) {
    out.push(["white-space", typography.ellipsis ? "nowrap" : "normal"]);
    out.push(["overflow", typography.ellipsis ? "hidden" : "visible"]);
  }
  return out;
}

/** The doubled glyph of faux bold, and the synthesis it suppresses. */
export const FAUX_BOLD_SHADOW = "calc(var(--yore-faux-bold, 1) * 1px) 0 0 currentColor";
export const FAUX_BOLD_SYNTHESIS = "var(--yore-font-synthesis, none)";

/** Whether a typography value draws the faux-bold doubled glyph. */
export function boldTypography(typography: PaintState["typography"]): boolean {
  return isBoldWeight(typography?.weight);
}
