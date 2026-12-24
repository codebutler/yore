// Value-only layout state. Keep editor and host protocols out of this module.

/** A length: pixels, ems, characters, a percentage of the parent, a share of the viewport, a fraction of a grid, or a keyword (auto, fill, content). */
export type Length =
  | {
      /** The length's unit ("px", "em", "percent"…) or keyword ("auto", "fill"). */
      readonly unit: "px";
      /** The number of units. */
      readonly value: number;
    }
  | { readonly unit: "em"; readonly value: number }
  | { readonly unit: "character"; readonly value: number }
  | { readonly unit: "percent"; readonly value: number }
  | { readonly unit: "viewport-width"; readonly value: number }
  | { readonly unit: "viewport-height"; readonly value: number }
  | { readonly unit: "fraction"; readonly value: number }
  | {
      readonly unit: "calculation";
      /** A calculation's first length. */
      readonly left: Length;
      /** A calculation's "add", "subtract", or "min" (the smaller of the two). */
      readonly operator: "add" | "subtract" | "min";
      /** A calculation's second length. */
      readonly right: Length;
    }
  | {
      readonly unit: "environment";
      /** The safe-area inset an environment length names. */
      readonly name:
        | "safe-area-inset-top"
        | "safe-area-inset-right"
        | "safe-area-inset-bottom"
        | "safe-area-inset-left";
    }
  | { readonly unit: "none" }
  | { readonly unit: "auto" }
  | { readonly unit: "fill" }
  | { readonly unit: "content" }
  | { readonly unit: "min-content" }
  | { readonly unit: "max-content" };

export interface Insets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export interface LayoutState {
  readonly boxSizing?: "border-box" | "content-box";
  /** How the children are laid out. `flow` is a document column: its
   *  children stack top to bottom, a child with `float` sits against a side
   *  out of the flow, the text of the children after it wraps beside it and
   *  runs the full width below it, any other child beside it is narrowed to
   *  the room left, and the container's height includes its floats. Its
   *  children's margins are not collapsed by every renderer: give each gap
   *  one margin. */
  readonly mode?: "block" | "flow" | "row" | "column" | "grid" | "stack";
  readonly inline?: boolean;
  /** In a `flow` container: sit against this side, out of the flow, with
   *  the following text wrapping beside it. */
  readonly float?: "left" | "right";
  /** In a `flow` container: start below the earlier floats on these sides
   *  (a float that clears its own side stacks under the one before it). */
  readonly clear?: "left" | "right" | "both";
  readonly position?: "relative" | "absolute" | "fixed";
  readonly inset?: Insets;
  readonly top?: Length;
  readonly right?: Length;
  readonly bottom?: Length;
  readonly left?: Length;
  /** A positioned box placed from its frame's middle: its left edge sits
   *  this many pixels from the middle of the frame's padding box (negative:
   *  left of it), on a whole pixel (half-way rounds right). Wins over
   *  `left`. A widget anchored to the middle (sdk/gui/anchoring.ts). */
  readonly centerLeft?: number;
  /** `centerLeft`, down: the top edge this many pixels from the frame's
   *  middle, on a whole pixel (half-way goes down the page). Wins over `top`. */
  readonly centerTop?: number;
  readonly width?: Length;
  readonly height?: Length;
  readonly minWidth?: Length;
  readonly minHeight?: Length;
  readonly maxWidth?: Length;
  readonly maxHeight?: Length;
  readonly grow?: number;
  readonly shrink?: number;
  readonly basis?: Length;
  readonly gap?: number;
  readonly rowGap?: number;
  readonly columnGap?: number;
  readonly padding?: Insets;
  readonly paddingTop?: number;
  readonly paddingTopSafeArea?: number;
  readonly paddingRight?: number;
  /** Right padding of this many pixels plus the host's right safe-area
   *  inset (like `paddingTopSafeArea`). */
  readonly paddingRightSafeArea?: number;
  readonly paddingBottom?: number;
  readonly paddingBottomSafeArea?: number;
  readonly paddingLeft?: number;
  /** Left padding of this many pixels plus the host's left safe-area inset. */
  readonly paddingLeftSafeArea?: number;
  readonly margin?: Insets;
  readonly marginLeft?: Length;
  readonly marginRight?: Length;
  readonly align?: "start" | "center" | "end" | "stretch" | "baseline";
  readonly alignSelf?: "auto" | "start" | "center" | "end" | "stretch" | "baseline";
  readonly justify?: "start" | "center" | "end" | "between" | "around";
  readonly contentAlign?: "start" | "center" | "end" | "stretch" | "between" | "around";
  readonly wrap?: boolean;
  readonly columns?: number;
  readonly columnTracks?: readonly Length[];
  readonly columnSubgrid?: boolean;
  readonly rowTracks?: readonly Length[];
  readonly autoRowTrack?: Length | "min-content" | "max-content";
  readonly autoColumnsMin?: number;
  readonly autoFillColumnWidth?: number;
  readonly columnSpan?: number;
  readonly overflowX?: "visible" | "hidden" | "auto" | "scroll";
  readonly overflowY?: "visible" | "hidden" | "auto" | "scroll";
  readonly contentVisibility?: "visible" | "auto" | "hidden";
  readonly intrinsicWidth?: number;
  readonly intrinsicHeight?: number;
  readonly containLayout?: boolean;
  /** Start this box on a new printed page (fragmentation only: no effect on
   *  screen). A printed document's second and later pages. */
  readonly pageBreakBefore?: boolean;
  readonly resize?: "none" | "horizontal" | "vertical" | "both";
  readonly aspectRatio?: number;
  readonly zIndex?: number;
  readonly stickyTop?: number;
  /** Where an inline box sits on its line, or a table cell's content in its
   *  row (CSS vertical-align): named, or an em offset for baseline-tuned
   *  glyphs. Not a box's content alignment — that is `verticalAlignment`. */
  readonly lineAlign?: "top" | "middle" | "bottom" | number;
  /** Where a box's content — its text and inline pieces — sits between its
   *  top and bottom edges (Figma's vertical text alignment). Horizontal is
   *  the typography's `align`. A row/column box arranges its children with
   *  `align`/`justify` instead. */
  readonly verticalAlignment?: "top" | "middle" | "bottom";
  readonly hidden?: boolean;
}
