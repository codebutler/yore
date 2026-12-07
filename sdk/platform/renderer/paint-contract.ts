import type { ThemeColor } from "./color-contract.ts";
import type { Insets, Length } from "./layout-state.ts";
import type { WidgetId } from "./widget-id-contract.ts";

// Value-only painting and typography state, independent of renderer implementations.

export interface BorderState {
  readonly width: number;
  readonly color: ThemeColor;
  readonly pattern: "solid" | "dashed" | "dotted";
}

export interface ShadowState {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly blur: number;
  readonly spread: number;
  readonly color: ThemeColor;
  readonly inset?: boolean;
}

/** Where a focus ring sits: inside the border, round the outside (a control
 *  too small to hold one), or not at all. */
export type FocusRingPlacement = "inside" | "outside" | "none";

export interface OutlineState {
  readonly width: number;
  readonly color: ThemeColor;
  readonly offset: number;
  readonly pattern?: "solid" | "dashed" | "dotted";
}

export interface GradientStop {
  readonly color: ThemeColor;
  readonly position?: number;
}

export interface LinearGradientState {
  readonly angleDegrees: number;
  readonly stops: readonly GradientStop[];
}

export interface RepeatingGradientStop {
  readonly color: ThemeColor;
  readonly position?: Length;
}

export interface RepeatingLinearGradientState {
  readonly angleDegrees: number;
  readonly stops: readonly RepeatingGradientStop[];
}

export interface RadialGradientState {
  readonly shape: "circle" | "ellipse";
  readonly center: readonly [number, number];
  readonly stops: readonly GradientStop[];
}

export interface TransformState {
  readonly translateX?: number | Length;
  readonly translateY?: number | Length;
  readonly scaleX?: number;
  readonly scaleY?: number;
  readonly rotateDegrees?: number;
  readonly rotateYDegrees?: number;
  /** Named edge/center, or a fraction of the border box dimension. */
  readonly originX?: "left" | "center" | "right" | number;
  readonly originY?: "top" | "center" | "bottom" | number;
}

export type MotionProperty =
  | "width"
  | "height"
  | "minWidth"
  | "minHeight"
  | "maxWidth"
  | "maxHeight"
  | "padding"
  | "margin"
  | "marginLeft"
  | "marginRight"
  | "opacity"
  | "brightness"
  | "transform"
  | "background"
  | "foreground"
  | "border"
  | "borderTop"
  | "borderRight"
  | "borderBottom"
  | "borderLeft"
  | "shadow";

export interface MotionState {
  readonly properties: readonly MotionProperty[];
  readonly durationMs: number;
  readonly delayMs?: number;
  readonly easing: "linear" | "ease" | "ease-in" | "ease-out" | "ease-in-out";
}

export type AnimationState =
  | {
      readonly kind: "marquee";
      readonly durationMs: number;
      readonly steps: number;
    }
  | {
      readonly kind: "pulse";
      readonly durationMs: number;
    }
  | {
      readonly kind: "attention";
      readonly durationMs: number;
    }
  | {
      readonly kind: "background-pulse";
      readonly durationMs: number;
      readonly from: ThemeColor;
      readonly to: ThemeColor;
    }
  /** A steady turn about the box's centre, one revolution per `durationMs`:
   *  flat (`z`, a sync arrow), or about the vertical axis (`y`) seen in
   *  perspective from `perspective` px away, tipped `tiltXDegrees` about the
   *  horizontal axis (the throbber's globe). Stills under reduced motion. */
  | {
      readonly kind: "spin";
      readonly durationMs: number;
      readonly axis: "z";
    }
  | {
      readonly kind: "spin";
      readonly durationMs: number;
      readonly axis: "y";
      readonly perspective: number;
      readonly tiltXDegrees: number;
    };

export interface PaintRefinementState {
  readonly foreground?: ThemeColor;
  readonly background?: ThemeColor;
  /** A colour painted over the fill (after any gradient), in the fill's box. */
  readonly overlay?: ThemeColor;
  readonly linearGradient?: LinearGradientState;
  readonly border?: BorderState;
  readonly borderTop?: BorderState;
  readonly borderBottom?: BorderState;
  readonly shadow?: ShadowState;
  readonly outline?: OutlineState;
  /** Draw the desktop's focus ring (`focus-ring.ts`): resolved against the
   *  widget's border into an outline. A later explicit `outline` wins. */
  readonly focusRing?: FocusRingPlacement;
  readonly transform?: TransformState;
  readonly opacity?: number;
  readonly weight?: "normal" | "medium" | "bold" | number;
  readonly underline?: boolean;
  readonly underlineColor?: ThemeColor;
  readonly cursor?: PaintState["cursor"];
}

export interface NamedPaintStates {
  readonly hover?: PaintRefinementState;
  readonly parentHover?: PaintRefinementState;
  readonly pressed?: PaintRefinementState;
  readonly selected?: PaintRefinementState;
  readonly focus?: PaintRefinementState;
  readonly focusWithin?: PaintRefinementState;
}

export interface TypographyState {
  readonly family?:
    | "ui"
    | "mono"
    | "code"
    | "classic-mono"
    | "serif"
    | "display"
    | "workbench"
    | "technical"
    | "chat"
    | "handwriting"
    /** Long-form reading text: documents, articles (Cairo). */
    | "prose";
  readonly size?: number | Length | "inherit";
  readonly weight?: "normal" | "medium" | "bold" | number;
  readonly lineHeight?: number | Length | "normal";
  readonly align?: "left" | "center" | "right" | "justify";
  readonly uppercase?: boolean;
  readonly nowrap?: boolean;
  readonly strike?: boolean;
  readonly underline?: boolean;
  readonly underlineColor?: ThemeColor;
  readonly wrapAnywhere?: boolean;
  readonly italic?: boolean;
  /** Explicit slant takes precedence over the legacy italic flag. */
  readonly fontStyle?: "normal" | "italic" | "oblique";
  readonly letterSpacing?: number | "inherit";
  readonly ellipsis?: boolean;
  readonly pre?: boolean;
  readonly preLine?: boolean;
  readonly preWrap?: boolean;
  readonly wordBreak?: "normal" | "break-all" | "break-word";
  readonly tabularNumbers?: boolean;
  /** Lines run top to bottom (a sideways tab label on a vertical strip). */
  readonly vertical?: boolean;
  readonly textShadow?: Omit<ShadowState, "spread" | "inset">;
}

export type PaintRecipe =
  | "plain"
  | "link"
  | "window"
  | "toolbar"
  | "tool-button"
  | "button"
  | "tint-button"
  | "ghost-button"
  | "input"
  | "bare-input"
  | "select"
  | "listbox"
  | "list-row"
  | "scroll-region"
  | "data-table-header"
  | "data-table-header-sortable"
  | "segmented-bar"
  | "segmented-item"
  | "segmented-pill-bar"
  | "segmented-pill-item"
  | "tabs"
  | "tab"
  | "tabs-subtle"
  | "tab-subtle"
  | "tabs-connected"
  | "tab-connected"
  | "tab-panel"
  | "tabs-connected-bottom"
  | "tab-connected-bottom"
  | "tab-panel-bottom"
  | "taskbar-start"
  | "status-bar"
  | "throbber"
  | "progress"
  | "progress-chunky"
  | "paper-window"
  | "ruled-note"
  | "empty-state"
  | "icon-grid"
  | "icon-grid-tile"
  | "desktop-icon";

/** A line along a box edge. Endpoint outsets allow adjacent segments to
 * meet without repainting their shared junction. Omitted: a square cap. */
export interface EdgeStrokeState extends BorderState {
  readonly startOutset?: number;
  readonly endOutset?: number;
}

/** A state a widget can be forced to paint as if it were in: a designer's
 *  preview of a state look. Real interaction still applies on top. */
export type PreviewState = "hover" | "pressed" | "selected" | "focus";

export interface PaintState {
  /** Paint as if hovered / pressed / selected / focused, whatever the pointer
   *  and focus really are (see `setPreviewState`). */
  readonly previewState?: PreviewState;
  /** Strokes along a box's edges, above its children and independent of layout. */
  readonly edgeStrokes?: {
    readonly top?: EdgeStrokeState;
    readonly right?: EdgeStrokeState;
    readonly bottom?: EdgeStrokeState;
    readonly left?: EdgeStrokeState;
  };
  /** A frame whose top edge passes through a child title, leaving that
   * child's bounds open. The stroke is paint only; it consumes no layout. */
  readonly titledFrame?: {
    readonly title: WidgetId;
    readonly border: BorderState & { readonly pattern: "solid" };
  };
  readonly foreground?: ThemeColor;
  readonly background?: ThemeColor;
  /** A colour painted over the fill (after any gradient), in the fill's box. */
  readonly overlay?: ThemeColor;
  /** Insets of the background/gradient paint bounds; do not affect layout or content. */
  readonly backgroundInset?: Insets;
  readonly linearGradient?: LinearGradientState;
  readonly repeatingLinearGradient?: RepeatingLinearGradientState;
  readonly radialGradient?: RadialGradientState;
  readonly border?: BorderState;
  readonly borderTop?: BorderState;
  readonly borderRight?: BorderState;
  readonly borderBottom?: BorderState;
  readonly borderLeft?: BorderState;
  readonly shadow?: ShadowState;
  readonly shadows?: readonly ShadowState[];
  readonly outline?: OutlineState | "none";
  /** The node is where the keyboard is inside the focus stop around it (a
   *  multi-select tree's focus row, a table's cursor row): it wears the focus
   *  ring while that focus stop has keyboard-visible focus (`focus-ring.ts`). */
  readonly focusMark?: boolean;
  readonly transform?: TransformState;
  readonly motion?: MotionState;
  readonly animation?: AnimationState;
  readonly states?: NamedPaintStates;
  readonly radius?:
    | number
    | {
        readonly topLeft: number;
        readonly topRight: number;
        readonly bottomRight: number;
        readonly bottomLeft: number;
      };
  readonly opacity?: number;
  readonly visibility?: "visible" | "hidden";
  readonly brightness?: number;
  readonly saturation?: number;
  readonly backdropBlur?: number;
  /** Paint this subtree as the desktop would in `light` or `dark` mode —
   *  theme tokens and light/dark pairs resolve for that mode, in the user's
   *  current accent — whatever mode the desktop is in (a designer's
   *  preview). Absent: the desktop's own mode. */
  readonly colorScheme?: "light" | "dark";
  readonly texture?: "checkerboard";
  /** Ruled lines behind the text, as on a note pad: one line per line of
   *  text (the period is the resolved line height), each the last pixel row
   *  of its line box, the first line box starting `offset` px below the
   *  padding box's top. The lines scroll with the content. */
  readonly ruledLines?: { readonly color: ThemeColor; readonly offset: number };
  /** A faint square grid behind the content, `spacing` px apart from the
   *  padding box's top-left corner: a 1px line along the left and top edge of
   *  every cell. The grid stays put when the content scrolls. */
  readonly gridLines?: { readonly color: ThemeColor; readonly spacing: number };
  /** A labeled button that opens a menu of choices draws a caret after its
   *  label (`MENU_CARET_TRAILING`, in the padding the widget reserves). An
   *  icon-only menu button gets its corner caret from `hasPopup` instead;
   *  `"none"` withholds it where the glyph already says "menu" (a ⋯). */
  readonly menuCaret?: "trailing" | "none";
  readonly typography?: TypographyState;
  readonly cursor?:
    | "default"
    | "pointer"
    | "text"
    | "grab"
    | "grabbing"
    | "move"
    | "cell"
    | "copy"
    | "crosshair"
    | "not-allowed"
    | "none"
    | "zoom-in"
    | "zoom-out"
    | "col-resize"
    | "row-resize"
    | "ew-resize"
    | "ns-resize"
    | "nesw-resize"
    | "nwse-resize"
    | {
        readonly image: string;
        readonly hotspot: readonly [number, number];
        readonly fallback: "default" | "pointer";
      };
  readonly pointerEvents?: "auto" | "none";
  /** A finger's drags on the widget are the widget's own: the platform
   *  neither scrolls nor zooms under it. */
  readonly ownsTouch?: boolean;
  /** Whether the user may select the widget's text (absent: as its parent). */
  readonly selectableText?: boolean;
  readonly imageRendering?: "auto" | "pixelated" | "crisp-edges";
  readonly objectFit?: "contain" | "cover" | "fill" | "none" | "scale-down";
  readonly willChange?: "transform";
  readonly maskImage?: string;
  readonly scrollbar?: "auto" | "thin" | "none";
  /** Every scroller in this subtree (this box included) uses the compact
   *  scrollbar. A scope, where `scrollbar` is one element's own. */
  readonly scrollbars?: "thin";
  readonly recipe?: PaintRecipe;
}
