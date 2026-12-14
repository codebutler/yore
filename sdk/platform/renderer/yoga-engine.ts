// Private layout-engine boundary; no loader or environment is imported at runtime.
import type * as Yoga from "../../../vendor/yoga/yoga.mjs";

/** Tracks emitted by this layout layer: a scalar breadth, or one min/max pair.
 * The vendor accepts recursive track trees; our authored layout never emits them. */
export interface LayoutGridBreadth {
  type: Yoga.GridTrackType;
  value?: number;
  pointOffset?: number;
}
export interface LayoutGridTrack extends LayoutGridBreadth {
  min?: LayoutGridBreadth;
  max?: LayoutGridBreadth;
}

export interface LayoutYogaNode extends Pick<
  Yoga.Node,
  | "calculateLayout"
  | "dispose"
  | "getComputedBorder"
  | "getComputedHeight"
  | "getComputedLayout"
  | "getComputedPadding"
  | "getComputedWidth"
  | "hasNewLayout"
  | "isDirty"
  | "markDirty"
  | "markLayoutSeen"
  | "setAlignContent"
  | "setAlignItems"
  | "setAlignSelf"
  | "setAspectRatio"
  | "setBorder"
  | "setBoxSizing"
  | "setDisplay"
  | "setFlexBasis"
  | "setFlexDirection"
  | "setFlexGrow"
  | "setFlexShrink"
  | "setFlexWrap"
  | "setGap"
  | "setGridAutoFillColumns"
  | "setGridColumnEndAuto"
  | "setGridColumnEndSpan"
  | "setGridTemplateColumnsSubgrid"
  | "setHeight"
  | "setJustifyContent"
  | "setMargin"
  | "setMaxHeight"
  | "setMaxWidth"
  | "setMeasureFunc"
  | "setMinHeight"
  | "setMinWidth"
  | "setPadding"
  | "setPosition"
  | "setPositionAuto"
  | "setPositionPercent"
  | "setPositionType"
  | "setWidth"
> {
  setGridTemplateColumns(tracks: LayoutGridTrack[]): void;
  setGridTemplateRows(tracks: LayoutGridTrack[]): void;
  setGridAutoRows(tracks: LayoutGridTrack[]): void;
  insertChild(child: LayoutYogaNode, index: number): void;
  removeChild(child: LayoutYogaNode): void;
  copyStyle(source: LayoutYogaNode): void;
  /** Optional 4-field fast path for `bounds()` (skips unused right/bottom/hadOverflow). */
  getComputedBox?(): {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
}

export interface LayoutYogaEngine {
  readonly values: {
    readonly Align: {
      readonly Auto: Yoga.Align.Auto;
      readonly Baseline: Yoga.Align.Baseline;
      readonly Center: Yoga.Align.Center;
      readonly FlexEnd: Yoga.Align.FlexEnd;
      readonly FlexStart: Yoga.Align.FlexStart;
      readonly SpaceAround: Yoga.Align.SpaceAround;
      readonly SpaceBetween: Yoga.Align.SpaceBetween;
      readonly Stretch: Yoga.Align.Stretch;
    };
    readonly BoxSizing: {
      readonly BorderBox: Yoga.BoxSizing.BorderBox;
      readonly ContentBox: Yoga.BoxSizing.ContentBox;
    };
    readonly Direction: {
      readonly LTR: Yoga.Direction.LTR;
    };
    readonly Display: {
      readonly Flex: Yoga.Display.Flex;
      readonly Grid: Yoga.Display.Grid;
      readonly None: Yoga.Display.None;
    };
    readonly Edge: {
      readonly Bottom: Yoga.Edge.Bottom;
      readonly Left: Yoga.Edge.Left;
      readonly Right: Yoga.Edge.Right;
      readonly Top: Yoga.Edge.Top;
    };
    readonly FlexDirection: {
      readonly Column: Yoga.FlexDirection.Column;
      readonly Row: Yoga.FlexDirection.Row;
    };
    readonly GridTrackType: {
      readonly Auto: Yoga.GridTrackType.Auto;
      readonly Calculated: Yoga.GridTrackType.Calculated;
      readonly Fr: Yoga.GridTrackType.Fr;
      readonly MaxContent: Yoga.GridTrackType.MaxContent;
      readonly MinContent: Yoga.GridTrackType.MinContent;
      readonly Minmax: Yoga.GridTrackType.Minmax;
      readonly Percent: Yoga.GridTrackType.Percent;
      readonly Points: Yoga.GridTrackType.Points;
    };
    readonly Gutter: {
      readonly Column: Yoga.Gutter.Column;
      readonly Row: Yoga.Gutter.Row;
    };
    readonly Justify: {
      readonly Center: Yoga.Justify.Center;
      readonly FlexEnd: Yoga.Justify.FlexEnd;
      readonly FlexStart: Yoga.Justify.FlexStart;
      readonly SpaceAround: Yoga.Justify.SpaceAround;
      readonly SpaceBetween: Yoga.Justify.SpaceBetween;
      readonly Stretch: Yoga.Justify.Stretch;
    };
    readonly PositionType: {
      readonly Absolute: Yoga.PositionType.Absolute;
      readonly Relative: Yoga.PositionType.Relative;
      readonly Static: Yoga.PositionType.Static;
    };
    readonly Wrap: {
      readonly NoWrap: Yoga.Wrap.NoWrap;
      readonly Wrap: Yoga.Wrap.Wrap;
    };
    readonly MeasureMode: {
      readonly Exactly: Yoga.MeasureMode.Exactly;
      readonly Undefined: Yoga.MeasureMode.Undefined;
    };
  };
  /** Each returned node owns its configuration. Release the node first. */
  create(): { node: LayoutYogaNode; config: Pick<Yoga.Config, "dispose"> };
}
