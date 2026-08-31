// Fluent semantic widgets backed by the retained kernel (#950).
//
// This is the DOM-free authoring surface used while the legacy toolkit moves
// family-by-family onto RetainedNode. Every method records typed state or a
// typed event handler; construction performs no platform work.

import type {
  CanvasPrimitive,
  Length,
  MotionProperty,
  PaintRefinementState,
  PaintRecipe,
  PaintState,
  RetainedEvent,
  RetainedEventResponse,
  RgbColor,
  ShadowState,
  ThemeColor,
  WidgetKind,
} from "../platform/renderer/types.ts";
import { effect, root as ownerRoot, signal, type ReadSignal, type Signal } from "./reactive.ts";
import { RetainedKeyedChildren, RetainedNode } from "./retained.ts";
import { TableGridModel, type TableGridModelHeader } from "./table-grid-model.ts";
import type { ReorderableOpts } from "./drag-reorder.ts";
import type { WindowChrome } from "./window-chrome.ts";
import { readLocalStorage, writeLocalStorage } from "../platform/storage.ts";

export type { CanvasPrimitive } from "../platform/renderer/types.ts";
export type { ReorderableOpts } from "./drag-reorder.ts";

export type PressSample = Extract<RetainedEvent, { type: "press" }>;
export type ContextPressSample = Extract<RetainedEvent, { type: "context-press" }>;
export type PointerSample = Extract<RetainedEvent, { type: "pointer" }>;
export type WheelSample = Extract<RetainedEvent, { type: "wheel" }>;
export type ResizeSample = Extract<RetainedEvent, { type: "resize" }>;
export type DragSample = Extract<RetainedEvent, { type: "drag" }>;
export type LengthValue = number | Length;

type RReorderPaint = Pick<PaintState, "opacity" | "cursor">;
type RReorderBorders = Pick<
  PaintState,
  "borderTop" | "borderRight" | "borderBottom" | "borderLeft"
>;

interface RReorderDrop {
  readonly host: RWidget;
  readonly item: RWidget | null;
  readonly id: string | null;
  readonly after: boolean;
}

interface RReorderDropVisual {
  readonly item: RWidget;
  readonly axis: "x" | "y";
  readonly after: boolean;
  readonly restore: RReorderBorders;
}

interface RReorderActive {
  readonly pointerId: number;
  readonly sourceHost: RWidget;
  readonly sourceItem: RWidget;
  readonly sourceId: string;
  readonly mime: string;
  readonly restore: RReorderPaint;
  drop?: RReorderDrop;
  visual?: RReorderDropVisual;
}

const insets = (top: number, right = top, bottom = top, left = right) => ({
  top,
  right,
  bottom,
  left,
});

export const rAccent = (opacity = 1): ThemeColor => ({ token: "accent", opacity });
export const rBackground = (opacity = 1): ThemeColor => ({ token: "background", opacity });
export const rForeground = (opacity = 1): ThemeColor => ({ token: "foreground", opacity });
export const rWarning = (opacity = 1): ThemeColor => ({ token: "warning", opacity });
export const rSuccess = (opacity = 1): ThemeColor => ({ token: "success", opacity });
export const rDanger = (opacity = 1): ThemeColor => ({ token: "danger", opacity });
export const rWindow = (): ThemeColor => ({ token: "window" });
export const rButton = (): ThemeColor => ({ token: "button" });
export const rInput = (): ThemeColor => ({ token: "input" });
export const rRgb = (red: number, green: number, blue: number, opacity = 1): RgbColor => ({
  rgb: [red, green, blue],
  opacity,
});
export const rTransparent = (): ThemeColor => ({ rgb: [0, 0, 0], opacity: 0 });
export const px = (value: number): Length => ({ unit: "px", value });
export const percent = (value: number): Length => ({ unit: "percent", value });
export const viewportWidth = (value: number): Length => ({ unit: "viewport-width", value });
export const fr = (value: number): Length => ({ unit: "fraction", value });
export const autoLength = (): Length => ({ unit: "auto" });
export const fillLength = (): Length => ({ unit: "fill" });
export const contentLength = (): Length => ({ unit: "content" });

const length = (value: LengthValue): Length => (typeof value === "number" ? px(value) : value);

export class RStyleRefinement {
  value: PaintRefinementState = {};

  bg(value: ThemeColor): this {
    this.value = { ...this.value, background: value };
    return this;
  }

  color(value: ThemeColor): this {
    this.value = { ...this.value, foreground: value };
    return this;
  }

  opacity(value: number): this {
    this.value = { ...this.value, opacity: value };
    return this;
  }

  weight(value: "normal" | "medium" | "bold" | number): this {
    this.value = { ...this.value, weight: value };
    return this;
  }

  border(color: ThemeColor, width = 1, pattern: "solid" | "dashed" | "dotted" = "solid"): this {
    this.value = { ...this.value, border: { color, width, pattern } };
    return this;
  }

  outline(
    color: ThemeColor,
    width = 2,
    offset = 0,
    pattern: "solid" | "dashed" | "dotted" = "solid",
  ): this {
    this.value = { ...this.value, outline: { color, width, offset, pattern } };
    return this;
  }
}

export class RWidget extends RetainedNode {
  static readonly #reorderHosts = new Set<RWidget>();
  static #reorderMimeSequence = 0;
  static #reorderActive: RReorderActive | null = null;

  #reorderOpts: ReorderableOpts | null = null;
  #reorderMime: string | null = null;
  #reorderItemId: string | null = null;
  #reorderRegistered = false;
  #reorderDragWired = false;

  constructor(kind: WidgetKind, recipe: PaintRecipe = "plain") {
    super(kind);
    this.paint({ recipe });
  }

  child(child: RetainedNode): this {
    return this.append(child);
  }

  addChildren(children: readonly RetainedNode[]): this {
    for (const child of children) this.append(child);
    return this;
  }

  children(children: readonly RetainedNode[]): this {
    return this.addChildren(children);
  }

  when(condition: boolean, apply: (widget: this) => void): this {
    if (condition) apply(this);
    return this;
  }

  whenSome<T>(value: T | null | undefined, apply: (widget: this, value: T) => void): this {
    if (value != null) apply(this, value);
    return this;
  }

  text(value: string): this {
    return this.content({ text: value });
  }

  bindText(value: ReadSignal<string>): this {
    return this.own(effect(() => this.content({ text: value.get() })));
  }

  tooltip(value: string): this {
    return this.content({ tooltip: value });
  }

  ariaLabel(value: string): this {
    return this.semantics({ label: value });
  }

  dialogRegion(): this {
    return this.semantics({ role: "dialog" });
  }

  radioGroup(): this {
    return this.semantics({ role: "radiogroup" });
  }

  radioControl(): this {
    return this.semantics({ role: "radio" });
  }

  bindCheckedState(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.semantics({ checked: value.get() })));
  }

  flexRow(): this {
    return this.layout({ mode: "row", align: "center" });
  }

  inlineFlex(): this {
    return this.layout({ mode: "row", align: "center", inline: true });
  }

  flexCol(): this {
    return this.layout({ mode: "column" });
  }

  items(value: "start" | "center" | "end" | "stretch"): this {
    return this.layout({ align: value });
  }

  justify(value: "start" | "center" | "end" | "between" | "around"): this {
    return this.layout({ justify: value });
  }

  alignContent(value: "start" | "center" | "end" | "stretch" | "between" | "around"): this {
    return this.layout({ contentAlign: value });
  }

  fill(): this {
    return this.layout({ width: fillLength(), height: fillLength() });
  }

  grow(value = 1): this {
    return this.layout({ grow: value, shrink: 1, basis: px(0) });
  }

  shrink(value = 1): this {
    return this.layout({ shrink: value });
  }

  flexNone(): this {
    return this.layout({ grow: 0, shrink: 0, basis: autoLength() });
  }

  relative(): this {
    return this.layout({ position: "relative" });
  }

  absolute(): this {
    return this.layout({ position: "absolute" });
  }

  inset(value = 0): this {
    return this.layout({ inset: insets(value) });
  }

  top(value: LengthValue): this {
    return this.layout({ top: length(value) });
  }

  right(value: LengthValue): this {
    return this.layout({ right: length(value) });
  }

  bottom(value: LengthValue): this {
    return this.layout({ bottom: length(value) });
  }

  left(value: LengthValue): this {
    return this.layout({ left: length(value) });
  }

  w(value: LengthValue): this {
    return this.layout({ width: length(value) });
  }

  wFull(): this {
    return this.layout({ width: fillLength() });
  }

  h(value: LengthValue): this {
    return this.layout({ height: length(value) });
  }

  minW(value: LengthValue): this {
    return this.layout({ minWidth: length(value) });
  }

  minH(value: LengthValue): this {
    return this.layout({ minHeight: length(value) });
  }

  maxW(value: LengthValue): this {
    return this.layout({ maxWidth: length(value) });
  }

  maxH(value: LengthValue): this {
    return this.layout({ maxHeight: length(value) });
  }

  gap(value: number): this {
    return this.layout({ gap: value });
  }

  gaps(row: number, column: number): this {
    return this.layout({ rowGap: row, columnGap: column });
  }

  p(value: number): this {
    return this.layout({ padding: insets(value) });
  }

  padding(value: number): this {
    return this.p(value);
  }

  padX(value: number): this {
    return this.layout({ paddingLeft: value, paddingRight: value });
  }

  padY(value: number): this {
    return this.layout({ paddingTop: value, paddingBottom: value });
  }

  padT(value: number): this {
    return this.layout({ paddingTop: value });
  }

  padB(value: number): this {
    return this.layout({ paddingBottom: value });
  }

  padBSafeArea(value: number): this {
    return this.layout({ paddingBottomSafeArea: value });
  }

  padL(value: number): this {
    return this.layout({ paddingLeft: value });
  }

  padR(value: number): this {
    return this.layout({ paddingRight: value });
  }

  m(value: number): this {
    return this.layout({ margin: insets(value) });
  }

  margin(value: number): this {
    return this.m(value);
  }

  marginX(value: number): this {
    const current = this.state.layout.margin ?? insets(0);
    return this.layout({ margin: { ...current, left: value, right: value } });
  }

  marginY(value: number): this {
    const current = this.state.layout.margin ?? insets(0);
    return this.layout({ margin: { ...current, top: value, bottom: value } });
  }

  mT(value: number): this {
    const current = this.state.layout.margin ?? insets(0);
    return this.layout({ margin: { ...current, top: value } });
  }

  mR(value: number): this {
    const current = this.state.layout.margin ?? insets(0);
    return this.layout({ margin: { ...current, right: value } });
  }

  mL(value: number): this {
    const current = this.state.layout.margin ?? insets(0);
    return this.layout({ margin: { ...current, left: value } });
  }

  mB(value: number): this {
    const current = this.state.layout.margin ?? insets(0);
    return this.layout({ margin: { ...current, bottom: value } });
  }

  wrap(): this {
    return this.layout({ wrap: true });
  }

  gridCols(value: number): this {
    return this.layout({
      mode: "grid",
      columns: value,
      columnTracks: undefined,
      autoColumnsMin: undefined,
    });
  }

  cols(value: number): this {
    return this.gridCols(value);
  }

  gridAutoColumns(minWidth: number): this {
    return this.layout({
      mode: "grid",
      columns: undefined,
      columnTracks: undefined,
      autoColumnsMin: minWidth,
    });
  }

  gridTracks(tracks: readonly Length[]): this {
    return this.layout({
      mode: "grid",
      columns: undefined,
      columnTracks: [...tracks],
      autoColumnsMin: undefined,
    });
  }

  colSpan(value: number): this {
    return this.layout({ columnSpan: value });
  }

  scrollX(): this {
    return this.layout({ overflowX: "auto" });
  }

  scrollY(): this {
    return this.layout({ overflowY: "auto" });
  }

  scroll(): this {
    return this.layout({ overflowX: "auto", overflowY: "auto" });
  }

  clip(): this {
    return this.layout({ overflowX: "hidden", overflowY: "hidden" });
  }

  resize(value: "none" | "horizontal" | "vertical" | "both"): this {
    return this.layout({ resize: value });
  }

  aspectRatio(value: number): this {
    return this.layout({ aspectRatio: value });
  }

  z(value: number): this {
    return this.layout({ zIndex: value });
  }

  sticky(top = 0): this {
    return this.layout({ stickyTop: top });
  }

  vAlign(value: "top" | "middle" | "bottom"): this {
    return this.layout({ verticalAlign: value });
  }

  rounded(value: number): this {
    return this.paint({ radius: value });
  }

  border(color: ThemeColor, width = 1, pattern: "solid" | "dashed" | "dotted" = "solid"): this {
    return this.paint({ border: { color, width, pattern } });
  }

  noBorder(): this {
    return this.border(rTransparent(), 0);
  }

  borderTop(color: ThemeColor, width = 1, pattern: "solid" | "dashed" | "dotted" = "solid"): this {
    return this.paint({ borderTop: { color, width, pattern } });
  }

  borderRight(
    color: ThemeColor,
    width = 1,
    pattern: "solid" | "dashed" | "dotted" = "solid",
  ): this {
    return this.paint({ borderRight: { color, width, pattern } });
  }

  borderBottom(
    color: ThemeColor,
    width = 1,
    pattern: "solid" | "dashed" | "dotted" = "solid",
  ): this {
    return this.paint({ borderBottom: { color, width, pattern } });
  }

  borderLeft(color: ThemeColor, width = 1, pattern: "solid" | "dashed" | "dotted" = "solid"): this {
    return this.paint({ borderLeft: { color, width, pattern } });
  }

  outline(
    color: ThemeColor,
    width = 2,
    offset = 0,
    pattern: "solid" | "dashed" | "dotted" = "solid",
  ): this {
    return this.paint({ outline: { color, width, offset, pattern } });
  }

  shadow(
    color: ThemeColor,
    offsetX = 0,
    offsetY = 2,
    blur = 8,
    spread = 0,
    insetShadow = false,
  ): this {
    return this.paint({
      shadow: { color, offsetX, offsetY, blur, spread, inset: insetShadow },
    });
  }

  shadows(value: readonly ShadowState[]): this {
    return this.paint({ shadows: value });
  }

  bindShadows(value: ReadSignal<readonly ShadowState[]>): this {
    return this.own(effect(() => this.paint({ shadows: value.get() })));
  }

  translate(x: number, y: number): this {
    return this.paint({
      transform: { ...this.state.paint.transform, translateX: x, translateY: y },
    });
  }

  scale(x: number, y = x): this {
    return this.paint({ transform: { ...this.state.paint.transform, scaleX: x, scaleY: y } });
  }

  rotate(degrees: number): this {
    return this.paint({
      transform: { ...this.state.paint.transform, rotateDegrees: degrees },
    });
  }

  rotateY(degrees: number): this {
    return this.paint({
      transform: { ...this.state.paint.transform, rotateYDegrees: degrees },
    });
  }

  motion(
    properties: readonly MotionProperty[],
    durationMs: number,
    easing: "linear" | "ease" | "ease-in" | "ease-out" | "ease-in-out" = "ease",
    delayMs = 0,
  ): this {
    return this.paint({ motion: { properties, durationMs, easing, delayMs } });
  }

  color(value: ThemeColor): this {
    return this.paint({ foreground: value });
  }

  bg(value: ThemeColor): this {
    return this.paint({ background: value });
  }

  feltSurface(): this {
    return this.paint({ texture: "felt" });
  }

  linearGradient(
    angleDegrees: number,
    stops: readonly { color: ThemeColor; position?: number }[],
  ): this {
    return this.paint({ linearGradient: { angleDegrees, stops } });
  }

  opacity(value: number): this {
    return this.paint({ opacity: value });
  }

  bindOpacity(value: ReadSignal<number>): this {
    return this.own(effect(() => this.paint({ opacity: value.get() })));
  }

  backdropBlur(value: number): this {
    return this.paint({ backdropBlur: value });
  }

  bindBackground(value: ReadSignal<ThemeColor>): this {
    return this.own(effect(() => this.paint({ background: value.get() })));
  }

  bindForeground(value: ReadSignal<ThemeColor>): this {
    return this.own(effect(() => this.paint({ foreground: value.get() })));
  }

  size(value: number): this {
    return this.paint({ typography: { ...this.state.paint.typography, size: value } });
  }

  weight(value: "normal" | "medium" | "bold" | number): this {
    return this.paint({ typography: { ...this.state.paint.typography, weight: value } });
  }

  mono(): this {
    return this.paint({ typography: { ...this.state.paint.typography, family: "mono" } });
  }

  codeFont(): this {
    return this.paint({ typography: { ...this.state.paint.typography, family: "code" } });
  }

  serif(): this {
    return this.paint({ typography: { ...this.state.paint.typography, family: "serif" } });
  }

  displayFont(): this {
    return this.paint({ typography: { ...this.state.paint.typography, family: "display" } });
  }

  technicalFont(): this {
    return this.paint({ typography: { ...this.state.paint.typography, family: "technical" } });
  }

  handwritingFont(): this {
    return this.paint({ typography: { ...this.state.paint.typography, family: "handwriting" } });
  }

  textAlign(value: "left" | "center" | "right"): this {
    return this.paint({ typography: { ...this.state.paint.typography, align: value } });
  }

  align(value: "left" | "center" | "right"): this {
    return this.textAlign(value);
  }

  uppercase(): this {
    return this.paint({ typography: { ...this.state.paint.typography, uppercase: true } });
  }

  letterSpacing(value: number): this {
    return this.paint({ typography: { ...this.state.paint.typography, letterSpacing: value } });
  }

  ellipsis(): this {
    return this.paint({ typography: { ...this.state.paint.typography, ellipsis: true } });
  }

  hover(apply: (style: RStyleRefinement) => void): this {
    return this.#stateStyle("hover", apply);
  }

  parentHover(apply: (style: RStyleRefinement) => void): this {
    return this.#stateStyle("parentHover", apply);
  }

  active(apply: (style: RStyleRefinement) => void): this {
    return this.#stateStyle("pressed", apply);
  }

  selected(value: ReadSignal<boolean>, apply: (style: RStyleRefinement) => void): this {
    this.#stateStyle("selected", apply);
    return this.own(effect(() => this.semantics({ selected: value.get() })));
  }

  selectedSolid(value: ReadSignal<boolean>, apply?: (style: RStyleRefinement) => void): this {
    return this.selected(value, (style) => {
      style.bg(rAccent(0.85)).color(rWindow());
      apply?.(style);
    });
  }

  pressed(value: ReadSignal<boolean>, apply: (style: RStyleRefinement) => void): this {
    this.#stateStyle("selected", apply);
    return this.own(effect(() => this.semantics({ pressed: value.get() })));
  }

  focusStyle(apply: (style: RStyleRefinement) => void): this {
    return this.#stateStyle("focus", apply);
  }

  focusWithin(apply: (style: RStyleRefinement) => void): this {
    return this.#stateStyle("focusWithin", apply);
  }

  lineHeight(value: number): this {
    return this.paint({ typography: { ...this.state.paint.typography, lineHeight: value } });
  }

  nowrap(): this {
    return this.paint({ typography: { ...this.state.paint.typography, nowrap: true } });
  }

  preLine(): this {
    return this.paint({ typography: { ...this.state.paint.typography, preLine: true } });
  }

  preWrap(): this {
    return this.paint({ typography: { ...this.state.paint.typography, preWrap: true } });
  }

  wordBreak(value: "normal" | "break-all" | "break-word"): this {
    return this.paint({ typography: { ...this.state.paint.typography, wordBreak: value } });
  }

  tabularNums(): this {
    return this.paint({ typography: { ...this.state.paint.typography, tabularNumbers: true } });
  }

  strike(): this {
    return this.paint({ typography: { ...this.state.paint.typography, strike: true } });
  }

  wrapAnywhere(): this {
    return this.paint({ typography: { ...this.state.paint.typography, wrapAnywhere: true } });
  }

  italic(): this {
    return this.paint({ typography: { ...this.state.paint.typography, italic: true } });
  }

  cursor(
    value:
      | "default"
      | "pointer"
      | "text"
      | "grab"
      | "grabbing"
      | "move"
      | "col-resize"
      | "row-resize",
  ): this {
    return this.paint({ cursor: value });
  }

  noPointer(): this {
    return this.paint({ pointerEvents: "none" });
  }

  touchAction(value: "auto" | "none" | "manipulation"): this {
    return this.paint({ touchAction: value });
  }

  noSelect(): this {
    return this.paint({ userSelect: "none" });
  }

  /** Make this widget a typed drag-to-reorder strip host. Item identity and
   * geometry stay in the retained tree; no native drag payload crosses the
   * renderer boundary. A shared mime permits cross-strip adoption. */
  reorderable(opts: ReorderableOpts): this {
    this.#reorderOpts = opts;
    this.#reorderMime =
      opts.mime ??
      this.#reorderMime ??
      `application/x-yore-retained-reorder-${++RWidget.#reorderMimeSequence}`;
    if (!this.#reorderRegistered) {
      this.#reorderRegistered = true;
      RWidget.#reorderHosts.add(this);
      this.own(() => {
        RWidget.#reorderHosts.delete(this);
        const active = RWidget.#reorderActive;
        if (active && (active.sourceHost === this || active.drop?.host === this)) {
          RWidget.#finishReorder(active);
        }
      });
    }
    return this;
  }

  /** Mark this widget as one stable item inside its nearest reorderable host. */
  reorderItem(id: string): this {
    this.#reorderItemId = id;
    if (!this.#reorderDragWired) {
      this.#reorderDragWired = true;
      this.onDrag((event) => this.#handleReorderDrag(event));
      this.own(() => {
        const active = RWidget.#reorderActive;
        if (active && (active.sourceItem === this || active.drop?.item === this)) {
          RWidget.#finishReorder(active);
        }
      });
    }
    return this.touchAction("none").noSelect();
  }

  /** Prevent a nested affordance (for example a tab close button) from
   * starting its ancestor reorder item's drag stream. */
  noDrag(): this {
    return this.interactions({ dragBlock: true });
  }

  selectable(): this {
    return this.paint({ userSelect: "text" });
  }

  thinScrollbar(): this {
    return this.paint({ scrollbar: "thin" });
  }

  bindPointerEnabled(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.paint({ pointerEvents: value.get() ? "auto" : "none" })));
  }

  bindOutsidePress(value: ReadSignal<boolean>, handler: () => void): this {
    this.onOutsidePress(() => handler());
    return this.own(effect(() => this.interactions({ outsidePress: value.get() })));
  }

  bindVisible(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.layout({ hidden: !value.get() })));
  }

  bindHidden(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.layout({ hidden: value.get() })));
  }

  hidden(value = true): this {
    return this.layout({ hidden: value });
  }

  onClick(handler: (sample: PressSample) => RetainedEventResponse | void | Promise<void>): this {
    return this.onPress((sample) => {
      const response = handler(sample);
      if (response instanceof Promise) {
        void response;
        return;
      }
      return response;
    });
  }

  onDoubleClick(
    handler: (sample: PressSample) => RetainedEventResponse | void | Promise<void>,
  ): this {
    return this.onPress((sample) => {
      if (sample.clickCount <= 1) return;
      const response = handler(sample);
      if (response instanceof Promise) {
        void response;
        return;
      }
      return response;
    });
  }

  onPointer(handler: (sample: PointerSample) => RetainedEventResponse | void): this {
    return this.onPointerEvent(handler);
  }

  onWheel(handler: (sample: WheelSample) => RetainedEventResponse | void): this {
    return this.onWheelEvent(handler);
  }

  onResize(handler: (sample: ResizeSample) => RetainedEventResponse | void): this {
    return this.onResizeEvent(handler);
  }

  onDrag(handler: (sample: DragSample) => RetainedEventResponse | void): this {
    return this.onDragEvent(handler);
  }

  #handleReorderDrag(event: DragSample): RetainedEventResponse {
    if (event.phase === "start") {
      const host = this.#nearestReorderHost();
      if (!host || !host.#reorderOpts || !host.#reorderMime || !this.#reorderItemId) {
        return { type: "ignored" };
      }
      if (RWidget.#reorderActive) RWidget.#finishReorder(RWidget.#reorderActive);
      const restore = { opacity: this.state.paint.opacity, cursor: this.state.paint.cursor };
      RWidget.#reorderActive = {
        pointerId: event.pointerId,
        sourceHost: host,
        sourceItem: this,
        sourceId: this.#reorderItemId,
        mime: host.#reorderMime,
        restore,
      };
      this.paint({ opacity: 0.4, cursor: "grabbing" });
      return { type: "prevent-default" };
    }

    const active = RWidget.#reorderActive;
    if (!active || active.pointerId !== event.pointerId || active.sourceItem !== this) {
      return { type: "ignored" };
    }
    if (event.phase === "cancel") {
      RWidget.#finishReorder(active);
      return { type: "consume" };
    }
    if (Math.hypot(event.deltaX, event.deltaY) < 4) {
      if (event.phase === "end") RWidget.#finishReorder(active);
      return { type: "prevent-default" };
    }
    const drop = RWidget.#dropAt(active, event.clientX, event.clientY);
    RWidget.#showReorderDrop(active, drop);
    if (event.phase === "move") return { type: "prevent-default" };

    RWidget.#finishReorder(active);
    if (!drop) return { type: "consume" };
    const opts = drop.host.#reorderOpts;
    if (!opts) return { type: "consume" };
    if (drop.host === active.sourceHost) {
      if (drop.id && drop.id !== active.sourceId) {
        opts.onReorder(active.sourceId, drop.id, drop.after);
      }
    } else {
      opts.onAdopt?.(active.sourceId, drop.id, drop.after);
    }
    return { type: "consume" };
  }

  #nearestReorderHost(): RWidget | null {
    for (let current = this.parent; current; current = current.parent) {
      if (current instanceof RWidget && current.#reorderOpts) return current;
    }
    return null;
  }

  static #dropAt(active: RReorderActive, x: number, y: number): RReorderDrop | undefined {
    const hosts: RWidget[] = [];
    for (const host of RWidget.#reorderHosts) {
      if (host.lifecycle !== "mounted" || host.#reorderMime !== active.mime) continue;
      if (host !== active.sourceHost && !host.#reorderOpts?.onAdopt) continue;
      const bounds = host.measure();
      if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) continue;
      hosts.push(host);
    }
    hosts.sort((host) => (host === active.sourceHost ? 1 : -1));
    for (const host of hosts) {
      for (const item of host.#reorderItems()) {
        const bounds = item.measure();
        if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) continue;
        const axis = host.#reorderOpts?.axis ?? "x";
        const after =
          axis === "y" ? y >= bounds.top + bounds.height / 2 : x >= bounds.left + bounds.width / 2;
        return { host, item, id: item.#reorderItemId, after };
      }
      if (host !== active.sourceHost) return { host, item: null, id: null, after: true };
    }
  }

  #reorderItems(): RWidget[] {
    const items: RWidget[] = [];
    const visit = (node: RetainedNode): void => {
      for (const child of node.childNodes) {
        if (!(child instanceof RWidget)) continue;
        if (child !== this && child.#reorderOpts) continue;
        if (child.#reorderItemId !== null) items.push(child);
        else visit(child);
      }
    };
    visit(this);
    return items;
  }

  static #showReorderDrop(active: RReorderActive, drop: RReorderDrop | undefined): void {
    if (
      active.visual &&
      drop?.item === active.visual.item &&
      drop.after === active.visual.after &&
      (drop.host.#reorderOpts?.axis ?? "x") === active.visual.axis
    ) {
      active.drop = drop;
      return;
    }
    RWidget.#clearReorderDrop(active);
    active.drop = drop;
    if (!drop?.item) return;
    const item = drop.item;
    const axis = drop.host.#reorderOpts?.axis ?? "x";
    const restore: RReorderBorders = {
      borderTop: item.state.paint.borderTop,
      borderRight: item.state.paint.borderRight,
      borderBottom: item.state.paint.borderBottom,
      borderLeft: item.state.paint.borderLeft,
    };
    const edge = { width: 2, color: rAccent(0.95), pattern: "solid" as const };
    item.paint(
      axis === "y"
        ? drop.after
          ? { borderBottom: edge }
          : { borderTop: edge }
        : drop.after
          ? { borderRight: edge }
          : { borderLeft: edge },
    );
    active.visual = { item, axis, after: drop.after, restore };
  }

  static #clearReorderDrop(active: RReorderActive): void {
    const visual = active.visual;
    if (!visual) return;
    if (visual.item.lifecycle !== "disposed") visual.item.paint(visual.restore);
    active.visual = undefined;
  }

  static #finishReorder(active: RReorderActive): void {
    RWidget.#clearReorderDrop(active);
    if (active.sourceItem.lifecycle !== "disposed") active.sourceItem.paint(active.restore);
    active.drop = undefined;
    if (RWidget.#reorderActive === active) RWidget.#reorderActive = null;
  }

  #stateStyle(
    state: "hover" | "parentHover" | "pressed" | "selected" | "focus" | "focusWithin",
    apply: (style: RStyleRefinement) => void,
  ): this {
    const refinement = new RStyleRefinement();
    apply(refinement);
    const previous = this.state.paint.states?.[state];
    return this.paint({
      states: {
        ...this.state.paint.states,
        [state]: { ...previous, ...refinement.value },
      },
    });
  }
}

export class RBox extends RWidget {
  constructor(recipe: PaintRecipe = "plain") {
    super("box", recipe);
  }
}

export class RRow extends RWidget {
  constructor() {
    super("row");
    this.flexRow();
  }
}

export class RColumn extends RWidget {
  constructor() {
    super("column");
    this.flexCol();
  }
}

export class RScrollView extends RWidget {
  constructor() {
    super("scroll-view", "scroll-region");
    this.flexCol().scrollY();
  }
}

export class RGrid extends RWidget {
  constructor(columns = 1) {
    super("grid");
    this.layout({ mode: "grid", columns });
  }
}

export interface RIconGridTileOptions {
  readonly id: string;
  readonly selected?: boolean;
  readonly selectable?: boolean;
  readonly onOpen?: () => void;
  readonly onContext?: (point: { readonly x: number; readonly y: number }) => void;
}

export type IconGridTileOptions = RIconGridTileOptions;

export interface RIconGridKeyInput {
  readonly key: string;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
}

export type IconGridKeyInput = RIconGridKeyInput;

interface RIconGridActions {
  press(id: string, event: PressSample): RetainedEventResponse;
  context(id: string, event: ContextPressSample): RetainedEventResponse;
}

class RIconGridTile extends RWidget {
  readonly selectionSignal = signal(false);

  constructor(
    readonly itemId: string,
    readonly isSelectable: boolean,
    content: RWidget,
    actions: RIconGridActions,
  ) {
    super("box", "icon-grid-tile");
    this.semantics({ role: "gridcell", selected: false })
      .selected(this.selectionSignal, (style) =>
        style.bg(rAccent(0.2)).border(rAccent(0.65)).color(rForeground(0.98)),
      )
      .noDrag()
      .onClick((event) => actions.press(this.itemId, event))
      .onContextPress((event) => actions.context(this.itemId, event))
      .child(content);
    if (!isSelectable) this.opacity(0.45).cursor("default");
  }

  setSelected(value: boolean): void {
    this.selectionSignal.set(value);
  }
}

interface RIconGridRecord {
  readonly tile: RIconGridTile;
  readonly opts: RIconGridTileOptions;
}

interface RIconGridMarquee {
  readonly overlay: RBox;
  readonly startX: number;
  readonly startY: number;
  readonly initialSelection: ReadonlySet<string>;
  dragged: boolean;
}

const ICON_GRID_DIRECTIONS: Readonly<Record<string, "left" | "right" | "up" | "down" | undefined>> =
  {
    ArrowLeft: "left",
    ArrowRight: "right",
    ArrowUp: "up",
    ArrowDown: "down",
  };

/** Retained icon collection: stable tile nodes, toolkit-owned selection,
 * typed spatial navigation, and marquee geometry. File drag/drop and inline
 * rename remain separate capabilities rather than native hooks on the grid. */
export class RIconGrid extends RWidget {
  readonly #records = new Map<string, RIconGridRecord>();
  readonly #selectionCallbacks: Array<(ids: ReadonlySet<string>) => void> = [];
  readonly #emptyContextCallbacks: Array<
    (point: { readonly x: number; readonly y: number }) => void
  > = [];
  #selection = new Set<string>();
  #marquee: RIconGridMarquee | null = null;

  constructor() {
    super("grid", "icon-grid");
    this.gridAutoColumns(80)
      .gap(8)
      .p(10)
      .grow()
      .minH(0)
      .scroll()
      .thinScrollbar()
      .noSelect()
      .semantics({ role: "grid", focusable: true })
      .onClick((event) => {
        if (event.id !== this.id) return;
        this.#applySelection(new Set(), true);
        return { type: "consume" };
      })
      .onContextPress((event) => {
        if (event.id !== this.id) return;
        for (const callback of this.#emptyContextCallbacks) {
          callback({ x: event.clientX, y: event.clientY });
        }
        return { type: "consume" };
      })
      .onDrag((event) => this.#dragMarquee(event));
    this.own(() => void (this.#marquee = null));
  }

  tile(content: RWidget, opts: RIconGridTileOptions): this {
    if (this.#records.has(opts.id)) throw new Error(`duplicate icon grid id: ${opts.id}`);
    const selectable = opts.selectable !== false;
    const tile = new RIconGridTile(opts.id, selectable, content, {
      press: (id, event) => this.#pressTile(id, event),
      context: (id, event) => this.#contextTile(id, event),
    });
    this.#records.set(opts.id, { tile, opts });
    if (selectable && opts.selected) this.#selection.add(opts.id);
    tile.setSelected(this.#selection.has(opts.id));
    this.append(tile);
    return this;
  }

  value(ids: Iterable<string>): this {
    const next = new Set<string>();
    for (const id of ids) if (this.#records.get(id)?.tile.isSelectable) next.add(id);
    this.#applySelection(next, false);
    return this;
  }

  selectedIds(): ReadonlySet<string> {
    return new Set(this.#selection);
  }

  onSelectionChange(callback: (ids: ReadonlySet<string>) => void): this {
    this.#selectionCallbacks.push(callback);
    return this;
  }

  onEmptyContextMenu(callback: (point: { readonly x: number; readonly y: number }) => void): this {
    this.#emptyContextCallbacks.push(callback);
    return this;
  }

  handleKey(input: RIconGridKeyInput): boolean {
    if (input.metaKey || input.ctrlKey || input.altKey || input.shiftKey) return false;
    const direction = ICON_GRID_DIRECTIONS[input.key];
    if (!direction) return false;
    const records = [...this.#records.values()].filter((record) => record.tile.isSelectable);
    if (!records.length) return false;
    const current = records.find((record) => this.#selection.has(record.opts.id));
    let next = current ? this.#nearest(current, records, direction) : records[0];
    next ??= current;
    if (next) {
      this.#applySelection(new Set([next.opts.id]), true);
      next.tile.scrollIntoView("nearest");
    }
    return true;
  }

  clear(): this {
    this.#finishMarquee();
    for (const record of this.#records.values()) record.tile.dispose();
    this.#records.clear();
    this.#selection.clear();
    return this;
  }

  #pressTile(id: string, event: PressSample): RetainedEventResponse {
    const record = this.#records.get(id);
    if (!record) return { type: "consume" };
    if (record.tile.isSelectable) this.#applySelection(new Set([id]), true);
    if (event.clickCount > 1 || event.pointerType === "touch") record.opts.onOpen?.();
    return { type: "consume" };
  }

  #contextTile(id: string, event: ContextPressSample): RetainedEventResponse {
    const record = this.#records.get(id);
    if (!record) return { type: "consume" };
    if (record.tile.isSelectable) this.#applySelection(new Set([id]), true);
    record.opts.onContext?.({ x: event.clientX, y: event.clientY });
    return { type: "consume" };
  }

  #applySelection(next: Set<string>, emit: boolean): void {
    const changed =
      next.size !== this.#selection.size || [...next].some((id) => !this.#selection.has(id));
    this.#selection = next;
    for (const [id, record] of this.#records) record.tile.setSelected(next.has(id));
    if (!changed || !emit) return;
    for (const callback of this.#selectionCallbacks) callback(new Set(next));
  }

  #nearest(
    current: RIconGridRecord,
    records: readonly RIconGridRecord[],
    direction: "left" | "right" | "up" | "down",
  ): RIconGridRecord | undefined {
    const currentBounds = current.tile.measure();
    const currentX = currentBounds.left + currentBounds.width / 2;
    const currentY = currentBounds.top + currentBounds.height / 2;
    let best: RIconGridRecord | undefined;
    let bestScore = Infinity;
    for (const candidate of records) {
      if (candidate === current) continue;
      const bounds = candidate.tile.measure();
      const dx = bounds.left + bounds.width / 2 - currentX;
      const dy = bounds.top + bounds.height / 2 - currentY;
      let score = Infinity;
      if (direction === "right" && dx > 0) score = dx + 3 * Math.abs(dy);
      else if (direction === "left" && dx < 0) score = -dx + 3 * Math.abs(dy);
      else if (direction === "down" && dy > 0) score = dy + 3 * Math.abs(dx);
      else if (direction === "up" && dy < 0) score = -dy + 3 * Math.abs(dx);
      if (score < bestScore) {
        best = candidate;
        bestScore = score;
      }
    }
    return best;
  }

  #dragMarquee(event: DragSample): RetainedEventResponse {
    if (event.phase === "start") {
      this.#finishMarquee();
      const overlay = new RBox()
        .absolute()
        .z(1)
        .noPointer()
        .border(rAccent(0.7), 1, "dashed")
        .bg(rAccent(0.12));
      this.#marquee = {
        overlay,
        startX: event.startX,
        startY: event.startY,
        initialSelection: new Set(this.#selection),
        dragged: false,
      };
      this.append(overlay);
      return { type: "prevent-default" };
    }
    const marquee = this.#marquee;
    if (!marquee) return { type: "ignored" };
    if (event.phase === "cancel") {
      this.#applySelection(new Set(marquee.initialSelection), false);
      this.#finishMarquee();
      return { type: "consume" };
    }
    if (Math.hypot(event.deltaX, event.deltaY) >= 3) {
      marquee.dragged = true;
      const root = this.measure();
      const left = Math.max(root.left, Math.min(marquee.startX, event.clientX));
      const right = Math.min(root.right, Math.max(marquee.startX, event.clientX));
      const top = Math.max(root.top, Math.min(marquee.startY, event.clientY));
      const bottom = Math.min(root.bottom, Math.max(marquee.startY, event.clientY));
      marquee.overlay
        .left(left - root.left)
        .top(top - root.top)
        .w(Math.max(0, right - left))
        .h(Math.max(0, bottom - top));
      const next = new Set<string>();
      for (const [id, record] of this.#records) {
        if (!record.tile.isSelectable) continue;
        const bounds = record.tile.measure();
        if (
          bounds.left < right &&
          bounds.right > left &&
          bounds.top < bottom &&
          bounds.bottom > top
        ) {
          next.add(id);
        }
      }
      this.#applySelection(next, false);
    }
    if (event.phase === "move") return { type: "prevent-default" };
    const before = marquee.initialSelection;
    const changed =
      before.size !== this.#selection.size || [...this.#selection].some((id) => !before.has(id));
    this.#finishMarquee();
    if (marquee.dragged && changed) {
      for (const callback of this.#selectionCallbacks) callback(new Set(this.#selection));
    }
    return { type: "consume" };
  }

  #finishMarquee(): void {
    const marquee = this.#marquee;
    if (!marquee) return;
    this.#marquee = null;
    marquee.overlay.dispose();
  }
}

export class RStack extends RWidget {
  constructor() {
    super("stack");
    this.layout({ mode: "stack" });
  }

  override append(child: RetainedNode): this {
    child.layout({ position: "absolute", inset: insets(0) });
    return super.append(child);
  }
}

export class RWindow extends RWidget {
  constructor(private readonly chrome: WindowChrome) {
    super("application-window", "window");
    this.flexCol();
  }

  title(value: string): this {
    this.chrome.setTitle(value);
    return this;
  }

  paperSkin(): this {
    return this.paint({ recipe: "paper-window" });
  }

  onKey(handler: Parameters<WindowChrome["onKey"]>[0]): this {
    this.chrome.onKey(handler);
    return this;
  }
}

export class RLabel extends RWidget {
  constructor(text?: string, kind: "label" | "text-run" = "label") {
    super(kind);
    if (text !== undefined) this.text(text);
  }
}

export class RSpan extends RLabel {
  constructor(text?: string) {
    super(text, "text-run");
  }
}

export class RBold extends RLabel {
  constructor(text?: string) {
    super(text);
    this.weight("bold");
  }
}

export class REmptyState extends RLabel {
  constructor(text?: string, opts: { overlay?: boolean } = {}) {
    super(text);
    this.italic().color(rForeground(0.55)).size(13).textAlign("center").noPointer();
    if (opts.overlay) {
      this.layout({ position: "absolute", inset: insets(0) })
        .flexCol()
        .items("center")
        .justify("center");
    } else {
      this.padY(18).padX(14);
    }
  }
}

export class RPanel extends RBox {
  readonly titleWidget?: RLabel;

  constructor(title?: string) {
    super();
    this.flexCol().gap(6).border(rAccent(0.3)).bg(rAccent(0.04)).padX(10).padY(8);
    if (title !== undefined) {
      this.titleWidget = new RLabel(title)
        .size(12)
        .uppercase()
        .letterSpacing(0.06)
        .color(rForeground(0.6));
      this.child(this.titleWidget);
    }
  }

  /** Accent-tinted header band across the panel width. This is the retained
   *  counterpart of the compatibility Panel's section-header recipe, kept
   *  here so app migrations do not duplicate its typography and spacing. */
  headerBand(
    children: RetainedNode | readonly RetainedNode[],
    color: ThemeColor = rAccent(0.16),
  ): this {
    const band = new RBox()
      .flexRow()
      .gap(6)
      .padX(8)
      .padY(4)
      .size(15.2)
      .weight(700)
      .bg(color)
      .borderBottom(rForeground(0.12));
    band.addChildren(Array.isArray(children) ? children : [children]);
    this.insert(band, 0);
    return this;
  }
}

export class RText extends RWidget {
  constructor(text?: string) {
    super("text");
    if (text !== undefined) this.text(text);
  }
}

export class RHeading extends RWidget {
  constructor(level: 1 | 2 | 3 | 4 | 5 | 6, text?: string) {
    super("heading");
    this.content({ headingLevel: level }).semantics({ role: "heading" });
    if (text !== undefined) this.text(text);
  }
}

export class RIcon extends RWidget {
  constructor(name: string) {
    super("icon");
    this.content({ icon: name }).semantics({ focusable: false });
  }

  name(value: string): this {
    return this.content({ icon: value });
  }

  bindName(value: ReadSignal<string>): this {
    return this.own(effect(() => this.name(value.get())));
  }
}

export class RImage extends RWidget {
  constructor(source?: string, alt = "") {
    super("image");
    this.content({ imageAlt: alt });
    if (source !== undefined) this.source(source);
  }

  source(value: string | null): this {
    return this.content({ imageSource: value ?? undefined });
  }

  alt(value: string): this {
    return this.content({ imageAlt: value });
  }

  bindSource(value: ReadSignal<string | null>): this {
    return this.own(effect(() => this.source(value.get())));
  }
}

export class RMediaPlayer extends RWidget {
  constructor(readonly mediaType: "audio" | "video") {
    super("media-player");
    this.content({ mediaType, mediaControls: true });
  }

  source(value: string | null): this {
    return this.content({ mediaSource: value ?? undefined });
  }

  bindSource(value: ReadSignal<string | null>): this {
    return this.own(effect(() => this.source(value.get())));
  }

  controls(value = true): this {
    return this.content({ mediaControls: value });
  }
}

export class RAudioPlayer extends RMediaPlayer {
  constructor() {
    super("audio");
  }
}

export class RVideoPlayer extends RMediaPlayer {
  constructor() {
    super("video");
    this.fill().content({ mediaFit: "contain", mediaPixelated: true });
  }

  fit(value: "contain" | "cover" | "fill"): this {
    return this.content({ mediaFit: value });
  }

  pixelated(value = true): this {
    return this.content({ mediaPixelated: value });
  }
}

export class RWebView extends RWidget {
  constructor() {
    super("web-view");
  }

  source(value: string | null): this {
    return this.content({ webSource: value ?? undefined, webDocument: undefined });
  }

  bindSource(value: ReadSignal<string | null>): this {
    return this.own(effect(() => this.source(value.get())));
  }

  document(value: string): this {
    return this.content({ webSource: undefined, webDocument: value });
  }

  sandbox(value: string): this {
    return this.content({ webSandbox: value });
  }

  referrerPolicy(value: "no-referrer"): this {
    return this.content({ webReferrerPolicy: value });
  }
}

/** Trusted, in-process rendered document content. The closed profile selects a
 * renderer-private stylesheet; links cross back as href values only. */
export class RHtmlDocument extends RWidget {
  constructor(profile: "markdown") {
    super("html-document");
    this.content({ htmlProfile: profile });
  }

  document(html: string): this {
    return this.content({ htmlDocument: html });
  }

  loadHtml(html: string): this {
    return this.document(html);
  }

  onLink(handler: (href: string) => void): this {
    return this.onLinkEvent((event) => {
      handler(event.href);
      return { type: "consume" };
    });
  }
}

export class RCanvas extends RWidget {
  #width = 300;
  #height = 150;
  #pixelated = false;
  #primitives: readonly CanvasPrimitive[] = [];

  constructor() {
    super("canvas");
    this.#commitScene();
  }

  backing(width: number, height: number): this {
    this.#width = Math.max(1, Math.floor(width));
    this.#height = Math.max(1, Math.floor(height));
    return this.#commitScene();
  }

  setBacking(width: number, height: number): this {
    return this.backing(width, height);
  }

  pixelated(value = true): this {
    this.#pixelated = value;
    return this.#commitScene();
  }

  scene(primitives: readonly CanvasPrimitive[]): this {
    this.#primitives = primitives;
    return this.#commitScene();
  }

  bindScene(primitives: ReadSignal<readonly CanvasPrimitive[]>): this {
    return this.own(effect(() => this.scene(primitives.get())));
  }

  #commitScene(): this {
    return this.content({
      canvasScene: {
        width: this.#width,
        height: this.#height,
        pixelated: this.#pixelated,
        primitives: this.#primitives,
      },
    });
  }
}

export class RSeparator extends RWidget {
  constructor() {
    super("separator");
    this.semantics({ role: "separator" });
  }
}

export class RBadge extends RWidget {
  constructor(text?: string) {
    super("badge");
    this.rounded(8).padX(5).padY(0).size(11).bg(rAccent(0.25)).color(rForeground());
    if (text !== undefined) this.text(text);
  }
}

export class RInlineCode extends RLabel {
  constructor(text?: string) {
    super(text);
    this.mono();
  }

  chip(): this {
    return this.inlineFlex().padX(4).rounded(2).bg(rForeground(0.08)).border(rForeground(0.12));
  }
}

/** Preformatted block content. Native element choice stays renderer-private. */
export class RCodeBlock extends RWidget {
  constructor(text?: string) {
    super("code-block");
    if (text !== undefined) this.text(text);
  }
}

export class RSpacer extends RBox {
  constructor() {
    super();
    this.grow();
  }
}

export class RSectionHeader extends RLabel {
  constructor(text?: string) {
    super(text);
    this.size(12).uppercase().letterSpacing(0.06).color(rForeground(0.55));
  }

  divider(color: ThemeColor = rForeground(0.12)): this {
    return this.borderBottom(color);
  }
}

export interface RSidebarItemSpec {
  readonly id: string;
  readonly label: string | RWidget;
  readonly count?: number;
  readonly trailing?: RWidget;
  readonly disabled?: boolean;
  readonly configure?: (item: RWidget) => void;
  readonly onContext?: (event: ContextPressSample) => void;
}

export interface RSidebarGroup {
  readonly header?: string;
  readonly items: readonly RSidebarItemSpec[];
  readonly extra?: RWidget;
}

export type SidebarItemSpec = RSidebarItemSpec;
export type SidebarGroup = RSidebarGroup;

/** A retained navigation rail composed from boxes, labels, and semantic
 * button rows. Selection stays signal-driven and re-clicks still call
 * `onChange`, matching the legacy sidebar contract. */
export class RSidebar extends RBox {
  constructor(
    groups: readonly RSidebarGroup[],
    current: Signal<string> | Signal<string | null>,
    opts: { onChange?: (value: string) => void } = {},
  ) {
    super();
    this.flexCol()
      .scrollY()
      .thinScrollbar()
      .padY(6)
      .bg(rAccent(0.03))
      .noSelect()
      .flexNone()
      .minW(0)
      .semantics({ role: "navigation" });

    const pick = (id: string): void => {
      (current as Signal<string>).set(id);
      opts.onChange?.(id);
    };
    for (const group of groups) {
      const section = new RBox().flexCol();
      if (group.header !== undefined) {
        section.child(new RSectionHeader(group.header).size(11).padT(8).padX(12).padB(2));
      }
      for (const item of group.items) section.child(this.#item(item, current, pick));
      if (group.extra) section.child(group.extra);
      this.child(section);
    }
  }

  #item(
    item: RSidebarItemSpec,
    current: Signal<string> | Signal<string | null>,
    pick: (id: string) => void,
  ): RBox {
    const enabled = !item.disabled;
    const row = new RBox()
      .flexRow()
      .justify("between")
      .gap(8)
      .padY(3)
      .padX(12)
      .color(rForeground(0.85))
      .size(13)
      .semantics({
        role: "button",
        focusable: enabled,
        tabIndex: enabled ? 0 : -1,
        disabled: !enabled,
      });
    item.configure?.(row);
    if (enabled) {
      row
        .cursor("pointer")
        .hover((style) => style.bg(rAccent(0.08)))
        .focusStyle((style) => style.outline(rAccent(0.85), 1, -3, "dotted"))
        .selected({ get: () => current.get() === item.id }, (style) =>
          style.bg(rAccent(0.22)).color(rForeground()).weight("bold"),
        )
        .onClick(() => pick(item.id))
        .onKeyEvent((event) => {
          if (
            event.kind !== "down" ||
            (event.key !== "Enter" && event.key !== " ") ||
            event.composing
          ) {
            return;
          }
          pick(item.id);
          return { type: "consume" };
        });
      if (item.onContext) {
        row.onContextPress((event) => {
          item.onContext?.(event);
          return { type: "prevent-default" };
        });
      }
    } else {
      row.opacity(0.4).cursor("default").noPointer();
    }

    if (typeof item.label !== "string") row.child(item.label);
    else if (item.count === undefined && !item.trailing) row.text(item.label);
    else row.child(new RLabel(item.label));
    if (item.count !== undefined) {
      row.child(new RLabel(String(item.count)).opacity(0.55).tabularNums().size(11));
    }
    if (item.trailing) row.child(item.trailing);
    return row;
  }
}

export interface RSplitViewOptions {
  readonly mode?: "px" | "ratio";
  readonly axis?: "x" | "y";
  readonly persistKey?: string;
  readonly min?: number;
  readonly max?: number;
  readonly defaultRatio?: number;
  readonly defaultPx?: number;
  readonly dividerPx?: number;
  readonly dividerColor?: ThemeColor;
  readonly dividerHoverColor?: ThemeColor;
  readonly fixedPane?: "a" | "b";
}

export type SplitViewOpts = RSplitViewOptions;

/** A renderer-neutral, keyboard-accessible two-pane split. The divider is
 * composed from ordinary retained boxes: a 1px rule inside a 9px hit target.
 * Pixel widths keep the legacy `yore-splitter.*` persistence namespace while
 * ratio splits keep their historical raw key. */
export class RSplitView extends RBox {
  readonly paneA: RWidget;
  readonly paneB: RWidget;
  readonly divider: RBox;

  readonly #mode: "px" | "ratio";
  readonly #axis: "x" | "y";
  readonly #opts: RSplitViewOptions;
  readonly #dividerLine: RBox;
  readonly #dividerColor: ThemeColor;
  readonly #dividerHoverColor: ThemeColor;
  #showA: ReadSignal<boolean> | null = null;
  #showB: ReadSignal<boolean> | null = null;
  #dragStartSize = 0;
  #currentPx: number | null = null;
  #currentRatio = 0.5;

  constructor(paneA: RWidget, paneB: RWidget, opts: RSplitViewOptions = {}) {
    super();
    this.paneA = paneA;
    this.paneB = paneB;
    this.#mode = opts.mode ?? "px";
    this.#axis = opts.axis ?? "x";
    this.#opts = opts;
    this.#dividerColor = opts.dividerColor ?? rAccent(0.3);
    this.#dividerHoverColor = opts.dividerHoverColor ?? rAccent(0.6);

    if (this.#axis === "x") this.flexRow().items("stretch");
    else this.flexCol().items("stretch");

    const dividerPx = Math.max(1, opts.dividerPx ?? 1);
    this.#dividerLine = new RBox()
      .absolute()
      .noPointer()
      .bg(this.#dividerColor)
      .parentHover((style) => style.bg(this.#dividerHoverColor));
    this.divider = new RBox()
      .flexNone()
      .relative()
      .z(1)
      .touchAction("none")
      .noSelect()
      .cursor(this.#axis === "x" ? "col-resize" : "row-resize")
      .semantics({
        role: "separator",
        label: "Resize panes",
        focusable: true,
        tabIndex: 0,
        orientation: this.#axis === "x" ? "vertical" : "horizontal",
      })
      .child(this.#dividerLine)
      .onDrag((event) => this.#onDividerDrag(event))
      .onKeyEvent((event) => this.#onDividerKey(event));
    if (this.#axis === "x") {
      this.divider.w(dividerPx + 8).marginX(-4);
      this.#dividerLine.top(0).bottom(0).left(4).w(dividerPx);
    } else {
      this.divider.h(dividerPx + 8).marginY(-4);
      this.#dividerLine.left(0).right(0).top(4).h(dividerPx);
    }

    if (this.#mode === "ratio") {
      paneA.layout({ grow: 1, shrink: 1, basis: px(0) });
      this.#applyRatio(this.#storedRatio());
    } else {
      this.#applyPx(this.#storedPx());
    }
    this.children([paneA, this.divider, paneB]);
  }

  bindShowA(source: ReadSignal<boolean>): this {
    this.#showA = source;
    return this.own(effect(() => this.#syncVisibility()));
  }

  bindShowB(source: ReadSignal<boolean>): this {
    this.#showB = source;
    return this.own(
      effect(() => {
        this.#syncVisibility();
        if (this.#mode === "ratio") {
          if (source.get()) this.#applyRatio(this.#storedRatio());
          else this.#clearRatio();
        }
      }),
    );
  }

  #fixedPane(): RWidget {
    return this.#opts.fixedPane === "b" ? this.paneB : this.paneA;
  }

  #clampPx(value: number): number {
    return Math.min(this.#opts.max ?? Infinity, Math.max(this.#opts.min ?? 0, value));
  }

  #clampRatio(value: number): number {
    return Math.min(this.#opts.max ?? 1, Math.max(this.#opts.min ?? 0, value));
  }

  #storedPx(): number | null {
    const raw = this.#opts.persistKey
      ? readLocalStorage(`yore-splitter.${this.#opts.persistKey}`)
      : null;
    const stored = raw === null ? Number.NaN : Number.parseFloat(raw);
    if (Number.isFinite(stored)) return this.#clampPx(stored);
    return this.#opts.defaultPx === undefined ? null : this.#clampPx(this.#opts.defaultPx);
  }

  #storedRatio(): number {
    const raw = this.#opts.persistKey ? readLocalStorage(this.#opts.persistKey) : null;
    const stored = raw === null ? Number.NaN : Number.parseFloat(raw);
    return this.#clampRatio(Number.isFinite(stored) ? stored : (this.#opts.defaultRatio ?? 0.5));
  }

  #applyPx(value: number | null): void {
    if (value === null) return;
    const next = this.#clampPx(value);
    this.#currentPx = next;
    const pane = this.#fixedPane();
    pane.layout({
      grow: 0,
      shrink: 0,
      basis: px(next),
      ...(this.#axis === "x" ? { width: px(next) } : { height: px(next) }),
    });
    this.divider.semantics({
      valueNow: Math.round(next),
      valueMin: this.#opts.min ?? 0,
      valueMax: Number.isFinite(this.#opts.max) ? this.#opts.max : undefined,
    });
  }

  #applyRatio(value: number): void {
    const next = this.#clampRatio(value);
    this.#currentRatio = next;
    this.paneA.layout({ grow: 0, shrink: 0, basis: percent(next * 100) });
    this.divider.semantics({
      valueNow: Math.round(next * 100),
      valueMin: Math.round((this.#opts.min ?? 0) * 100),
      valueMax: Math.round((this.#opts.max ?? 1) * 100),
    });
  }

  #clearRatio(): void {
    this.paneA.layout({ grow: 1, shrink: 1, basis: px(0) });
  }

  #axisSize(widget: RWidget): number {
    const bounds = widget.measure();
    return this.#axis === "x" ? bounds.width : bounds.height;
  }

  #persistCurrent(): void {
    const key = this.#opts.persistKey;
    if (!key) return;
    if (this.#mode === "px") {
      if (this.#currentPx !== null)
        writeLocalStorage(`yore-splitter.${key}`, String(this.#currentPx));
    } else {
      writeLocalStorage(key, this.#currentRatio.toFixed(4));
    }
  }

  #syncVisibility(): void {
    const showA = this.#showA?.get() ?? true;
    const showB = this.#showB?.get() ?? true;
    this.paneA.hidden(!showA);
    this.paneB.hidden(!showB);
    this.divider.hidden(!(showA && showB));
  }

  #onDividerDrag(event: DragSample): RetainedEventResponse {
    if (event.phase === "start") {
      this.#dragStartSize = this.#axisSize(this.#mode === "px" ? this.#fixedPane() : this.paneA);
      this.#dividerLine.bg(this.#dividerHoverColor);
      return { type: "prevent-default" };
    }
    if (event.phase === "cancel") {
      this.#dividerLine.bg(this.#dividerColor);
      return { type: "consume" };
    }
    const delta = this.#axis === "x" ? event.deltaX : event.deltaY;
    const sign = this.#mode === "px" && this.#opts.fixedPane === "b" ? -1 : 1;
    const nextPx = this.#dragStartSize + sign * delta;
    if (this.#mode === "px") this.#applyPx(nextPx);
    else {
      const total = this.#axisSize(this);
      if (total > 0) this.#applyRatio(nextPx / total);
    }
    if (event.phase === "move") return { type: "prevent-default" };
    this.#dividerLine.bg(this.#dividerColor);
    this.#persistCurrent();
    return { type: "consume" };
  }

  #onDividerKey(event: Extract<RetainedEvent, { type: "key" }>): RetainedEventResponse | void {
    if (event.kind !== "down" || event.composing) return;
    const lowerKey = this.#axis === "x" ? "ArrowLeft" : "ArrowUp";
    const upperKey = this.#axis === "x" ? "ArrowRight" : "ArrowDown";
    if (![lowerKey, upperKey, "Home", "End"].includes(event.key)) return;
    const direction = event.key === lowerKey ? -1 : event.key === upperKey ? 1 : 0;
    if (this.#mode === "px") {
      const measured = this.#axisSize(this.#fixedPane());
      const min = this.#opts.min ?? 0;
      const max = this.#opts.max ?? Math.max(measured, min);
      const sign = this.#opts.fixedPane === "b" ? -1 : 1;
      const step = event.modifiers.shift ? 80 : 8;
      const next =
        event.key === "Home" ? min : event.key === "End" ? max : measured + sign * direction * step;
      this.#applyPx(next);
    } else {
      const min = this.#opts.min ?? 0;
      const max = this.#opts.max ?? 1;
      const step = event.modifiers.shift ? 0.1 : 0.02;
      const next =
        event.key === "Home"
          ? min
          : event.key === "End"
            ? max
            : this.#currentRatio + direction * step;
      this.#applyRatio(next);
    }
    this.#persistCurrent();
    return { type: "prevent-default" };
  }
}

export interface RListDetailOptions extends RSplitViewOptions {
  readonly listHeader?: RWidget;
  readonly detailHeader?: RWidget;
  readonly detailBg?: ThemeColor | "none";
}

export type ListDetailOpts = RListDetailOptions;

/** Resizable master/detail composition with optional pane headers and the
 *  standard detail tint. Both caller widgets retain identity inside stable
 *  pane wrappers. */
export class RListDetail extends RSplitView {
  constructor(list: RWidget, detail: RWidget, opts: RListDetailOptions = {}) {
    const { listHeader, detailHeader, detailBg, ...splitOptions } = opts;
    const listPane = new RBox().flexCol().minW(0).minH(0).grow();
    if (listHeader) listPane.child(listHeader);
    listPane.child(list.grow().minH(0));

    const detailPane = new RBox().flexCol().minW(0).minH(0).grow();
    if (detailBg !== "none") detailPane.bg(detailBg ?? rAccent(0.04));
    if (detailHeader) detailPane.child(detailHeader);
    detailPane.child(detail.grow().minH(0));

    super(listPane, detailPane, { mode: "ratio", defaultRatio: 0.35, ...splitOptions });
  }
}

export class RStatTile extends RBox {
  readonly valueWidget: RLabel;

  constructor(label: string, value: string | number | ReadSignal<string>) {
    super();
    this.flexCol().gap(2).padY(6).padX(8).bg(rForeground(0.04));
    this.valueWidget = new RLabel().tabularNums().size(16);
    if (typeof value === "string" || typeof value === "number") {
      this.valueWidget.text(String(value));
    } else {
      this.valueWidget.bindText(value);
    }
    this.child(new RLabel(label).color(rForeground(0.6)).size(11).uppercase().letterSpacing(0.06));
    this.child(this.valueWidget);
  }
}

export interface RTreeNode {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly count?: number;
  readonly children?: RTreeNode[];
}

export type TreeNode = RTreeNode;

export function treeBranchIds(nodes: readonly RTreeNode[]): string[] {
  const result: string[] = [];
  for (const node of nodes) {
    if (!node.children) continue;
    result.push(node.id, ...treeBranchIds(node.children));
  }
  return result;
}

type RTreeDropTarget = string | null | undefined;
type RTreeContext = { kind: "branch" | "leaf" | "root"; id: string; x: number; y: number };

interface RTreeRowActions {
  select(id: string): RetainedEventResponse;
  toggle(id: string): RetainedEventResponse | void;
  context(id: string, event: ContextPressSample): RetainedEventResponse;
  drag(id: string, event: DragSample): RetainedEventResponse | void;
}

class RTreeRow extends RBox {
  readonly #twisty = new RIcon("").w(14).h(14).flexNone().opacity(0.7);
  readonly #nodeIcon = new RIcon("").w(16).h(16).flexNone();
  readonly #label = new RSpan().grow().minW(0).ellipsis();
  readonly #count = new RSpan()
    .opacity(0.55)
    .size(12)
    .tabularNums()
    .flexNone()
    .layout({ margin: insets(0, 0, 0, 2) });
  readonly #selected = signal(false);
  #node: RTreeNode;

  constructor(
    node: RTreeNode,
    private readonly actions: RTreeRowActions,
  ) {
    super();
    this.#node = node;
    this.flexRow()
      .gap(4)
      .padY(1)
      .padR(4)
      .cursor("pointer")
      .hover((style) => style.bg(rAccent(0.08)))
      .selected(this.#selected, (style) => style.bg(rAccent(0.22)))
      .onClick(() => this.actions.select(this.#node.id))
      .onContextPress((event) => this.actions.context(this.#node.id, event))
      .onDrag((event) => this.actions.drag(this.#node.id, event));
    this.#twisty
      .hover((style) => style.opacity(1))
      .onClick(() => this.actions.toggle(this.#node.id));
    this.children([this.#twisty, this.#nodeIcon, this.#label, this.#count]);
  }

  get nodeId(): string {
    return this.#node.id;
  }

  update(node: RTreeNode, depth: number, expanded: boolean, selected: boolean, dnd: boolean): void {
    this.#node = node;
    const branch = node.children !== undefined;
    this.padL(4 + depth * 12)
      .semantics({
        role: "treeitem",
        label: node.label,
        expanded: branch ? expanded : undefined,
      })
      .interactions({ drag: dnd });
    this.#selected.set(selected);
    this.#twisty
      .name(branch ? (expanded ? "chevron-down" : "chevron-right") : "")
      .semantics({ label: branch ? (expanded ? "Collapse" : "Expand") : undefined });
    this.#nodeIcon.name(node.icon?.replace(/^px-/, "") ?? "").hidden(node.icon === undefined);
    this.#label.text(node.label || "").weight(branch ? 600 : 400);
    this.#count
      .text(node.count === undefined ? "" : `(${node.count})`)
      .hidden(node.count === undefined);
  }

  dropTarget(value: boolean): void {
    this.paint({
      outline: value ? { width: 1, color: rAccent(0.85), offset: -1 } : undefined,
    });
  }
}

export class RTree extends RWidget {
  #nodes: readonly RTreeNode[] = [];
  #expanded = new Set<string>();
  #selected: string | null = null;
  #dndEnabled = false;
  #dragId: string | null = null;
  #rows = new Map<string, RTreeRow>();
  #visibleRows: RTreeRow[] = [];
  #selectCallbacks: Array<(id: string, kind: "branch" | "leaf") => void> = [];
  #toggleCallbacks: Array<(id: string, expanded: boolean) => void> = [];
  #contextCallbacks: Array<(detail: RTreeContext) => void> = [];
  #moveCallbacks: Array<(sourceId: string, targetId: string | null) => void> = [];
  #keyCallbacks: Array<(key: string, preventDefault: () => void) => void> = [];

  constructor() {
    super("tree", "scroll-region");
    this.scroll()
      .thinScrollbar()
      .mono()
      .size(14)
      .noSelect()
      .semantics({ role: "tree", focusable: true })
      .onContextPress((event) => {
        for (const callback of this.#contextCallbacks) {
          callback({ kind: "root", id: "", x: event.clientX, y: event.clientY });
        }
        return { type: "prevent-default" };
      })
      .onKeyEvent((event) => {
        if (event.kind !== "down") return;
        let prevented = false;
        for (const callback of this.#keyCallbacks)
          callback(event.key, () => void (prevented = true));
        return prevented ? { type: "prevent-default" } : undefined;
      });
    this.own(() => {
      for (const row of this.#rows.values()) row.dispose();
      this.#rows.clear();
    });
  }

  nodes(value: readonly RTreeNode[]): this {
    this.#nodes = value;
    this.#render();
    return this;
  }

  expanded(value: Iterable<string>): this {
    this.#expanded = new Set(value);
    this.#render();
    return this;
  }

  value(value: string | null): this {
    this.#selected = value;
    this.#render();
    return this;
  }

  dnd(): this {
    this.#dndEnabled = true;
    this.#render();
    return this;
  }

  expand(id: string): this {
    if (this.#expanded.has(id)) return this;
    this.#expanded.add(id);
    this.#render();
    return this;
  }

  onSelect(callback: (id: string, kind: "branch" | "leaf") => void): this {
    this.#selectCallbacks.push(callback);
    return this;
  }

  onToggle(callback: (id: string, expanded: boolean) => void): this {
    this.#toggleCallbacks.push(callback);
    return this;
  }

  onContext(callback: (detail: RTreeContext) => void): this {
    this.#contextCallbacks.push(callback);
    return this;
  }

  onMove(callback: (sourceId: string, targetId: string | null) => void): this {
    this.#moveCallbacks.push(callback);
    return this;
  }

  onKeys(callback: (key: string, preventDefault: () => void) => void): this {
    this.#keyCallbacks.push(callback);
    return this;
  }

  #render(): void {
    const known = new Set<string>();
    const visit = (nodes: readonly RTreeNode[]): void => {
      for (const node of nodes) {
        if (known.has(node.id)) throw new Error(`duplicate tree node id: ${node.id}`);
        known.add(node.id);
        if (node.children) visit(node.children);
      }
    };
    visit(this.#nodes);
    const rows: RTreeRow[] = [];
    this.#renderNodes(this.#nodes, 0, rows);
    this.#visibleRows = rows;
    this.replaceChildren(rows);
    for (const [id, row] of this.#rows) {
      if (known.has(id)) continue;
      row.dispose();
      this.#rows.delete(id);
    }
  }

  #renderNodes(nodes: readonly RTreeNode[], depth: number, rows: RTreeRow[]): void {
    for (const node of nodes) {
      const branch = node.children !== undefined;
      const open = branch && this.#expanded.has(node.id);
      let row = this.#rows.get(node.id);
      if (!row) {
        row = new RTreeRow(node, {
          select: (id) => this.#selectRow(id),
          toggle: (id) => this.#toggleTwisty(id),
          context: (id, event) => this.#contextRow(id, event),
          drag: (id, event) => this.#dragRow(id, event),
        });
        this.#rows.set(node.id, row);
      }
      row.update(node, depth, open, node.id === this.#selected, this.#dndEnabled);
      rows.push(row);
      if (open && node.children) this.#renderNodes(node.children, depth + 1, rows);
    }
  }

  #find(id: string, nodes: readonly RTreeNode[] = this.#nodes): RTreeNode | null {
    for (const node of nodes) {
      if (node.id === id) return node;
      if (node.children) {
        const found = this.#find(id, node.children);
        if (found) return found;
      }
    }
    return null;
  }

  #selectRow(id: string): RetainedEventResponse {
    const node = this.#find(id);
    if (!node) return { type: "consume" };
    const branch = node.children !== undefined;
    this.value(id);
    for (const callback of this.#selectCallbacks) callback(id, branch ? "branch" : "leaf");
    if (branch && !this.#expanded.has(id)) this.#toggle(node);
    return { type: "consume" };
  }

  #toggleTwisty(id: string): RetainedEventResponse | void {
    const node = this.#find(id);
    if (!node?.children) return;
    this.#toggle(node);
    return { type: "consume" };
  }

  #toggle(node: RTreeNode): void {
    const expanded = !this.#expanded.has(node.id);
    if (expanded) this.#expanded.add(node.id);
    else this.#expanded.delete(node.id);
    this.#render();
    for (const callback of this.#toggleCallbacks) callback(node.id, expanded);
  }

  #contextRow(id: string, event: ContextPressSample): RetainedEventResponse {
    const node = this.#find(id);
    if (node) {
      for (const callback of this.#contextCallbacks) {
        callback({
          kind: node.children !== undefined ? "branch" : "leaf",
          id,
          x: event.clientX,
          y: event.clientY,
        });
      }
    }
    return { type: "consume" };
  }

  #dragRow(id: string, event: DragSample): RetainedEventResponse | void {
    if (!this.#dndEnabled) return;
    if (event.phase === "start") {
      this.#dragId = id;
      this.#showDrop(undefined);
      return { type: "prevent-default" };
    }
    if (this.#dragId !== id) return;
    if (event.phase === "cancel") {
      this.#dragId = null;
      this.#showDrop(undefined);
      return { type: "prevent-default" };
    }
    if (Math.hypot(event.deltaX, event.deltaY) < 4) return { type: "prevent-default" };
    const target = this.#dropTargetAt(event.clientX, event.clientY);
    if (event.phase === "move") {
      this.#showDrop(target);
      return { type: "prevent-default" };
    }
    const source = this.#dragId;
    this.#dragId = null;
    this.#showDrop(undefined);
    if (target !== undefined) {
      for (const callback of this.#moveCallbacks) callback(source, target);
    }
    return { type: "consume" };
  }

  #dropTargetAt(x: number, y: number): RTreeDropTarget {
    const root = this.measure();
    if (x < root.left || x > root.right || y < root.top || y > root.bottom) return undefined;
    for (const row of this.#visibleRows) {
      const bounds = row.measure();
      if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) continue;
      const node = this.#find(row.nodeId);
      if (!node?.children) return undefined;
      if (this.#dragId && this.#isWithin(node.id, this.#dragId)) return undefined;
      return node.id;
    }
    return null;
  }

  #isWithin(candidateId: string, ancestorId: string): boolean {
    if (candidateId === ancestorId) return true;
    const ancestor = this.#find(ancestorId);
    return ancestor?.children ? this.#containsId(ancestor.children, candidateId) : false;
  }

  #containsId(nodes: readonly RTreeNode[], id: string): boolean {
    for (const node of nodes) {
      if (node.id === id) return true;
      if (node.children && this.#containsId(node.children, id)) return true;
    }
    return false;
  }

  #showDrop(target: RTreeDropTarget): void {
    this.paint({
      outline: target === null ? { width: 1, color: rAccent(0.85), offset: -1 } : undefined,
    });
    for (const [id, row] of this.#rows) row.dropTarget(target === id);
  }
}

export class RFieldset extends RWidget {
  constructor() {
    super("fieldset");
    this.minW(0).semantics({ role: "group" });
  }
}

export class RLegend extends RWidget {
  constructor(text?: string) {
    super("legend");
    if (text !== undefined) this.text(text);
  }
}

export class RFieldLabel extends RWidget {
  constructor(text?: string) {
    super("field-label");
    if (text !== undefined) this.text(text);
  }
}

export class RTable extends RWidget {
  constructor() {
    super("data-table");
  }

  fixedLayout(): this {
    return this.layout({ tableLayout: "fixed" });
  }

  borderCollapse(): this {
    return this.layout({ borderCollapse: true });
  }
}

export class RTableHead extends RWidget {
  constructor() {
    super("table-head");
  }
}

export class RTableBody extends RWidget {
  constructor() {
    super("table-body");
  }
}

export class RTableRow extends RWidget {
  constructor() {
    super("table-row");
  }
}

export class RTableHeaderCell extends RWidget {
  constructor(text?: string) {
    super("table-header-cell");
    if (text !== undefined) this.text(text);
  }
}

export class RTableCell extends RWidget {
  constructor(text?: string) {
    super("table-cell");
    if (text !== undefined) this.text(text);
  }

  columnSpan(value: number): this {
    return this.layout({ tableColumnSpan: Math.max(1, Math.floor(value)) });
  }
}

export class RFormRow extends RBox {
  readonly labelWidget: RLabel;

  constructor(
    labelText: string,
    control: RetainedNode | readonly RetainedNode[],
    opts: {
      labelWidth?: number | "auto";
      gap?: number;
      align?: "center" | "start";
      justify?: "between";
      labelAlign?: "left" | "right";
    } = {},
  ) {
    super();
    this.flexRow().gap(opts.gap ?? 8);
    if (opts.align) this.items(opts.align);
    if (opts.justify) this.justify(opts.justify);
    this.labelWidget = new RLabel(labelText)
      .flexNone()
      .textAlign(opts.labelAlign ?? "right")
      .w(opts.labelWidth === "auto" ? autoLength() : (opts.labelWidth ?? 64));
    this.child(this.labelWidget);
    this.addChildren(Array.isArray(control) ? control : [control]);
  }
}

export class RButton extends RWidget {
  constructor(
    recipe: "button" | "tool-button" | "ghost-button" | "segmented-item" | "tab" = "button",
  ) {
    super("button", recipe);
    this.control({ enabled: true }).semantics({ role: "button" });
  }

  bindDisabled(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.control({ enabled: !value.get() })));
  }

  disabled(value = true): this {
    return this.control({ enabled: !value });
  }

  bindPressed(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.semantics({ pressed: value.get() })));
  }

  tint(): this {
    return this.paint({ recipe: "tint-button" });
  }

  icon(name: string, label?: string): this {
    this.tint().flexRow().gap(6);
    this.child(new RIcon(name));
    if (label !== undefined) this.child(new RSpan(label));
    return this;
  }
}

export class RGhostButton extends RButton {
  constructor() {
    super("ghost-button");
  }
}

/** Vertical icon-over-label action used by application toolbars. */
export class RLabeledToolButton extends RGhostButton {
  constructor(icon: string, label: string) {
    super();
    this.flexCol()
      .items("center")
      .justify("center")
      .gap(3)
      .minW(56)
      .padX(8)
      .padY(5)
      .rounded(4)
      .color(rForeground(0.9))
      .cursor("pointer")
      .lineHeight(1)
      .hover((style) => style.border(rForeground(0.2)).bg(rForeground(0.06)))
      .active((style) => style.bg(rAccent(0.18)).border(rAccent(0.4)))
      .tooltip(label)
      .ariaLabel(label)
      .child(new RIcon(icon).w(22).h(22))
      .child(new RLabel(label).size(12));
  }
}

export class RStatusToggle extends RGhostButton {
  constructor(
    pressed: Signal<boolean>,
    opts: { icon: string | ((on: boolean) => string); tipOn: string; tipOff: string },
  ) {
    super();
    const icon = new RIcon(typeof opts.icon === "string" ? opts.icon : opts.icon(pressed.get()))
      .w(15)
      .h(15);
    this.padY(1)
      .padX(3)
      .color(rForeground(0.5))
      .hover((style) => style.color(rForeground(0.85)))
      .pressed(pressed, (style) => style.color(rAccent()))
      .onClick(() => pressed.set(!pressed.get()))
      .child(icon);
    this.own(
      effect(() => {
        const on = pressed.get();
        if (typeof opts.icon === "function") icon.name(opts.icon(on));
        const tip = on ? opts.tipOn : opts.tipOff;
        this.tooltip(tip).ariaLabel(tip);
      }),
    );
  }
}

export class RToolbar extends RBox {
  constructor() {
    super("toolbar");
    this.semantics({ role: "toolbar" });
  }
}

export class RToolButton extends RButton {
  constructor(label?: string) {
    super("tool-button");
    if (label !== undefined) this.text(label);
  }

  bindActive(value: ReadSignal<boolean>): this {
    return this.pressed(value, (style) => style.bg(rAccent(0.22)).border(rAccent(0.7)));
  }

  override icon(name: string): this {
    return this.w(24)
      .h(22)
      .p(0)
      .border(rTransparent())
      .bg(rTransparent())
      .hover((style) => style.bg(rAccent(0.12)).border(rAccent(0.55)).color(rAccent()))
      .child(new RIcon(name));
  }
}

export interface RNavGroupAction {
  readonly onClick: () => void;
  readonly tooltip: string;
  readonly enabled?: ReadSignal<boolean> | (() => boolean);
  readonly icon?: string;
}

export interface RNavGroupOptions {
  readonly back: RNavGroupAction;
  readonly forward: RNavGroupAction;
  readonly home?: RNavGroupAction;
  readonly variant?: "bordered" | "icon";
  readonly gap?: number;
}

/** Back/forward/home toolbar cluster composed solely from retained buttons. */
export class RNavGroup extends RBox {
  readonly backBtn: RToolButton;
  readonly forwardBtn: RToolButton;
  readonly homeBtn: RToolButton | null;

  constructor(opts: RNavGroupOptions) {
    super();
    this.flexRow()
      .items("center")
      .gap(opts.gap ?? 4);
    const variant = opts.variant ?? "bordered";
    this.backBtn = this.#button(opts.back, "arrow-left", variant);
    this.forwardBtn = this.#button(opts.forward, "arrow-right", variant);
    this.homeBtn = opts.home ? this.#button(opts.home, "home", variant) : null;
    this.child(this.backBtn).child(this.forwardBtn);
    if (this.homeBtn) this.child(this.homeBtn);
  }

  #button(action: RNavGroupAction, defaultIcon: string, variant: "bordered" | "icon"): RToolButton {
    const icon = action.icon ?? defaultIcon;
    const button = new RToolButton()
      .tooltip(action.tooltip)
      .ariaLabel(action.tooltip)
      .onClick(action.onClick);
    if (variant === "icon") button.icon(icon);
    else button.child(new RIcon(icon));
    if (action.enabled) {
      const enabled = action.enabled;
      const read = typeof enabled === "function" ? enabled : () => enabled.get();
      button.bindDisabled({ get: () => !read() });
    }
    return button;
  }
}

class RTextControl extends RWidget {
  constructor(kind: "text-field" | "text-area", recipe: "input" | "bare-input" = "input") {
    super(kind, recipe);
    this.control({ enabled: true });
  }

  value(value: string): this {
    return this.control({ value });
  }

  setValue(value: string): this {
    return this.value(value);
  }

  getValue(): string {
    return this.state.control.value ?? "";
  }

  placeholder(value: string): this {
    return this.control({ placeholder: value });
  }

  maxLen(value: number): this {
    return this.control({ maxLength: value });
  }

  autocomplete(value: "on" | "off"): this {
    return this.control({ autocomplete: value });
  }

  autocapitalize(value: "none" | "sentences" | "words" | "characters"): this {
    return this.control({ autocapitalize: value });
  }

  spellcheck(value: boolean): this {
    return this.control({ spellcheck: value });
  }

  readOnly(value = true): this {
    return this.control({ readOnly: value });
  }

  inputMode(value: "numeric"): this {
    return this.control({ inputMode: value });
  }

  bindValue(value: ReadSignal<string>): this {
    return this.own(effect(() => this.control({ value: value.get() })));
  }

  bindDisabled(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.control({ enabled: !value.get() })));
  }

  disabled(value = true): this {
    return this.control({ enabled: !value });
  }

  bindReadOnly(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.control({ readOnly: value.get() })));
  }

  onValue(handler: (value: string) => void): this {
    return this.onInput(handler);
  }

  onInput(handler: (value: string) => void): this {
    return this.onInputEvent((event) => handler(event.value));
  }

  onEnter(handler: (value: string) => void): this {
    return this.onKeyEvent((event) => {
      if (event.kind !== "down" || event.key !== "Enter") return;
      handler(this.state.control.value ?? "");
      return { type: "consume" };
    });
  }

  onEscape(handler: () => void): this {
    return this.onKeyEvent((event) => {
      if (event.kind !== "down" || event.key !== "Escape") return;
      handler();
      return { type: "consume" };
    });
  }

  onKey(
    handler: (event: Extract<RetainedEvent, { type: "key" }>) => RetainedEventResponse | void,
  ): this {
    return this.onKeyEvent(handler);
  }

  onBlurValue(handler: (value: string) => void): this {
    return this.onBlur(handler);
  }

  onBlur(handler: (value: string) => void): this {
    return this.onFocusEvent((event) => {
      if (!event.focused) handler(this.state.control.value ?? "");
    });
  }

  clearValue(): this {
    return this.control({ value: "" });
  }

  clear(): this {
    return this.clearValue();
  }

  autofocus(): this {
    queueMicrotask(() => {
      if (this.lifecycle === "mounted") this.focus();
    });
    return this;
  }

  selectAll(): this {
    queueMicrotask(() => {
      if (this.lifecycle !== "mounted") return;
      const value = this.state.control.value ?? "";
      this.focus().setTextSelection({ start: 0, end: value.length });
    });
    return this;
  }
}

export class RInput extends RTextControl {
  constructor(opts: { bare?: boolean } = {}) {
    super("text-field", opts.bare ? "bare-input" : "input");
    this.minW(0);
    if (!opts.bare) this.grow().h(26).minH(26);
  }

  numeric(opts: { min: number; max: number; step?: number }): this {
    return this.control({
      inputType: "number",
      min: opts.min,
      max: opts.max,
      step: opts.step ?? 1,
    });
  }

  password(): this {
    return this.control({ inputType: "password" });
  }
}

export class RTextArea extends RTextControl {
  constructor() {
    super("text-area");
  }

  ruledNote(): this {
    return this.grow().paint({ recipe: "ruled-note" });
  }

  rows(value: number): this {
    return this.control({ rows: Math.max(1, Math.floor(value)) });
  }
}

/** Search glyph + bare input + reactive clear affordance. The widget owns no
 * filtering policy; callers bind their two-way value signal and optional
 * key/blur actions. */
export class RSearchField extends RBox {
  readonly inputWidget: RInput;

  constructor(value: Signal<string>, opts: { placeholder?: string } = {}) {
    super();
    const placeholder = opts.placeholder ?? "Find";
    this.flexRow().gap(6).padX(8).padY(4).items("center");
    this.child(new RIcon("search").w(14).h(14).opacity(0.6));
    this.inputWidget = new RInput({ bare: true })
      .grow()
      .minW(0)
      .h(20)
      .bg(rTransparent())
      .border(rTransparent())
      .color(rForeground())
      .size(14)
      .focusStyle((style) => style.outline(rTransparent(), 0))
      .placeholder(placeholder)
      .ariaLabel(placeholder)
      .bindValue(value)
      .onInput((next) => value.set(next));
    this.child(this.inputWidget);
    this.child(
      new RGhostButton()
        .p(0)
        .minW(0)
        .w(16)
        .h(16)
        .inlineFlex()
        .justify("center")
        .color(rForeground(0.6))
        .tooltip("Clear")
        .ariaLabel("Clear")
        .bindVisible({ get: () => value.get().length > 0 })
        .child(new RIcon("close").w(11).h(11))
        .onClick(() => {
          value.set("");
          this.inputWidget.focus();
        }),
    );
  }

  spellcheck(value: boolean): this {
    this.inputWidget.spellcheck(value);
    return this;
  }

  trailing(widget: RWidget): this {
    return this.child(widget);
  }

  onEnter(handler: (value: string) => void): this {
    this.inputWidget.onEnter(handler);
    return this;
  }

  onEscape(handler: () => void): this {
    this.inputWidget.onEscape(handler);
    return this;
  }

  onBlur(handler: (value: string) => void): this {
    this.inputWidget.onBlur(handler);
    return this;
  }

  onKeys(
    handler: (event: Extract<RetainedEvent, { type: "key" }>) => RetainedEventResponse | void,
  ): this {
    this.inputWidget.onKey(handler);
    return this;
  }

  override focus(): this {
    this.inputWidget.selectAll();
    return this;
  }
}

class RCheckControl extends RWidget {
  constructor(kind: "checkbox" | "radio", checked = false, label?: string) {
    super(kind);
    this.control({ checked, enabled: true }).semantics({ role: kind, checked });
    this.flexRow().gap(6).cursor("pointer");
    if (label !== undefined) this.text(label);
  }

  checked(value: boolean): this {
    return this.control({ checked: value }).semantics({ checked: value });
  }

  isChecked(): boolean {
    return this.state.control.checked ?? false;
  }

  bindChecked(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.checked(value.get())));
  }

  bindDisabled(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.control({ enabled: !value.get() })));
  }

  disabled(value = true): this {
    return this.control({ enabled: !value });
  }

  onChange(handler: (checked: boolean) => void): this {
    return this.onChangeEvent((event) => {
      const checked = event.checked ?? false;
      this.semantics({ checked });
      handler(checked);
    });
  }
}

export class RCheckbox extends RCheckControl {
  constructor(label?: string, checked = false) {
    super("checkbox", checked, label);
  }
}

export class RRadio extends RCheckControl {
  constructor(checked = false) {
    super("radio", checked);
  }

  group(value: string): this {
    return this.control({ group: value });
  }
}

export class RSlider extends RWidget {
  constructor(opts?: { min: number; max: number; step?: number });
  constructor(value?: number, min?: number, max?: number, step?: number);
  constructor(
    valueOrOpts: number | { min: number; max: number; step?: number } = 0,
    min = 0,
    max = 100,
    step = 1,
  ) {
    super("slider");
    const opts =
      typeof valueOrOpts === "number"
        ? { value: valueOrOpts, min, max, step }
        : {
            value: (valueOrOpts.min + valueOrOpts.max) / 2,
            min: valueOrOpts.min,
            max: valueOrOpts.max,
            step: valueOrOpts.step ?? 1,
          };
    this.control({
      value: String(opts.value),
      min: opts.min,
      max: opts.max,
      step: opts.step,
      enabled: true,
    }).semantics({
      role: "slider",
    });
  }

  value(value: number): this {
    return this.control({ value: String(value) });
  }

  bindValue(value: ReadSignal<number>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  onInput(handler: (value: number) => void): this {
    return this.onInputEvent((event) => handler(Number(event.value)));
  }
}

export interface RSelectOption {
  readonly value: string;
  readonly label: string;
  readonly trailingIcon?: string;
}

export interface RSelectHeader {
  readonly header: string;
}

export type RSelectEntry = RSelectOption | RSelectHeader;

function isSelectOption(entry: RSelectEntry): entry is RSelectOption {
  return "value" in entry;
}

export class ROption extends RWidget {
  constructor(value: string, label: string, trailingIcon?: string) {
    super("option");
    this.content({ text: label, trailingIcon }).control({ value }).semantics({ role: "option" });
  }
}

export class ROptionGroup extends RWidget {
  constructor(label: string, options: readonly RSelectOption[]) {
    super("option-group");
    this.content({ text: label })
      .semantics({ role: "group", label })
      .children(
        options.map((option) => new ROption(option.value, option.label, option.trailingIcon)),
      );
  }
}

export class RSelect extends RWidget {
  constructor(entries: readonly RSelectEntry[] = []) {
    super("select", "select");
    this.control({ enabled: true });
    let group: { label: string; options: RSelectOption[] } | null = null;
    for (const entry of entries) {
      if (!isSelectOption(entry)) {
        group = { label: entry.header, options: [] };
        this.child(new ROptionGroup(group.label, group.options));
      } else if (group) {
        group.options.push(entry);
        const current = this.childNodes.at(-1);
        if (current instanceof ROptionGroup) {
          current.child(new ROption(entry.value, entry.label, entry.trailingIcon));
        }
      } else {
        this.child(new ROption(entry.value, entry.label, entry.trailingIcon));
      }
    }
  }

  value(value: string): this {
    return this.control({ value });
  }

  bindValue(value: ReadSignal<string>): this {
    return this.own(effect(() => this.control({ value: value.get() })));
  }

  onChange(handler: (value: string) => void): this {
    return this.onChangeEvent((event) => handler(event.value));
  }
}

export class RProgress extends RWidget {
  #value: number | null;
  #max: number;

  constructor(value: number | null = null, max = 100) {
    super("progress", "progress");
    this.#max = Number.isFinite(max) && max > 0 ? max : 1;
    this.#value = null;
    this.control({ progress: null, max: this.#max }).semantics({ role: "progressbar" });
    this.value(value);
  }

  value(value: number | null): this {
    this.#value =
      value == null ? null : Number.isFinite(value) ? Math.max(0, Math.min(this.#max, value)) : 0;
    return this.control({ progress: this.#value });
  }

  bindValue(value: ReadSignal<number>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  chunky(): this {
    return this.paint({ recipe: "progress-chunky" }).h(18).border(rForeground(0.4));
  }

  fraction(value: number): this {
    return this.value(Math.min(1, Math.max(0, value)) * this.#max);
  }

  isIndeterminate(): boolean {
    return this.#value == null;
  }

  currentValue(): number {
    return this.#value ?? 0;
  }
}

export class SelectionModel<K> {
  readonly #selected = signal<ReadonlySet<K>>(new Set());
  #anchor: K | null = null;

  constructor(readonly mode: "single" | "multiple" = "single") {}

  values(): ReadonlySet<K> {
    return this.#selected.get();
  }

  isSelected(key: K): boolean {
    return this.#selected.get().has(key);
  }

  anchor(): K | null {
    return this.#anchor;
  }

  clear(): void {
    this.#anchor = null;
    this.#selected.set(new Set());
  }

  select(key: K, opts: { toggle?: boolean; additive?: boolean } = {}): void {
    if (this.mode === "single") {
      this.#anchor = key;
      this.#selected.set(opts.toggle && this.isSelected(key) ? new Set() : new Set([key]));
      return;
    }
    const next = opts.additive || opts.toggle ? new Set(this.#selected.get()) : new Set<K>();
    if (opts.toggle && next.has(key)) next.delete(key);
    else next.add(key);
    this.#anchor = key;
    this.#selected.set(next);
  }

  selectRange(keys: readonly K[], to: K, additive = false): void {
    if (this.mode === "single") {
      this.select(to);
      return;
    }
    const from = this.#anchor === null ? -1 : keys.indexOf(this.#anchor);
    const end = keys.indexOf(to);
    if (from < 0 || end < 0) {
      this.select(to, { additive });
      return;
    }
    const next = additive ? new Set(this.#selected.get()) : new Set<K>();
    const low = Math.min(from, end);
    const high = Math.max(from, end);
    for (let index = low; index <= high; index++) next.add(keys[index]);
    this.#selected.set(next);
  }
}

export class RList<T, K = T> extends RWidget {
  #source: ReadSignal<readonly T[]> | null;
  #key: (value: T) => unknown = (value) => value;
  #row: ((value: ReadSignal<T>) => RetainedNode) | null = null;
  #wired = false;
  readonly #selection = signal<SelectionModel<unknown> | null>(null);
  readonly #nodes = new Map<unknown, RetainedNode>();

  constructor(source: ReadSignal<readonly T[]> | null = null) {
    super("list");
    this.#source = source;
    this.semantics({ role: "list", focusable: true, tabIndex: 0 });
    this.onKeyEvent((event) => this.#onListKey(event));
  }

  bindItems(source: ReadSignal<readonly T[]>): this {
    if (this.#wired) throw new Error("retained list items are already bound");
    this.#source = source;
    this.#wire();
    return this;
  }

  key<NextKey>(key: (value: T) => NextKey): RList<T, NextKey> {
    if (this.#wired) throw new Error("retained list key is already active");
    this.#key = key;
    return this as unknown as RList<T, NextKey>;
  }

  row(render: (value: ReadSignal<T>) => RetainedNode): this {
    if (this.#wired) throw new Error("retained list row is already configured");
    this.#row = render;
    this.#wire();
    return this;
  }

  selection(model: SelectionModel<K>): this {
    this.#selection.set(model as SelectionModel<unknown>);
    return this;
  }

  #wire(): void {
    if (this.#wired || !this.#source || !this.#row) return;
    this.#wired = true;
    const source = this.#source;
    const render = this.#row;
    const keyed = new RetainedKeyedChildren<T, unknown>();
    this.own(() => keyed.dispose());
    this.own(
      effect(() => {
        this.replaceChildren(
          keyed.reconcile(source.get(), this.#key, (value) => {
            const recordKey = this.#key(value);
            const current = signal(value);
            let row!: RListRow;
            let disposeScope!: () => void;
            ownerRoot((dispose) => {
              disposeScope = dispose;
              row = new RListRow().semantics({ role: "listitem" });
              row.child(render(current));
              row.own(
                effect(() => {
                  const selection = this.#selection.get();
                  row.semantics({ selected: selection?.isSelected(recordKey) });
                }),
              );
              row.onPress((event) => {
                const selection = this.#selection.get();
                if (!selection) return;
                const keys = source.get().map(this.#key);
                if (event.modifiers.shift) {
                  selection.selectRange(
                    keys,
                    recordKey,
                    event.modifiers.ctrl || event.modifiers.meta,
                  );
                } else {
                  selection.select(recordKey, {
                    toggle: event.modifiers.ctrl || event.modifiers.meta,
                    additive: event.modifiers.ctrl || event.modifiers.meta,
                  });
                }
              });
            });
            this.#nodes.set(recordKey, row);
            return {
              node: row,
              update: (next: T) => current.set(next),
              dispose: () => {
                if (this.#nodes.get(recordKey) === row) this.#nodes.delete(recordKey);
                disposeScope();
              },
            };
          }),
        );
      }),
    );
  }

  #onListKey(event: Extract<RetainedEvent, { type: "key" }>): RetainedEventResponse | void {
    if (event.kind !== "down" || !this.#source) return;
    const selection = this.#selection.get();
    if (!selection) return;
    const values = this.#source.get();
    if (!values.length) return;
    const keys = values.map(this.#key);
    const current = selection.anchor();
    const currentIndex = current === null ? -1 : keys.indexOf(current);
    let index: number;
    if (event.key === "ArrowDown") index = Math.min(keys.length - 1, currentIndex + 1);
    else if (event.key === "ArrowUp") index = Math.max(0, currentIndex < 0 ? 0 : currentIndex - 1);
    else if (event.key === "Home") index = 0;
    else if (event.key === "End") index = keys.length - 1;
    else if ((event.key === " " || event.key === "Enter") && currentIndex >= 0) {
      selection.select(keys[currentIndex], {
        toggle: selection.mode === "multiple",
        additive: true,
      });
      return { type: "consume" };
    } else return;
    const next = keys[index];
    if (event.modifiers.shift) {
      selection.selectRange(keys, next, event.modifiers.ctrl || event.modifiers.meta);
    } else {
      selection.select(next);
    }
    queueMicrotask(() => {
      const node = this.#nodes.get(next);
      if (node?.lifecycle === "mounted") node.scrollIntoView("nearest");
    });
    return { type: "consume" };
  }
}

export interface RVirtualListOptions<T, K = T> {
  readonly estimateSize: number;
  readonly overscan?: number;
  readonly key?: (value: T, index: number) => K;
}

interface RVirtualItem<T> {
  readonly value: T;
  readonly index: number;
}

/** Fixed-row virtual collection. The renderer reports size and scroll as
 * typed samples; only the visible keyed window exists in the retained tree. */
export class RVirtualList<T, K = T> extends RScrollView {
  readonly #spacer = new RBox().relative().wFull().flexNone();
  readonly #keyed = new RetainedKeyedChildren<RVirtualItem<T>, K>();
  readonly #nodes = new Map<K, RBox>();
  readonly #estimateSize: number;
  readonly #overscan: number;
  readonly #key: (value: T, index: number) => K;
  readonly #render: (value: ReadSignal<T>, index: ReadSignal<number>) => RetainedNode;
  #data: readonly T[] = [];
  #scrollTop = 0;
  #viewportHeight: number;
  #range = { start: 0, end: 0 };

  constructor(
    source: ReadSignal<readonly T[]>,
    opts: RVirtualListOptions<T, K>,
    render: (value: ReadSignal<T>, index: ReadSignal<number>) => RetainedNode,
  ) {
    super();
    this.#estimateSize = Math.max(1, opts.estimateSize);
    this.#overscan = Math.max(0, Math.floor(opts.overscan ?? 8));
    this.#key = opts.key ?? ((value) => value as unknown as K);
    this.#render = render;
    this.#viewportHeight = this.#estimateSize * 12;
    this.semantics({ role: "list", focusable: true })
      .thinScrollbar()
      .child(this.#spacer)
      .onScrollEvent((event) => {
        this.#scrollTop = Math.max(0, event.top);
        this.#renderWindow();
      })
      .onResize((event) => {
        this.#viewportHeight = Math.max(0, event.height);
        this.#renderWindow();
      });
    this.own(() => this.#keyed.dispose());
    this.own(
      effect(() => {
        this.#data = source.get();
        this.#scrollTop = Math.min(
          this.#scrollTop,
          Math.max(0, this.#data.length * this.#estimateSize - this.#viewportHeight),
        );
        this.#renderWindow();
      }),
    );
  }

  scrollToIndex(index: number): void {
    if (!this.#data.length) return;
    const target = Math.max(0, Math.min(this.#data.length - 1, Math.floor(index)));
    this.#scrollTop = Math.min(
      target * this.#estimateSize,
      Math.max(0, this.#data.length * this.#estimateSize - this.#viewportHeight),
    );
    this.#renderWindow();
    this.scrollTo(0, this.#scrollTop);
  }

  visibleRange(): { readonly start: number; readonly end: number } {
    return { ...this.#range };
  }

  #renderWindow(): void {
    const total = this.#data.length * this.#estimateSize;
    this.#spacer.h(total);
    const first = Math.floor(this.#scrollTop / this.#estimateSize);
    const visible = Math.max(1, Math.ceil(this.#viewportHeight / this.#estimateSize));
    const start = Math.max(0, first - this.#overscan);
    const end = Math.min(this.#data.length, first + visible + this.#overscan);
    this.#range = { start, end };
    const window = this.#data.slice(start, end).map((value, offset) => ({
      value,
      index: start + offset,
    }));
    this.#spacer.replaceChildren(
      this.#keyed.reconcile(
        window,
        (item) => this.#key(item.value, item.index),
        (item) => {
          const key = this.#key(item.value, item.index);
          const current = signal(item.value);
          const currentIndex = signal(item.index);
          let row!: RBox;
          let disposeScope!: () => void;
          ownerRoot((dispose) => {
            disposeScope = dispose;
            row = new RBox()
              .absolute()
              .left(0)
              .right(0)
              .top(item.index * this.#estimateSize)
              .h(this.#estimateSize)
              .semantics({ role: "listitem" })
              .child(this.#render(current, currentIndex));
          });
          this.#nodes.set(key, row);
          return {
            node: row,
            update: (next: RVirtualItem<T>) => {
              current.set(next.value);
              currentIndex.set(next.index);
              row.top(next.index * this.#estimateSize);
            },
            dispose: () => {
              if (this.#nodes.get(key) === row) this.#nodes.delete(key);
              disposeScope();
            },
          };
        },
      ),
    );
  }
}

export function virtualList<T, K = T>(
  source: ReadSignal<readonly T[]>,
  opts: RVirtualListOptions<T, K>,
  render: (value: ReadSignal<T>, index: ReadSignal<number>) => RetainedNode,
): RVirtualList<T, K> {
  return new RVirtualList(source, opts, render);
}

export class RListRow extends RBox {
  #trailing?: RetainedNode;

  constructor(
    opts: {
      leading?: RetainedNode;
      trailing?: RetainedNode;
      selected?: ReadSignal<boolean>;
      onClick?: (sample: PressSample) => RetainedEventResponse | void | Promise<void>;
      borderBottom?: boolean;
    } = {},
  ) {
    super("list-row");
    this.flexRow()
      .items("center")
      .gap(8)
      .padY(6)
      .padX(10)
      .cursor("pointer")
      .hover((style) => style.bg(rAccent(0.1)));
    if (opts.borderBottom) this.borderBottom(rAccent(0.15));
    if (opts.leading) super.append(opts.leading);
    if (opts.selected) this.selected(opts.selected, (style) => style.bg(rAccent(0.2)));
    if (opts.onClick) this.onClick(opts.onClick);
    if (opts.trailing) {
      this.#trailing = opts.trailing;
      super.append(opts.trailing);
    }
  }

  override append(child: RetainedNode): this {
    if (this.#trailing && child !== this.#trailing) {
      return this.insert(child, this.childNodes.indexOf(this.#trailing));
    }
    return super.append(child);
  }
}

export class RStatusBar extends RBox {
  constructor() {
    super("status-bar");
  }
}

export class RNotice extends RBox {
  constructor(tone: "info" | "error" = "info") {
    super();
    if (tone === "error") this.borderLeft(rDanger(), 3).bg(rDanger(0.08));
    else this.borderLeft(rAccent(0.5), 3).bg(rAccent(0.06));
  }
}

export class RDot extends RBox {
  constructor(size = 8) {
    super();
    this.flexNone()
      .w(size)
      .h(size)
      .rounded(size / 2);
  }

  bindColor(value: ReadSignal<ThemeColor>): this {
    return this.bindBackground(value);
  }
}

export interface RTabOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly trailing?: RetainedNode;
}

export interface RTabsOptions {
  readonly variant?: "subtle";
}

class RTab<T extends string> extends RBox {
  constructor(
    option: RTabOption<T>,
    current: Signal<T>,
    variant: RTabsOptions["variant"],
    onActivate?: (value: T) => void,
  ) {
    super(variant === "subtle" ? "tab-subtle" : "tab");
    const selected: ReadSignal<boolean> = { get: () => current.get() === option.value };
    this.text(option.label)
      .semantics({ role: "tab", focusable: true })
      .selected(selected, () => {})
      .onClick(() => {
        current.set(option.value);
        onActivate?.(option.value);
      })
      .onKeyEvent((event) => {
        if (event.kind !== "down" || (event.key !== "Enter" && event.key !== " ")) return;
        current.set(option.value);
        onActivate?.(option.value);
        return { type: "consume" };
      });
    if (option.trailing) this.child(option.trailing);
  }
}

export class RTabbedPane<T extends string = string> extends RBox {
  readonly #current: Signal<T>;
  readonly #changeCallbacks: Array<(value: T) => void> = [];

  constructor(options: readonly RTabOption<T>[], current: Signal<T>, opts: RTabsOptions = {}) {
    super(opts.variant === "subtle" ? "tabs-subtle" : "tabs");
    this.#current = current;
    this.semantics({ role: "tablist" });
    for (const option of options) {
      this.child(
        new RTab(option, current, opts.variant, (value) => {
          for (const callback of this.#changeCallbacks) callback(value);
        }),
      );
    }
  }

  pane(value: T, widget: RWidget): this {
    widget.bindVisible({ get: () => this.#current.get() === value });
    return this;
  }

  onChange(callback: (value: T) => void): this {
    this.#changeCallbacks.push(callback);
    return this;
  }
}

export class RTabs<T extends string = string> extends RBox {
  constructor(options: readonly RTabOption<T>[], current: Signal<T>, opts: RTabsOptions = {}) {
    super(opts.variant === "subtle" ? "tabs-subtle" : "tabs");
    this.semantics({ role: "tablist" });
    for (const option of options) this.child(new RTab(option, current, opts.variant));
  }
}

export interface RDataTableColumn<T> {
  readonly id: string;
  readonly header: string;
  readonly accessor: (row: T) => string | number;
  readonly cell?: (row: T) => string | number | RetainedNode;
  readonly sortable?: boolean;
  readonly resizable?: boolean;
  readonly width?: number;
  readonly minWidth?: number;
  readonly maxWidth?: number;
  readonly align?: "left" | "right" | "center";
}

export interface RDataTableRowClickInfo {
  readonly shift: boolean;
  readonly ctrlOrMeta: boolean;
}

interface RDataTableColumnDrop {
  readonly id: string;
  readonly after: boolean;
}

export class RDataTable<T = unknown> extends RBox {
  readonly #model: TableGridModel<T>;
  #columns: readonly RDataTableColumn<T>[] = [];
  #rowClass: ((row: T, index: number) => string | null) | null = null;
  #onRowClick: ((row: T, index: number, info: RDataTableRowClickInfo) => void) | null = null;
  #onRowDoubleClick: ((row: T, index: number) => void) | null = null;
  #renderedTable: RTable | null = null;
  #columnCells = new Map<string, RWidget[]>();
  #headerCells = new Map<string, RTableHeaderCell>();
  #dragColumnId: string | null = null;
  #resizeColumnId: string | null = null;
  #resizeStartWidth = 0;

  constructor() {
    super("scroll-region");
    this.grow().minW(0).minH(0).scrollX().scrollY();
    this.#model = new TableGridModel<T>(() => this.#render());
  }

  columns(columns: readonly RDataTableColumn<T>[]): this {
    this.#columns = columns;
    this.#model.setColumns(columns);
    return this;
  }

  data(rows: readonly T[]): this {
    this.#model.setData(rows);
    return this;
  }

  bindData(source: ReadSignal<readonly T[]>): this {
    return this.own(effect(() => this.#model.setData(source.get())));
  }

  persist(key: string): this {
    this.#model.setPersist(key);
    return this;
  }

  rowClass(value: (row: T, index: number) => string | null): this {
    this.#rowClass = value;
    this.#render();
    return this;
  }

  onRowClick(value: (row: T, index: number, info: RDataTableRowClickInfo) => void): this {
    this.#onRowClick = value;
    return this;
  }

  onRowDblClick(value: (row: T, index: number) => void): this {
    this.#onRowDoubleClick = value;
    return this;
  }

  refresh(): this {
    this.#render();
    return this;
  }

  visibleRows(): T[] {
    return this.#model.visibleRows();
  }

  #headerCell(header: TableGridModelHeader): RTableHeaderCell {
    const spec = this.#columns.find((column) => column.id === header.id);
    const cell = new RTableHeaderCell(header.label)
      .relative()
      .w(header.width)
      .weight("bold")
      .align(spec?.align ?? "left")
      .padY(2)
      .padX(10)
      .bg(rAccent(0.12))
      .color(rForeground(0.95))
      .borderBottom(rAccent(0.4))
      .ellipsis()
      .onDrag((event) => this.#dragHeader(header.id, event));
    if (header.sortable) {
      cell
        .cursor("pointer")
        .hover((style) => style.bg(rAccent(0.22)))
        .onClick(() => {
          this.#model.toggleSorting(header.id);
        });
      if (header.sorted) {
        cell.child(
          new RIcon(header.sorted === "asc" ? "chevron-up-2" : "chevron-down-2")
            .w(12)
            .h(12)
            .mR(0)
            .opacity(0.85),
        );
      }
    }
    if (header.resizable) {
      cell.child(
        new RBox()
          .absolute()
          .top(0)
          .right(0)
          .w(6)
          .h(percent(100))
          .cursor("col-resize")
          .noSelect()
          .touchAction("none")
          .semantics({ role: "separator", label: `Resize ${header.label || header.id}` })
          .bg(rTransparent())
          .hover((style) => style.bg(rAccent(0.5)))
          .onClick(() => ({ type: "consume" }))
          .onDrag((event) => this.#resizeHeader(header.id, event)),
      );
    }
    this.#headerCells.set(header.id, cell);
    this.#columnCells.set(header.id, [cell]);
    return cell;
  }

  #render(): void {
    this.#renderedTable?.dispose();
    this.#renderedTable = null;
    this.#columnCells.clear();
    this.#headerCells.clear();
    const headers = this.#model.headers();
    if (!headers.length) {
      this.replaceChildren([]);
      return;
    }
    const headRow = new RTableRow();
    for (const header of headers) headRow.child(this.#headerCell(header));
    const head = new RTableHead().child(headRow);
    const body = new RTableBody();
    const specs = new Map(this.#columns.map((column) => [column.id, column]));
    const rows = this.#model.rows();
    for (let index = 0; index < rows.length; index++) {
      const value = rows[index];
      const row = new RTableRow()
        .borderBottom(rAccent(0.12))
        .when(index % 2 === 0, (widget) => widget.bg(rAccent(0.04)))
        .hover((style) => style.bg(rAccent(0.1)))
        .onClick((event) =>
          this.#onRowClick?.(value.original, index, {
            shift: event.modifiers.shift,
            ctrlOrMeta: event.modifiers.ctrl || event.modifiers.meta,
          }),
        )
        .onDoubleClick(() => this.#onRowDoubleClick?.(value.original, index));
      const selected = this.#rowClass?.(value.original, index)
        ?.split(/\s+/)
        .includes("is-selected");
      if (selected) row.bg(rAccent(0.22)).semantics({ selected: true });
      for (const valueCell of value.cells) {
        const spec = specs.get(valueCell.columnId);
        if (!spec) continue;
        const cell = new RTableCell()
          .w(valueCell.width)
          .padY(4)
          .padX(10)
          .align(spec.align ?? "left")
          .ellipsis();
        this.#columnCells.get(valueCell.columnId)?.push(cell);
        const content = spec.cell?.(valueCell.row) ?? spec.accessor(valueCell.row);
        if (content instanceof RetainedNode) cell.child(content);
        else cell.text(String(content ?? ""));
        row.child(cell);
      }
      body.child(row);
    }
    this.#renderedTable = new RTable()
      .wFull()
      .fixedLayout()
      .borderCollapse()
      .size(15)
      .children([head, body]);
    this.replaceChildren([this.#renderedTable]);
  }

  #resizeHeader(id: string, event: DragSample): RetainedEventResponse {
    if (event.phase === "start") {
      this.#resizeColumnId = id;
      this.#resizeStartWidth = this.#model.headers().find((header) => header.id === id)?.width ?? 0;
      return { type: "consume" };
    }
    if (this.#resizeColumnId !== id) return { type: "consume" };
    if (event.phase === "cancel") {
      const width = this.#model.resizeColumn(id, this.#resizeStartWidth, false);
      this.#setColumnWidth(id, width);
      this.#resizeColumnId = null;
      return { type: "consume" };
    }
    const width = this.#model.resizeColumn(id, this.#resizeStartWidth + event.deltaX, false);
    this.#setColumnWidth(id, width);
    if (event.phase === "end") {
      this.#resizeColumnId = null;
      this.#model.resizeColumn(id, width, true);
    }
    return { type: "consume" };
  }

  #setColumnWidth(id: string, width: number): void {
    for (const cell of this.#columnCells.get(id) ?? []) cell.w(width);
  }

  #dragHeader(id: string, event: DragSample): RetainedEventResponse {
    if (event.phase === "start") {
      this.#dragColumnId = id;
      this.#showColumnDrop(undefined);
      return { type: "prevent-default" };
    }
    if (this.#dragColumnId !== id) return { type: "consume" };
    if (event.phase === "cancel") {
      this.#dragColumnId = null;
      this.#showColumnDrop(undefined);
      return { type: "prevent-default" };
    }
    if (Math.hypot(event.deltaX, event.deltaY) < 4) return { type: "prevent-default" };
    const target = this.#columnDropAt(event.clientX, event.clientY);
    if (event.phase === "move") {
      this.#showColumnDrop(target);
      return { type: "prevent-default" };
    }
    const source = this.#dragColumnId;
    this.#dragColumnId = null;
    this.#showColumnDrop(undefined);
    if (target) this.#model.reorderColumn(source, target.id, target.after);
    return { type: "consume" };
  }

  #columnDropAt(x: number, y: number): RDataTableColumnDrop | undefined {
    const root = this.measure();
    if (x < root.left || x > root.right || y < root.top || y > root.bottom) return;
    for (const [id, cell] of this.#headerCells) {
      if (id === this.#dragColumnId) continue;
      const bounds = cell.measure();
      if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) continue;
      return { id, after: x >= bounds.left + bounds.width / 2 };
    }
  }

  #showColumnDrop(target: RDataTableColumnDrop | undefined): void {
    for (const [id, cell] of this.#headerCells) {
      cell.paint({
        outline: target?.id === id ? { width: 1, color: rAccent(0.85), offset: -1 } : undefined,
      });
    }
  }
}

export class RSegmented<T extends string> extends RBox {
  constructor(
    options: readonly { value: T; label: string }[],
    current: Signal<T>,
    opts: { onChange?: (value: T) => void } = {},
  ) {
    super("segmented-bar");
    for (const option of options) {
      const selected: ReadSignal<boolean> = { get: () => current.get() === option.value };
      this.child(
        new RButton("segmented-item")
          .text(option.label)
          .bindPressed(selected)
          .onClick(() => {
            current.set(option.value);
            opts.onChange?.(option.value);
          }),
      );
    }
  }
}

export function bindRetained(render: () => RetainedNode): RBox {
  const slot = new RBox();
  let current: RetainedNode | null = null;
  slot.own(
    effect(() => {
      current?.dispose();
      current = render();
      slot.replaceChildren([current]);
    }),
  );
  return slot;
}

export function bindKeyed<T, K>(
  parent: RetainedNode,
  source: ReadSignal<readonly T[]>,
  key: (value: T) => K,
  create: (value: T) => RetainedNode,
): RetainedNode {
  const keyed = new RetainedKeyedChildren<T, K>();
  parent.own(keyed.dispose.bind(keyed));
  parent.own(
    effect(() => {
      parent.replaceChildren(
        keyed.reconcile(source.get(), key, (value) => {
          let node!: RetainedNode;
          let dispose!: () => void;
          ownerRoot((scopeDispose) => {
            dispose = scopeDispose;
            node = create(value);
          });
          return { node, dispose };
        }),
      );
    }),
  );
  return parent;
}

export function each<T, THost extends RWidget = RBox>(
  source: ReadSignal<readonly T[]>,
  create: (value: T) => RetainedNode,
  host?: THost,
): THost {
  return bindKeyed(host ?? new RBox(), source, (value) => value, create) as THost;
}

// Stage-1 compatibility surface: these are the existing semantic authoring
// names, backed by retained state. The R-prefixed names remain temporarily for
// already-landed kernel fixtures and disappear once the family migration is
// complete.
export {
  RWidget as Widget,
  RWindow as Window,
  RBox as Box,
  RRow as Row,
  RColumn as Column,
  RScrollView as ScrollView,
  RGrid as Grid,
  RStack as Stack,
  RLabel as Label,
  RSpan as Span,
  RBold as Bold,
  REmptyState as EmptyState,
  RPanel as Panel,
  RText as Text,
  RHeading as Heading,
  RIcon as Icon,
  RImage as Image,
  RMediaPlayer as MediaPlayer,
  RAudioPlayer as AudioPlayer,
  RVideoPlayer as VideoPlayer,
  RWebView as WebView,
  RHtmlDocument as HtmlDocument,
  RCanvas as Canvas,
  RSeparator as Separator,
  RBadge as Badge,
  RInlineCode as InlineCode,
  RCodeBlock as CodeBlock,
  RSpacer as Spacer,
  RSectionHeader as SectionHeader,
  RSidebar as Sidebar,
  RSplitView as SplitView,
  RListDetail as ListDetail,
  RStatTile as StatTile,
  RIconGrid as IconGrid,
  RTree as Tree,
  RFieldset as Fieldset,
  RLegend as Legend,
  RFieldLabel as FieldLabel,
  RTable as Table,
  RTableHead as TableHead,
  RTableBody as TableBody,
  RTableRow as TableRow,
  RTableHeaderCell as TableHeaderCell,
  RTableCell as TableCell,
  RFormRow as FormRow,
  RToolbar as Toolbar,
  RToolButton as ToolButton,
  RNavGroup as NavGroup,
  RButton as Button,
  RGhostButton as GhostButton,
  RLabeledToolButton as LabeledToolButton,
  RStatusToggle as StatusToggle,
  RInput as Input,
  RTextArea as TextArea,
  RSearchField as SearchField,
  RCheckbox as Checkbox,
  RRadio as Radio,
  RSlider as Slider,
  ROption as Option,
  ROptionGroup as OptionGroup,
  RSelect as Select,
  RProgress as Progress,
  RList as List,
  RVirtualList as VirtualList,
  RListRow as ListRow,
  RStatusBar as StatusBar,
  RNotice as Notice,
  RDot as Dot,
  RTabs as Tabs,
  RTabbedPane as TabbedPane,
  RDataTable as DataTable,
  RSegmented as Segmented,
  bindRetained as bindWidget,
  rAccent as accent,
  rBackground as background,
  rForeground as fg,
  rWarning as warn,
  rSuccess as success,
  rDanger as danger,
  rWindow as bgWindow,
  rButton as bgButton,
  rInput as bgInput,
  rRgb as rgb,
  rTransparent as transparent,
};
