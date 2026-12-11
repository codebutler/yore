import type {
  LayoutYogaEngine,
  LayoutYogaNode,
  LayoutGridTrack,
} from "../../../../sdk/platform/renderer/yoga-engine.ts";
import { values } from "./values.ts";
declare function sc_YGConfigNew(): bigint;
declare function sc_YGConfigFree(a0: bigint): void;
declare function sc_YGConfigSetPointScaleFactor(a0: bigint, a1: number): void;
declare function sc_YGConfigGetErrata(a0: bigint): number;
declare function sc_YGConfigSetErrata(a0: bigint, a1: number): void;
declare function sc_YGNodeNewWithConfig(a0: bigint): bigint;
declare function sc_YGNodeFree(a0: bigint): void;
declare function sc_YGNodeCopyStyle(a0: bigint, a1: bigint): void;
declare function sc_YGNodeInsertChild(a0: bigint, a1: bigint, a2: bigint): void;
declare function sc_YGNodeRemoveChild(a0: bigint, a1: bigint): void;
declare function sc_YGNodeIsDirty(a0: bigint): boolean;
declare function sc_YGNodeMarkDirty(a0: bigint): void;
declare function sc_YGNodeGetHasNewLayout(a0: bigint): boolean;
declare function sc_YGNodeSetHasNewLayout(a0: bigint, a1: boolean): void;
declare function sc_YGNodeStyleSetDisplay(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetFlexDirection(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetBoxSizing(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetPositionType(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetFlexWrap(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetAlignItems(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetAlignSelf(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetAlignContent(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetJustifyContent(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetFlexGrow(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetFlexShrink(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetAspectRatio(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetWidth(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetWidthPercent(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetWidthAuto(a0: bigint): void;
declare function sc_YGNodeStyleSetWidthFitContent(a0: bigint): void;
declare function sc_YGNodeStyleSetWidthMaxContent(a0: bigint): void;
declare function sc_YGNodeStyleSetWidthStretch(a0: bigint): void;
declare function sc_YGNodeStyleSetHeight(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetHeightPercent(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetHeightAuto(a0: bigint): void;
declare function sc_YGNodeStyleSetHeightFitContent(a0: bigint): void;
declare function sc_YGNodeStyleSetHeightMaxContent(a0: bigint): void;
declare function sc_YGNodeStyleSetHeightStretch(a0: bigint): void;
declare function sc_YGNodeStyleSetMinWidth(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetMinWidthPercent(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetMinWidthFitContent(a0: bigint): void;
declare function sc_YGNodeStyleSetMinWidthMaxContent(a0: bigint): void;
declare function sc_YGNodeStyleSetMinWidthStretch(a0: bigint): void;
declare function sc_YGNodeStyleSetMaxWidth(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetMaxWidthPercent(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetMaxWidthFitContent(a0: bigint): void;
declare function sc_YGNodeStyleSetMaxWidthMaxContent(a0: bigint): void;
declare function sc_YGNodeStyleSetMaxWidthStretch(a0: bigint): void;
declare function sc_YGNodeStyleSetMinHeight(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetMinHeightPercent(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetMinHeightFitContent(a0: bigint): void;
declare function sc_YGNodeStyleSetMinHeightMaxContent(a0: bigint): void;
declare function sc_YGNodeStyleSetMinHeightStretch(a0: bigint): void;
declare function sc_YGNodeStyleSetMaxHeight(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetMaxHeightPercent(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetMaxHeightFitContent(a0: bigint): void;
declare function sc_YGNodeStyleSetMaxHeightMaxContent(a0: bigint): void;
declare function sc_YGNodeStyleSetMaxHeightStretch(a0: bigint): void;
declare function sc_YGNodeStyleSetFlexBasis(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetFlexBasisPercent(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetFlexBasisAuto(a0: bigint): void;
declare function sc_YGNodeStyleSetFlexBasisFitContent(a0: bigint): void;
declare function sc_YGNodeStyleSetFlexBasisMaxContent(a0: bigint): void;
declare function sc_YGNodeStyleSetFlexBasisStretch(a0: bigint): void;
declare function sc_YGNodeStyleSetMargin(a0: bigint, a1: number, a2: number): void;
declare function sc_YGNodeStyleSetMarginPercent(a0: bigint, a1: number, a2: number): void;
declare function sc_YGNodeStyleSetMarginAuto(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetPadding(a0: bigint, a1: number, a2: number): void;
declare function sc_YGNodeStyleSetPaddingPercent(a0: bigint, a1: number, a2: number): void;
declare function sc_YGNodeStyleSetPosition(a0: bigint, a1: number, a2: number): void;
declare function sc_YGNodeStyleSetPositionPercent(a0: bigint, a1: number, a2: number): void;
declare function sc_YGNodeStyleSetPositionAuto(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetBorder(a0: bigint, a1: number, a2: number): void;
declare function sc_YGNodeStyleSetGap(a0: bigint, a1: number, a2: number): void;
declare function sc_YGNodeStyleSetGapPercent(a0: bigint, a1: number, a2: number): void;
declare function sc_YGNodeStyleSetGridAutoFillColumns(a0: bigint, a1: number, a2: boolean): void;
declare function sc_YGNodeStyleSetGridTemplateColumnsSubgrid(a0: bigint, a1: boolean): void;
declare function sc_YGNodeStyleSetGridColumnEndSpan(a0: bigint, a1: number): void;
declare function sc_YGNodeStyleSetGridColumnEndAuto(a0: bigint): void;
declare function sc_YGNodeStyleSetGridTemplateColumnsCount(a0: bigint, a1: bigint): void;
declare function sc_YGNodeStyleSetGridTemplateColumn(
  a0: bigint,
  a1: bigint,
  a2: number,
  a3: number,
): void;
declare function sc_YGNodeStyleSetGridTemplateColumnCalculated(
  a0: bigint,
  a1: bigint,
  a2: number,
  a3: number,
): void;
declare function sc_YGNodeStyleSetGridTemplateColumnMinMax(
  a0: bigint,
  a1: bigint,
  a2: number,
  a3: number,
  a4: number,
  a5: number,
): void;
declare function sc_YGNodeStyleSetGridTemplateRowsCount(a0: bigint, a1: bigint): void;
declare function sc_YGNodeStyleSetGridTemplateRow(
  a0: bigint,
  a1: bigint,
  a2: number,
  a3: number,
): void;
declare function sc_YGNodeStyleSetGridTemplateRowCalculated(
  a0: bigint,
  a1: bigint,
  a2: number,
  a3: number,
): void;
declare function sc_YGNodeStyleSetGridTemplateRowMinMax(
  a0: bigint,
  a1: bigint,
  a2: number,
  a3: number,
  a4: number,
  a5: number,
): void;
declare function sc_YGNodeStyleSetGridAutoRowsCount(a0: bigint, a1: bigint): void;
declare function sc_YGNodeStyleSetGridAutoRow(a0: bigint, a1: bigint, a2: number, a3: number): void;
declare function sc_YGNodeStyleSetGridAutoRowCalculated(
  a0: bigint,
  a1: bigint,
  a2: number,
  a3: number,
): void;
declare function sc_YGNodeStyleSetGridAutoRowMinMax(
  a0: bigint,
  a1: bigint,
  a2: number,
  a3: number,
  a4: number,
  a5: number,
): void;
declare function sc_YGNodeLayoutGetWidth(a0: bigint): number;
declare function sc_YGNodeLayoutGetHeight(a0: bigint): number;
declare function sc_YGNodeLayoutGetLeft(a0: bigint): number;
declare function sc_YGNodeLayoutGetTop(a0: bigint): number;
declare function sc_YGNodeLayoutGetRight(a0: bigint): number;
declare function sc_YGNodeLayoutGetBottom(a0: bigint): number;
declare function sc_YGNodeLayoutGetHadOverflow(a0: bigint): boolean;
declare function sc_YGNodeLayoutGetPadding(a0: bigint, a1: number): number;
declare function sc_YGNodeLayoutGetBorder(a0: bigint, a1: number): number;
declare function sc_yore_yoga_set_measure(a0: bigint, a1: boolean): void;
declare function sc_yore_yoga_measure_width(a0: number): void;
declare function sc_yore_yoga_measure_abort(): void;
declare function sc_yore_yoga_calculate(
  node: bigint,
  w: number,
  h: number,
  d: number,
  callback: (node: bigint, w: number, wm: number, h: number, hm: number) => number,
): number;
// Yoga traverses a mutable tree synchronously. Measurement may read state but
// must not mutate/dispose Yoga resources or recursively calculate layout.
let calculating = false;
function assertMutable(): void {
  if (calculating) throw new Error("Cannot mutate or re-enter Yoga during measurement");
}
class NativeNode implements LayoutYogaNode {
  #ptr: bigint;
  #measure: Parameters<LayoutYogaNode["setMeasureFunc"]>[0] = null;
  constructor(ptr: bigint) {
    this.#ptr = ptr;
    nodes.set(ptr, this);
  }
  #mutable(): bigint {
    assertMutable();
    return this.#live();
  }
  isDisposed(): boolean {
    return this.#ptr === 0n;
  }
  #live(): bigint {
    if (this.#ptr === 0n) throw new Error("Yoga node disposed");
    return this.#ptr;
  }
  dispose(): void {
    if (this.#ptr === 0n) return;
    assertMutable();
    const ptr = this.#ptr;
    nodes.delete(ptr);
    this.#measure = null;
    this.#ptr = 0n;
    sc_YGNodeFree(ptr);
  }
  copyStyle(source: LayoutYogaNode): void {
    if (!(source instanceof NativeNode)) throw new Error("Foreign node");
    sc_YGNodeCopyStyle(this.#mutable(), source.#live());
  }
  insertChild(child: LayoutYogaNode, index: number): void {
    if (!(child instanceof NativeNode)) throw new Error("Foreign node");
    sc_YGNodeInsertChild(this.#mutable(), child.#live(), BigInt(index));
  }
  removeChild(child: LayoutYogaNode): void {
    if (!(child instanceof NativeNode)) throw new Error("Foreign node");
    sc_YGNodeRemoveChild(this.#mutable(), child.#live());
  }
  isDirty(): boolean {
    return sc_YGNodeIsDirty(this.#live());
  }
  markDirty(): void {
    sc_YGNodeMarkDirty(this.#mutable());
  }
  hasNewLayout(): boolean {
    return sc_YGNodeGetHasNewLayout(this.#live());
  }
  markLayoutSeen(): void {
    sc_YGNodeSetHasNewLayout(this.#live(), false);
  }
  setMeasureFunc(callback: Parameters<LayoutYogaNode["setMeasureFunc"]>[0]): void {
    sc_yore_yoga_set_measure(this.#mutable(), callback !== null);
    this.#measure = callback;
  }
  calculateLayout(
    width: Parameters<LayoutYogaNode["calculateLayout"]>[0],
    height: Parameters<LayoutYogaNode["calculateLayout"]>[1],
    direction?: Parameters<LayoutYogaNode["calculateLayout"]>[2],
  ): void {
    const outcome: { failed: boolean; failure: unknown; node: NativeNode | null } = {
      failed: false,
      failure: undefined,
      node: null,
    };
    assertMutable();
    let status = 0;
    calculating = true;
    try {
      status = sc_yore_yoga_calculate(
        this.#live(),
        typeof width === "number" ? width : NaN,
        typeof height === "number" ? height : NaN,
        direction ?? values.Direction.LTR,
        (ptr, w, wm, h, hm) => {
          const node = nodes.get(ptr);
          try {
            if (!node || !node.#measure) throw new Error("Missing measure callback");
            if (wm !== 0 && wm !== 1 && wm !== 2) throw new Error("Bad width mode");
            if (hm !== 0 && hm !== 1 && hm !== 2) throw new Error("Bad height mode");
            const result = node.#measure(w, wm, h, hm);
            sc_yore_yoga_measure_width(result.width);
            return result.height;
          } catch (error) {
            outcome.failed = true;
            outcome.failure = error;
            outcome.node = node ?? null;
            sc_yore_yoga_measure_abort();
            return 0;
          }
        },
      );
    } finally {
      calculating = false;
    }
    if (outcome.failed) {
      if (outcome.node !== null) outcome.node.markDirty();
      throw outcome.failure;
    }
    if (status !== 0) throw new Error("Native Yoga layout failed");
  }
  getComputedLayout(): ReturnType<LayoutYogaNode["getComputedLayout"]> {
    return {
      left: this.getComputedLeft(),
      top: this.getComputedTop(),
      right: this.getComputedRight(),
      bottom: this.getComputedBottom(),
      width: this.getComputedWidth(),
      height: this.getComputedHeight(),
      hadOverflow: sc_YGNodeLayoutGetHadOverflow(this.#live()),
    };
  }
  setDisplay(v: Parameters<LayoutYogaNode["setDisplay"]>[0]): void {
    sc_YGNodeStyleSetDisplay(this.#mutable(), v);
  }
  setFlexDirection(v: Parameters<LayoutYogaNode["setFlexDirection"]>[0]): void {
    sc_YGNodeStyleSetFlexDirection(this.#mutable(), v);
  }
  setBoxSizing(v: Parameters<LayoutYogaNode["setBoxSizing"]>[0]): void {
    sc_YGNodeStyleSetBoxSizing(this.#mutable(), v);
  }
  setPositionType(v: Parameters<LayoutYogaNode["setPositionType"]>[0]): void {
    sc_YGNodeStyleSetPositionType(this.#mutable(), v);
  }
  setFlexWrap(v: Parameters<LayoutYogaNode["setFlexWrap"]>[0]): void {
    sc_YGNodeStyleSetFlexWrap(this.#mutable(), v);
  }
  setAlignItems(v: Parameters<LayoutYogaNode["setAlignItems"]>[0]): void {
    sc_YGNodeStyleSetAlignItems(this.#mutable(), v);
  }
  setAlignSelf(v: Parameters<LayoutYogaNode["setAlignSelf"]>[0]): void {
    sc_YGNodeStyleSetAlignSelf(this.#mutable(), v);
  }
  setAlignContent(v: Parameters<LayoutYogaNode["setAlignContent"]>[0]): void {
    sc_YGNodeStyleSetAlignContent(this.#mutable(), v);
  }
  setJustifyContent(v: Parameters<LayoutYogaNode["setJustifyContent"]>[0]): void {
    sc_YGNodeStyleSetJustifyContent(this.#mutable(), v);
  }
  setFlexGrow(v: Parameters<LayoutYogaNode["setFlexGrow"]>[0]): void {
    sc_YGNodeStyleSetFlexGrow(this.#mutable(), v ?? NaN);
  }
  setFlexShrink(v: Parameters<LayoutYogaNode["setFlexShrink"]>[0]): void {
    sc_YGNodeStyleSetFlexShrink(this.#mutable(), v ?? NaN);
  }
  setAspectRatio(v: Parameters<LayoutYogaNode["setAspectRatio"]>[0]): void {
    sc_YGNodeStyleSetAspectRatio(this.#mutable(), v ?? NaN);
  }
  setWidth(v: Parameters<LayoutYogaNode["setWidth"]>[0]): void {
    const ptr = this.#mutable();
    if (v === "auto") {
      sc_YGNodeStyleSetWidthAuto(ptr);
      return;
    }
    if (v === "fit-content") {
      sc_YGNodeStyleSetWidthFitContent(ptr);
      return;
    }
    if (v === "max-content") {
      sc_YGNodeStyleSetWidthMaxContent(ptr);
      return;
    }
    if (v === "stretch") {
      sc_YGNodeStyleSetWidthStretch(ptr);
      return;
    }
    if (typeof v === "string") sc_YGNodeStyleSetWidthPercent(ptr, parseFloat(v));
    else sc_YGNodeStyleSetWidth(ptr, v ?? NaN);
  }
  setHeight(v: Parameters<LayoutYogaNode["setHeight"]>[0]): void {
    const ptr = this.#mutable();
    if (v === "auto") {
      sc_YGNodeStyleSetHeightAuto(ptr);
      return;
    }
    if (v === "fit-content") {
      sc_YGNodeStyleSetHeightFitContent(ptr);
      return;
    }
    if (v === "max-content") {
      sc_YGNodeStyleSetHeightMaxContent(ptr);
      return;
    }
    if (v === "stretch") {
      sc_YGNodeStyleSetHeightStretch(ptr);
      return;
    }
    if (typeof v === "string") sc_YGNodeStyleSetHeightPercent(ptr, parseFloat(v));
    else sc_YGNodeStyleSetHeight(ptr, v ?? NaN);
  }
  setMinWidth(v: Parameters<LayoutYogaNode["setMinWidth"]>[0]): void {
    const ptr = this.#mutable();
    if (v === "fit-content") {
      sc_YGNodeStyleSetMinWidthFitContent(ptr);
      return;
    }
    if (v === "max-content") {
      sc_YGNodeStyleSetMinWidthMaxContent(ptr);
      return;
    }
    if (v === "stretch") {
      sc_YGNodeStyleSetMinWidthStretch(ptr);
      return;
    }
    if (typeof v === "string") sc_YGNodeStyleSetMinWidthPercent(ptr, parseFloat(v));
    else sc_YGNodeStyleSetMinWidth(ptr, v ?? NaN);
  }
  setMaxWidth(v: Parameters<LayoutYogaNode["setMaxWidth"]>[0]): void {
    const ptr = this.#mutable();
    if (v === "fit-content") {
      sc_YGNodeStyleSetMaxWidthFitContent(ptr);
      return;
    }
    if (v === "max-content") {
      sc_YGNodeStyleSetMaxWidthMaxContent(ptr);
      return;
    }
    if (v === "stretch") {
      sc_YGNodeStyleSetMaxWidthStretch(ptr);
      return;
    }
    if (typeof v === "string") sc_YGNodeStyleSetMaxWidthPercent(ptr, parseFloat(v));
    else sc_YGNodeStyleSetMaxWidth(ptr, v ?? NaN);
  }
  setMinHeight(v: Parameters<LayoutYogaNode["setMinHeight"]>[0]): void {
    const ptr = this.#mutable();
    if (v === "fit-content") {
      sc_YGNodeStyleSetMinHeightFitContent(ptr);
      return;
    }
    if (v === "max-content") {
      sc_YGNodeStyleSetMinHeightMaxContent(ptr);
      return;
    }
    if (v === "stretch") {
      sc_YGNodeStyleSetMinHeightStretch(ptr);
      return;
    }
    if (typeof v === "string") sc_YGNodeStyleSetMinHeightPercent(ptr, parseFloat(v));
    else sc_YGNodeStyleSetMinHeight(ptr, v ?? NaN);
  }
  setMaxHeight(v: Parameters<LayoutYogaNode["setMaxHeight"]>[0]): void {
    const ptr = this.#mutable();
    if (v === "fit-content") {
      sc_YGNodeStyleSetMaxHeightFitContent(ptr);
      return;
    }
    if (v === "max-content") {
      sc_YGNodeStyleSetMaxHeightMaxContent(ptr);
      return;
    }
    if (v === "stretch") {
      sc_YGNodeStyleSetMaxHeightStretch(ptr);
      return;
    }
    if (typeof v === "string") sc_YGNodeStyleSetMaxHeightPercent(ptr, parseFloat(v));
    else sc_YGNodeStyleSetMaxHeight(ptr, v ?? NaN);
  }
  setFlexBasis(v: Parameters<LayoutYogaNode["setFlexBasis"]>[0]): void {
    const ptr = this.#mutable();
    if (v === "auto") {
      sc_YGNodeStyleSetFlexBasisAuto(ptr);
      return;
    }
    if (v === "fit-content") {
      sc_YGNodeStyleSetFlexBasisFitContent(ptr);
      return;
    }
    if (v === "max-content") {
      sc_YGNodeStyleSetFlexBasisMaxContent(ptr);
      return;
    }
    if (v === "stretch") {
      sc_YGNodeStyleSetFlexBasisStretch(ptr);
      return;
    }
    if (typeof v === "string") sc_YGNodeStyleSetFlexBasisPercent(ptr, parseFloat(v));
    else sc_YGNodeStyleSetFlexBasis(ptr, v ?? NaN);
  }
  setMargin(
    edge: Parameters<LayoutYogaNode["setMargin"]>[0],
    v: Parameters<LayoutYogaNode["setMargin"]>[1],
  ): void {
    const ptr = this.#mutable();
    if (v === "auto") {
      sc_YGNodeStyleSetMarginAuto(ptr, edge);
      return;
    }
    if (typeof v === "string") sc_YGNodeStyleSetMarginPercent(ptr, edge, parseFloat(v));
    else sc_YGNodeStyleSetMargin(ptr, edge, v ?? NaN);
  }
  setPadding(
    edge: Parameters<LayoutYogaNode["setPadding"]>[0],
    v: Parameters<LayoutYogaNode["setPadding"]>[1],
  ): void {
    const ptr = this.#mutable();
    if (typeof v === "string") sc_YGNodeStyleSetPaddingPercent(ptr, edge, parseFloat(v));
    else sc_YGNodeStyleSetPadding(ptr, edge, v ?? NaN);
  }
  setPosition(
    edge: Parameters<LayoutYogaNode["setPosition"]>[0],
    v: Parameters<LayoutYogaNode["setPosition"]>[1],
  ): void {
    const ptr = this.#mutable();
    if (typeof v === "string") sc_YGNodeStyleSetPositionPercent(ptr, edge, parseFloat(v));
    else sc_YGNodeStyleSetPosition(ptr, edge, v ?? NaN);
  }
  setPositionAuto(edge: Parameters<LayoutYogaNode["setPositionAuto"]>[0]): void {
    sc_YGNodeStyleSetPositionAuto(this.#mutable(), edge);
  }
  setPositionPercent(
    edge: Parameters<LayoutYogaNode["setPositionPercent"]>[0],
    v: number | undefined,
  ): void {
    sc_YGNodeStyleSetPositionPercent(this.#mutable(), edge, v ?? NaN);
  }
  setBorder(edge: Parameters<LayoutYogaNode["setBorder"]>[0], v: number | undefined): void {
    sc_YGNodeStyleSetBorder(this.#mutable(), edge, v ?? NaN);
  }
  setGap(
    edge: Parameters<LayoutYogaNode["setGap"]>[0],
    v: Parameters<LayoutYogaNode["setGap"]>[1],
  ): ReturnType<LayoutYogaNode["setGap"]> {
    if (typeof v === "string") {
      const n = parseFloat(v);
      sc_YGNodeStyleSetGapPercent(this.#mutable(), edge, n);
      return { unit: 2, value: n };
    }
    sc_YGNodeStyleSetGap(this.#mutable(), edge, v ?? NaN);
    return { unit: v === undefined ? 0 : 1, value: v ?? NaN };
  }
  setGridAutoFillColumns(width: number | null, flexible?: boolean): void {
    sc_YGNodeStyleSetGridAutoFillColumns(this.#mutable(), width ?? NaN, flexible ?? false);
  }
  setGridTemplateColumnsSubgrid(value: boolean): void {
    sc_YGNodeStyleSetGridTemplateColumnsSubgrid(this.#mutable(), value);
  }
  setGridColumnEndSpan(span: number): void {
    sc_YGNodeStyleSetGridColumnEndSpan(this.#mutable(), span);
  }
  setGridColumnEndAuto(): void {
    sc_YGNodeStyleSetGridColumnEndAuto(this.#mutable());
  }
  setGridTemplateColumns(tracks: LayoutGridTrack[]): void {
    const ptr = this.#mutable();
    sc_YGNodeStyleSetGridTemplateColumnsCount(ptr, BigInt(tracks.length));
    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      if (!t) throw new Error("Missing grid track");
      if (t.type === values.GridTrackType.Minmax) {
        if (!t.min || !t.max) throw new Error("Missing minmax breadth");
        if (t.min.pointOffset !== undefined || t.max.pointOffset !== undefined)
          throw new Error("Calculated minmax breadth is unsupported");
        sc_YGNodeStyleSetGridTemplateColumnMinMax(
          ptr,
          BigInt(i),
          t.min.type,
          t.min.value ?? 0,
          t.max.type,
          t.max.value ?? 0,
        );
      } else if (t.type === values.GridTrackType.Calculated)
        sc_YGNodeStyleSetGridTemplateColumnCalculated(
          ptr,
          BigInt(i),
          t.value ?? 0,
          t.pointOffset ?? 0,
        );
      else sc_YGNodeStyleSetGridTemplateColumn(ptr, BigInt(i), t.type, t.value ?? 0);
    }
  }
  setGridTemplateRows(tracks: LayoutGridTrack[]): void {
    const ptr = this.#mutable();
    sc_YGNodeStyleSetGridTemplateRowsCount(ptr, BigInt(tracks.length));
    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      if (!t) throw new Error("Missing grid track");
      if (t.type === values.GridTrackType.Minmax) {
        if (!t.min || !t.max) throw new Error("Missing minmax breadth");
        if (t.min.pointOffset !== undefined || t.max.pointOffset !== undefined)
          throw new Error("Calculated minmax breadth is unsupported");
        sc_YGNodeStyleSetGridTemplateRowMinMax(
          ptr,
          BigInt(i),
          t.min.type,
          t.min.value ?? 0,
          t.max.type,
          t.max.value ?? 0,
        );
      } else if (t.type === values.GridTrackType.Calculated)
        sc_YGNodeStyleSetGridTemplateRowCalculated(
          ptr,
          BigInt(i),
          t.value ?? 0,
          t.pointOffset ?? 0,
        );
      else sc_YGNodeStyleSetGridTemplateRow(ptr, BigInt(i), t.type, t.value ?? 0);
    }
  }
  setGridAutoRows(tracks: LayoutGridTrack[]): void {
    const ptr = this.#mutable();
    sc_YGNodeStyleSetGridAutoRowsCount(ptr, BigInt(tracks.length));
    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      if (!t) throw new Error("Missing grid track");
      if (t.type === values.GridTrackType.Minmax) {
        if (!t.min || !t.max) throw new Error("Missing minmax breadth");
        if (t.min.pointOffset !== undefined || t.max.pointOffset !== undefined)
          throw new Error("Calculated minmax breadth is unsupported");
        sc_YGNodeStyleSetGridAutoRowMinMax(
          ptr,
          BigInt(i),
          t.min.type,
          t.min.value ?? 0,
          t.max.type,
          t.max.value ?? 0,
        );
      } else if (t.type === values.GridTrackType.Calculated)
        sc_YGNodeStyleSetGridAutoRowCalculated(ptr, BigInt(i), t.value ?? 0, t.pointOffset ?? 0);
      else sc_YGNodeStyleSetGridAutoRow(ptr, BigInt(i), t.type, t.value ?? 0);
    }
  }
  getComputedWidth(): number {
    return sc_YGNodeLayoutGetWidth(this.#live());
  }
  getComputedHeight(): number {
    return sc_YGNodeLayoutGetHeight(this.#live());
  }
  getComputedLeft(): number {
    return sc_YGNodeLayoutGetLeft(this.#live());
  }
  getComputedTop(): number {
    return sc_YGNodeLayoutGetTop(this.#live());
  }
  getComputedRight(): number {
    return sc_YGNodeLayoutGetRight(this.#live());
  }
  getComputedBottom(): number {
    return sc_YGNodeLayoutGetBottom(this.#live());
  }
  getComputedPadding(edge: Parameters<LayoutYogaNode["getComputedPadding"]>[0]): number {
    return sc_YGNodeLayoutGetPadding(this.#live(), edge);
  }
  getComputedBorder(edge: Parameters<LayoutYogaNode["getComputedBorder"]>[0]): number {
    return sc_YGNodeLayoutGetBorder(this.#live(), edge);
  }
}
const nodes = new Map<bigint, NativeNode>();
export const nativeYogaEngine: LayoutYogaEngine = {
  values,
  create() {
    assertMutable();
    const config = sc_YGConfigNew();
    if (config === 0n) throw new Error("Yoga config allocation failed");
    sc_YGConfigSetPointScaleFactor(config, 0);
    sc_YGConfigSetErrata(config, sc_YGConfigGetErrata(config) & ~16);
    const ptr = sc_YGNodeNewWithConfig(config);
    if (ptr === 0n) {
      sc_YGConfigFree(config);
      throw new Error("Yoga node allocation failed");
    }
    const node = new NativeNode(ptr);
    let disposed = false;
    return {
      node,
      config: {
        dispose() {
          if (disposed) return;
          assertMutable();
          if (!node.isDisposed()) throw new Error("Dispose the Yoga node before its config");
          disposed = true;
          sc_YGConfigFree(config);
        },
      },
    };
  },
};
