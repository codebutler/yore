import { CHECK_CONTROL_DEFAULTS, checkControlPaint } from "./check-control-defaults.ts";
import { SLIDER_DEFAULTS, sliderIntrinsicSize } from "./slider-defaults.ts";
import { progressDefaults } from "./progress-defaults.ts";
import { paintTransform, type PaintTransform } from "./paint-transform.ts";
import {
  FRAME_DEFAULTS,
  FRAME_INACTIVE_OPACITY,
  FRAME_INACTIVE_PAINT,
  FRAME_UNSAVED_CLOSE,
  WINDOW_BODY_VIEWPORT_LAYOUT,
} from "./frame-defaults.ts";
import { RetainedScene, type SceneNode } from "./retained-scene.ts";
import { YogaLayoutBox, resolveLayoutLength, type LayoutMetrics } from "./yoga-layout.ts";
import { plainClone, plainEqual } from "./plain-equal.ts";
import {
  clearedTop,
  floatInsets,
  wrapBands,
  type PlacedFloat,
  type WrapBand,
} from "./float-wrap.ts";
import {
  ICON_LAYOUT_DEFAULTS,
  resolveWidgetStyle,
  type WidgetPaintContext,
} from "./widget-defaults.ts";
import type {
  LayoutState,
  PaintState,
  Rect,
  StyledTextState,
  TypographyState,
  WidgetId,
} from "./types.ts";
import { windowFramePartPresentation, type WindowFrameOptions } from "./window-frame-contract.ts";

export interface SceneLayoutEnvironment {
  readonly metrics: LayoutMetrics;
  readonly typography: TypographyState;
  /**
   * Must be a pure function of its arguments for the life of the SceneLayout:
   * a leaf is re-measured only when its text, resolved typography or lead
   * change, so a measurer that answered differently for the same inputs
   * would keep its old answer. (The closure itself may be a fresh one each
   * flush; only its answers matter.)
   */
  readonly measureText: (
    text: string,
    style: TypographyState,
    width?: number,
    styled?: StyledTextState | null,
    /** Text beside a float in a `flow` container: the bands its lines
     *  wrap around (float-wrap.ts). */
    wrap?: readonly WrapBand[] | null,
  ) => { width: number; height: number };
  /** Native shaping contributions, with the same purity contract as measureText. */
  readonly intrinsicText?: (
    text: string,
    style: TypographyState,
    styled?: StyledTextState | null,
  ) => { minWidth: number; maxWidth: number };
  readonly scrollOffset?: (id: WidgetId) => { left: number; top: number } | undefined;
  readonly imageSize?: (id: WidgetId) => { width: number; height: number } | undefined;
  readonly interaction?: (id: WidgetId) => WidgetPaintContext;
  readonly frameActive?: boolean;
  /** The guest paints the frame and chrome into its own transparent buffer. */
  readonly frameClientDecorated?: boolean;
  readonly frameOptions?: Pick<WindowFrameOptions, "paper" | "dialog" | "mobile">;
  readonly frameCollapsed?: boolean;
  /** The window's accepted `unsaved` frame state (its close control's mark). */
  readonly frameUnsaved?: boolean;
  readonly frameGeometry?: { readonly width: number; readonly height: number };
  /** Private application-window presentation. It changes only realized Yoga
   * input; the retained authored scene remains untouched. */
  readonly windowPresentation?: {
    readonly rootId: WidgetId;
    readonly bodyId: WidgetId;
    readonly expandedWidth: number;
  };
}

export interface LaidOutNode {
  readonly id: WidgetId;
  readonly rect: Rect;
  readonly contentRect: Rect;
  readonly checkRect?: Rect;
  readonly textRect?: Rect;
  readonly textClipRect?: Rect;
  readonly transform: PaintTransform;
  readonly layout: LayoutState;
  readonly paint: PaintState;
  readonly text: string | null;
  /** Styled ranges over `text`, when the widget's text is styled. */
  readonly styledText: StyledTextState | null;
  /** The bands the text wraps around, when it sits beside a float in a
   *  `flow` container: paint and hit tests lay it out the same way. */
  readonly textWrap?: readonly WrapBand[];
  readonly hovered: boolean;
  readonly focusVisible: boolean;
  readonly frameCollapsed: boolean;
  readonly frameTouchDialog: boolean;
  readonly frameUnsaved: boolean;
}

type MeasureCallback = Parameters<YogaLayoutBox["measure"]>[0] & {};

/**
 * Retains one private Yoga realization per semantic identity across patches.
 *
 * Flushes are incremental: Yoga keeps its own dirty flags and layout cache,
 * so this only touches a node when its Yoga input actually changed. Child
 * lists are reattached only when the tree's structure changed, style is
 * re-applied only when its resolved inputs differ, and a measured leaf is
 * marked dirty only when what it measures differs. A hover (one flush per
 * pointer event) then costs a clean `calculate`, not a relayout of every box
 * and a re-measure of every string.
 */
export class SceneLayout {
  readonly #rootContainingBox = new YogaLayoutBox();
  readonly #boxes = new Map<WidgetId, YogaLayoutBox>();
  readonly #windowBodyViewports = new Map<WidgetId, YogaLayoutBox>();
  /** The child list last handed to each box's `children()`. */
  readonly #attached = new Map<YogaLayoutBox, readonly YogaLayoutBox[]>();
  /**
   * Measured leaves: what the leaf measured (compared structurally), plus the
   * current callback. The Yoga node holds a trampoline into this map, so the
   * callback always sees this flush's values without rebinding (and
   * dirtying) the node.
   */
  readonly #measures = new Map<
    WidgetId,
    { inputs: unknown; callback: MeasureCallback; intrinsicMinimum?: number }
  >();
  #windowBodyViewportRects = new Map<WidgetId, Rect>();
  /** Each `flow` container's lowest float bottom, from the last pass: its
   *  height must reach it (floats are out of Yoga's flow). */
  #floatBottoms = new Map<WidgetId, number>();
  #output = new Map<WidgetId, LaidOutNode>();
  #disposed = false;

  get size(): number {
    return this.#boxes.size;
  }
  get(id: WidgetId): LaidOutNode {
    if (this.#disposed) throw new Error("Scene layout is disposed");
    const output = this.#output.get(id);
    if (!output) throw new Error(`Node ${id} is not laid out`);
    return output;
  }
  windowBodyViewport(id: WidgetId): Rect {
    if (this.#disposed) throw new Error("Scene layout is disposed");
    const rect = this.#windowBodyViewportRects.get(id);
    if (!rect) throw new Error(`Node ${id} has no Window body viewport`);
    return rect;
  }

  flush(scene: RetainedScene, environment: SceneLayoutEnvironment): void {
    if (this.#disposed) throw new Error("Scene layout is disposed");
    const order: WidgetId[] = [];
    scene.walk((node) => {
      order.push(node.id);
      if (!this.#boxes.has(node.id)) this.#boxes.set(node.id, new YogaLayoutBox());
      if (node.kind === "window-body" && !this.#windowBodyViewports.has(node.id))
        this.#windowBodyViewports.set(node.id, new YogaLayoutBox());
    });
    const attachedIds = new Set(order);
    const staleBoxes = [...this.#boxes].filter(([id]) => !scene.has(id));
    const staleViewports = [...this.#windowBodyViewports].filter(
      ([id]) => !attachedIds.has(id) || scene.get(id).kind !== "window-body",
    );
    const stale = new Set(staleViewports.map(([, box]) => box));
    const viewportOf = (id: WidgetId) => {
      const viewport = this.#windowBodyViewports.get(id);
      return viewport && !stale.has(viewport) ? viewport : undefined;
    };
    const wanted = new Map<YogaLayoutBox, readonly YogaLayoutBox[]>();
    for (const id of order) {
      const node = scene.get(id);
      wanted.set(
        this.#boxes.get(id)!,
        node.children.map((child) => viewportOf(child) ?? this.#boxes.get(child)!),
      );
      const viewport = viewportOf(id);
      if (viewport) wanted.set(viewport, [this.#boxes.get(id)!]);
    }
    const sameChildren = (a: readonly YogaLayoutBox[] | undefined, b: readonly YogaLayoutBox[]) =>
      (a ?? []).length === b.length && b.every((box, index) => a![index] === box);
    const restructured =
      staleBoxes.length > 0 ||
      staleViewports.length > 0 ||
      [...wanted].some(([box, children]) => !sameChildren(this.#attached.get(box), children));
    if (restructured) {
      this.#rootContainingBox.children([]);
      // Detach before destroying old owners, so nodes transferred elsewhere in
      // the same patch batch retain their native realization (and a leaf that
      // gains children sheds its measure function first).
      for (const box of [...this.#boxes.values(), ...this.#windowBodyViewports.values()]) {
        box.measure(null);
        box.children([]);
      }
      this.#attached.clear();
      this.#measures.clear();
      for (const [id, box] of staleBoxes) {
        box.dispose();
        this.#boxes.delete(id);
      }
      for (const [id, box] of staleViewports) {
        box.dispose();
        this.#windowBodyViewports.delete(id);
      }
      for (const [box, children] of wanted) {
        box.children(children);
        this.#attached.set(box, children);
      }
    }
    if (!order.length) {
      this.#output.clear();
      this.#windowBodyViewportRects.clear();
      return;
    }
    const frameBodies = new Set<WidgetId>();
    for (const id of order) {
      const node = scene.get(id);
      if (node.kind !== "application-window") continue;
      const bodies = node.children.filter(
        (child) => scene.get(child).kind === "window-body" && scene.get(child).parent === id,
      );
      if (bodies.length === 1) frameBodies.add(bodies[0]);
    }
    // A leaf is dirtied only when what it measures changed; Yoga re-measures
    // on its own when only the offered width changes. (Style needs no guard
    // here: `YogaLayoutBox.update` is a no-op for equal input.)
    const measureLeaf = (
      id: WidgetId,
      box: YogaLayoutBox,
      inputs: unknown,
      callback: MeasureCallback,
      intrinsicMinimum?: number,
    ) => {
      const current = this.#measures.get(id);
      const changed = !current || !plainEqual(current.inputs, inputs);
      // Always take this pass's callback; copy the inputs only when they
      // changed (a kept copy, since callers may mutate state in place).
      this.#measures.set(id, {
        inputs: changed ? plainClone(inputs) : current.inputs,
        callback,
        intrinsicMinimum: intrinsicMinimum ?? (changed ? undefined : current.intrinsicMinimum),
      });
      if (!current) box.measure((...args) => this.#measures.get(id)!.callback(...args));
      if (changed) box.invalidateMeasurement();
    };
    let previous = this.#output;
    let previousViewports = this.#windowBodyViewportRects;
    // Calculated lengths require a containing block. Recalculate until the
    // resulting boxes stabilize; never quietly accept a still-changing layout.
    let previousFloatBottoms = this.#floatBottoms;
    for (let pass = 0; pass < 8; pass++) {
      const styles = new Map<WidgetId, Omit<LaidOutNode, "rect" | "contentRect" | "transform">>();
      // `flow` containers met so far this pass: where their flow has got to.
      const flows = new Map<WidgetId, FlowCursor>();
      const hiddenSubtree = new Set<WidgetId>();
      for (const id of order) {
        const node = scene.get(id);
        const parentStyle = node.parent === null ? undefined : styles.get(node.parent);
        const parentBounds =
          node.kind === "window-body"
            ? previousViewports.get(id)
            : node.parent === null
              ? undefined
              : previous.get(node.parent)?.contentRect;
        const metrics = {
          ...environment.metrics,
          containingWidth: parentBounds?.width ?? environment.metrics.containingWidth,
          containingHeight: parentBounds?.height ?? environment.metrics.containingHeight,
        };
        const interaction = environment.interaction?.(id);
        const siblings = node.parent === null ? [id] : scene.get(node.parent).children;
        const siblingIndex = siblings.indexOf(id);
        const bareCheck =
          (node.kind === "checkbox" || node.kind === "radio") &&
          node.state.content.text === undefined;
        const frame =
          node.kind === "application-window"
            ? environment.frameClientDecorated
              ? {
                  layout: FRAME_DEFAULTS.layout,
                  paint:
                    environment.frameActive === false ? { opacity: FRAME_INACTIVE_OPACITY } : {},
                }
              : environment.frameActive === false && !environment.frameOptions?.dialog
                ? {
                    layout: FRAME_DEFAULTS.layout,
                    paint: { ...FRAME_DEFAULTS.paint, opacity: FRAME_INACTIVE_OPACITY },
                  }
                : FRAME_DEFAULTS
            : bareCheck
              ? {
                  layout: {
                    width: { unit: "px" as const, value: CHECK_CONTROL_DEFAULTS.size },
                    height: { unit: "px" as const, value: CHECK_CONTROL_DEFAULTS.size },
                    grow: 0,
                    shrink: 0,
                  },
                  paint: {
                    ...checkControlPaint(
                      node.state.control.checked ?? false,
                      node.state.control.enabled !== false,
                      interaction?.focusVisible ?? false,
                    ),
                    ...(node.kind === "radio" ? { radius: CHECK_CONTROL_DEFAULTS.size / 2 } : {}),
                  },
                }
              : node.kind === "slider"
                ? {
                    layout: sliderLayout(node.state.control.orientation),
                    paint:
                      node.state.control.enabled === false
                        ? {
                            opacity: SLIDER_DEFAULTS.disabledOpacity,
                            cursor: SLIDER_DEFAULTS.disabledCursor,
                          }
                        : {
                            cursor: SLIDER_DEFAULTS.cursor,
                          },
                  }
                : node.kind === "progress"
                  ? progressDefaults(
                      node.state.paint.recipe === "progress-chunky",
                      node.state.control.progress == null,
                    )
                  : undefined;
        // A menu button holds down while its menu is open (the DOM draws the
        // same from aria-expanded).
        const held =
          node.state.semantics.pressed === true ||
          (node.state.semantics.hasPopup === "menu" && node.state.semantics.expanded === true);
        const resolved = resolveWidgetStyle(
          node.state.layout,
          node.state.paint,
          {
            ...interaction,
            kind: node.kind,
            enabled: node.state.control.enabled,
            selected: node.state.semantics.selected || held,
            semanticPressed: held,
            semanticSelected: node.state.semantics.selected === true,
            fileDropActive: node.state.interactions.fileDropActive === true,
            multiline: node.kind === "text-area",
            firstSibling: siblingIndex === 0,
            lastSibling: siblingIndex === siblings.length - 1,
            directIconChild:
              node.state.paint.recipe === "tool-button" &&
              node.children.some((child) => {
                const candidate = scene.get(child);
                return candidate.kind === "icon" && Boolean(candidate.state.content.icon);
              }),
          },
          frame,
        );
        if (
          environment.frameOptions &&
          (node.kind === "window-titlebar" ||
            node.kind === "window-resize" ||
            node.kind === "window-collapse")
        ) {
          const projected = windowFramePartPresentation(
            environment.frameOptions,
            { active: environment.frameActive ?? false },
            node.kind,
          );
          if (projected.hidden) resolved.layout = { ...resolved.layout, hidden: true };
          if (
            environment.frameClientDecorated &&
            (node.kind === "window-titlebar" || node.kind === "window-resize")
          )
            resolved.layout = { ...resolved.layout, hidden: true };
          if (projected.opacity !== undefined || projected.pointerEvents !== undefined)
            resolved.paint = {
              ...resolved.paint,
              ...(projected.opacity === undefined ? {} : { opacity: projected.opacity }),
              ...(projected.pointerEvents === undefined
                ? {}
                : { pointerEvents: projected.pointerEvents }),
            };
        }
        if (id === scene.rootId && environment.frameGeometry) {
          resolved.layout = {
            ...resolved.layout,
            width: { unit: "px", value: environment.frameGeometry.width },
            height: { unit: "px", value: environment.frameGeometry.height },
          };
        }
        const presentation = environment.windowPresentation;
        if (presentation?.rootId === id)
          resolved.layout = {
            ...resolved.layout,
            width: { unit: "px", value: presentation.expandedWidth },
            height: undefined,
            minHeight: undefined,
            maxHeight: undefined,
          };
        else if (presentation?.bodyId === id)
          resolved.layout = { ...resolved.layout, hidden: true };
        // display:none suppresses layout throughout the subtree, including
        // private collapsed-window bodies. Yoga skips their measure callbacks;
        // our intrinsic and post-layout text placement must do the same.
        if (resolved.layout.hidden || (node.parent !== null && hiddenSubtree.has(node.parent)))
          hiddenSubtree.add(id);
        // Match the DOM contract: a visible axis computes to auto when the
        // other axis creates a scroll container (CSS Overflow 3 section 3.1).
        const overflowX = resolved.layout.overflowX ?? "visible";
        const overflowY = resolved.layout.overflowY ?? "visible";
        if (overflowX !== "visible" || overflowY !== "visible")
          resolved.layout = {
            ...resolved.layout,
            overflowX: overflowX === "visible" ? "auto" : overflowX,
            overflowY: overflowY === "visible" ? "auto" : overflowY,
          };
        if (node.kind === "window-close" && environment.frameUnsaved)
          resolved.paint = {
            ...resolved.paint,
            background: interaction?.pressed
              ? FRAME_UNSAVED_CLOSE.pressedBackground
              : FRAME_UNSAVED_CLOSE.background,
          };
        if (
          environment.frameActive === false &&
          !environment.frameOptions?.dialog &&
          (node.kind === "window-titlebar" || node.kind === "window-title")
        )
          resolved.paint = { ...resolved.paint, ...FRAME_INACTIVE_PAINT };
        const inherited = parentStyle?.paint.typography ?? environment.typography;
        const typography: TypographyState = { ...inherited, ...resolved.paint.typography };
        const size = typography.size;
        const fontSize =
          size === "inherit" || size === undefined
            ? inherited.size
            : typeof size === "number"
              ? size
              : resolveLayoutLength(size, metrics, "x");
        if (typeof fontSize !== "number")
          throw new Error("Scene requires a resolved inherited font size");
        const authoredSpacing = resolved.paint.typography?.letterSpacing;
        const inheritedSpacing =
          typeof inherited.letterSpacing === "number" && typeof inherited.size === "number"
            ? (inherited.letterSpacing * inherited.size) / fontSize
            : 0;
        const paint: PaintState = {
          ...resolved.paint,
          foreground: resolved.paint.foreground ?? parentStyle?.paint.foreground,
          typography: {
            ...typography,
            size: fontSize,
            letterSpacing:
              authoredSpacing === undefined || authoredSpacing === "inherit"
                ? inheritedSpacing
                : authoredSpacing,
          },
        };
        const text = node.state.content.text ?? node.state.content.windowTitleLabel ?? null;
        if (node.kind === "icon" && !node.state.content.glyph)
          resolved.layout = { ...ICON_LAYOUT_DEFAULTS, ...resolved.layout };
        if (node.kind === "icon" && node.state.content.glyph) {
          const size = node.state.content.glyph.metrics.box;
          resolved.layout = {
            width: { unit: "px", value: size },
            height: { unit: "px", value: size },
            grow: 0,
            shrink: 0,
            ...resolved.layout,
          };
        }
        if (id === scene.rootId) {
          const rootLength = (value: LayoutState["width"], axis: "x" | "y") => {
            if (value?.unit !== "percent") return value;
            const resolved = resolveLayoutLength(value, metrics, axis);
            if (!Number.isFinite(resolved)) throw new Error("Resolved root length must be finite");
            return { unit: "px" as const, value: resolved };
          };
          resolved.layout = {
            ...resolved.layout,
            width: rootLength(resolved.layout.width, "x"),
            height: rootLength(resolved.layout.height, "y"),
          };
        }
        const textWrap = this.#placeInFlow(
          id,
          node,
          resolved,
          flows,
          previous,
          previousFloatBottoms,
          environment,
          { ...metrics, fontSize },
          text,
          paint,
        );
        const lead =
          node.kind === "checkbox" || node.kind === "radio"
            ? CHECK_CONTROL_DEFAULTS.size + (resolved.layout.gap ?? CHECK_CONTROL_DEFAULTS.gap)
            : 0;
        const styled = node.state.content.styledText ?? null;
        const textInputs = ["text", text, paint.typography, lead, styled, textWrap ?? null];
        // A row that sizes to its content is as wide as its items' content
        // in CSS, whatever their flex basis: a `grow()` label (`flex: 1 1 0`)
        // in a hugging Select still widens it. Yoga sizes such a row from
        // the bases, so a zero-basis item would get no room at all; its
        // content becomes its basis instead. With one such item (a Select's
        // label) and no free space beyond the content, the result is CSS's.
        // Two or more growing items differ: CSS sizes the row so each gets
        // its share of the largest content, not the sum of their contents.
        if (
          node.parent !== null &&
          parentStyle?.layout.mode === "row" &&
          (resolved.layout.grow ?? 0) > 0 &&
          resolved.layout.basis?.unit === "px" &&
          resolved.layout.basis.value === 0 &&
          this.#hugsWidth(scene, styles, node.parent)
        ) {
          resolved.layout = { ...resolved.layout, basis: { unit: "auto" } };
        }
        let intrinsicMinimum: number | undefined;
        if (
          text !== null &&
          !hiddenSubtree.has(id) &&
          !node.children.length &&
          parentStyle?.layout.mode === "row" &&
          resolved.layout.position !== "absolute" &&
          resolved.layout.position !== "fixed" &&
          (resolved.layout.overflowX ?? "visible") === "visible" &&
          (resolved.layout.minWidth === undefined || resolved.layout.minWidth.unit === "auto") &&
          resolved.layout.aspectRatio === undefined &&
          environment.intrinsicText
        ) {
          // CSS flex items with non-scrollable overflow have an automatic
          // content minimum. Yoga otherwise measures a zero-basis text item
          // at zero width before its parent distributes the available space.
          // Reuse the measured leaf's existing text/style identity; clean
          // flushes must not shape every label again for this contribution.
          const prior = this.#measures.get(id);
          intrinsicMinimum =
            prior && plainEqual(prior.inputs, textInputs) && prior.intrinsicMinimum !== undefined
              ? prior.intrinsicMinimum
              : environment.intrinsicText(text, paint.typography!, styled).minWidth;
          const edges =
            resolved.layout.boxSizing === "content-box"
              ? 0
              : (resolved.layout.paddingLeft ?? resolved.layout.padding?.left ?? 0) +
                (resolved.layout.paddingRight ?? resolved.layout.padding?.right ?? 0) +
                (paint.borderLeft?.width ?? paint.border?.width ?? 0) +
                (paint.borderRight?.width ?? paint.border?.width ?? 0);
          let minimum = intrinsicMinimum + lead + edges;
          for (const limit of [resolved.layout.width, resolved.layout.maxWidth]) {
            if (limit === undefined || limit.unit === "auto") continue;
            const value = resolveLayoutLength(limit, { ...metrics, fontSize }, "x");
            if (typeof value === "number") minimum = Math.min(minimum, Math.max(0, value));
          }
          resolved.layout = { ...resolved.layout, minWidth: { unit: "px", value: minimum } };
        }
        if (
          parentStyle &&
          resolved.layout.shrink !== 0 &&
          keepsBlockSize(parentStyle.layout, resolved.layout)
        )
          resolved.layout = { ...resolved.layout, shrink: 0 };
        const item = {
          id,
          layout: resolved.layout,
          paint,
          text,
          styledText: text === null ? null : (node.state.content.styledText ?? null),
          ...(textWrap ? { textWrap } : {}),
          hovered: interaction?.hovered ?? false,
          focusVisible: interaction?.focusVisible ?? false,
          frameCollapsed: environment.frameCollapsed ?? false,
          frameTouchDialog:
            !!environment.frameOptions?.mobile &&
            !!environment.frameOptions?.dialog &&
            environment.frameOptions.dialog !== "floating",
          frameUnsaved: environment.frameUnsaved ?? false,
        };
        styles.set(id, item);
        const box = this.#boxes.get(id)!;
        const canvasBacking = node.kind === "canvas" ? node.state.content.canvasSurface : undefined;
        const image =
          node.kind === "image"
            ? environment.imageSize?.(id)
            : canvasBacking?.width && canvasBacking.height
              ? { width: canvasBacking.width, height: canvasBacking.height }
              : undefined;
        box.update(resolved.layout, paint, { ...metrics, fontSize });
        const viewport = this.#windowBodyViewports.get(id);
        if (viewport) {
          viewport.update(
            {
              ...(frameBodies.has(id) ? WINDOW_BODY_VIEWPORT_LAYOUT : {}),
              ...(environment.windowPresentation?.bodyId === id ? { hidden: true } : {}),
            },
            {},
            metrics,
          );
        }
        // Text wins over an image measure (as it always has), so a leaf with
        // both never flips between two fingerprints within one flush.
        if (image && !node.children.length && text === null) {
          const minimum = (value: LayoutState["minWidth"], axis: "x" | "y") => {
            if (!value || value.unit === "auto") return 0;
            const result = resolveLayoutLength(value, { ...metrics, fontSize }, axis);
            return typeof result === "number" ? result : 0;
          };
          const edges = (a: "left" | "top", b: "right" | "bottom") => {
            const edge = (side: "left" | "right" | "top" | "bottom") => {
              const padding =
                {
                  left: resolved.layout.paddingLeft,
                  right: resolved.layout.paddingRight,
                  top: resolved.layout.paddingTop,
                  bottom: resolved.layout.paddingBottom,
                }[side] ??
                resolved.layout.padding?.[side] ??
                0;
              const border =
                {
                  left: paint.borderLeft,
                  right: paint.borderRight,
                  top: paint.borderTop,
                  bottom: paint.borderBottom,
                }[side]?.width ??
                paint.border?.width ??
                0;
              return padding + border;
            };
            return resolved.layout.boxSizing === "content-box" ? 0 : edge(a) + edge(b);
          };
          const minimumRatio = Math.max(
            0,
            (minimum(resolved.layout.minWidth, "x") - edges("left", "right")) / image.width,
            (minimum(resolved.layout.minHeight, "y") - edges("top", "bottom")) / image.height,
          );
          measureLeaf(
            id,
            box,
            [node.kind, image.width, image.height, minimumRatio],
            (width, height, constraints) => {
              const ratio =
                constraints.widthExact && width !== undefined
                  ? width / image.width
                  : constraints.heightExact && height !== undefined
                    ? height / image.height
                    : Math.max(
                        minimumRatio,
                        Math.min(
                          1,
                          width === undefined ? Infinity : width / image.width,
                          height === undefined ? Infinity : height / image.height,
                        ),
                      );
              return { width: image.width * ratio, height: image.height * ratio };
            },
          );
        }
        if (text !== null && !node.children.length) {
          measureLeaf(
            id,
            box,
            textInputs,
            (width) => {
              const measured = environment.measureText(
                text,
                paint.typography!,
                width === undefined ? undefined : Math.max(0, width - lead),
                styled,
                textWrap ?? null,
              );
              return {
                width: measured.width + lead,
                height: Math.max(lead ? CHECK_CONTROL_DEFAULTS.size : 0, measured.height),
              };
            },
            intrinsicMinimum,
          );
        } else if (node.kind === "text-field" && !node.children.length) {
          // A one-line field's content is one line of its own type, as a
          // native <input> is: with no height of its own (a bare field, or
          // `h(auto)`) it is that line plus its padding and border, not just
          // the padding. Its value, placeholder and caret are the editing
          // session's, never content text, so nothing else measures it.
          const style = textFieldLineStyle(paint.typography!, resolved.paint.typography);
          measureLeaf(id, box, ["text-field", style], () => ({
            width: 0,
            height: environment.measureText("0", style).height,
          }));
        } else if (!(image && !node.children.length) && this.#measures.delete(id)) {
          // Was measured, no longer is (its text or image went away). Removing
          // the function does not dirty the node, so invalidate first or it
          // keeps its last measured size.
          box.invalidateMeasurement();
          box.measure(null);
        }
      }
      const floatBottoms = new Map<WidgetId, number>();
      for (const [id, flow] of flows)
        if (flow.floatBottom > 0) floatBottoms.set(id, flow.floatBottom);
      const rootBox = this.#windowBodyViewports.get(scene.rootId) ?? this.#boxes.get(scene.rootId)!;
      const rootStyle = styles.get(scene.rootId)!.layout;
      // Surface roots share ordinary absolute/fixed layout with descendants.
      // A standalone Yoga root has no containing block for trailing insets or
      // opposite-inset stretching. Window placement remains frame-owned.
      if (
        scene.get(scene.rootId).kind !== "application-window" &&
        (rootStyle.position === "absolute" || rootStyle.position === "fixed")
      ) {
        this.#rootContainingBox.update(
          {
            width: { unit: "px", value: environment.metrics.containingWidth },
            height: { unit: "px", value: environment.metrics.containingHeight },
          },
          {},
          environment.metrics,
        );
        if (this.#attached.get(this.#rootContainingBox)?.[0] !== rootBox) {
          this.#rootContainingBox.children([rootBox]);
          this.#attached.set(this.#rootContainingBox, [rootBox]);
        }
        this.#rootContainingBox.calculate();
      } else {
        if (this.#attached.has(this.#rootContainingBox)) {
          this.#rootContainingBox.children([]);
          this.#attached.delete(this.#rootContainingBox);
        }
        rootBox.calculate();
      }
      const next = new Map<WidgetId, LaidOutNode>();
      const viewportRects = new Map<WidgetId, Rect>();
      let stable =
        previous.size === order.length &&
        previousViewports.size === this.#windowBodyViewports.size &&
        // A float that moved or grew changes its container's floor next pass.
        plainEqual([...floatBottoms], [...previousFloatBottoms]);
      for (const id of order) {
        const node = scene.get(id);
        const local = this.#boxes.get(id)!.bounds();
        const parent = node.parent === null ? undefined : next.get(node.parent)?.rect;
        const scroll = node.parent === null ? undefined : environment.scrollOffset?.(node.parent);
        let parentLeft = (parent?.left ?? 0) - (scroll?.left ?? 0);
        let parentTop = (parent?.top ?? 0) - (scroll?.top ?? 0);
        const viewport = this.#windowBodyViewports.get(id);
        if (viewport) {
          const host = viewport.bounds();
          const hostLeft = parentLeft + host.left;
          const hostTop = parentTop + host.top;
          viewportRects.set(id, {
            ...host,
            left: hostLeft,
            right: hostLeft + host.width,
            top: hostTop,
            bottom: hostTop + host.height,
          });
          const beforeViewport = previousViewports.get(id);
          if (
            !beforeViewport ||
            Math.abs(beforeViewport.left - hostLeft) > 0.001 ||
            Math.abs(beforeViewport.top - hostTop) > 0.001 ||
            Math.abs(beforeViewport.width - host.width) > 0.001 ||
            Math.abs(beforeViewport.height - host.height) > 0.001
          )
            stable = false;
          parentLeft = hostLeft;
          parentTop = hostTop;
        }
        const left = local.left + parentLeft,
          top = local.top + parentTop;
        const rect = { ...local, left, top, right: left + local.width, bottom: top + local.height };
        const before = previous.get(id)?.rect;
        if (
          !before ||
          Math.abs(before.left - rect.left) > 0.001 ||
          Math.abs(before.top - rect.top) > 0.001 ||
          Math.abs(before.width - rect.width) > 0.001 ||
          Math.abs(before.height - rect.height) > 0.001
        )
          stable = false;
        const content = this.#boxes.get(id)!.contentBounds();
        const contentRect = {
          ...content,
          left: content.left + parentLeft,
          right: content.right + parentLeft,
          top: content.top + parentTop,
          bottom: content.bottom + parentTop,
        };
        const style = styles.get(id)!;
        const transform = paintTransform(style.paint.transform, rect, (value, axis) =>
          resolveLayoutLength(
            value,
            {
              ...environment.metrics,
              containingWidth: rect.width,
              containingHeight: rect.height,
              fontSize: style.paint.typography!.size as number,
            },
            axis,
          ),
        );
        let checkRect: Rect | undefined, textRect: Rect | undefined, textClipRect: Rect | undefined;
        if (node.kind === "checkbox" || node.kind === "radio") {
          checkRect = rect;
          if (style.text !== null) {
            const size = CHECK_CONTROL_DEFAULTS.size;
            const offset =
              style.layout.align === "center"
                ? (contentRect.height - size) / 2
                : style.layout.align === "end"
                  ? contentRect.height - size
                  : 0;
            const left = contentRect.left,
              top = contentRect.top + offset;
            checkRect = {
              left,
              top,
              right: left + size,
              bottom: top + size,
              width: size,
              height: size,
            };
            const lead = size + (style.layout.gap ?? CHECK_CONTROL_DEFAULTS.gap);
            textRect = {
              ...contentRect,
              left: contentRect.left + lead,
              width: Math.max(0, contentRect.width - lead),
            };
          }
        } else if (
          style.text !== null &&
          !hiddenSubtree.has(id) &&
          node.children.length === 0 &&
          (style.layout.mode === "row" || style.layout.mode === "column")
        ) {
          // CSS lays direct flex text out as one anonymous flex item. Retain
          // that item's final box so paint uses flex alignment rather than
          // treating the complete content box as the text line.
          const measured = environment.measureText(
            style.text,
            style.paint.typography!,
            contentRect.width,
            style.styledText,
          );
          const natural = environment.measureText(
            style.text,
            style.paint.typography!,
            undefined,
            style.styledText,
          );
          // Paragraph measurement reports the longest painted line. The
          // anonymous flex item still owns its allocated wrapping width, or a
          // second measure/draw at the longest-line width could rewrap.
          const wrapped = measured.height > natural.height + 0.001;
          const width =
            wrapped || style.paint.typography?.ellipsis ? contentRect.width : measured.width;
          const { height } = measured;
          const singleItemOffset = (
            available: number,
            size: number,
            value: "start" | "center" | "end" | "between" | "around",
          ) =>
            value === "end"
              ? available - size
              : value === "center" || (value === "around" && size <= available)
                ? (available - size) / 2
                : 0;
          const crossSize = (
            available: number,
            size: number,
            value: "start" | "center" | "end" | "stretch" | "baseline",
          ) => (value === "stretch" ? available : size);
          const crossOffset = (
            available: number,
            size: number,
            value: "start" | "center" | "end" | "stretch" | "baseline",
          ) =>
            value === "end" ? available - size : value === "center" ? (available - size) / 2 : 0;
          const justify = style.layout.justify ?? "start";
          const align = style.layout.align ?? "stretch";
          const row = style.layout.mode === "row";
          const textWidth = row ? width : crossSize(contentRect.width, width, align);
          const textHeight = row ? crossSize(contentRect.height, height, align) : height;
          const left =
            contentRect.left +
            (row
              ? singleItemOffset(contentRect.width, textWidth, justify)
              : crossOffset(contentRect.width, textWidth, align));
          const top =
            contentRect.top +
            (row
              ? crossOffset(contentRect.height, textHeight, align)
              : singleItemOffset(contentRect.height, textHeight, justify));
          textRect = {
            left,
            top,
            right: left + textWidth,
            bottom: top + textHeight,
            width: textWidth,
            height: textHeight,
          };
          // Anonymous flex-item placement must not make its intrinsic bounds
          // an ink clip. Preserve the existing content-box clip so negative
          // bearings and glyph overhang remain visible inside the widget.
          textClipRect = contentRect;
        } else if (
          style.text !== null &&
          !hiddenSubtree.has(id) &&
          node.children.length === 0 &&
          style.layout.verticalAlignment !== undefined &&
          style.layout.verticalAlignment !== "top" &&
          style.layout.mode !== "grid"
        ) {
          // A block box's own text, placed between its top and bottom
          // (DOM: align-content on the block, or a button's flex row).
          const { height } = environment.measureText(
            style.text,
            style.paint.typography!,
            contentRect.width,
            style.styledText,
          );
          const offset =
            (contentRect.height - height) * (style.layout.verticalAlignment === "middle" ? 0.5 : 1);
          const top = contentRect.top + offset;
          textRect = { ...contentRect, top, bottom: top + height, height };
          textClipRect = contentRect;
        }
        next.set(id, {
          ...style,
          rect,
          contentRect,
          transform,
          checkRect,
          textRect,
          textClipRect,
        });
      }
      previous = next;
      previousViewports = viewportRects;
      previousFloatBottoms = floatBottoms;
      if (stable) {
        this.#output = next;
        this.#windowBodyViewportRects = viewportRects;
        this.#floatBottoms = floatBottoms;
        return;
      }
    }
    throw new Error("Scene layout did not converge after eight passes");
  }

  /** Whether a box's width is its content's (fit-content), as an auto-width
   * item that does not grow in a row, or is not stretched in a column. */
  #hugsWidth(
    scene: RetainedScene,
    styles: ReadonlyMap<WidgetId, { readonly layout: LayoutState }>,
    id: WidgetId,
  ): boolean {
    const layout = styles.get(id)?.layout;
    if (!layout || (layout.width !== undefined && layout.width.unit !== "auto")) return false;
    if (layout.position === "absolute" || layout.position === "fixed")
      return layout.left === undefined || layout.right === undefined;
    const parent = scene.get(id).parent;
    const outer = parent === null ? undefined : styles.get(parent)?.layout;
    if (outer?.mode === "row") return (layout.grow ?? 0) <= 0;
    if (outer?.mode === "column") {
      const align =
        layout.alignSelf && layout.alignSelf !== "auto" ? layout.alignSelf : outer.align;
      return (align ?? "stretch") !== "stretch";
    }
    return false;
  }

  /**
   * A `flow` container's children, in order (float-wrap.ts). Yoga lays a
   * flow out as a column; this walks it alongside, one child at a time, in
   * the SAME pass — a float becomes absolutely positioned where the flow has
   * got to, text beside a float is measured with the bands it wraps around
   * (so its height is exact now, not a pass later), and any other box beside
   * a float gets margins that keep it clear of it. Only the heights of
   * floats and non-text boxes come from the previous pass, so a long run of
   * paragraphs beside one float settles in a couple of passes.
   *
   * Margins are summed, not collapsed (Yoga's column): `flow` asks for one
   * margin per gap. Returns the text's bands when it wraps.
   */
  #placeInFlow(
    id: WidgetId,
    node: SceneNode,
    resolved: { layout: LayoutState },
    flows: Map<WidgetId, FlowCursor>,
    previous: ReadonlyMap<WidgetId, LaidOutNode>,
    previousFloatBottoms: ReadonlyMap<WidgetId, number>,
    environment: SceneLayoutEnvironment,
    metrics: LayoutMetrics,
    text: string | null,
    paint: PaintState,
  ): WrapBand[] | undefined {
    let textWrap: WrapBand[] | undefined;
    const own = resolved.layout;
    const flow = node.parent === null ? undefined : flows.get(node.parent);
    const before = previous.get(id);
    if (flow && !own.hidden && own.position !== "absolute" && own.position !== "fixed") {
      const side = (edge: "top" | "right" | "bottom" | "left") => {
        const length =
          edge === "left" ? own.marginLeft : edge === "right" ? own.marginRight : undefined;
        if (length) return length.unit === "auto" ? 0 : resolveLayoutLength(length, metrics, "x");
        return own.margin?.[edge] ?? 0;
      };
      const [mT, mR, mB, mL] = [side("top"), side("right"), side("bottom"), side("left")];
      if (own.float) {
        const top = clearedTop(flow.y, own.clear, flow.floats);
        const width = before ? before.rect.width + mL + mR : 0;
        const height = before ? before.rect.height + mT + mB : 0;
        flow.floats.push({ side: own.float, top, bottom: top + height, width });
        flow.floatBottom = Math.max(flow.floatBottom, top + height);
        // Yoga's absolute insets are from the padding box: add the padding
        // to reach the content edge.
        const inset = {
          unit: "px" as const,
          value: own.float === "left" ? flow.padLeft : flow.padRight,
        };
        resolved.layout = {
          ...own,
          position: "absolute",
          inset: undefined,
          top: { unit: "px", value: flow.padTop + top },
          bottom: undefined,
          left: own.float === "left" ? inset : undefined,
          right: own.float === "right" ? inset : undefined,
        };
      } else {
        const top = clearedTop(flow.y + mT, own.clear, flow.floats);
        const margin = { top: top - flow.y, right: mR, bottom: mB, left: mL };
        const leaf =
          text !== null &&
          node.children.length === 0 &&
          own.mode !== "row" &&
          own.mode !== "column" &&
          node.kind !== "checkbox" &&
          node.kind !== "radio";
        const parentBefore = previous.get(node.parent!);
        let height: number;
        if (leaf) {
          // The text's content box, relative to the container's content box.
          const box =
            before && parentBefore
              ? {
                  left: before.contentRect.left - parentBefore.contentRect.left,
                  top: before.contentRect.top - before.rect.top,
                  width: before.contentRect.width,
                  extra: before.rect.height - before.contentRect.height,
                }
              : { left: mL, top: 0, width: Math.max(0, flow.width - mL - mR), extra: 0 };
          const bands = wrapBands(flow.floats, top + box.top, box.left, box.width, flow.width);
          if (bands.length) textWrap = bands;
          const styled = node.state.content.styledText ?? null;
          height =
            environment.measureText(text, paint.typography!, box.width, styled, textWrap ?? null)
              .height + box.extra;
        } else {
          // A box beside a float is narrowed to the room left, for its whole
          // height (a block formatting context beside a CSS float).
          height = before?.rect.height ?? 0;
          const reach = floatInsets(
            flow.floats,
            top,
            top + Math.max(height, 1),
            0,
            flow.width,
            flow.width,
          );
          margin.left = Math.max(mL, reach.left);
          margin.right = Math.max(mR, reach.right);
        }
        if (margin.top !== mT || margin.left !== mL || margin.right !== mR)
          resolved.layout = {
            ...resolved.layout,
            margin,
            marginLeft: undefined,
            marginRight: undefined,
          };
        flow.y = top + height + mB;
      }
    }
    const layout = resolved.layout;
    if (layout.mode === "flow") {
      const padding = (edge: "top" | "right" | "left") =>
        (edge === "top"
          ? layout.paddingTop
          : edge === "right"
            ? layout.paddingRight
            : layout.paddingLeft) ??
        layout.padding?.[edge] ??
        0;
      flows.set(id, {
        y: 0,
        floats: [],
        floatBottom: 0,
        width: before?.contentRect.width ?? metrics.containingWidth,
        padTop: padding("top"),
        padRight: padding("right"),
        padLeft: padding("left"),
      });
      // Floats are out of Yoga's flow: the box must still reach below them.
      const bottom = previousFloatBottoms.get(id);
      if (bottom !== undefined && before) {
        const frame =
          layout.boxSizing === "content-box" ? 0 : before.rect.height - before.contentRect.height;
        const floor = bottom + frame;
        const min = layout.minHeight;
        const current = min?.unit === "px" ? min.value : min === undefined ? 0 : null;
        if (current !== null && floor > current)
          resolved.layout = { ...layout, minHeight: { unit: "px", value: floor } };
      }
    }
    return textWrap;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#rootContainingBox.children([]);
    this.#rootContainingBox.dispose();
    for (const box of this.#boxes.values()) box.children([]);
    for (const box of this.#windowBodyViewports.values()) box.children([]);
    for (const box of this.#boxes.values()) box.dispose();
    for (const box of this.#windowBodyViewports.values()) box.dispose();
    this.#boxes.clear();
    this.#windowBodyViewports.clear();
    this.#attached.clear();
    this.#measures.clear();
    this.#windowBodyViewportRects.clear();
    this.#floatBottoms.clear();
    this.#output.clear();
    this.#disposed = true;
  }
}

/**
 * Whether an in-flow box keeps its own block size however little room its
 * parent has — CSS's rule, which Yoga does not have: Yoga lays every box
 * out as a flex item and shrinks any item whose `shrink` is not 0.
 *
 * - A child of a block or `flow` box is no flex item (the DOM lowers them to
 *   `display: block` / `flow-root`): it is as tall as its content and the
 *   overflow spills or scrolls. Help's article — a column of blocks in a
 *   block `scrollY()` pane — had every block squeezed under a pixel tall.
 * - An item of a column has `min-height: auto`: it never shrinks below its
 *   content unless it is a scroll container or says how small it may get
 *   (`minH(0)`, which is why scroll panes carry it). For an item whose height
 *   and basis are its content's, that minimum is its basis, so it cannot
 *   shrink at all. An item with a set height or basis keeps Yoga's shrink: its
 *   CSS minimum is its content, which Yoga cannot express, so it may still
 *   shrink further than the DOM's.
 */
function keepsBlockSize(parent: LayoutState, child: LayoutState): boolean {
  if (child.position === "absolute" || child.position === "fixed") return false;
  const mode = parent.mode;
  if (mode === undefined || mode === "block" || mode === "flow") return true;
  if (mode !== "column") return false;
  const auto = (value: LayoutState["height"]) => value === undefined || value.unit === "auto";
  return (
    (child.overflowX ?? "visible") === "visible" &&
    (child.overflowY ?? "visible") === "visible" &&
    auto(child.minHeight) &&
    auto(child.height) &&
    auto(child.basis)
  );
}

/** Where a `flow` container's walk has got to within one layout pass. */
interface FlowCursor {
  /** The top of the next in-flow child's margin box, from the content top. */
  y: number;
  readonly floats: PlacedFloat[];
  /** The lowest float's margin-box bottom. */
  floatBottom: number;
  /** The content box's width (last pass's). */
  readonly width: number;
  readonly padTop: number;
  readonly padRight: number;
  readonly padLeft: number;
}

/** The type a one-line field's line is measured in: the field's resolved
 *  type, with only the line height the field (or its recipe) declares. A
 *  form control does not inherit its container's leading (the browser's
 *  `font` shorthand on form controls resets it to `normal`), so a field in a
 *  loosely led column is still one normal line tall. */
export function textFieldLineStyle(
  resolved: TypographyState,
  own: TypographyState | undefined,
): TypographyState {
  const { lineHeight: _inherited, ...type } = resolved;
  const lineHeight = own?.lineHeight;
  return lineHeight === undefined || lineHeight === "normal" ? type : { ...type, lineHeight };
}

function sliderLayout(orientation: "horizontal" | "vertical" | undefined) {
  const { width, height, margin } = sliderIntrinsicSize(orientation);
  return {
    width: { unit: "px" as const, value: width },
    height: { unit: "px" as const, value: height },
    margin,
  };
}
