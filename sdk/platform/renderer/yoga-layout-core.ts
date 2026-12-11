// Private Yoga realization. Public widget state remains vendor-independent.
import type { LayoutYogaEngine, LayoutYogaNode } from "./yoga-engine.ts";
import type { LayoutState, Length } from "./layout-state.ts";
import type { PaintState } from "./paint-contract.ts";
import type { Rect } from "./geometry-contract.ts";
import { plainClone, plainEqual } from "./plain-equal.ts";
import { NO_SCROLLBAR_GUTTER, type ScrollbarGutter } from "./box-geometry.ts";

export interface LayoutMetrics {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly containingWidth: number;
  readonly containingHeight: number;
  readonly fontSize: number;
  readonly characterWidth: number;
  readonly safeArea: {
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly left: number;
  };
}

type Dimension = Parameters<LayoutYogaNode["setWidth"]>[0];
type Track = Parameters<LayoutYogaNode["setGridTemplateColumns"]>[0][number];

export function resolveLayoutLength(
  value: Length,
  metrics: LayoutMetrics,
  axis: "x" | "y",
): number {
  const containing = axis === "x" ? metrics.containingWidth : metrics.containingHeight;
  switch (value.unit) {
    case "px":
      return value.value;
    case "fill":
      return containing;
    case "em":
      return value.value * metrics.fontSize;
    case "character":
      return value.value * metrics.characterWidth;
    case "percent":
      return (value.value * containing) / 100;
    case "viewport-width":
      return (value.value * metrics.viewportWidth) / 100;
    case "viewport-height":
      return (value.value * metrics.viewportHeight) / 100;
    case "environment": {
      const side = value.name.replace("safe-area-inset-", "") as keyof LayoutMetrics["safeArea"];
      return metrics.safeArea[side];
    }
    case "calculation": {
      const left = resolveLayoutLength(value.left, metrics, axis);
      const right = resolveLayoutLength(value.right, metrics, axis);
      return value.operator === "add" ? left + right : left - right;
    }
    default:
      throw new Error(`Cannot resolve ${value.unit} to an absolute layout length`);
  }
}

function dimension(value: Length | undefined, metrics: LayoutMetrics, axis: "x" | "y"): Dimension {
  if (!value || value.unit === "none") return undefined;
  switch (value.unit) {
    case "auto":
      return "auto";
    case "fill":
      // Shared fill is 100% in the DOM backend, not Yoga stretch sizing.
      return "100%";
    case "content":
      return "fit-content";
    case "max-content":
      return "max-content";
    case "percent":
      // The numeric source establishes Yoga's percentage-string contract.
      return `${String(value.value)}%` as `${number}%`;
    default:
      return resolveLayoutLength(value, metrics, axis);
  }
}

function track(
  value: Length,
  metrics: LayoutMetrics,
  axis: "x" | "y",
  GridTrackType: LayoutYogaEngine["values"]["GridTrackType"],
): Track {
  if (value.unit === "fraction") return { type: GridTrackType.Fr, value: value.value };
  if (value.unit === "percent") return { type: GridTrackType.Percent, value: value.value };
  if (value.unit === "fill") return { type: GridTrackType.Percent, value: 100 };
  if (value.unit === "auto") return { type: GridTrackType.Auto };
  if (value.unit === "min-content") return { type: GridTrackType.MinContent };
  if (value.unit === "max-content") return { type: GridTrackType.MaxContent };
  if (value.unit === "calculation") {
    const linearize = (candidate: Length): { percentage: number; points: number } => {
      if (candidate.unit === "percent") return { percentage: candidate.value, points: 0 };
      if (candidate.unit === "fill") return { percentage: 100, points: 0 };
      if (candidate.unit === "calculation") {
        const left = linearize(candidate.left);
        const right = linearize(candidate.right);
        const sign = candidate.operator === "add" ? 1 : -1;
        return {
          percentage: left.percentage + sign * right.percentage,
          points: left.points + sign * right.points,
        };
      }
      return { percentage: 0, points: resolveLayoutLength(candidate, metrics, axis) };
    };
    const resolved = linearize(value);
    return {
      type: GridTrackType.Calculated,
      value: resolved.percentage,
      pointOffset: resolved.points,
    };
  }
  return { type: GridTrackType.Points, value: resolveLayoutLength(value, metrics, axis) };
}

let liveLayoutBoxes = 0;
export function layoutBoxLiveCount(): number {
  return liveLayoutBoxes;
}

/** One retained layout node; native handles never leave this module. */
export class EngineLayoutBox {
  readonly #engine: LayoutYogaEngine;
  readonly #config: { dispose(): void };
  readonly #node: LayoutYogaNode;
  constructor(engine: LayoutYogaEngine) {
    this.#engine = engine;
    const resource = engine.create();
    this.#config = resource.config;
    this.#node = resource.node;
    liveLayoutBoxes++;
  }
  readonly #children: EngineLayoutBox[] = [];
  #parent: EngineLayoutBox | null = null;
  #disposed = false;
  #hasMeasure = false;
  #measureCallback: Parameters<EngineLayoutBox["measure"]>[0] = null;
  #intrinsicWidth: (() => number) | undefined;
  #ownsContentMinimum = false;
  #contentMinimumCount = 0;
  #calculatedSize: readonly [number | undefined, number | undefined] | null = null;
  /**
   * The last input `update()` applied, reduced to what it reads. Re-applying
   * equal values is not free in Yoga: some setters mark the node dirty
   * unconditionally, which re-measures a text leaf on every flush.
   */
  /** The track lists last given to Yoga. */
  #tracks: {
    readonly columns: readonly Track[];
    readonly rows: readonly Track[];
    readonly autoRows: readonly Track[];
  } | null = null;
  #applied: {
    readonly layout: LayoutState;
    readonly borders: readonly (number | undefined)[];
    readonly gutter: ScrollbarGutter;
    readonly metrics: LayoutMetrics;
  } | null = null;

  #assertLive(): void {
    if (this.#disposed) throw new Error("Layout box is disposed");
  }

  /** `gutter` is the room a scroll container's scroll bars take: between
   *  its border and its padding, as the DOM's classic scroll bars sit, so
   *  its children are laid out beside the bars rather than under them. */
  update(
    layout: LayoutState,
    paint: PaintState,
    metrics: LayoutMetrics,
    gutter: ScrollbarGutter = NO_SCROLLBAR_GUTTER,
  ): void {
    this.#assertLive();
    // Paint contributes only its border widths to layout; colours and the
    // rest may change (a hover) without touching Yoga.
    const borders = [
      paint.border?.width,
      paint.borderTop?.width,
      paint.borderRight?.width,
      paint.borderBottom?.width,
      paint.borderLeft?.width,
    ];
    const last = this.#applied;
    if (
      last &&
      plainEqual(last.borders, borders) &&
      last.gutter.right === gutter.right &&
      last.gutter.bottom === gutter.bottom &&
      plainEqual(last.layout, layout) &&
      plainEqual(last.metrics, metrics)
    )
      return;
    // Cleared first so an input that throws part-way is never mistaken for
    // an applied one.
    this.#applied = null;
    this.#applyStyle(layout, paint, metrics, gutter);
    const ownsMinimum =
      layout.minWidth?.unit === "min-content" ||
      layout.minHeight?.unit === "min-content" ||
      (layout.mode === "grid" &&
        layout.columnSubgrid !== true &&
        (layout.columnTracks?.some((value) => value.unit === "min-content") ?? false));
    if (ownsMinimum !== this.#ownsContentMinimum) {
      this.#ownsContentMinimum = ownsMinimum;
      this.#adjustMinimumCount(ownsMinimum ? 1 : -1);
    }
    this.#applied = {
      layout: plainClone(layout),
      borders,
      gutter: { ...gutter },
      metrics: plainClone(metrics),
    };
  }

  #applyStyle(
    layout: LayoutState,
    paint: PaintState,
    metrics: LayoutMetrics,
    gutter: ScrollbarGutter,
  ): void {
    const {
      Align,
      BoxSizing,
      Display,
      Edge,
      FlexDirection,
      GridTrackType,
      Gutter,
      Justify,
      PositionType,
      Wrap,
    } = this.#engine.values;
    const alignment = {
      start: Align.FlexStart,
      center: Align.Center,
      end: Align.FlexEnd,
      stretch: Align.Stretch,
      baseline: Align.Baseline,
    };
    const VERTICAL_ALIGNMENT = { top: "start", middle: "center", bottom: "end" } as const;
    const justification = {
      start: Justify.FlexStart,
      center: Justify.Center,
      end: Justify.FlexEnd,
      between: Justify.SpaceBetween,
      around: Justify.SpaceAround,
    };

    const node = this.#node;
    const autoFillWidth = layout.autoFillColumnWidth ?? layout.autoColumnsMin;
    if (autoFillWidth !== undefined && (!Number.isFinite(autoFillWidth) || autoFillWidth <= 0))
      throw new Error("Grid auto-fill track width must be finite and greater than zero");
    const columns = layout.columns ?? 1;
    if (!Number.isInteger(columns) || columns < 1)
      throw new Error("Grid columns must be a positive integer");
    if (
      layout.columnSpan !== undefined &&
      (!Number.isInteger(layout.columnSpan) || layout.columnSpan < 1)
    )
      throw new Error("Grid span must be a positive integer");
    node.setDisplay(
      layout.hidden ? Display.None : layout.mode === "grid" ? Display.Grid : Display.Flex,
    );
    node.setFlexDirection(layout.mode === "row" ? FlexDirection.Row : FlexDirection.Column);
    node.setBoxSizing(
      layout.boxSizing === "content-box" ? BoxSizing.ContentBox : BoxSizing.BorderBox,
    );
    // CSS positioning: a box is static unless it says otherwise, so an
    // absolute box is placed against its nearest positioned ancestor (Page's
    // object bar sits in a static layer inside a relative host), not against
    // whatever its parent happens to be. A sticky box or a stack container is
    // positioned too (a DataTable header holds its column's resize strip; a
    // Stack layers its absolute children over its own padding box).
    node.setPositionType(
      layout.position === "absolute" || layout.position === "fixed"
        ? PositionType.Absolute
        : layout.position === "relative" ||
            layout.stickyTop !== undefined ||
            layout.mode === "stack"
          ? PositionType.Relative
          : PositionType.Static,
    );
    node.setFlexGrow(layout.grow ?? 0);
    node.setFlexShrink(layout.shrink ?? 1);
    node.setFlexBasis(dimension(layout.basis, metrics, "x"));
    node.setFlexWrap(layout.wrap ? Wrap.Wrap : Wrap.NoWrap);
    node.setAlignItems(alignment[layout.align ?? "stretch"]);
    node.setAlignSelf(
      layout.alignSelf && layout.alignSelf !== "auto" ? alignment[layout.alignSelf] : Align.Auto,
    );
    // A block box's content alignment is its (column) main axis here.
    const blockContent =
      layout.verticalAlignment !== undefined &&
      layout.mode !== "row" &&
      layout.mode !== "column" &&
      layout.mode !== "grid";
    node.setJustifyContent(
      blockContent
        ? justification[VERTICAL_ALIGNMENT[layout.verticalAlignment]]
        : layout.mode === "grid" && layout.justify === undefined
          ? Justify.Stretch
          : justification[layout.justify ?? "start"],
    );
    node.setAlignContent(
      layout.contentAlign === "between"
        ? Align.SpaceBetween
        : layout.contentAlign === "around"
          ? Align.SpaceAround
          : alignment[layout.contentAlign ?? "stretch"],
    );
    // CSS takes a scroll bar out of the content box, whatever the box
    // sizing. Yoga adds a content-box border outside the given size, so a
    // definite content-box size gives the gutter back. (A percentage is
    // left alone: Yoga resolves it later.)
    const sized = (value: Length | undefined, axis: "x" | "y") => {
      const result = dimension(value, metrics, axis);
      const gutterSize = axis === "x" ? gutter.right : gutter.bottom;
      return layout.boxSizing === "content-box" && typeof result === "number"
        ? Math.max(0, result - gutterSize)
        : result;
    };
    node.setWidth(sized(layout.width, "x"));
    node.setHeight(sized(layout.height, "y"));
    const limit = (value: Length | undefined, axis: "x" | "y") => {
      const result = sized(value, axis);
      return result === "auto" ? undefined : result;
    };
    // Yoga's intrinsic minimum setters do not enforce a content floor.
    // calculate() measures and supplies it; other unsupported uses still fail.
    const minimum = (value: Length | undefined, axis: "x" | "y") =>
      value?.unit === "min-content" ? undefined : limit(value, axis);
    node.setMinWidth(minimum(layout.minWidth, "x"));
    node.setMaxWidth(limit(layout.maxWidth, "x"));
    node.setMinHeight(minimum(layout.minHeight, "y"));
    node.setMaxHeight(limit(layout.maxHeight, "y"));
    node.setGap(Gutter.Row, layout.rowGap ?? layout.gap ?? 0);
    node.setGap(
      Gutter.Column,
      layout.mode === "grid" &&
        layout.columnSubgrid === true &&
        layout.columnGap === undefined &&
        layout.gap === undefined
        ? undefined
        : (layout.columnGap ?? layout.gap ?? 0),
    );
    const sides = [
      ["top", Edge.Top],
      ["right", Edge.Right],
      ["bottom", Edge.Bottom],
      ["left", Edge.Left],
    ] as const;
    const padding = {
      top: layout.paddingTop,
      right: layout.paddingRight,
      bottom: layout.paddingBottom,
      left: layout.paddingLeft,
    };
    const borders = {
      top: paint.borderTop,
      right: paint.borderRight,
      bottom: paint.borderBottom,
      left: paint.borderLeft,
    };
    for (const [side, edge] of sides) {
      const safeAreaBase =
        side === "top"
          ? layout.paddingTopSafeArea
          : side === "bottom"
            ? layout.paddingBottomSafeArea
            : undefined;
      node.setPadding(
        edge,
        safeAreaBase === undefined
          ? (padding[side] ?? layout.padding?.[side] ?? 0)
          : safeAreaBase + metrics.safeArea[side],
      );
      // A centred offset (`centerLeft`/`centerTop`) is half the containing
      // block, which Yoga resolves as a percentage, plus a constant it has no
      // calc for: carried as extra start margin, which moves an absolute box
      // the same way. `bounds()` rounds the result to a whole pixel.
      const centred =
        side === "left" ? layout.centerLeft : side === "top" ? layout.centerTop : undefined;
      node.setMargin(edge, (layout.margin?.[side] ?? 0) + (centred ?? 0));
      // Yoga has no scroll bars; an extra border reserves the same room.
      node.setBorder(
        edge,
        (borders[side]?.width ?? paint.border?.width ?? 0) +
          (side === "right" ? gutter.right : side === "bottom" ? gutter.bottom : 0),
      );
      if (centred !== undefined) {
        node.setPositionPercent(edge, 50);
        continue;
      }
      const value = layout[side];
      if (value?.unit === "auto") {
        node.setPositionAuto(edge);
        continue;
      }
      // A percentage offset is Yoga's to resolve: against the containing
      // block's padding box for an absolute box, as in CSS.
      if (value?.unit === "percent") node.setPositionPercent(edge, value.value);
      else
        node.setPosition(
          edge,
          value
            ? resolveLayoutLength(value, metrics, side === "left" || side === "right" ? "x" : "y")
            : layout.inset?.[side],
        );
    }
    for (const [value, edge] of [
      [layout.marginLeft, Edge.Left],
      [layout.marginRight, Edge.Right],
    ] as const) {
      if (value)
        node.setMargin(
          edge,
          value.unit === "auto"
            ? "auto"
            : resolveLayoutLength(value, metrics, "x") +
                (edge === Edge.Left ? (layout.centerLeft ?? 0) : 0),
        );
    }
    node.setGridAutoFillColumns(
      layout.mode === "grid" ? (autoFillWidth ?? null) : null,
      layout.autoFillColumnWidth === undefined && layout.autoColumnsMin !== undefined,
    );
    // Yoga's track-list setters mark the node dirty whatever they are
    // given, so a list is set only when it changed: a restyle that keeps
    // every Yoga input (a hover) must leave the tree clean (#2014).
    // Yoga's column-track bindings reject native MinContent tracks because
    // Yoga has no minimum-inline measurement mode; calculate() probes item
    // min-content contributions and supplies resolved Points widths instead.
    const tracks = {
      columns:
        layout.mode === "grid"
          ? (layout.columnTracks?.map((value) =>
              value.unit === "min-content"
                ? { type: GridTrackType.Points, value: 0 }
                : track(value, metrics, "x", GridTrackType),
            ) ??
            Array.from({ length: columns }, () => ({
              type: GridTrackType.Minmax,
              min: { type: GridTrackType.Points, value: 0 },
              max: { type: GridTrackType.Fr, value: 1 },
            })))
          : [],
      rows: layout.rowTracks?.map((value) => track(value, metrics, "y", GridTrackType)) ?? [],
      autoRows: layout.autoRowTrack
        ? [
            track(
              layout.autoRowTrack === "min-content"
                ? { unit: "min-content" }
                : layout.autoRowTrack === "max-content"
                  ? { unit: "max-content" }
                  : layout.autoRowTrack,
              metrics,
              "y",
              GridTrackType,
            ),
          ]
        : [],
    };
    const set = this.#tracks;
    if (!set || !plainEqual(set.columns, tracks.columns))
      node.setGridTemplateColumns(tracks.columns);
    node.setGridTemplateColumnsSubgrid(layout.mode === "grid" && layout.columnSubgrid === true);
    if (!set || !plainEqual(set.rows, tracks.rows)) node.setGridTemplateRows(tracks.rows);
    if (!set || !plainEqual(set.autoRows, tracks.autoRows)) node.setGridAutoRows(tracks.autoRows);
    this.#tracks = tracks;
    if (layout.columnSpan) node.setGridColumnEndSpan(layout.columnSpan);
    else node.setGridColumnEndAuto();
    node.setAspectRatio(layout.aspectRatio);
  }

  children(children: readonly EngineLayoutBox[]): void {
    this.#assertLive();
    if (this.#hasMeasure && children.length)
      throw new Error("Measured layout leaves cannot have children");
    if (new Set(children).size !== children.length) throw new Error("Duplicate layout child");
    for (const child of children) {
      child.#assertLive();
      if (child.#engine !== this.#engine) throw new Error("Cannot mix layout engines in one tree");
      if (child === this) throw new Error("Cyclic layout tree");
      for (let parent = this.#parent; parent; parent = parent.#parent) {
        if (parent === child) throw new Error("Cyclic layout tree");
      }
    }
    // The children it keeps stay where they are when they are still in
    // order (a list that turned rows over): only the new ones are inserted,
    // and a kept child keeps Yoga's cached layout. Any other change
    // re-attaches them all.
    let kept = 0;
    for (const child of children) if (this.#children[kept] === child) kept++;
    if (kept !== this.#children.length) this.release(new Set());
    for (let index = 0; index < children.length; index++) {
      const child = children[index];
      if (!child) throw new Error("Yoga child list is inconsistent");
      if (this.#children[index] === child) continue;
      if (child.#parent) child.#parent.#remove(child);
      this.#node.insertChild(child.#node, index);
      this.#children.splice(index, 0, child);
      child.#parent = this;
      this.#adjustMinimumCount(child.#contentMinimumCount);
    }
  }

  /** Give up every child not in `kept`. */
  release(kept: ReadonlySet<EngineLayoutBox>): void {
    this.#assertLive();
    for (let index = this.#children.length - 1; index >= 0; index--) {
      const child = this.#children[index];
      if (!child) throw new Error("Yoga child list is inconsistent");
      if (!kept.has(child)) this.#remove(child);
    }
  }

  #remove(child: EngineLayoutBox): void {
    this.#node.removeChild(child.#node);
    this.#children.splice(this.#children.indexOf(child), 1);
    this.#adjustMinimumCount(-child.#contentMinimumCount);
    child.#parent = null;
  }

  #adjustMinimumCount(delta: number): void {
    if (!delta) return;
    this.#contentMinimumCount += delta;
    if (this.#parent) this.#parent.#adjustMinimumCount(delta);
  }

  measure(
    callback:
      | ((
          width: number | undefined,
          height: number | undefined,
          constraints: { widthExact: boolean; heightExact: boolean },
        ) => { width: number; height: number })
      | null,
    intrinsicWidth?: () => number,
  ): void {
    this.#assertLive();
    if (callback && this.#children.length)
      throw new Error("Layout containers cannot have a text measure function");
    this.#hasMeasure = callback !== null;
    this.#measureCallback = callback;
    this.#intrinsicWidth = intrinsicWidth;
    this.#node.setMeasureFunc(
      callback
        ? (width, widthMode, height, heightMode) =>
            callback(
              widthMode === this.#engine.values.MeasureMode.Undefined ? undefined : width,
              heightMode === this.#engine.values.MeasureMode.Undefined ? undefined : height,
              {
                widthExact: widthMode === this.#engine.values.MeasureMode.Exactly,
                heightExact: heightMode === this.#engine.values.MeasureMode.Exactly,
              },
            )
        : null,
    );
  }

  invalidateMeasurement(): void {
    this.#assertLive();
    if (!this.#hasMeasure) throw new Error("Only measured leaves can invalidate measurement");
    // The Yoga JS bridge memoizes the last width/height result on the callback.
    // Native markDirty clears Yoga's cache, but does not clear that JS memo.
    // New semantic content needs a fresh wrapper even at identical constraints.
    this.measure(this.#measureCallback, this.#intrinsicWidth);
    this.#node.markDirty();
  }

  calculate(width?: number, height?: number): void {
    const { Direction } = this.#engine.values;
    this.#assertLive();
    if (
      this.#contentMinimumCount &&
      (this.#node.isDirty() ||
        this.#calculatedSize?.[0] !== width ||
        this.#calculatedSize?.[1] !== height)
    ) {
      const heightMinima: EngineLayoutBox[] = [];
      const visit = (box: EngineLayoutBox) => {
        if (!box.#contentMinimumCount) return;
        for (const child of box.#children) visit(child);
        const layout = box.#applied?.layout;
        if (
          layout?.mode === "grid" &&
          layout.columnSubgrid !== true &&
          layout.columnTracks?.some((value) => value.unit === "min-content")
        )
          box.#resolveMinContentColumns();
        if (layout?.minWidth?.unit === "min-content")
          box.#node.setMinWidth(box.#contentMinimum("width"));
        if (layout?.minHeight?.unit === "min-content") {
          box.#node.setMinHeight(undefined);
          heightMinima.push(box);
        }
      };
      visit(this);
      if (heightMinima.length) {
        // Inline minima must settle before measuring wrapping at the actual
        // allocated width. Block minima then prevent flex/grid compression.
        this.#node.calculateLayout(width, height, Direction.LTR);
        for (const box of heightMinima) box.#node.setMinHeight(box.#contentMinimum("height"));
      }
    }
    this.#node.calculateLayout(width, height, Direction.LTR);
    this.#calculatedSize = [width, height];
  }

  /** Resolve `min-content` column tracks from placed items' min-content inline
   *  contributions (CSS Grid Level 1 §11.5), then supply them to Yoga as
   *  definite point tracks. Non-`min-content` tracks keep their native forms. */
  #resolveMinContentColumns(): void {
    const applied = this.#applied;
    if (!applied) return;
    const { layout, metrics } = applied;
    const rawTracks = layout.columnTracks;
    if (!rawTracks?.length) return;
    const { GridTrackType } = this.#engine.values;
    const count = rawTracks.length;
    const colGap = layout.columnGap ?? layout.gap ?? 0;

    interface PlacedItem {
      readonly box: EngineLayoutBox;
      readonly start: number;
      readonly span: number;
      readonly extraEdge: number;
    }
    const placed: PlacedItem[] = [];
    const placeInto = (
      children: readonly EngineLayoutBox[],
      origin: number,
      columns: number,
      startEdge: number,
      endEdge: number,
    ) => {
      let col = 0;
      for (const child of children) {
        const childLayout = child.#applied?.layout;
        if (
          childLayout?.hidden ||
          childLayout?.position === "absolute" ||
          childLayout?.position === "fixed"
        )
          continue;
        const span = Math.min(columns, Math.max(1, childLayout?.columnSpan ?? 1));
        if (col + span > columns) col = 0;
        const itemStart = origin + col;
        const itemEnd = itemStart + span;
        const edge = (col === 0 ? startEdge : 0) + (col + span === columns ? endEdge : 0);
        if (childLayout?.mode === "grid" && childLayout.columnSubgrid === true) {
          const left =
            (childLayout.paddingLeft ?? childLayout.padding?.left ?? 0) +
            (child.#applied?.borders[4] ?? child.#applied?.borders[0] ?? 0) +
            child.#horizontalMarginSide("left");
          const right =
            (childLayout.paddingRight ?? childLayout.padding?.right ?? 0) +
            (child.#applied?.borders[2] ?? child.#applied?.borders[0] ?? 0) +
            child.#horizontalMarginSide("right");
          placeInto(
            child.#children,
            itemStart,
            span,
            (col === 0 ? startEdge : 0) + left,
            (col + span === columns ? endEdge : 0) + right,
          );
        } else {
          placed.push({ box: child, start: itemStart, span: itemEnd - itemStart, extraEdge: edge });
        }
        col += span;
        if (col >= columns) col = 0;
      }
    };
    placeInto(this.#children, 0, count, 0, 0);

    const baseSizes = rawTracks.map((value) => {
      if (value.unit === "min-content") return 0;
      const resolved = track(value, metrics, "x", GridTrackType);
      return resolved.type === GridTrackType.Points ? (resolved.value ?? 0) : 0;
    });
    const contributions = new Map<EngineLayoutBox, number>();
    const measureItem = (item: PlacedItem): number => {
      let value = contributions.get(item.box);
      if (value === undefined) {
        value = item.box.#contentMinimum("width", true);
        contributions.set(item.box, value);
      }
      return value + item.extraEdge;
    };

    for (const item of placed) {
      if (item.span !== 1) continue;
      const unit = rawTracks[item.start]?.unit;
      if (unit === "min-content" || unit === "max-content" || unit === "auto") {
        const contribution = measureItem(item);
        if (contribution > (baseSizes[item.start] ?? 0)) baseSizes[item.start] = contribution;
      }
    }

    const spanning = placed
      .filter((item) => {
        if (item.span <= 1) return false;
        let hasMinContent = false;
        for (let i = item.start; i < item.start + item.span; i++) {
          const unit = rawTracks[i]?.unit;
          if (unit === "fraction") return false;
          if (unit === "min-content") hasMinContent = true;
        }
        return hasMinContent;
      })
      .sort((a, b) => a.span - b.span);

    for (const item of spanning) {
      const contribution = measureItem(item);
      let existing = colGap * (item.span - 1);
      const targets: number[] = [];
      for (let i = item.start; i < item.start + item.span; i++) {
        existing += baseSizes[i] ?? 0;
        const unit = rawTracks[i]?.unit;
        if (unit === "min-content" || unit === "max-content") targets.push(i);
      }
      const extra = contribution - existing;
      if (extra > 0 && targets.length > 0) {
        const share = extra / targets.length;
        for (const index of targets) baseSizes[index] = (baseSizes[index] ?? 0) + share;
      }
    }

    const resolvedColumns = rawTracks.map((value, index) =>
      value.unit === "min-content"
        ? { type: GridTrackType.Points, value: baseSizes[index] ?? 0 }
        : track(value, metrics, "x", GridTrackType),
    );
    if (!this.#tracks || !plainEqual(this.#tracks.columns, resolvedColumns)) {
      this.#node.setGridTemplateColumns(resolvedColumns);
      this.#tracks = {
        columns: resolvedColumns,
        rows: this.#tracks?.rows ?? [],
        autoRows: this.#tracks?.autoRows ?? [],
      };
    }
  }

  #horizontalMarginSide(side: "left" | "right"): number {
    const applied = this.#applied;
    if (!applied) return 0;
    const { layout, metrics } = applied;
    const explicit = side === "left" ? layout.marginLeft : layout.marginRight;
    if (explicit) return explicit.unit === "auto" ? 0 : resolveLayoutLength(explicit, metrics, "x");
    return layout.margin?.[side] ?? 0;
  }

  /** Measure on a private tree so intrinsic probes never disturb the live
   * tree's allocated sizes or Yoga measurement cache. Yoga still owns row,
   * column, grid, padding, border and gap composition. When `contribution` is
   * true, returns the item's outer margin-box min-content contribution for
   * grid track sizing, preserving any definite authored width/maxWidth. */
  #contentMinimum(axis: "width" | "height", contribution = false): number {
    const { Direction, Edge, FlexDirection, PositionType } = this.#engine.values;
    const clone = (source: EngineLayoutBox, root: boolean): EngineLayoutBox => {
      const box = new EngineLayoutBox(this.#engine);
      const children: EngineLayoutBox[] = [];
      try {
        box.#node.copyStyle(source.#node);
        const layout = source.#applied?.layout;
        box.#node.setFlexGrow(0);
        box.#node.setFlexShrink(0);
        box.#node.setFlexBasis("auto");
        if (layout?.minWidth?.unit === "min-content") box.#node.setMinWidth(undefined);
        if (layout?.minHeight?.unit === "min-content") box.#node.setMinHeight(undefined);
        if (axis === "width") {
          if (
            (root && !contribution) ||
            layout?.width?.unit === "percent" ||
            layout?.width?.unit === "fill"
          )
            box.#node.setWidth("auto");
          // Every item of a wrapping row may take its own line at min-content.
          if (layout?.mode === "row" && layout.wrap)
            box.#node.setFlexDirection(FlexDirection.Column);
        } else {
          const inlineEdges =
            layout?.boxSizing === "content-box"
              ? [Edge.Left, Edge.Right].reduce(
                  (sum, edge) =>
                    sum +
                    source.#node.getComputedPadding(edge) +
                    source.#node.getComputedBorder(edge),
                  0,
                )
              : 0;
          box.#node.setWidth(Math.max(0, source.#node.getComputedWidth() - inlineEdges));
          if (root || layout?.height?.unit === "percent" || layout?.height?.unit === "fill")
            box.#node.setHeight("auto");
        }
        if (root) {
          box.#node.setPositionType(PositionType.Static);
          if (!contribution) {
            if (axis === "width") box.#node.setMaxWidth(undefined);
            else box.#node.setMaxHeight(undefined);
          }
        }
        if (source.#measureCallback) {
          const measure = source.#measureCallback;
          box.measure((width, height, constraints) => {
            if (axis !== "width" || !source.#intrinsicWidth)
              return measure(width, height, constraints);
            const minimum = source.#intrinsicWidth();
            const result = measure(minimum, height, { ...constraints, widthExact: false });
            return { width: minimum, height: result.height };
          });
        }
        for (const child of source.#children) {
          const childLayout = child.#applied?.layout;
          if (childLayout?.position === "absolute" || childLayout?.position === "fixed") continue;
          children.push(clone(child, false));
        }
        box.children(children);
        return box;
      } catch (error) {
        box.dispose();
        for (const child of children) child.dispose();
        throw error;
      }
    };
    const probe = clone(this, true);
    try {
      probe.#node.calculateLayout(undefined, undefined, Direction.LTR);
      const size =
        axis === "width" ? probe.#node.getComputedWidth() : probe.#node.getComputedHeight();
      if (contribution)
        return size + this.#horizontalMarginSide("left") + this.#horizontalMarginSide("right");
      if (this.#applied?.layout.boxSizing !== "content-box") return size;
      const edges = axis === "width" ? [Edge.Left, Edge.Right] : [Edge.Top, Edge.Bottom];
      return Math.max(
        0,
        size -
          edges.reduce(
            (sum, edge) =>
              sum + probe.#node.getComputedPadding(edge) + probe.#node.getComputedBorder(edge),
            0,
          ),
      );
    } finally {
      probe.dispose();
    }
  }

  /** Whether an input under this box changed since its last `calculate`:
   *  Yoga marks a changed node and its ancestors. A root that is not dirty
   *  computes exactly the layout it computed last time. */
  get dirty(): boolean {
    this.#assertLive();
    return this.#node.isDirty();
  }

  /** Whether Yoga laid this box out since this was last asked. Yoga flags
   *  a node it lays out, and lays one out only from its parent's layout, so
   *  the flagged boxes are one tree from the root: below a box that is not
   *  flagged, nothing was written. */
  takeNewLayout(): boolean {
    this.#assertLive();
    if (!this.#node.hasNewLayout()) return false;
    this.#node.markLayoutSeen();
    return true;
  }

  bounds(): Rect {
    this.#assertLive();
    const computed = this.#node.getComputedLayout();
    const { width, height } = computed;
    // A centred offset lands on a whole pixel, as the DOM's `round()` puts it.
    const placed = this.#applied?.layout;
    const left = placed?.centerLeft !== undefined ? Math.round(computed.left) : computed.left;
    const top = placed?.centerTop !== undefined ? Math.round(computed.top) : computed.top;
    return { left, top, width, height, right: left + width, bottom: top + height };
  }

  /** Reuse a border box read after the same calculate, when the caller already
   * needs it. This avoids another Wasm layout read; it is not a retained cache. */
  contentBounds(rect: Rect = this.bounds()): Rect {
    const { Edge } = this.#engine.values;
    this.#assertLive();
    const left =
      rect.left +
      this.#node.getComputedBorder(Edge.Left) +
      this.#node.getComputedPadding(Edge.Left);
    const top =
      rect.top + this.#node.getComputedBorder(Edge.Top) + this.#node.getComputedPadding(Edge.Top);
    const right = Math.max(
      left,
      rect.right -
        this.#node.getComputedBorder(Edge.Right) -
        this.#node.getComputedPadding(Edge.Right),
    );
    const bottom = Math.max(
      top,
      rect.bottom -
        this.#node.getComputedBorder(Edge.Bottom) -
        this.#node.getComputedPadding(Edge.Bottom),
    );
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  }

  dispose(): void {
    if (this.#disposed) return;
    if (this.#parent) this.#parent.#remove(this);
    while (this.#children.length) {
      const child = this.#children[0];
      if (!child) throw new Error("Yoga child list is inconsistent");
      child.dispose();
    }
    this.#node.dispose();
    this.#measureCallback = null;
    this.#intrinsicWidth = undefined;
    this.#config.dispose();
    liveLayoutBoxes--;
    this.#disposed = true;
  }
}
