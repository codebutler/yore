// Native Yoga through Bun's FFI: the same pinned Yoga and callback bridge the
// scriptc engine links statically (ffi.json, bridge.cpp), loaded from a dylib.
// A compiled `--aot` executable interprets WebAssembly, so the vendored
// wasm Yoga there costs ~15 ms per relayout of a 1000-node grid where this
// costs ~0.2 ms. The policy mirrors engine.ts: one config per node, measure
// callbacks borrowed for one synchronous calculate, no mutation or re-entry
// while measuring, and the original thrown value rethrown.
// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import * as runtimeFFI from "bun:ffi";
import { existsSync } from "node:fs";
import declarations from "./ffi.json" with { type: "json" };
import type {
  LayoutGridTrack,
  LayoutYogaEngine,
  LayoutYogaNode,
} from "../../../../sdk/platform/renderer/yoga-engine.ts";
import { values } from "./values.ts";

/** A native address as Bun's FFI passes it; null is the null pointer. */
type NativePointer = number | null;

/** The Yoga and bridge entry points this engine calls (ffi.json declares them). */
interface YogaSymbols {
  YGConfigNew(): NativePointer;
  YGConfigFree(a0: NativePointer): void;
  YGConfigSetPointScaleFactor(a0: NativePointer, a1: number): void;
  YGConfigGetErrata(a0: NativePointer): number;
  YGConfigSetErrata(a0: NativePointer, a1: number): void;
  YGNodeNewWithConfig(a0: NativePointer): NativePointer;
  YGNodeFree(a0: NativePointer): void;
  YGNodeCopyStyle(a0: NativePointer, a1: NativePointer): void;
  YGNodeInsertChild(a0: NativePointer, a1: NativePointer, a2: number): void;
  YGNodeRemoveChild(a0: NativePointer, a1: NativePointer): void;
  YGNodeIsDirty(a0: NativePointer): boolean;
  YGNodeMarkDirty(a0: NativePointer): void;
  YGNodeGetHasNewLayout(a0: NativePointer): boolean;
  YGNodeSetHasNewLayout(a0: NativePointer, a1: boolean): void;
  YGNodeStyleSetDisplay(a0: NativePointer, a1: number): void;
  YGNodeStyleSetFlexDirection(a0: NativePointer, a1: number): void;
  YGNodeStyleSetBoxSizing(a0: NativePointer, a1: number): void;
  YGNodeStyleSetPositionType(a0: NativePointer, a1: number): void;
  YGNodeStyleSetFlexWrap(a0: NativePointer, a1: number): void;
  YGNodeStyleSetAlignItems(a0: NativePointer, a1: number): void;
  YGNodeStyleSetAlignSelf(a0: NativePointer, a1: number): void;
  YGNodeStyleSetAlignContent(a0: NativePointer, a1: number): void;
  YGNodeStyleSetJustifyContent(a0: NativePointer, a1: number): void;
  YGNodeStyleSetFlexGrow(a0: NativePointer, a1: number): void;
  YGNodeStyleSetFlexShrink(a0: NativePointer, a1: number): void;
  YGNodeStyleSetAspectRatio(a0: NativePointer, a1: number): void;
  YGNodeStyleSetMargin(a0: NativePointer, a1: number, a2: number): void;
  YGNodeStyleSetMarginPercent(a0: NativePointer, a1: number, a2: number): void;
  YGNodeStyleSetMarginAuto(a0: NativePointer, a1: number): void;
  YGNodeStyleSetPadding(a0: NativePointer, a1: number, a2: number): void;
  YGNodeStyleSetPaddingPercent(a0: NativePointer, a1: number, a2: number): void;
  YGNodeStyleSetPosition(a0: NativePointer, a1: number, a2: number): void;
  YGNodeStyleSetPositionPercent(a0: NativePointer, a1: number, a2: number): void;
  YGNodeStyleSetPositionAuto(a0: NativePointer, a1: number): void;
  YGNodeStyleSetBorder(a0: NativePointer, a1: number, a2: number): void;
  YGNodeStyleSetGap(a0: NativePointer, a1: number, a2: number): void;
  YGNodeStyleSetGapPercent(a0: NativePointer, a1: number, a2: number): void;
  YGNodeStyleSetGridAutoFillColumns(a0: NativePointer, a1: number, a2: boolean): void;
  YGNodeStyleSetGridTemplateColumnsSubgrid(a0: NativePointer, a1: boolean): void;
  YGNodeStyleSetGridColumnEndSpan(a0: NativePointer, a1: number): void;
  YGNodeStyleSetGridColumnEndAuto(a0: NativePointer): void;
  YGNodeLayoutGetLeft(a0: NativePointer): number;
  YGNodeLayoutGetTop(a0: NativePointer): number;
  YGNodeLayoutGetRight(a0: NativePointer): number;
  YGNodeLayoutGetBottom(a0: NativePointer): number;
  YGNodeLayoutGetWidth(a0: NativePointer): number;
  YGNodeLayoutGetHeight(a0: NativePointer): number;
  YGNodeLayoutGetHadOverflow(a0: NativePointer): boolean;
  YGNodeLayoutGetPadding(a0: NativePointer, a1: number): number;
  YGNodeLayoutGetBorder(a0: NativePointer, a1: number): number;
  yore_yoga_set_measure(a0: NativePointer, a1: boolean): void;
  yore_yoga_measure_width(a0: number): void;
  yore_yoga_measure_abort(): void;
  yore_yoga_calculate(
    a0: NativePointer,
    a1: number,
    a2: number,
    a3: number,
    a4: NativePointer,
    a5: NativePointer,
  ): number;
}

/** A length the style setters take: points, a percentage, a keyword, or unset. */
type LengthValue = number | string | undefined | null;
/** One family of length setters (`Width` → YGNodeStyleSetWidth, …Percent, …Auto). */
type LengthFamily =
  | "Width"
  | "Height"
  | "MinWidth"
  | "MaxWidth"
  | "MinHeight"
  | "MaxHeight"
  | "FlexBasis";
const KEYWORDS: Record<string, string> = {
  auto: "Auto",
  "fit-content": "FitContent",
  "max-content": "MaxContent",
  stretch: "Stretch",
};
/** The grid track lists: `Column` → YGNodeStyleSetGridTemplateColumn…, etc. */
type TrackList = "TemplateColumn" | "TemplateRow" | "AutoRow";
const TRACK_COUNT: Record<TrackList, string> = {
  TemplateColumn: "YGNodeStyleSetGridTemplateColumnsCount",
  TemplateRow: "YGNodeStyleSetGridTemplateRowsCount",
  AutoRow: "YGNodeStyleSetGridAutoRowsCount",
};

const FFI_TYPES: Record<string, string> = {
  pointer: "ptr",
  f32: "f32",
  f64: "f64",
  i32: "i32",
  u32: "u32",
  u64: "u64",
  bool: "bool",
  void: "void",
};
interface Declaration {
  symbol: string;
  params: (string | object)[];
  returns: string;
}
function descriptors(): Record<string, { args: string[]; returns: string }> {
  const out: Record<string, { args: string[]; returns: string }> = {};
  for (const fn of (declarations as { functions: Declaration[] }).functions) {
    const args = fn.params.map((p) => (typeof p === "string" ? FFI_TYPES[p] : "ptr"));
    const returns = FFI_TYPES[fn.returns];
    if (!returns || args.some((a) => a === undefined))
      throw new Error(`Unsupported Yoga FFI declaration ${fn.symbol}`);
    out[fn.symbol] = { args: args as string[], returns };
  }
  return out;
}

/** The measure trampoline's arguments: node, width, width mode, height, height mode. */
type MeasureTrampoline = (
  ptr: NativePointer,
  w: number,
  wm: number,
  h: number,
  hm: number,
) => number;
const { dlopen, JSCallback } = runtimeFFI as {
  dlopen: (path: string, symbols: object) => { symbols: unknown };
  JSCallback: new (
    fn: MeasureTrampoline,
    shape: { args: string[]; returns: string },
  ) => { ptr: NativePointer };
};

const engines = new Map<string, LayoutYogaEngine>();

/** The bridge ABI this engine speaks (bridge.cpp's `yore_yoga_bridge_abi`;
 *  bump both together). */
export const YORE_YOGA_BRIDGE_ABI = 1;

/** Throws, naming the rebuild, unless the dylib at `path` stamps the bridge
 *  ABI this engine speaks: a stale library would otherwise bind (or fail to
 *  bind) symbol by symbol and misbehave at the first calculate. */
function checkBridgeAbi(path: string): void {
  let abi: number;
  try {
    const stamp = dlopen(path, { yore_yoga_bridge_abi: { args: [], returns: "i32" } }).symbols as {
      yore_yoga_bridge_abi(): number;
    };
    abi = stamp.yore_yoga_bridge_abi();
  } catch (error) {
    throw new Error(
      `${path} has no Yoga bridge ABI stamp: rebuild it with scripts/native/scriptc/yoga/build-dylib.mjs`,
      { cause: error },
    );
  }
  if (abi !== YORE_YOGA_BRIDGE_ABI)
    throw new Error(
      `${path} speaks Yoga bridge ABI ${String(abi)}, not ${String(YORE_YOGA_BRIDGE_ABI)}: rebuild it with scripts/native/scriptc/yoga/build-dylib.mjs`,
    );
}

/** The Yoga engine over the dylib at `path` (loaded once per process).
 *  Throws when the library is missing, unloadable or of another bridge ABI. */
export function bunYogaEngine(path: string): LayoutYogaEngine {
  const existing = engines.get(path);
  if (existing) return existing;
  checkBridgeAbi(path);
  const symbols = dlopen(path, descriptors()).symbols as YogaSymbols &
    Record<string, (...args: unknown[]) => unknown>;
  const y: YogaSymbols = symbols;
  const call = (name: string, ...args: unknown[]): void => {
    const fn = symbols[name];
    if (!fn) throw new Error(`Yoga symbol ${name} is not declared`);
    fn(...args);
  };
  type LengthSetters = {
    readonly points: (ptr: NativePointer, v: number) => void;
    readonly percent: (ptr: NativePointer, v: number) => void;
    readonly keywords: Readonly<Record<string, (ptr: NativePointer) => void>>;
  };
  const bindLength = (family: LengthFamily): LengthSetters => {
    const points = symbols[`YGNodeStyleSet${family}`] as
      | ((ptr: NativePointer, v: number) => void)
      | undefined;
    const percent = symbols[`YGNodeStyleSet${family}Percent`] as
      | ((ptr: NativePointer, v: number) => void)
      | undefined;
    if (!points || !percent) throw new Error(`Yoga length symbols for ${family} are not declared`);
    const keywords: Record<string, (ptr: NativePointer) => void> = {};
    for (const [key, suffix] of Object.entries(KEYWORDS)) {
      if (suffix === "Auto" && family.startsWith("M")) continue;
      const symbolName = `YGNodeStyleSet${family}${suffix}`;
      const fn = symbols[symbolName] as ((ptr: NativePointer) => void) | undefined;
      if (!fn) throw new Error(`Yoga symbol ${symbolName} is not declared`);
      keywords[key] = fn;
    }
    return { points, percent, keywords };
  };
  const lengthSetters: Record<LengthFamily, LengthSetters> = {
    Width: bindLength("Width"),
    Height: bindLength("Height"),
    MinWidth: bindLength("MinWidth"),
    MaxWidth: bindLength("MaxWidth"),
    MinHeight: bindLength("MinHeight"),
    MaxHeight: bindLength("MaxHeight"),
    FlexBasis: bindLength("FlexBasis"),
  };
  // One shared immutable Yoga config for every node created by this engine
  // (avoids 5 FFI calls and a C++ config allocation/free per layout box).
  const sharedConfig = y.YGConfigNew();
  if (!sharedConfig) throw new Error("Yoga config allocation failed");
  y.YGConfigSetPointScaleFactor(sharedConfig, 0);
  y.YGConfigSetErrata(sharedConfig, y.YGConfigGetErrata(sharedConfig) & ~16);

  // Yoga traverses a mutable tree synchronously. Measurement may read state
  // but must not mutate/dispose Yoga resources or recursively calculate.
  let calculating = false;
  const assertMutable = (): void => {
    if (calculating) throw new Error("Cannot mutate or re-enter Yoga during measurement");
  };
  const nodes = new Map<number, NativeNode>();
  // One callback for the process; it serves whichever calculate is running.
  let outcome: { failed: boolean; failure: unknown; node: NativeNode | null } | null = null;
  const measure = new JSCallback(
    (ptr, w, wm, h, hm) => {
      const node = nodes.get(ptr ?? 0);
      try {
        const fn = node?.measureFunc();
        if (!node || !fn) throw new Error("Missing measure callback");
        if (wm !== 0 && wm !== 1 && wm !== 2) throw new Error("Bad width mode");
        if (hm !== 0 && hm !== 1 && hm !== 2) throw new Error("Bad height mode");
        const result = fn(w, wm, h, hm);
        y.yore_yoga_measure_width(result.width);
        return result.height;
      } catch (error) {
        if (outcome) {
          outcome.failed = true;
          outcome.failure = error;
          outcome.node = node ?? null;
        }
        y.yore_yoga_measure_abort();
        return 0;
      }
    },
    { args: ["ptr", "f32", "i32", "f32", "i32", "ptr"], returns: "f64" },
  );

  class NativeNode implements LayoutYogaNode {
    #ptr: number;
    #measure: Parameters<LayoutYogaNode["setMeasureFunc"]>[0] = null;
    constructor(ptr: number) {
      this.#ptr = ptr;
      nodes.set(ptr, this);
    }
    measureFunc(): Parameters<LayoutYogaNode["setMeasureFunc"]>[0] {
      return this.#measure;
    }
    isDisposed(): boolean {
      return this.#ptr === 0;
    }
    #live(): number {
      if (this.#ptr === 0) throw new Error("Yoga node disposed");
      return this.#ptr;
    }
    #mutable(): number {
      assertMutable();
      return this.#live();
    }
    #length(family: LengthFamily, v: LengthValue): void {
      const ptr = this.#mutable();
      const setters = lengthSetters[family];
      if (typeof v === "string") {
        const kw = setters.keywords[v];
        if (kw) kw(ptr);
        else setters.percent(ptr, parseFloat(v));
      } else {
        setters.points(ptr, v ?? NaN);
      }
    }
    #tracks(list: TrackList, tracks: LayoutGridTrack[]): void {
      const ptr = this.#mutable();
      call(TRACK_COUNT[list], ptr, tracks.length);
      for (let i = 0; i < tracks.length; i++) {
        const t = tracks[i];
        if (!t) throw new Error("Missing grid track");
        if (t.type === values.GridTrackType.Minmax) {
          if (!t.min || !t.max) throw new Error("Missing minmax breadth");
          if (t.min.pointOffset !== undefined || t.max.pointOffset !== undefined)
            throw new Error("Calculated minmax breadth is unsupported");
          call(
            `YGNodeStyleSetGrid${list}MinMax`,
            ptr,
            i,
            t.min.type,
            t.min.value ?? 0,
            t.max.type,
            t.max.value ?? 0,
          );
        } else if (t.type === values.GridTrackType.Calculated)
          call(`YGNodeStyleSetGrid${list}Calculated`, ptr, i, t.value ?? 0, t.pointOffset ?? 0);
        else call(`YGNodeStyleSetGrid${list}`, ptr, i, t.type, t.value ?? 0);
      }
    }
    dispose(): void {
      if (this.#ptr === 0) return;
      assertMutable();
      const ptr = this.#ptr;
      nodes.delete(ptr);
      this.#measure = null;
      this.#ptr = 0;
      y.YGNodeFree(ptr);
    }
    copyStyle(source: LayoutYogaNode): void {
      if (!(source instanceof NativeNode)) throw new Error("Foreign node");
      y.YGNodeCopyStyle(this.#mutable(), source.#live());
    }
    insertChild(child: LayoutYogaNode, index: number): void {
      if (!(child instanceof NativeNode)) throw new Error("Foreign node");
      y.YGNodeInsertChild(this.#mutable(), child.#live(), index);
    }
    removeChild(child: LayoutYogaNode): void {
      if (!(child instanceof NativeNode)) throw new Error("Foreign node");
      y.YGNodeRemoveChild(this.#mutable(), child.#live());
    }
    isDirty(): boolean {
      return y.YGNodeIsDirty(this.#live());
    }
    markDirty(): void {
      y.YGNodeMarkDirty(this.#mutable());
    }
    hasNewLayout(): boolean {
      return y.YGNodeGetHasNewLayout(this.#live());
    }
    markLayoutSeen(): void {
      y.YGNodeSetHasNewLayout(this.#live(), false);
    }
    setMeasureFunc(callback: Parameters<LayoutYogaNode["setMeasureFunc"]>[0]): void {
      y.yore_yoga_set_measure(this.#mutable(), callback !== null);
      this.#measure = callback;
    }
    calculateLayout(
      width: Parameters<LayoutYogaNode["calculateLayout"]>[0],
      height: Parameters<LayoutYogaNode["calculateLayout"]>[1],
      direction?: Parameters<LayoutYogaNode["calculateLayout"]>[2],
    ): void {
      assertMutable();
      const mine = {
        failed: false,
        failure: undefined as unknown,
        node: null as NativeNode | null,
      };
      outcome = mine;
      let status = 0;
      calculating = true;
      try {
        status = y.yore_yoga_calculate(
          this.#live(),
          typeof width === "number" ? width : NaN,
          typeof height === "number" ? height : NaN,
          direction ?? values.Direction.LTR,
          measure.ptr,
          null,
        );
      } finally {
        calculating = false;
        outcome = null;
      }
      if (mine.failed) {
        if (mine.node !== null) mine.node.markDirty();
        throw mine.failure;
      }
      if (status !== 0) throw new Error("Native Yoga layout failed");
    }
    getComputedLayout(): ReturnType<LayoutYogaNode["getComputedLayout"]> {
      const ptr = this.#live();
      return {
        left: y.YGNodeLayoutGetLeft(ptr),
        top: y.YGNodeLayoutGetTop(ptr),
        right: y.YGNodeLayoutGetRight(ptr),
        bottom: y.YGNodeLayoutGetBottom(ptr),
        width: y.YGNodeLayoutGetWidth(ptr),
        height: y.YGNodeLayoutGetHeight(ptr),
        hadOverflow: y.YGNodeLayoutGetHadOverflow(ptr),
      };
    }
    getComputedBox(): {
      readonly left: number;
      readonly top: number;
      readonly width: number;
      readonly height: number;
    } {
      const ptr = this.#live();
      return {
        left: y.YGNodeLayoutGetLeft(ptr),
        top: y.YGNodeLayoutGetTop(ptr),
        width: y.YGNodeLayoutGetWidth(ptr),
        height: y.YGNodeLayoutGetHeight(ptr),
      };
    }
    getComputedWidth(): number {
      return y.YGNodeLayoutGetWidth(this.#live());
    }
    getComputedHeight(): number {
      return y.YGNodeLayoutGetHeight(this.#live());
    }
    getComputedPadding(edge: Parameters<LayoutYogaNode["getComputedPadding"]>[0]): number {
      return y.YGNodeLayoutGetPadding(this.#live(), edge);
    }
    getComputedBorder(edge: Parameters<LayoutYogaNode["getComputedBorder"]>[0]): number {
      return y.YGNodeLayoutGetBorder(this.#live(), edge);
    }
    setDisplay(v: Parameters<LayoutYogaNode["setDisplay"]>[0]): void {
      y.YGNodeStyleSetDisplay(this.#mutable(), v);
    }
    setFlexDirection(v: Parameters<LayoutYogaNode["setFlexDirection"]>[0]): void {
      y.YGNodeStyleSetFlexDirection(this.#mutable(), v);
    }
    setBoxSizing(v: Parameters<LayoutYogaNode["setBoxSizing"]>[0]): void {
      y.YGNodeStyleSetBoxSizing(this.#mutable(), v);
    }
    setPositionType(v: Parameters<LayoutYogaNode["setPositionType"]>[0]): void {
      y.YGNodeStyleSetPositionType(this.#mutable(), v);
    }
    setFlexWrap(v: Parameters<LayoutYogaNode["setFlexWrap"]>[0]): void {
      y.YGNodeStyleSetFlexWrap(this.#mutable(), v);
    }
    setAlignItems(v: Parameters<LayoutYogaNode["setAlignItems"]>[0]): void {
      y.YGNodeStyleSetAlignItems(this.#mutable(), v);
    }
    setAlignSelf(v: Parameters<LayoutYogaNode["setAlignSelf"]>[0]): void {
      y.YGNodeStyleSetAlignSelf(this.#mutable(), v);
    }
    setAlignContent(v: Parameters<LayoutYogaNode["setAlignContent"]>[0]): void {
      y.YGNodeStyleSetAlignContent(this.#mutable(), v);
    }
    setJustifyContent(v: Parameters<LayoutYogaNode["setJustifyContent"]>[0]): void {
      y.YGNodeStyleSetJustifyContent(this.#mutable(), v);
    }
    setFlexGrow(v: Parameters<LayoutYogaNode["setFlexGrow"]>[0]): void {
      y.YGNodeStyleSetFlexGrow(this.#mutable(), v ?? NaN);
    }
    setFlexShrink(v: Parameters<LayoutYogaNode["setFlexShrink"]>[0]): void {
      y.YGNodeStyleSetFlexShrink(this.#mutable(), v ?? NaN);
    }
    setAspectRatio(v: Parameters<LayoutYogaNode["setAspectRatio"]>[0]): void {
      y.YGNodeStyleSetAspectRatio(this.#mutable(), v ?? NaN);
    }
    setWidth(v: Parameters<LayoutYogaNode["setWidth"]>[0]): void {
      this.#length("Width", v);
    }
    setHeight(v: Parameters<LayoutYogaNode["setHeight"]>[0]): void {
      this.#length("Height", v);
    }
    setMinWidth(v: Parameters<LayoutYogaNode["setMinWidth"]>[0]): void {
      this.#length("MinWidth", v);
    }
    setMaxWidth(v: Parameters<LayoutYogaNode["setMaxWidth"]>[0]): void {
      this.#length("MaxWidth", v);
    }
    setMinHeight(v: Parameters<LayoutYogaNode["setMinHeight"]>[0]): void {
      this.#length("MinHeight", v);
    }
    setMaxHeight(v: Parameters<LayoutYogaNode["setMaxHeight"]>[0]): void {
      this.#length("MaxHeight", v);
    }
    setFlexBasis(v: Parameters<LayoutYogaNode["setFlexBasis"]>[0]): void {
      this.#length("FlexBasis", v);
    }
    setMargin(
      edge: Parameters<LayoutYogaNode["setMargin"]>[0],
      v: Parameters<LayoutYogaNode["setMargin"]>[1],
    ): void {
      const ptr = this.#mutable();
      if (v === "auto") y.YGNodeStyleSetMarginAuto(ptr, edge);
      else if (typeof v === "string") y.YGNodeStyleSetMarginPercent(ptr, edge, parseFloat(v));
      else y.YGNodeStyleSetMargin(ptr, edge, v ?? NaN);
    }
    setPadding(
      edge: Parameters<LayoutYogaNode["setPadding"]>[0],
      v: Parameters<LayoutYogaNode["setPadding"]>[1],
    ): void {
      const ptr = this.#mutable();
      if (typeof v === "string") y.YGNodeStyleSetPaddingPercent(ptr, edge, parseFloat(v));
      else y.YGNodeStyleSetPadding(ptr, edge, v ?? NaN);
    }
    setPosition(
      edge: Parameters<LayoutYogaNode["setPosition"]>[0],
      v: Parameters<LayoutYogaNode["setPosition"]>[1],
    ): void {
      const ptr = this.#mutable();
      if (typeof v === "string") y.YGNodeStyleSetPositionPercent(ptr, edge, parseFloat(v));
      else y.YGNodeStyleSetPosition(ptr, edge, v ?? NaN);
    }
    setPositionAuto(edge: Parameters<LayoutYogaNode["setPositionAuto"]>[0]): void {
      y.YGNodeStyleSetPositionAuto(this.#mutable(), edge);
    }
    setPositionPercent(
      edge: Parameters<LayoutYogaNode["setPositionPercent"]>[0],
      v: number | undefined,
    ): void {
      y.YGNodeStyleSetPositionPercent(this.#mutable(), edge, v ?? NaN);
    }
    setBorder(edge: Parameters<LayoutYogaNode["setBorder"]>[0], v: number | undefined): void {
      y.YGNodeStyleSetBorder(this.#mutable(), edge, v ?? NaN);
    }
    setGap(
      edge: Parameters<LayoutYogaNode["setGap"]>[0],
      v: Parameters<LayoutYogaNode["setGap"]>[1],
    ): ReturnType<LayoutYogaNode["setGap"]> {
      if (typeof v === "string") {
        const n = parseFloat(v);
        y.YGNodeStyleSetGapPercent(this.#mutable(), edge, n);
        return { unit: 2, value: n };
      }
      y.YGNodeStyleSetGap(this.#mutable(), edge, v ?? NaN);
      return { unit: v === undefined ? 0 : 1, value: v ?? NaN };
    }
    setGridAutoFillColumns(width: number | null, flexible?: boolean): void {
      y.YGNodeStyleSetGridAutoFillColumns(this.#mutable(), width ?? NaN, flexible ?? false);
    }
    setGridTemplateColumnsSubgrid(value: boolean): void {
      y.YGNodeStyleSetGridTemplateColumnsSubgrid(this.#mutable(), value);
    }
    setGridColumnEndSpan(span: number): void {
      y.YGNodeStyleSetGridColumnEndSpan(this.#mutable(), span);
    }
    setGridColumnEndAuto(): void {
      y.YGNodeStyleSetGridColumnEndAuto(this.#mutable());
    }
    setGridTemplateColumns(tracks: LayoutGridTrack[]): void {
      this.#tracks("TemplateColumn", tracks);
    }
    setGridTemplateRows(tracks: LayoutGridTrack[]): void {
      this.#tracks("TemplateRow", tracks);
    }
    setGridAutoRows(tracks: LayoutGridTrack[]): void {
      this.#tracks("AutoRow", tracks);
    }
  }

  const engine: LayoutYogaEngine = {
    values,
    create() {
      assertMutable();
      const ptr = y.YGNodeNewWithConfig(sharedConfig);
      if (!ptr) throw new Error("Yoga node allocation failed");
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
          },
        },
      };
    },
  };
  engines.set(path, engine);
  return engine;
}

/** Native Yoga from `library` when it loads, else `fallback` (the wasm
 *  engine). A Bun bundle always carries the library (build-app.ts builds
 *  it), so a missing one, or one that does not load (another bridge ABI, a
 *  broken file), is said once on stderr rather than taking the app down.
 *  `load` is the loader (a test passes its own). */
export function nativeYogaOr(
  library: string,
  fallback: LayoutYogaEngine,
  load: (path: string) => LayoutYogaEngine = bunYogaEngine,
): LayoutYogaEngine {
  if (!existsSync(library)) {
    console.warn(`[yoga] no native Yoga library at ${library}: laying out with wasm Yoga`);
    return fallback;
  }
  try {
    return load(library);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(`[yoga] native Yoga unavailable, laying out with wasm Yoga: ${reason}`);
    return fallback;
  }
}
