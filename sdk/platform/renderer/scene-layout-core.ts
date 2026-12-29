import { requiredValue as checkedInvariant } from "../required-value.ts";
import { checkControlMetrics, checkControlPaint } from "./check-control-defaults.ts";
import { SLIDER_DEFAULTS, sliderIntrinsicSize } from "./slider-defaults.ts";
import { progressDefaults } from "./progress-defaults.ts";
import { paintTransform, type PaintTransform } from "./paint-transform.ts";
import { WINDOW_BODY_VIEWPORT_LAYOUT } from "./frame-defaults.ts";
import { RetainedScene, type SceneNode } from "./retained-scene.ts";
import { EngineLayoutBox, resolveLayoutLength, type LayoutMetrics } from "./yoga-layout-core.ts";
import type { LayoutYogaEngine } from "./yoga-engine.ts";
import { plainClone, plainEqual } from "./plain-equal.ts";
import { nonZeroScrollOffsets, ScrollPlacement } from "./layout-delta.ts";
import { SCROLLBAR_DEFAULTS } from "./scrollbar-defaults.ts";
import { textMeasureTrace } from "./skia-text-measure-debug.ts";
import { debugFlag } from "../perf-debug.ts";
import { layoutVerifyMode, noteLayoutVerify, shadowLayoutFlush } from "./skia-layout-verify.ts";
import {
  NO_SCROLLBAR_GUTTER,
  clientBoxRect,
  paddingBoxRect,
  type ScrollbarGutter,
} from "./box-geometry.ts";
import type {
  ParagraphRangeFormat,
  ParagraphRangeState,
  StyledParagraph,
} from "./skia-paragraph.ts";
import {
  clearedTop,
  floatInsets,
  wrapBands,
  type PlacedFloat,
  type WrapBand,
} from "./float-wrap.ts";
import {
  ICON_LAYOUT_DEFAULTS,
  phoneControlStyle,
  resolveWidgetStyle,
  type WidgetPaintContext,
  widgetPaintContext,
} from "./widget-defaults.ts";
import type {
  ControlState,
  LayoutState,
  PaintState,
  Rect,
  StyledTextState,
  TypographyState,
  WidgetId,
} from "./types.ts";
import type { ClientDecoration, WindowFrameOptions } from "./window-frame-contract.ts";
import type { ThemePalette } from "../theme-palette.ts";
import {
  frameChromeStyle,
  frameRootBase,
  frameRootOverride,
  isFrameChromeKind,
} from "./frame-chrome-style.ts";

/** Layout passes install these entries before walking their descendants. */
function layoutEntry<K, V>(entries: ReadonlyMap<K, V>, id: K): V {
  const entry = entries.get(id);
  if (entry === undefined) throw new Error("Layout pass is missing an installed entry");
  return entry;
}

function layoutTypography(paint: PaintState): TypographyState {
  if (!paint.typography) throw new Error("Layout paint is missing resolved typography");
  return paint.typography;
}

export interface SceneLayoutEnvironment {
  readonly metrics: LayoutMetrics;
  readonly typography: TypographyState;
  /** Renderer-owned presentation between authored widget states. */
  readonly present?: (
    id: WidgetId,
    layout: LayoutState,
    paint: PaintState,
  ) => {
    layout: LayoutState;
    paint: PaintState;
  };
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
    owner?: WidgetId,
  ) => { width: number; height: number };
  /** Native shaping contributions, with the same purity contract as measureText. */
  readonly intrinsicText?: (
    text: string,
    style: TypographyState,
    styled?: StyledTextState | null,
    owner?: WidgetId,
  ) => { minWidth: number; maxWidth: number };
  /** Shape one DOM-style inline formatting context. The paragraph service
   * supplies line breaks and exact child boxes; layout owns widget placement. */
  readonly inlineParagraph?: (
    value: string,
    style: TypographyState,
    width: number,
    styled: StyledParagraph,
    ranges: readonly { start: number; end: number }[],
  ) => InlineParagraphGeometry;
  readonly scrollOffset?: (id: WidgetId) => { left: number; top: number } | undefined;
  /** How big the document of a widget that scrolls inside its capability
   *  (a code editor) is, from the renderer's last draw of it; undefined
   *  until it has been drawn. Its bars are decided from this rather than
   *  from children, which such a widget has none of. */
  readonly scrollExtent?: (id: WidgetId) => { width: number; height: number } | undefined;
  readonly imageSize?: (id: WidgetId) => { width: number; height: number } | undefined;
  readonly interaction?: (id: WidgetId) => WidgetPaintContext;
  readonly frameActive?: boolean;
  /** The guest paints the frame and chrome into its own transparent buffer. */
  readonly frameClientDecorated?: ClientDecoration;
  readonly frameOptions?: Pick<
    WindowFrameOptions,
    "paper" | "dialog" | "mobile" | "mobileClusterSeparator"
  >;
  readonly frameCollapsed?: boolean;
  /** The window's accepted `unsaved` frame state (its close control's mark). */
  readonly frameUnsaved?: boolean;
  /** The window is maximized: its frame has no edge or shadow. */
  readonly frameMaximized?: boolean;
  readonly frameGeometry?: { readonly width: number; readonly height: number };
  /** Private application-window presentation. It changes only realized Yoga
   * input; the retained authored scene remains untouched. */
  readonly windowPresentation?: {
    readonly rootId: WidgetId;
    readonly bodyId: WidgetId;
    readonly expandedWidth: number;
  };
  /** Whether any presentation is animating, asked as each node is styled
   *  (a node styled earlier in the same pass may have just started one).
   *  While none is, `present` returns what it is given for a node whose
   *  style has not changed, so a remembered style is not presented again
   *  (#1991). Absent means it may be animating. */
  readonly motionActive?: () => boolean;
  /** The values `present` reads — the animation clock, the reduced-motion
   * preference, the palette and the colour mode — for a layout that
   * presents in another thread (a layout worker, #1974). */
  readonly presentationValues?: () => {
    readonly now: number;
    readonly reduced: boolean;
    readonly palette: ThemePalette;
    readonly mode: "light" | "dark";
  };
  /**
   * What lets a flush visit only what changed since the last one (#2014),
   * with the scene's own change log: every node whose `interaction` may
   * answer other than at rest (each one not listed answers the same at-rest
   * value it answered last flush), and a plain value that changes whenever
   * `imageSize` or `scrollExtent` may answer differently.
   * Without it, every flush visits every node.
   */
  readonly changes?: SceneLayoutChanges;
}

export interface SceneLayoutChanges {
  readonly unrested: ReadonlySet<WidgetId>;
  /** Every node `imageSize`, `scrollOffset` or `scrollExtent` may answer
   *  for: every other node answers nothing. */
  readonly measuredOutside: ReadonlySet<WidgetId>;
  /** A plain value that changes whenever `imageSize` or `scrollExtent` may
   *  answer otherwise: a flush then visits them (with what changed) and
   *  lays every box out. `scrollOffset` need not be in it: an offset moves
   *  no box (the layout is scroll-free, shifted when read). */
  readonly inputs: unknown;
  /** The part of `inputs` that `scrollExtent` answers from, when the
   *  environment can tell it from `imageSize`'s. Then only a change here lays
   *  every box out (a scroller's bars are decided from its extent, which no
   *  style holds). An image's size is one of its placement's inputs: when
   *  only images changed, the ones whose size differs are placed anew and
   *  the pass lays out what that moved, in place. A grid whose tiles hold
   *  images has one arrive on most frames of a scroll. */
  readonly extents?: unknown;
}

/** One settled pass's per-node results, which a sparse pass updates in place:
 *  each node's style and the subtree flags its children read. */
interface PassResults {
  readonly styles: Map<WidgetId, Omit<LaidOutNode, "rect" | "contentRect" | "transform">>;
  readonly inlineContexts: Set<WidgetId>;
  readonly inlineDescendants: Set<WidgetId>;
  /** `flow` containers met so far this pass: where their flow has got to. */
  readonly flows: Map<WidgetId, FlowCursor>;
  readonly hiddenSubtree: Set<WidgetId>;
  readonly thinScrollbars: Set<WidgetId>;
  readonly scrollbarSizes: Map<WidgetId, number>;
}

/** The flags of a node its children read: they change what a child is. */
function subtreeFlags(pass: PassResults, id: WidgetId): number {
  return (
    (pass.inlineContexts.has(id) ? 1 : 0) |
    (pass.inlineDescendants.has(id) ? 2 : 0) |
    (pass.hiddenSubtree.has(id) ? 4 : 0) |
    (pass.thinScrollbars.has(id) ? 8 : 0) |
    (pass.flows.has(id) ? 16 : 0)
  );
}

/** Nodes waiting for a sparse pass, shallowest first: a node is visited
 *  after every ancestor that may change what it reads. */
class DepthQueue {
  readonly #levels: WidgetId[][] = [];
  /** How far each level has been read. */
  readonly #read: number[] = [];
  readonly #queued = new Set<WidgetId>();
  #depth = 0;
  get size(): number {
    return this.#queued.size;
  }
  push(id: WidgetId, depth: number): void {
    if (this.#queued.has(id)) return;
    this.#queued.add(id);
    (this.#levels[depth] ??= []).push(id);
    if (depth < this.#depth) this.#depth = depth;
  }
  pop(): WidgetId {
    for (;;) {
      const level = this.#levels[this.#depth];
      const at = this.#read[this.#depth] ?? 0;
      if (level && at < level.length) {
        this.#read[this.#depth] = at + 1;
        const id = checkedInvariant(level[at], "required level[at]");
        this.#queued.delete(id);
        return id;
      }
      if (this.#depth >= this.#levels.length) throw new Error("Cannot pop an empty layout queue");
      this.#depth++;
    }
  }
}

/** What painting, hit testing and geometry reads use of a layout: a
 * `SceneLayout`, or the last completed layout of a threaded one. */
export interface LaidOutScene {
  readonly size: number;
  readonly lastFlushPasses: number;
  readonly scrollOffsets?: ReadonlyMap<WidgetId, { readonly left: number; readonly top: number }>;
  has(id: WidgetId): boolean;
  get(id: WidgetId): LaidOutNode;
  windowBodyViewport(id: WidgetId): Rect;
}

export interface LaidOutNode {
  readonly id: WidgetId;
  readonly rect: Rect;
  readonly contentRect: Rect;
  readonly checkRect?: Rect;
  readonly textRect?: Rect;
  readonly textClipRect?: Rect;
  /** One shaped paragraph shared by this plain block's inline descendants. */
  readonly inlineParagraph?: { readonly text: string; readonly styled: StyledParagraph };
  /** The parent paragraph paints this text at its fragmented positions. */
  readonly inlineTextPainted?: boolean;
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
  /** Part of a paper window's frame (FRAME_PAPER). */
  readonly framePaper: boolean;
  /** The room this scroll container's bars take, when it shows any. Layout
   *  decides whether a bar shows; paint and hit tests only follow. */
  readonly scrollbarGutter?: ScrollbarGutter;
}

interface InlineRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface InlineParagraphGeometry {
  readonly height: number;
  readonly ranges: readonly (readonly InlineRect[])[];
  readonly placeholders: readonly InlineRect[];
}

type MeasureCallback = Parameters<EngineLayoutBox["measure"]>[0] & {};
const IDENTITY_PAINT_TRANSFORM: PaintTransform = Object.freeze([1, 0, 0, 1, 0, 0] as const);
/** The box of a node in a hidden subtree, relative to its parent's origin. */
const NO_BOX: Rect = Object.freeze({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 });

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
/** `localStorage["yore.skia.layoutMemoDebug"]="1"`: every flush that
 *  restyles a node logs `[skia-layoutMemo]` with what broke each remembered
 *  style, so a change that restyles more than it touched names the input that
 *  did it (#2014). Off where no storage is bound (a layout worker, a test). */
function layoutMemoDebug(): boolean {
  return debugFlag("yore.skia.layoutMemoDebug");
}

/** Whether a style value contains a `percent` or `fill` length anywhere inside it. */
function hasContainingUnit(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  if (Array.isArray(value)) return value.some(hasContainingUnit);
  const unit = (value as { readonly unit?: unknown }).unit;
  if (unit === "percent" || unit === "fill") return true;
  for (const key in value)
    if (hasContainingUnit((value as Record<string, unknown>)[key])) return true;
  return false;
}

const YOGA_DIMENSION_KEYS: ReadonlySet<string> = new Set([
  "width",
  "height",
  "minWidth",
  "maxWidth",
  "minHeight",
  "maxHeight",
  "basis",
]);
const YOGA_INSET_KEYS: ReadonlySet<string> = new Set(["top", "right", "bottom", "left"]);
const YOGA_TRACK_KEYS: ReadonlySet<string> = new Set(["columnTracks", "rowTracks", "autoRowTrack"]);

/** Whether placing `node` resolves any length against its containing block in
 *  JavaScript (`metrics.containingWidth`/`Height`) rather than letting Yoga
 *  resolve percentages natively in one pass. Plain `fill`/`percent` dimensions,
 *  percentage insets, and grid tracks go straight to Yoga; calculations, margins,
 *  root percentages, typography percentages, and intrinsic-minimum probes read
 *  the containing block in JS and still need a follow-up pass when it changes. */
function styleReadsContainingBlock(
  layout: LayoutState,
  paint: PaintState,
  node: SceneNode,
  isRoot: boolean,
): boolean {
  if (hasContainingUnit(paint)) return true;
  const hasText = (node.state.content.text ?? node.state.content.windowTitleLabel ?? null) !== null;
  const leaf = node.children.length === 0;
  for (const key in layout) {
    const value = (layout as Record<string, unknown>)[key];
    if (typeof value !== "object" || value === null) continue;
    if (YOGA_TRACK_KEYS.has(key)) continue;
    const unit = (value as { readonly unit?: unknown }).unit;
    if (YOGA_DIMENSION_KEYS.has(key) && (unit === "fill" || unit === "percent")) {
      if (isRoot && unit === "percent" && (key === "width" || key === "height")) return true;
      if (hasText && leaf && (key === "width" || key === "maxWidth")) return true;
      if (node.kind === "image" && leaf && !hasText && (key === "minWidth" || key === "minHeight"))
        return true;
      if (!leaf && key === "minHeight") return true;
      continue;
    }
    if (YOGA_INSET_KEYS.has(key) && unit === "percent") continue;
    if (hasContainingUnit(value)) return true;
  }
  return false;
}

/** The first input a remembered placement read that differs now. */
function placedMissReason(before: PlacedStyleDeps, now: PlacedStyleDeps): string {
  for (const key of Object.keys(now) as (keyof PlacedStyleDeps)[]) {
    if (
      (key === "containingWidth" || key === "containingHeight") &&
      !before.readsContaining &&
      !now.readsContaining
    )
      continue;
    const a = before[key],
      b = now[key];
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length || a.some((value, index) => value !== b[index])) return key;
    } else if (!Object.is(a, b)) return key;
  }
  return "none";
}

const NO_BOXES: ReadonlySet<EngineLayoutBox> = new Set();

/** What a structural change did to the tree a layout keeps: the nodes that
 *  joined it or moved to another holder or depth (each with the subtree
 *  under it), and the nodes that left it. */
interface StructureDelta {
  readonly joined: ReadonlySet<WidgetId>;
  readonly left: ReadonlySet<WidgetId>;
  readonly parents: ReadonlySet<WidgetId>;
}
const NO_DELTA: StructureDelta = { joined: new Set(), left: new Set(), parents: new Set() };
const EMPTY_NODE_IDS: ReadonlySet<WidgetId> = new Set();
const NODE_CHANGE_LOG_LIMIT = 64;

function sameBoxes(
  a: readonly EngineLayoutBox[] | undefined,
  b: readonly EngineLayoutBox[],
): boolean {
  return (a ?? []).length === b.length && b.every((box, index) => a?.[index] === box);
}

/** Two containing blocks of one size, as the stability check reads them. */
function sameSize(a: Rect | undefined, b: Rect | undefined): boolean {
  if (!a || !b) return a === b;
  return Math.abs(a.width - b.width) <= 0.001 && Math.abs(a.height - b.height) <= 0.001;
}

export class EngineSceneLayout implements LaidOutScene {
  readonly #engine: LayoutYogaEngine;
  readonly #rootContainingBox: EngineLayoutBox;
  readonly #boxes = new Map<WidgetId, EngineLayoutBox>();
  readonly #windowBodyViewports = new Map<WidgetId, EngineLayoutBox>();
  /** The child list last handed to each box's `children()`. */
  readonly #attached = new Map<EngineLayoutBox, readonly EngineLayoutBox[]>();
  /**
   * Measured leaves: what the leaf measured (compared structurally), plus the
   * current callback. The Yoga node holds a trampoline into this map, so the
   * callback always sees this flush's values without rebinding (and
   * dirtying) the node.
   */
  readonly #measures = new Map<
    WidgetId,
    {
      inputs: unknown;
      callback: MeasureCallback;
      intrinsicMinimum?: number;
      intrinsicWidth?: () => number;
    }
  >();
  #windowBodyViewportRects = new Map<WidgetId, Rect>();
  /** Each `flow` container's lowest float bottom, from the last pass: its
   *  height must reach it (floats are out of Yoga's flow). */
  #floatBottoms = new Map<WidgetId, number>();
  #inlineHeights = new Map<WidgetId, number>();
  #inlineCache = new Map<WidgetId, { inputs: unknown; geometry: InlineParagraphGeometry }>();
  /** Yoga's geometry before inline paragraph projection. A projected child
   * box must not become the containing block of Yoga's next pass. */
  #rawOutput = new Map<WidgetId, LaidOutNode>();
  /** The style each raw output node was laid out from: a node whose style
   *  and boxes are unchanged keeps its laid-out object. */
  #rawStyles = new Map<WidgetId, unknown>();
  /** Where each raw output node's parent placed it. */
  #rawOrigins = new Map<WidgetId, { readonly left: number; readonly top: number }>();
  /** The laid-out nodes as if nothing were scrolled: a scroll moves a
   *  scroller's descendants and lays out nothing, and a read places a node
   *  under its scrolled ancestors (`#placement`). */
  #output = new Map<WidgetId, LaidOutNode>();
  readonly #placement = new ScrollPlacement((id) => {
    const scene = this.#structure?.scene;
    return scene?.has(id) ? scene.get(id).parent : null;
  });
  /** Which bars each `auto` scroll container showed when last laid out:
   *  whether its content overflowed with the bars it had then. */
  #scrollbars = new Map<WidgetId, { vertical: boolean; horizontal: boolean }>();
  /** The containers whose last decision kept a bar only by that rule. */
  readonly #barsHeld = new Set<WidgetId>();
  #disposed = false;
  #passes = 0;
  #styled = 0;
  #geometryRevision = 0;
  #boxRevision = 0;
  #nodeRevision = 0;
  readonly #nodeChanges: Array<{
    readonly revision: number;
    readonly ids: ReadonlySet<WidgetId> | null;
  }> = [];
  /**
   * The style pass, remembered per node (#1991). A node's resolved style is
   * reused while everything it was resolved from is the same: its own state
   * (a new object per patch), its siblings and interaction, and — after
   * presentation — its parent's style (an identity: a reused style keeps its
   * object, so an unchanged subtree costs one comparison a node), the
   * containing block, its scroll bars and its children. What a whole flush
   * shares (metrics, typography, frame state) is compared once a flush and
   * clears both on a change.
   */
  readonly #resolvedStyles = new Map<WidgetId, ResolvedStyleMemo>();
  readonly #placedStyles = new Map<WidgetId, PlacedStyleMemo>();
  /** Whether each node's last placement read its containing block's size (a
   *  percentage or `fill`): only then does a new size there change it. */
  readonly #readsContaining = new Map<WidgetId, boolean>();
  readonly #inlineHugDependents = new Map<WidgetId, Set<WidgetId>>();
  #inlineDependencyVisits = 0;
  #environmentKey: unknown = null;
  /** The scene structure the box tree was last brought up to date with:
   *  its structure revision, and the scene revision its change log is read
   *  from next time. */
  /** The nodes the layout kept last had no box (a hidden subtree). */
  readonly #laidHidden = new Set<WidgetId>();
  #structure: {
    readonly scene: RetainedScene;
    readonly revision: number;
    readonly logged: number;
  } | null = null;
  /** The attached nodes, each with its depth (the root's is 0): a sparse
   *  pass visits by depth, since a node's style reads its ancestors' and
   *  the scene, never a sibling's. */
  readonly #depths = new Map<WidgetId, number>();
  /** The scene child list each attached node's boxes were attached from (an
   *  identity: the scene replaces a list it changes). */
  readonly #childLists = new Map<WidgetId, readonly WidgetId[]>();
  /** The node that holds each attached node. */
  readonly #holders = new Map<WidgetId, WidgetId>();
  /** The attached application windows, whose bodies `#frameBodies` are. */
  readonly #frameWindows = new Set<WidgetId>();
  /** The attached nodes in preorder, once a full pass has asked for them
   *  since the structure last changed. */
  #order: readonly WidgetId[] | null = null;
  #frameBodies = new Set<WidgetId>();
  /** The last settled pass's results: a sparse pass starts from them. */
  #settled: PassResults | null = null;
  /** What the last completed flush laid out from, when the next may visit
   *  only what changed since (#2014). */
  #since: {
    readonly revision: number;
    readonly unrested: ReadonlySet<WidgetId>;
    readonly inputs: unknown;
    readonly extents: unknown;
    readonly measuredOutside: ReadonlySet<WidgetId>;
  } | null = null;
  #visited = 0;
  #laid = 0;
  #layReason = "";
  #layReasons: string[] = [];
  /** Whether flushes time their phases (the flush watch asks,
   *  skia-flush-debug.ts): a clock read a phase otherwise. */
  phaseTiming = false;
  #phases: Map<string, number> | null = null;
  #phaseAt = 0;

  /** Charges the time since the last mark to `phase` (a timed flush only). */
  #mark(phase: string): void {
    const phases = this.#phases;
    if (!phases) return;
    const now = performance.now();
    phases.set(phase, (phases.get(phase) ?? 0) + now - this.#phaseAt);
    this.#phaseAt = now;
  }
  /** Adds `count` to a timed flush's `tally`. */
  #tally(tally: string, count: number): void {
    const phases = this.#phases;
    if (phases) phases.set(tally, (phases.get(tally) ?? 0) + count);
  }
  /** What the last flush spent where, in ms by phase, with its tallies
   *  (`n:` keys: nodes visited, laid out, Yoga boxes read); null unless
   *  `phaseTiming` was on. */
  get lastFlushPhases(): ReadonlyMap<string, number> | null {
    return this.#phases;
  }

  /** Every flush lays the whole scene out with no shortcut: the oracle's
   *  shadow (skia-layout-verify.ts). */
  readonly #exhaustive: boolean;
  #shadow: EngineSceneLayout | null = null;

  constructor(engine: LayoutYogaEngine, options?: { readonly exhaustive?: boolean }) {
    this.#engine = engine;
    this.#rootContainingBox = new EngineLayoutBox(engine);
    this.#exhaustive = options?.exhaustive === true;
  }

  get size(): number {
    return this.#boxes.size;
  }

  /** The faces changed: every text leaf and inline paragraph measures again
   *  on the next flush, though its own inputs did not change. */
  invalidateTextMeasurements(): void {
    if (this.#disposed) throw new Error("Scene layout is disposed");
    for (const entry of this.#measures.values()) entry.inputs = { stale: true };
    this.#inlineCache.clear();
    this.#forgetStyles();
    this.#shadow?.invalidateTextMeasurements();
  }

  #forgetStyles(): void {
    this.#resolvedStyles.clear();
    this.#placedStyles.clear();
    this.#readsContaining.clear();
    this.#inlineHugDependents.clear();
    // Every node styles again: no flush may skip one.
    this.#since = null;
  }

  /** How many passes the last flush took to settle. */
  get lastFlushPasses(): number {
    return this.#passes;
  }
  /** How many node styles the last flush resolved, over all its passes
   *  (the rest it reused): what a change costs, independent of tree size. */
  get lastFlushStyled(): number {
    return this.#styled;
  }
  /** How many nodes the last flush's passes visited, remembered or not: all
   *  of them for a full pass, what changed for a sparse one (#2014). */
  get lastFlushVisited(): number {
    return this.#visited;
  }
  /** How many boxes the last flush's passes laid out (read back from
   *  Yoga or kept), and why its last pass laid out every box rather than
   *  only the restyled ones in place ("in place" when it did not): what a
   *  scroll step costs past the restyle. */
  get lastFlushLay(): {
    readonly laid: number;
    readonly reason: string;
    /** Each pass's reason, in order (`reason` is the last one's). */
    readonly passes: readonly string[];
  } {
    return { laid: this.#laid, reason: this.#layReason, passes: [...this.#layReasons] };
  }
  /** Advances when a flush moves, resizes, transforms, adds or removes a
   *  laid-out box: what resize and visibility observers read. A restyle that
   *  keeps every box where it was (a hover) leaves it (#1991). */
  get geometryRevision(): number {
    return this.#geometryRevision;
  }
  /** Advances when a flush changes any scroll-free box or what a scroll
   *  extent reads of one (overflow, end padding): not on a scroll, which
   *  moves no scroll-free box. */
  get boxRevision(): number {
    return this.#boxRevision;
  }
  /** Advances when a flush changes any scroll-free laid-out node, painted
   *  state included: what a scroll-free paint extent reads. Not on a
   *  scroll. */
  get nodeRevision(): number {
    return this.#nodeRevision;
  }
  /** How far `id`'s boxes move for its scrolled ancestors. */
  scrollShift(id: WidgetId): { dx: number; dy: number } {
    return this.#placement.shift(id);
  }
  /** The nodes whose scroll-free `LaidOutNode` changed since `nodeRevision`,
   *  or null when a full pass ran or the revision fell off the ring buffer. */
  changesSince(revision: number): ReadonlySet<WidgetId> | null {
    if (revision === this.#nodeRevision) return EMPTY_NODE_IDS;
    if (revision > this.#nodeRevision) return null;
    const log = this.#nodeChanges;
    const first = log[0];
    if (!first || first.revision > revision + 1) return null;
    const merged = new Set<WidgetId>();
    let expected = revision + 1;
    for (const entry of log) {
      if (entry.revision < expected) continue;
      if (entry.revision !== expected || entry.ids === null) return null;
      for (const id of entry.ids) merged.add(id);
      expected++;
    }
    return expected === this.#nodeRevision + 1 ? merged : null;
  }

  #recordNodeChanges(ids: ReadonlySet<WidgetId> | null): void {
    this.#nodeRevision++;
    this.#nodeChanges.push({ revision: this.#nodeRevision, ids });
    if (this.#nodeChanges.length > NODE_CHANGE_LOG_LIMIT) this.#nodeChanges.shift();
  }

  /** Whether `id` was laid out by the last flush. */
  has(id: WidgetId): boolean {
    return !this.#disposed && this.#output.has(id);
  }
  get(id: WidgetId): LaidOutNode {
    if (this.#disposed) throw new Error("Scene layout is disposed");
    const output = this.#output.get(id);
    if (!output) throw new Error(`Node ${String(id)} is not laid out`);
    return this.#placement.node(id, output);
  }
  windowBodyViewport(id: WidgetId): Rect {
    return this.#placement.rect(id, this.scrollFreeViewport(id));
  }
  /** The non-zero scroll offsets reads shift by (the last flush's). */
  get scrollOffsets(): ReadonlyMap<WidgetId, { readonly left: number; readonly top: number }> {
    return this.#placement.offsets;
  }
  /** `id` laid out as if nothing were scrolled. */
  scrollFree(id: WidgetId): LaidOutNode {
    if (this.#disposed) throw new Error("Scene layout is disposed");
    const output = this.#output.get(id);
    if (!output) throw new Error(`Node ${String(id)} is not laid out`);
    return output;
  }
  /** The viewport around Window body `id` as if nothing were scrolled. */
  scrollFreeViewport(id: WidgetId): Rect {
    if (this.#disposed) throw new Error("Scene layout is disposed");
    const rect = this.#windowBodyViewportRects.get(id);
    if (!rect) throw new Error(`Node ${String(id)} has no Window body viewport`);
    return rect;
  }

  flush(scene: RetainedScene, environment: SceneLayoutEnvironment): void {
    const mode = this.#exhaustive ? "off" : layoutVerifyMode();
    if (mode === "off") {
      this.#shadow?.dispose();
      this.#shadow = null;
      this.#flushCore(scene, environment);
      return;
    }
    // The oracle: the same flush through a shadow with every shortcut off,
    // then the two compared whole (skia-layout-verify.ts).
    const revisions = [this.#geometryRevision, this.#boxRevision, this.#nodeRevision] as const;
    let failure: { readonly error: unknown } | null = null;
    try {
      this.#flushCore(scene, environment);
    } catch (error) {
      failure = { error };
    }
    const fresh = this.#shadow === null;
    const shadow = (this.#shadow ??= new EngineSceneLayout(this.#engine, { exhaustive: true }));
    const shadowOutput = shadow.#output;
    const shadowViewports = shadow.#windowBodyViewportRects;
    const differences: string[] = [];
    try {
      shadowLayoutFlush(() => {
        shadow.#flushCore(scene, environment);
      });
    } catch (error) {
      if (!failure) differences.push(`the full layout threw: ${String(error)}`);
    }
    if (failure) {
      // Neither has a layout to compare; the next flush starts both over.
      throw failure.error;
    }
    const note = (line: string) => {
      if (differences.length < 32) differences.push(line);
    };
    const describe = (id: WidgetId) =>
      `#${String(id)} ${scene.has(id) ? scene.get(id).kind : "(gone)"}`;
    for (const [id, theirs] of shadow.#output) {
      const ours = this.#output.get(id);
      if (!ours) note(`${describe(id)} is not laid out`);
      else if (!plainEqual(ours, theirs)) {
        const key = (Object.keys(theirs) as (keyof LaidOutNode)[]).find(
          (name) => !plainEqual(ours[name], theirs[name]),
        );
        note(
          `${describe(id)} ${String(key)}: ${JSON.stringify(key ? ours[key] : null)} for ${JSON.stringify(key ? theirs[key] : null)}`,
        );
      }
    }
    for (const id of this.#output.keys())
      if (!shadow.#output.has(id)) note(`${describe(id)} is laid out and should not be`);
    if (!plainEqual([...this.#windowBodyViewportRects], [...shadow.#windowBodyViewportRects])) {
      const ours = new Map(this.#windowBodyViewportRects);
      for (const [id, rect] of shadow.#windowBodyViewportRects)
        if (!plainEqual(ours.get(id), rect))
          note(
            `${describe(id)} viewport: ${JSON.stringify(ours.get(id))} for ${JSON.stringify(rect)}`,
          );
      if (ours.size !== shadow.#windowBodyViewportRects.size) note("viewports differ in number");
    }
    if (!plainEqual([...this.scrollOffsets], [...shadow.scrollOffsets]))
      note("scroll offsets differ");
    // A revision is a cache key: it must have advanced wherever a full
    // layout's answer changed (it may advance more often).
    if (!fresh) {
      let moved =
        shadowOutput.size !== shadow.#output.size ||
        !plainEqual([...shadowViewports], [...shadow.#windowBodyViewportRects]);
      let metrics = moved;
      let changed = moved;
      const logged = this.changesSince(revisions[2]);
      for (const [id, node] of shadow.#output) {
        const old = shadowOutput.get(id);
        if (!old) {
          moved = metrics = changed = true;
          if (logged !== null && !logged.has(id))
            note(`${describe(id)} joined output without appearing in changesSince`);
        } else if (!plainEqual(old, node)) {
          changed = true;
          if (movedBox(old, node)) moved = true;
          if (scrollMetricsDiffer(old, node)) metrics = true;
          if (logged !== null && !logged.has(id))
            note(`${describe(id)} changed output without appearing in changesSince`);
        }
        if (logged === null && moved && metrics) break;
      }
      if (logged !== null) {
        for (const id of shadowOutput.keys())
          if (!shadow.#output.has(id) && !logged.has(id))
            note(`${describe(id)} left output without appearing in changesSince`);
        for (const [id, rect] of shadow.#windowBodyViewportRects)
          if (!plainEqual(shadowViewports.get(id), rect) && !logged.has(id))
            note(`${describe(id)} viewport changed without appearing in changesSince`);
        for (const id of shadowViewports.keys())
          if (!shadow.#windowBodyViewportRects.has(id) && !logged.has(id))
            note(`${describe(id)} viewport left without appearing in changesSince`);
      }
      if (moved && this.#geometryRevision === revisions[0])
        note("boxes moved and the geometry revision did not advance");
      if (metrics && this.#boxRevision === revisions[1])
        note("scroll-free boxes changed and the box revision did not advance");
      if (changed && this.#nodeRevision === revisions[2])
        note("laid-out nodes changed and the node revision did not advance");
    }
    noteLayoutVerify(mode, differences);
  }

  #flushCore(scene: RetainedScene, environment: SceneLayoutEnvironment): void {
    if (this.#disposed) throw new Error("Scene layout is disposed");
    if (this.#exhaustive) this.#forgetStyles();
    this.#phases = this.phaseTiming ? new Map() : null;
    if (this.#phases) this.#phaseAt = performance.now();
    // The box tree mirrors the scene's structure; with no structural patch
    // since the last check there is nothing to compare, nor any node to
    // find (#1991, #2014).
    const structureKnown =
      !this.#exhaustive &&
      this.#structure?.scene === scene &&
      this.#structure.revision === scene.structureRevision;
    // The nodes that joined the tree (or moved in it) and the ones that left
    // since the last layout, for a layout that reads only what changed; null
    // when the whole scene was examined.
    let delta: StructureDelta | null = NO_DELTA;
    if (!structureKnown) {
      // What the scene logged since the structure was last brought up to
      // date names every parent whose child list changed and every node
      // that came or went: only those are examined. Without the log (a
      // first flush, another scene, a log that no longer reaches back), the
      // whole scene is.
      const structure = this.#structure;
      const touched =
        !this.#exhaustive && structure?.scene === scene
          ? scene.changesSince(structure.logged)
          : null;
      this.#structure = null;
      if (touched) delta = this.#restructureTouched(scene, touched);
      else {
        this.#restructureAll(scene);
        delta = null;
      }
      this.#frameBodies = new Set();
      for (const id of this.#frameWindows) {
        const bodies = scene
          .get(id)
          .children.filter(
            (child) => scene.get(child).kind === "window-body" && scene.get(child).parent === id,
          );
        const body = bodies.length === 1 ? bodies[0] : undefined;
        if (body !== undefined) this.#frameBodies.add(body);
      }
    }
    this.#structure = { scene, revision: scene.structureRevision, logged: scene.revision };
    this.#mark("structure order");
    this.#tally(structureKnown ? "n:flushes same structure" : "n:flushes restructured", 1);
    const count = this.#depths.size;
    /** The attached nodes in preorder: what a full pass visits. */
    const order = (): readonly WidgetId[] => {
      if (this.#order) return this.#order;
      const walked: WidgetId[] = [];
      scene.walk((node) => walked.push(node.id));
      if (walked.length !== count) throw new Error("Scene layout lost track of attached nodes");
      this.#mark("structure walk");
      return (this.#order = walked);
    };
    const frameBodies = this.#frameBodies;
    // A scroll lays nothing out: reads shift by the offsets (a resize or
    // visibility observer still hears that boxes moved).
    if (
      this.#placement.scrollTo(
        nonZeroScrollOffsets(
          environment.scrollOffset,
          environment.changes?.measuredOutside ?? order(),
        ),
      )
    )
      this.#geometryRevision++;
    if (!count) {
      if (this.#output.size) this.#recordNodeChanges(null);
      this.#rawOutput.clear();
      this.#rawStyles.clear();
      this.#rawOrigins.clear();
      this.#output.clear();
      this.#placement.forgetAll();
      this.#windowBodyViewportRects.clear();
      this.#settled = null;
      this.#since = null;
      return;
    }
    // A leaf is dirtied only when what it measures changed; Yoga re-measures
    // on its own when only the offered width changes. (Style needs no guard
    // here: `EngineLayoutBox.update` is a no-op for equal input.)
    const measureLeaf = (
      id: WidgetId,
      box: EngineLayoutBox,
      inputs: unknown,
      callback: MeasureCallback,
      intrinsicMinimum?: number,
      intrinsicWidth?: () => number,
    ) => {
      const current = this.#measures.get(id);
      const changed = !current || !plainEqual(current.inputs, inputs);
      // Always take this pass's callback; copy the inputs only when they
      // changed (a kept copy, since callers may mutate state in place).
      this.#measures.set(id, {
        inputs: changed ? plainClone(inputs) : current.inputs,
        callback,
        intrinsicWidth,
        intrinsicMinimum: intrinsicMinimum ?? (changed ? undefined : current.intrinsicMinimum),
      });
      if (!current || !!current.intrinsicWidth !== !!intrinsicWidth) {
        box.measure(
          (...args) => layoutEntry(this.#measures, id).callback(...args),
          intrinsicWidth
            ? () => {
                const measure = layoutEntry(this.#measures, id).intrinsicWidth;
                if (!measure) throw new Error("Intrinsic width measure is no longer available");
                return measure();
              }
            : undefined,
        );
        markYoga(id);
      }
      if (changed) {
        box.invalidateMeasurement();
        markYoga(id);
      }
    };
    // Tracks nodes whose Yoga box inputs, measure callbacks, or descendant
    // structure changed this pass (propagated up to root): an unchanged
    // anchored absolute child under an unchanged positioned parent cannot
    // move in Yoga even when Yoga re-flags all absolute children on turnover.
    let yogaTouched = new Set<WidgetId>();
    const markYoga = (id: WidgetId): void => {
      for (
        let at: WidgetId | null = id;
        at !== null && !yogaTouched.has(at) && scene.has(at);
        at = scene.get(at).parent
      )
        yogaTouched.add(at);
    };
    let previous = this.#rawOutput;
    let previousStyles = this.#rawStyles;
    let previousOrigins = this.#rawOrigins;
    let previousViewports = this.#windowBodyViewportRects;
    // Calculated lengths require a containing block. Recalculate until the
    // resulting boxes stabilize; never quietly accept a still-changing layout.
    let previousFloatBottoms = this.#floatBottoms;
    let previousInlineHeights = this.#inlineHeights;
    // A bar shown in this flush stays shown: a bar that takes width can make
    // content taller, so dropping it again could flip forever.
    const barsShownThisFlush = new Set<string>();
    const paperScrollbars = scene.get(scene.rootId).state.content.windowPaper !== undefined;
    const environmentKey = [
      scene.rootId,
      environment.metrics,
      environment.typography,
      environment.frameActive,
      environment.frameClientDecorated,
      environment.frameOptions,
      environment.frameCollapsed,
      environment.frameUnsaved,
      environment.frameMaximized,
      environment.frameGeometry,
      environment.windowPresentation,
      !!environment.inlineParagraph,
      !!environment.intrinsicText,
      !!environment.present,
      paperScrollbars,
    ];
    if (!plainEqual(environmentKey, this.#environmentKey)) {
      this.#forgetStyles();
      this.#environmentKey = plainClone(environmentKey);
    }
    this.#styled = 0;
    this.#visited = 0;
    this.#laid = 0;
    this.#layReasons = [];
    this.#inlineDependencyVisits = 0;
    const misses = layoutMemoDebug() ? new Map<string, number>() : null;
    const miss = (reason: string) => misses?.set(reason, (misses.get(reason) ?? 0) + 1);
    // A pass may visit only what changed (#2014) when every node it skips
    // would be remembered as it is: nothing animating (a remembered style is
    // presented again while something is), and a settled pass to start from.
    const sparseAllowed = () =>
      this.#settled !== null &&
      // A flow places all its children against one cursor, every pass.
      this.#settled.flows.size === 0 &&
      !(environment.present && environment.motionActive?.() !== false);
    // What changed since the last flush: the scene's log, and every node
    // whose interaction was or is not at rest. A node's parent reads its
    // state and its children read its place among its siblings.
    let seeds: Set<WidgetId> | null = null;
    const since = this.#since;
    this.#since = null;
    const changes = environment.changes;
    // An outside answer (an image's size, a scroll extent) may move boxes
    // since the last flush: then none is laid out in place. A scroll moves
    // none (the layout is scroll-free).
    let moved = true;
    if (since && changes && sparseAllowed()) {
      const sameInputs = plainEqual(since.inputs, changes.inputs);
      moved =
        changes.extents === undefined || since.extents === undefined
          ? !sameInputs
          : !plainEqual(since.extents, changes.extents);
      const touched = scene.changesSince(since.revision);
      if (touched) {
        const found = new Set<WidgetId>();
        const parents = new Set<WidgetId>();
        const attached = (id: WidgetId) => this.#depths.has(id);
        for (const id of touched) {
          if (!attached(id)) continue;
          found.add(id);
          const node = scene.get(id);
          if (node.parent !== null) {
            found.add(node.parent);
            parents.add(node.parent);
          }
          // Its children read its style, which the pass follows as it goes,
          // and their place among their siblings: only a child that is new,
          // that became or stopped being first or last, or whose placement
          // read its siblings (`hugsThrough`: the row's only grower) places
          // anew (a windowed list keeps most of its rows when rows turn over).
          const children = node.children;
          for (let index = 0; index < children.length; index++) {
            const child = checkedInvariant(children[index], "required children[index]");
            const remembered = this.#resolvedStyles.get(child);
            if (
              !remembered ||
              this.#placedStyles.get(child)?.deps.hugsThrough !== undefined ||
              remembered.firstSibling !== (index === 0) ||
              remembered.lastSibling !== (index === children.length - 1)
            )
              found.add(child);
          }
        }
        // A sibling whose placement read its row's other children
        // (`hugsThrough`: whether it is the only grower) reads a changed one.
        for (const parent of parents)
          for (const sibling of scene.get(parent).children)
            if (this.#placedStyles.get(sibling)?.deps.hugsThrough !== undefined) found.add(sibling);
        // A node not at rest now or last time is visited only if its answer
        // changed: a hover keeps every sibling's parentHovered as it was.
        const interactionChanged = (id: WidgetId) => {
          if (found.has(id) || !attached(id)) return;
          const remembered = this.#resolvedStyles.get(id);
          if (
            !remembered ||
            !sameInteraction(remembered.interaction, environment.interaction?.(id))
          )
            found.add(id);
        };
        // Only a node the environment measures from outside, now or last
        // flush, may answer otherwise when the inputs change: visit those,
        // not the tree (an image that loads restyles itself, not every tile
        // beside it).
        if (!sameInputs)
          for (const set of [since.measuredOutside, changes.measuredOutside])
            for (const id of set) if (attached(id)) found.add(id);
        for (const id of since.unrested) interactionChanged(id);
        for (const id of changes.unrested) interactionChanged(id);
        seeds = found;
      }
    }
    this.#mark("seeds");
    this.#tally("n:nodes", count);
    let previousProjected = this.#output;
    let movedInPlace = false;
    let metricsInPlace = false;
    let wroteInPlace = false;
    try {
      for (let pass = 0; pass < 8; pass++) {
        this.#passes = pass + 1;
        yogaTouched = new Set<WidgetId>();
        if (pass === 0 && delta) {
          for (const id of delta.joined) markYoga(id);
          for (const id of delta.parents) markYoga(id);
        }
        const sparse = !this.#exhaustive && seeds !== null && sparseAllowed();
        const settled = this.#settled;
        if (sparse && settled === null) throw new Error("Sparse layout requires a settled pass");
        const results: PassResults =
          sparse && settled !== null
            ? settled
            : {
                styles: new Map(),
                inlineContexts: new Set(),
                inlineDescendants: new Set(),
                flows: new Map(),
                hiddenSubtree: new Set(),
                thinScrollbars: new Set(),
                scrollbarSizes: new Map(),
              };
        const {
          styles,
          inlineContexts,
          inlineDescendants,
          flows,
          hiddenSubtree,
          thinScrollbars,
          scrollbarSizes,
        } = results;
        // Flow containers read previous positions: they keep the whole-rect
        // comparison when this pass checks whether it is settled.
        let readsFlow = flows.size > 0;
        const place = (id: WidgetId): void => {
          this.#visited++;
          const node = scene.get(id);
          const withinInline =
            node.parent !== null &&
            (inlineContexts.has(node.parent) || inlineDescendants.has(node.parent));
          if (withinInline) inlineDescendants.add(id);
          const parentStyle = node.parent === null ? undefined : styles.get(node.parent);
          const parentBounds =
            node.kind === "window-body"
              ? previousViewports.get(id)
              : node.parent === null
                ? undefined
                : previous.get(node.parent)?.contentRect;
          const containingWidth = parentBounds?.width ?? environment.metrics.containingWidth;
          const containingHeight = parentBounds?.height ?? environment.metrics.containingHeight;
          const interaction = environment.interaction?.(id);
          const parentChildren = node.parent === null ? null : scene.get(node.parent).children;
          const firstSibling = parentChildren === null || parentChildren[0] === id;
          const lastSibling =
            parentChildren === null || parentChildren[parentChildren.length - 1] === id;
          const iconChild =
            node.state.paint.recipe === "tool-button" &&
            node.children.some((child) => {
              const candidate = scene.get(child);
              return candidate.kind === "icon" && Boolean(candidate.state.content.icon);
            });
          const remembered = this.#resolvedStyles.get(id);
          let resolved: { layout: LayoutState; paint: PaintState };
          const relationsMatch =
            remembered !== undefined &&
            remembered.firstSibling === firstSibling &&
            remembered.lastSibling === lastSibling &&
            remembered.iconChild === iconChild &&
            sameInteraction(remembered.interaction, interaction);
          const resolvedHit = relationsMatch && sameLayoutState(remembered.state, node.state);
          const plainRecipe = (recipe: PaintState["recipe"]) =>
            recipe === undefined || recipe === "plain";
          const plainBoxEligible =
            !resolvedHit &&
            relationsMatch &&
            node.kind === "box" &&
            id !== scene.rootId &&
            sameLayoutSemantics(remembered.state.semantics, node.state.semantics) &&
            node.state.control === remembered.state.control &&
            node.state.interactions === remembered.state.interactions &&
            sameLayoutContent(remembered.state.content, node.state.content) &&
            node.state.content.text === undefined &&
            node.state.content.windowTitleLabel === undefined &&
            plainRecipe(node.state.paint.recipe) &&
            node.state.paint.recipe === remembered.state.paint.recipe &&
            node.state.paint.states === undefined &&
            remembered.state.paint.states === undefined &&
            (!environment.present || environment.motionActive?.() === false) &&
            (!environment.windowPresentation ||
              (environment.windowPresentation.rootId !== id &&
                environment.windowPresentation.bodyId !== id)) &&
            !this.#windowBodyViewports.has(id);
          const fastPxMove =
            plainBoxEligible &&
            node.state.paint === remembered.state.paint &&
            remembered.layout.left === remembered.state.layout.left &&
            remembered.layout.top === remembered.state.layout.top &&
            isPxPositionOnlyChange(remembered.state.layout, node.state.layout);
          const fastMaskOnly =
            plainBoxEligible &&
            !fastPxMove &&
            node.state.layout === remembered.state.layout &&
            isMaskImageOnlyPaintChange(remembered.state.paint, node.state.paint);
          if (resolvedHit) resolved = { layout: remembered.layout, paint: remembered.paint };
          else if (fastPxMove) {
            const nextLayout: LayoutState = {
              ...remembered.layout,
              ...(node.state.layout.left !== undefined ? { left: node.state.layout.left } : {}),
              ...(node.state.layout.top !== undefined ? { top: node.state.layout.top } : {}),
            };
            resolved = { layout: nextLayout, paint: remembered.paint };
            this.#resolvedStyles.set(id, {
              ...remembered,
              state: node.state,
              layout: resolved.layout,
            });
          } else if (fastMaskOnly) {
            const nextPaint: PaintState = {
              ...remembered.paint,
              maskImage: node.state.paint.maskImage,
            };
            resolved = { layout: remembered.layout, paint: nextPaint };
            this.#resolvedStyles.set(id, {
              ...remembered,
              state: node.state,
              paint: resolved.paint,
            });
          } else {
            if (misses)
              miss(
                !remembered
                  ? "resolve:new"
                  : remembered.state !== node.state
                    ? "resolve:state"
                    : remembered.iconChild !== iconChild
                      ? "resolve:iconChild"
                      : remembered.firstSibling !== firstSibling ||
                          remembered.lastSibling !== lastSibling
                        ? "resolve:siblings"
                        : "resolve:interaction",
              );
            const bareCheck =
              (node.kind === "checkbox" || node.kind === "radio") &&
              node.state.content.text === undefined;
            const frameEnv =
              node.kind === "application-window"
                ? {
                    options: environment.frameOptions ?? {},
                    active: environment.frameActive,
                    unsaved: environment.frameUnsaved ?? false,
                    clientDecorated: environment.frameClientDecorated ?? false,
                    maximized: environment.frameMaximized ?? false,
                    separator: environment.frameOptions?.mobile
                      ? environment.frameOptions.mobileClusterSeparator
                      : null,
                  }
                : null;
            const mobile = environment.frameOptions?.mobile === true;
            const checkMetrics = checkControlMetrics(mobile);
            const frame: { layout: LayoutState; paint: PaintState } | undefined = frameEnv
              ? frameRootBase(frameEnv)
              : bareCheck
                ? {
                    layout: {
                      width: { unit: "px" as const, value: checkMetrics.size },
                      height: { unit: "px" as const, value: checkMetrics.size },
                      grow: 0,
                      shrink: 0,
                    },
                    paint: {
                      ...checkControlPaint(
                        node.state.control.checked ?? false,
                        node.state.control.enabled !== false,
                      ),
                      ...(node.kind === "radio" ? { radius: checkMetrics.size / 2 } : {}),
                    },
                  }
                : node.kind === "slider"
                  ? {
                      layout: sliderLayout(
                        node.state.control.orientation,
                        node.state.control.marks,
                        mobile,
                      ),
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
            resolved = resolveWidgetStyle(
              node.state.layout,
              node.state.paint,
              widgetPaintContext(
                node.kind,
                node.state,
                { firstSibling, lastSibling, iconChild },
                interaction,
              ),
              frame,
            );
            if (mobile)
              resolved = phoneControlStyle(
                node.kind,
                resolved,
                {
                  layout: node.state.layout,
                  paint: node.state.paint,
                },
                {
                  compoundCheckControl:
                    (node.kind === "checkbox" || node.kind === "radio") && !bareCheck,
                },
              );
            if (frameEnv) resolved.paint = { ...resolved.paint, ...frameRootOverride(frameEnv) };
            // An equal result keeps the remembered objects, so what follows can
            // compare them by identity.
            if (
              remembered &&
              plainEqual(remembered.layout, resolved.layout) &&
              plainEqual(remembered.paint, resolved.paint)
            )
              resolved = { layout: remembered.layout, paint: remembered.paint };
            this.#resolvedStyles.set(id, {
              state: node.state,
              firstSibling,
              lastSibling,
              iconChild,
              // A frozen value is kept as is: an environment's shared value
              // then compares by identity next time.
              interaction:
                interaction && !Object.isFrozen(interaction) ? { ...interaction } : interaction,
              layout: resolved.layout,
              paint: resolved.paint,
            });
          }
          // An unchanged style with nothing animating presents as itself.
          if (
            environment.present &&
            !((resolvedHit || fastPxMove || fastMaskOnly) && environment.motionActive?.() === false)
          )
            resolved = environment.present(id, resolved.layout, resolved.paint);
          // Placement, remembered: a flow's children are placed one by one
          // against the flow's cursor, so a flow and its children never are.
          const grandparent = node.parent === null ? null : scene.get(node.parent).parent;
          const grandparentLayout =
            grandparent === null ? undefined : styles.get(grandparent)?.layout;
          const shown = this.#scrollbars.get(id);
          const imageSize = node.kind === "image" ? environment.imageSize?.(id) : undefined;
          const remembers =
            resolved.layout.mode !== "flow" && (node.parent === null || !flows.has(node.parent));
          const placed = remembers ? this.#placedStyles.get(id) : undefined;
          const contextDepsMatch = (memo: PlacedStyleMemo): boolean =>
            sameParentLayout(memo.deps.parentLayout, parentStyle?.layout) &&
            sameInheritedPaint(memo.deps.parentPaint, parentStyle?.paint) &&
            sameParentLayout(memo.deps.grandparentLayout, grandparentLayout) &&
            memo.deps.withinInline === withinInline &&
            memo.deps.parentInline === (node.parent !== null && inlineContexts.has(node.parent)) &&
            memo.deps.parentHidden === (node.parent !== null && hiddenSubtree.has(node.parent)) &&
            memo.deps.parentThin === (node.parent !== null && thinScrollbars.has(node.parent)) &&
            Object.is(memo.deps.inlineHeight, previousInlineHeights.get(id)) &&
            memo.deps.barV === shown?.vertical &&
            memo.deps.barH === shown?.horizontal &&
            (!memo.deps.readsContaining ||
              (Object.is(memo.deps.containingWidth, containingWidth) &&
                Object.is(memo.deps.containingHeight, containingHeight))) &&
            memo.deps.hovered === interaction?.hovered &&
            memo.deps.pressed === interaction?.pressed &&
            memo.deps.focusVisible === interaction?.focusVisible &&
            memo.deps.frameBody === frameBodies.has(id) &&
            Object.is(memo.deps.imageWidth, imageSize?.width) &&
            Object.is(memo.deps.imageHeight, imageSize?.height) &&
            sameChildState(scene, node.children, memo.deps) &&
            (memo.deps.inlineHug === undefined ||
              plainEqual(
                memo.deps.inlineHug,
                this.#inlineHugDecision(scene, styles, id, resolved.layout),
              )) &&
            (memo.deps.hugsThrough === undefined ||
              (node.parent !== null &&
                memo.deps.hugsThrough === this.#hugsThrough(scene, styles, id, node.parent)));
          if (
            fastPxMove &&
            placed &&
            placed.item.layout.left === placed.deps.layout.left &&
            placed.item.layout.top === placed.deps.layout.top &&
            !placed.hidden &&
            !placed.inlineContext &&
            placed.scrollbarSize === undefined &&
            !withinInline &&
            contextDepsMatch(placed)
          ) {
            if (placed.thin) thinScrollbars.add(id);
            const nextItemLayout: LayoutState =
              placed.item.layout === placed.deps.layout
                ? resolved.layout
                : {
                    ...placed.item.layout,
                    ...(resolved.layout.left !== undefined ? { left: resolved.layout.left } : {}),
                    ...(resolved.layout.top !== undefined ? { top: resolved.layout.top } : {}),
                  };
            const nextItem = { ...placed.item, layout: nextItemLayout };
            styles.set(id, nextItem);
            this.#readsContaining.set(id, placed.deps.readsContaining);
            const baseMetrics =
              containingWidth === environment.metrics.containingWidth &&
              containingHeight === environment.metrics.containingHeight
                ? environment.metrics
                : { ...environment.metrics, containingWidth, containingHeight };
            const fontSize = placed.item.paint.typography?.size;
            const metricsWithFont =
              typeof fontSize === "number" && fontSize !== baseMetrics.fontSize
                ? { ...baseMetrics, fontSize }
                : baseMetrics;
            if (
              layoutEntry(this.#boxes, id).update(
                nextItemLayout,
                placed.item.paint,
                metricsWithFont,
                NO_SCROLLBAR_GUTTER,
              )
            )
              markYoga(id);
            this.#placedStyles.set(id, {
              ...placed,
              deps: {
                ...placed.deps,
                layout: resolved.layout,
                state: node.state,
                parentLayout: parentStyle?.layout,
                parentPaint: parentStyle?.paint,
                grandparentLayout,
              },
              item: nextItem,
            });
            return;
          }
          if (
            fastMaskOnly &&
            placed &&
            !placed.hidden &&
            !placed.inlineContext &&
            placed.scrollbarSize === undefined &&
            !withinInline &&
            contextDepsMatch(placed)
          ) {
            if (placed.thin) thinScrollbars.add(id);
            const nextPaint = { ...placed.item.paint, maskImage: resolved.paint.maskImage };
            const nextItem = { ...placed.item, paint: nextPaint };
            styles.set(id, nextItem);
            this.#readsContaining.set(id, placed.deps.readsContaining);
            this.#placedStyles.set(id, {
              ...placed,
              deps: {
                ...placed.deps,
                paint: resolved.paint,
                state: node.state,
                parentLayout: parentStyle?.layout,
                parentPaint: parentStyle?.paint,
                grandparentLayout,
              },
              item: nextItem,
            });
            return;
          }
          const readsContaining =
            placed &&
            placed.deps.layout === resolved.layout &&
            placed.deps.paint === resolved.paint &&
            sameLayoutState(placed.deps.state, node.state) &&
            (placed.deps.children.length === 0) === (node.children.length === 0)
              ? placed.deps.readsContaining
              : styleReadsContainingBlock(
                  resolved.layout,
                  resolved.paint,
                  node,
                  id === scene.rootId,
                );
          this.#readsContaining.set(id, readsContaining);
          if (
            placed &&
            placed.deps.layout === resolved.layout &&
            placed.deps.paint === resolved.paint &&
            sameLayoutState(placed.deps.state, node.state) &&
            contextDepsMatch(placed)
          ) {
            if (placed.inlineContext) inlineContexts.add(id);
            if (placed.hidden) hiddenSubtree.add(id);
            if (placed.thin) thinScrollbars.add(id);
            if (placed.scrollbarSize !== undefined) scrollbarSizes.set(id, placed.scrollbarSize);
            styles.set(id, placed.item);
            const viewport = this.#windowBodyViewports.get(id);
            if (
              viewport?.update(
                {
                  ...(frameBodies.has(id) ? WINDOW_BODY_VIEWPORT_LAYOUT : {}),
                  ...(environment.windowPresentation?.bodyId === id ? { hidden: true } : {}),
                },
                {},
                { ...environment.metrics, containingWidth, containingHeight },
              )
            )
              markYoga(id);
            // Its leaf measure stands: the inputs are the same, and a measurer
            // answers the same for the same inputs (SceneLayoutEnvironment), so
            // the callback of the flush that measured it is still right. A
            // measurer that changes (new fonts, a worker's replaced SkiaText)
            // comes with `invalidateTextMeasurements`, which forgets these
            // remembered styles, so no stale callback outlives it.
            return;
          }
          this.#styled++;
          // Set when the content-basis rule below hugs through containers.
          let hugsThrough: boolean | undefined;
          let inlineHug: InlineHugDecision | undefined;
          const readsChildStates =
            node.children.length > 0 &&
            (resolved.layout.mode === undefined ||
              resolved.layout.mode === "block" ||
              resolved.layout.mode === "stack") &&
            !withinInline &&
            !node.state.content.text;
          const placedDeps: PlacedStyleDeps | null = remembers
            ? {
                layout: resolved.layout,
                paint: resolved.paint,
                state: node.state,
                children: node.children,
                childStates: readsChildStates
                  ? node.children.map((child) => scene.get(child).state)
                  : null,
                childChildren: readsChildStates
                  ? node.children.map((child) => scene.get(child).children)
                  : null,
                parentLayout: parentStyle?.layout,
                parentPaint: parentStyle?.paint,
                grandparentLayout:
                  grandparent === null ? undefined : styles.get(grandparent)?.layout,
                withinInline,
                parentInline: node.parent !== null && inlineContexts.has(node.parent),
                parentHidden: node.parent !== null && hiddenSubtree.has(node.parent),
                parentThin: node.parent !== null && thinScrollbars.has(node.parent),
                inlineHeight: previousInlineHeights.get(id),
                barV: shown?.vertical,
                barH: shown?.horizontal,
                readsContaining,
                containingWidth,
                containingHeight,
                hovered: interaction?.hovered,
                pressed: interaction?.pressed,
                focusVisible: interaction?.focusVisible,
                frameBody: frameBodies.has(id),
                imageWidth: imageSize?.width,
                imageHeight: imageSize?.height,
              }
            : null;
          if (misses)
            miss(
              !placedDeps
                ? "place:flow"
                : !placed
                  ? "place:new"
                  : `place:${placedMissReason(placed.deps, placedDeps)}`,
            );
          const metrics =
            containingWidth === environment.metrics.containingWidth &&
            containingHeight === environment.metrics.containingHeight
              ? environment.metrics
              : { ...environment.metrics, containingWidth, containingHeight };
          let measureSpec: MeasureSpec | null = null;
          // DOM block boxes establish an inline formatting context when their
          // children are inline elements. Yoga defaults to a column and would
          // stack those runs vertically (chat transcripts expose this clearly).
          // Shape text runs as one paragraph so words can wrap between inline
          // widgets. A row handles inline children without text; authored flex,
          // grid and flow layouts keep their own placement. A lone text leaf has
          // nothing to wrap between, so it keeps its own measure: an inline
          // context's children are positioned out of flow, which would leave a
          // box that hugs its content (a toast) with no intrinsic width.
          const soleTextLeaf =
            node.children.length === 1 &&
            scene.get(checkedInvariant(node.children[0], "required node.children[0]")).kind ===
              "text" &&
            scene.get(checkedInvariant(node.children[0], "required node.children[0]")).children
              .length === 0;
          if (
            (resolved.layout.mode === undefined ||
              resolved.layout.mode === "block" ||
              resolved.layout.mode === "stack") &&
            !withinInline &&
            !node.state.content.text &&
            node.children.length > 0 &&
            !soleTextLeaf &&
            node.children.every((child) => inlineFormattingChild(scene.get(child)))
          ) {
            const shapesText =
              environment.inlineParagraph &&
              node.children.some((child) => scene.get(child).kind === "text");
            if (shapesText) inlineHug = this.#inlineHugDecision(scene, styles, id, resolved.layout);
            if (
              shapesText &&
              // A content-sized inline group still needs its descendants'
              // intrinsic contribution. Taking them out of flow would make
              // the group zero-sized before paragraph projection can run.
              // Keep the existing in-flow row realization for this case.
              inlineHug?.value === false
            ) {
              inlineContexts.add(id);
              const height = previousInlineHeights.get(id);
              if (height !== undefined && resolved.layout.height === undefined) {
                const border = resolved.paint.border?.width ?? 0;
                const edge =
                  (resolved.layout.paddingTop ?? resolved.layout.padding?.top ?? 0) +
                  (resolved.layout.paddingBottom ?? resolved.layout.padding?.bottom ?? 0) +
                  (resolved.paint.borderTop?.width ?? border) +
                  (resolved.paint.borderBottom?.width ?? border);
                const prior = resolved.layout.minHeight;
                const minimum =
                  prior === undefined || prior.unit === "auto"
                    ? 0
                    : resolveLayoutLength(prior, metrics, "y");
                resolved.layout = {
                  ...resolved.layout,
                  minHeight: { unit: "px", value: Math.max(minimum, height + edge) },
                };
              }
            } else {
              resolved.layout = {
                ...resolved.layout,
                mode: "row",
                wrap: true,
                align: resolved.layout.align ?? "baseline",
              };
              // An inline formatting context includes its font's line box even
              // when its only visible child is a smaller icon or image.
              if (resolved.layout.height === undefined) {
                const typography = {
                  ...(parentStyle?.paint.typography ?? environment.typography),
                  ...resolved.paint.typography,
                };
                const lineHeight = typography.lineHeight;
                const pixels =
                  typeof lineHeight === "object" && lineHeight.unit === "px"
                    ? lineHeight.value
                    : typeof lineHeight === "number" && typeof typography.size === "number"
                      ? lineHeight * typography.size
                      : 0;
                if (pixels > 0) {
                  const layout = resolved.layout;
                  const edge =
                    (layout.paddingTop ?? layout.padding?.top ?? 0) +
                    (layout.paddingBottom ?? layout.padding?.bottom ?? 0) +
                    (resolved.paint.borderTop?.width ?? resolved.paint.border?.width ?? 0) +
                    (resolved.paint.borderBottom?.width ?? resolved.paint.border?.width ?? 0);
                  const minimum = layout.minHeight;
                  const prior =
                    minimum && minimum.unit !== "auto"
                      ? resolveLayoutLength(minimum, metrics, "y")
                      : 0;
                  resolved.layout = {
                    ...layout,
                    minHeight: { unit: "px", value: Math.max(prior, pixels + edge) },
                  };
                }
              }
            }
          }
          if (node.parent !== null && inlineContexts.has(node.parent))
            resolved.layout = { ...resolved.layout, position: "absolute" };
          else if (
            parentStyle &&
            !withinInline &&
            (parentStyle.layout.mode === undefined ||
              parentStyle.layout.mode === "block" ||
              parentStyle.layout.mode === "stack") &&
            (resolved.layout.alignSelf === undefined || resolved.layout.alignSelf === "auto") &&
            inlineFormattingChild(node)
          ) {
            // An inline-level box in a DOM block sits on a line box: it is as
            // wide as its content (an unwrapped run past the block's edge
            // overflows it) and placed by the block's text alignment. Yoga's
            // column would stretch it to the block's width instead, so a
            // marquee's strip measured as fitting and never scrolled (Amp).
            const textAlign = parentStyle.paint.typography?.align;
            resolved.layout = {
              ...resolved.layout,
              alignSelf:
                textAlign === "center" ? "center" : textAlign === "right" ? "end" : "start",
            };
          }
          if (isFrameChromeKind(node.kind)) {
            const chrome = frameChromeStyle(
              node.kind,
              resolved,
              {
                options: environment.frameOptions ?? {},
                active: environment.frameActive,
                unsaved: environment.frameUnsaved ?? false,
                clientDecorated: environment.frameClientDecorated ?? false,
                maximized: environment.frameMaximized ?? false,
                collapsed: environment.frameCollapsed ?? false,
              },
              interaction?.pressed ?? false,
            );
            resolved.layout = chrome.layout;
            resolved.paint = chrome.paint;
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
          if (
            resolved.paint.scrollbars === "thin" ||
            (node.parent !== null && thinScrollbars.has(node.parent))
          )
            thinScrollbars.add(id);
          let gutter = NO_SCROLLBAR_GUTTER;
          // A code editor scrolls its document itself whatever the widget's
          // own overflow says (the DOM's CodeMirror scroller is always
          // `auto`), so its viewport takes bars like any scroll container.
          // So does a terminal, through its history (the DOM's scrollback
          // viewport is `overflow-y: scroll`).
          const scrollsDocument = node.kind === "code-editor" || node.kind === "terminal-surface";
          const scrollsX =
            scrollsDocument ||
            resolved.layout.overflowX === "auto" ||
            resolved.layout.overflowX === "scroll";
          const scrollsY =
            scrollsDocument ||
            resolved.layout.overflowY === "auto" ||
            resolved.layout.overflowY === "scroll";
          if (
            (scrollsX || scrollsY) &&
            resolved.paint.scrollbar !== "none" &&
            !hiddenSubtree.has(id)
          ) {
            const size = environment.frameOptions?.mobile
              ? SCROLLBAR_DEFAULTS.mobileSize
              : paperScrollbars
                ? SCROLLBAR_DEFAULTS.paper.size
                : resolved.paint.scrollbar === "thin" || thinScrollbars.has(id)
                  ? SCROLLBAR_DEFAULTS.thinSize
                  : SCROLLBAR_DEFAULTS.size;
            scrollbarSizes.set(id, size);
            const shown = this.#scrollbars.get(id);
            gutter = {
              right: scrollsY && shown?.vertical ? size : 0,
              bottom: scrollsX && shown?.horizontal ? size : 0,
            };
          }
          const inherited = parentStyle?.paint.typography ?? environment.typography;
          const authoredTypography = resolved.paint.typography;
          let hasAuthoredTypography = false;
          if (authoredTypography) {
            for (const _ in authoredTypography) {
              hasAuthoredTypography = true;
              break;
            }
          }
          let fontSize: number;
          let resolvedTypography: TypographyState;
          if (
            !hasAuthoredTypography &&
            typeof inherited.size === "number" &&
            typeof inherited.letterSpacing === "number"
          ) {
            fontSize = inherited.size;
            resolvedTypography = inherited;
          } else {
            const typography: TypographyState = hasAuthoredTypography
              ? { ...inherited, ...authoredTypography }
              : inherited;
            const size = typography.size;
            const resolvedSize =
              size === "inherit" || size === undefined
                ? inherited.size
                : typeof size === "number"
                  ? size
                  : resolveLayoutLength(size, metrics, "x");
            if (typeof resolvedSize !== "number")
              throw new Error("Scene requires a resolved inherited font size");
            fontSize = resolvedSize;
            const authoredSpacing = authoredTypography?.letterSpacing;
            const inheritedSpacing =
              typeof inherited.letterSpacing === "number" && typeof inherited.size === "number"
                ? (inherited.letterSpacing * inherited.size) / fontSize
                : 0;
            resolvedTypography = {
              ...typography,
              size: fontSize,
              letterSpacing:
                authoredSpacing === undefined || authoredSpacing === "inherit"
                  ? inheritedSpacing
                  : authoredSpacing,
            };
          }
          const paint: PaintState & { typography: TypographyState } = {
            ...resolved.paint,
            foreground: resolved.paint.foreground ?? parentStyle?.paint.foreground,
            typography: resolvedTypography,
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
              if (!Number.isFinite(resolved))
                throw new Error("Resolved root length must be finite");
              return { unit: "px" as const, value: resolved };
            };
            resolved.layout = {
              ...resolved.layout,
              width: rootLength(resolved.layout.width, "x"),
              height: rootLength(resolved.layout.height, "y"),
            };
          }
          const metricsWithFont =
            fontSize === metrics.fontSize ? metrics : { ...metrics, fontSize };
          const inFlow =
            resolved.layout.mode === "flow" || (node.parent !== null && flows.has(node.parent));
          if (inFlow) readsFlow = true;
          const textWrap = inFlow
            ? this.#placeInFlow(
                id,
                node,
                resolved,
                flows,
                previous,
                previousFloatBottoms,
                environment,
                metricsWithFont,
                text,
                paint,
              )
            : undefined;
          const checkMetrics = checkControlMetrics(environment.frameOptions?.mobile === true);
          const lead =
            node.kind === "checkbox" || node.kind === "radio"
              ? checkMetrics.size + (resolved.layout.gap ?? checkMetrics.gap)
              : 0;
          const styled = node.state.content.styledText ?? null;
          const textInputs =
            text !== null && !node.children.length
              ? ["text", text, paint.typography, lead, styled, textWrap ?? null]
              : null;
          // A row that sizes to its content is as wide as its items' content
          // in CSS, whatever their flex basis: a `grow()` label (`flex: 1 1 0`)
          // in a hugging Select still widens it. Yoga sizes such a row from
          // the bases, so a zero-basis item would get no room at all; its
          // content becomes its basis instead. With one such item (a Select's
          // label) and no free space beyond the content, the result is CSS's.
          // Two or more growing items differ: CSS sizes the row so each gets
          // its share of the largest content, not the sum of their contents.
          // So a row that only hugs through its containers (a menu row,
          // stretched across a column as wide as its widest row) does this
          // for its only growing item; with two, the row's width comes from
          // elsewhere and the zero bases split it equally, as in CSS.
          // Hugging through containers reads past the grandparent and the
          // row's other children, which the remembered placement does not
          // compare: its answer is kept as an input of its own (`hugsThrough`).
          if (
            node.parent !== null &&
            parentStyle?.layout.mode === "row" &&
            (resolved.layout.grow ?? 0) > 0 &&
            resolved.layout.basis?.unit === "px" &&
            resolved.layout.basis.value === 0
          ) {
            let hugs = this.#hugsWidth(scene, styles, node.parent, false);
            if (!hugs) hugs = hugsThrough = this.#hugsThrough(scene, styles, id, node.parent);
            if (hugs) resolved.layout = { ...resolved.layout, basis: { unit: "auto" } };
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
                : environment.intrinsicText(text, layoutTypography(paint), styled, id).minWidth;
            const edges =
              resolved.layout.boxSizing === "content-box"
                ? 0
                : (resolved.layout.paddingLeft ?? resolved.layout.padding?.left ?? 0) +
                  (resolved.layout.paddingRight ?? resolved.layout.padding?.right ?? 0) +
                  (paint.borderLeft?.width ?? paint.border?.width ?? 0) +
                  (paint.borderRight?.width ?? paint.border?.width ?? 0);
            let minimum = intrinsicMinimum + lead + edges;
            for (const limit of [resolved.layout.width, resolved.layout.maxWidth]) {
              if (limit === undefined || limit.unit === "auto" || limit.unit === "none") continue;
              const value = resolveLayoutLength(limit, { ...metrics, fontSize }, "x");
              if (typeof value === "number") minimum = Math.min(minimum, Math.max(0, value));
            }
            resolved.layout = { ...resolved.layout, minWidth: { unit: "px", value: minimum } };
          }
          if (node.kind === "text-field" && resolved.layout.minHeight === undefined) {
            // A browser input has an automatic block-axis content minimum in a
            // flex column. Yoga does not: a dialog can squeeze a 26px field
            // down to its 8px padding, leaving the editor's glyphs outside.
            // The editing value is not a text leaf, so measure one line in the
            // field's own type, for every Input type and even an empty field.
            const line = environment.measureText(
              "0",
              textFieldLineStyle(layoutTypography(paint), resolved.paint.typography),
            ).height;
            const padding =
              (resolved.layout.paddingTop ?? resolved.layout.padding?.top ?? 0) +
              (resolved.layout.paddingBottom ?? resolved.layout.padding?.bottom ?? 0);
            const border =
              (paint.borderTop?.width ?? paint.border?.width ?? 0) +
              (paint.borderBottom?.width ?? paint.border?.width ?? 0);
            const defaultHeight =
              node.state.layout.height === undefined && resolved.layout.height?.unit === "px"
                ? resolved.layout.height.value
                : 0;
            const minimum = Math.max(line + padding + border, defaultHeight);
            textMeasureTrace("field-min-height", {
              id,
              inputType: node.state.control.inputType ?? "text",
              line,
              padding,
              border,
              defaultHeight,
              minimum,
            });
            resolved.layout = {
              ...resolved.layout,
              minHeight: { unit: "px", value: minimum },
            };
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
              !!environment.frameOptions.dialog &&
              environment.frameOptions.dialog !== "floating",
            frameUnsaved: environment.frameUnsaved ?? false,
            framePaper: environment.frameOptions?.paper === true,
            ...(gutter.right || gutter.bottom ? { scrollbarGutter: gutter } : {}),
          };
          styles.set(id, item);
          const box = layoutEntry(this.#boxes, id);
          const canvasBacking =
            node.kind === "canvas" ? node.state.content.canvasSurface : undefined;
          const image =
            node.kind === "image"
              ? imageSize
              : canvasBacking?.width && canvasBacking.height
                ? { width: canvasBacking.width, height: canvasBacking.height }
                : undefined;
          if (box.update(resolved.layout, paint, metricsWithFont, gutter)) markYoga(id);
          const viewport = this.#windowBodyViewports.get(id);
          if (
            viewport?.update(
              {
                ...(frameBodies.has(id) ? WINDOW_BODY_VIEWPORT_LAYOUT : {}),
                ...(environment.windowPresentation?.bodyId === id ? { hidden: true } : {}),
              },
              {},
              metrics,
            )
          ) {
            markYoga(id);
          }
          // Text wins over an image measure (as it always has), so a leaf with
          // both never flips between two fingerprints within one flush.
          if (image && !node.children.length && text === null) {
            const minimum = (value: LayoutState["minWidth"], axis: "x" | "y") => {
              if (!value || value.unit === "auto" || value.unit === "min-content") return 0;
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
            const imageCallback: MeasureCallback = (width, height, constraints) => {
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
            };
            measureSpec = {
              inputs: [node.kind, image.width, image.height, minimumRatio],
              callback: imageCallback,
            };
          }
          if (text !== null && !node.children.length) {
            measureSpec = {
              inputs: checkedInvariant(textInputs, "required textInputs"),
              callback: (width) => {
                const measured = environment.measureText(
                  text,
                  layoutTypography(paint),
                  width === undefined ? undefined : Math.max(0, width - lead),
                  styled,
                  textWrap ?? null,
                  id,
                );
                return {
                  width: measured.width + lead,
                  height: Math.max(lead ? checkMetrics.size : 0, measured.height),
                };
              },
              intrinsicMinimum,
              intrinsicWidth: () => {
                if (!environment.intrinsicText)
                  throw new Error("Content minimum text measurement requires intrinsicText");
                return (
                  environment.intrinsicText(text, layoutTypography(paint), styled, id).minWidth +
                  lead
                );
              },
            };
          } else if (
            (node.kind === "text-field" || node.kind === "text-area") &&
            !node.children.length
          ) {
            // Native text controls size from their own line box. A textarea's
            // rows contribute to its intrinsic block size even when flex-grow
            // gives it a zero basis in the other axis (Buzz's composer).
            // Their value and caret belong to the editing session, not content
            // text, so the ordinary text-leaf measure does not apply.
            const style = textFieldLineStyle(layoutTypography(paint), resolved.paint.typography);
            const rows = node.kind === "text-area" ? (node.state.control.rows ?? 2) : 1;
            measureSpec = {
              inputs: [node.kind, style, rows],
              callback: () => ({
                width: 0,
                height: environment.measureText("0", style).height * rows,
              }),
            };
          } else if (!(image && !node.children.length) && this.#measures.delete(id)) {
            // Was measured, no longer is (its text or image went away). Removing
            // the function does not dirty the node, so invalidate first or it
            // keeps its last measured size.
            box.invalidateMeasurement();
            box.measure(null);
            markYoga(id);
          }
          if (measureSpec)
            measureLeaf(
              id,
              box,
              measureSpec.inputs,
              measureSpec.callback,
              measureSpec.intrinsicMinimum,
              measureSpec.intrinsicWidth,
            );
          if (placedDeps) {
            const last = this.#placedStyles.get(id);
            const before = last?.item;
            // An equal style keeps its object, and so do an equal layout and
            // paint in a style that changed otherwise (a container the hover
            // entered): its children compare them by identity. Not when it
            // gained its first child or lost its last: `lay` places a box's
            // own text only while it has none, and keeps the node of a kept
            // style.
            let kept = layoutEntry(styles, id);
            const sameLeaf = (last?.deps.children.length === 0) === (node.children.length === 0);
            if (before && sameLeaf && plainEqual(before, kept)) kept = before;
            else if (before) {
              const layout = plainEqual(before.layout, kept.layout) ? before.layout : kept.layout;
              const paint = plainEqual(before.paint, kept.paint) ? before.paint : kept.paint;
              if (layout !== kept.layout || paint !== kept.paint) kept = { ...kept, layout, paint };
            }
            styles.set(id, kept);
            this.#forgetPlacedStyle(id);
            this.#placedStyles.set(id, {
              deps: {
                ...placedDeps,
                ...(hugsThrough === undefined ? {} : { hugsThrough }),
                ...(inlineHug === undefined ? {} : { inlineHug }),
              },
              item: kept,
              inlineContext: inlineContexts.has(id),
              hidden: hiddenSubtree.has(id),
              thin: thinScrollbars.has(id),
              scrollbarSize: scrollbarSizes.get(id),
            });
            for (const ancestor of inlineHug?.ancestors ?? []) {
              let dependents = this.#inlineHugDependents.get(ancestor);
              if (!dependents) this.#inlineHugDependents.set(ancestor, (dependents = new Set()));
              dependents.add(id);
            }
          } else this.#forgetPlacedStyle(id);
        };
        // The nodes whose style this pass changed (a sparse pass lays out only
        // these anew when no box moved), and whether one is in an inline
        // paragraph, whose runs are placed together.
        const restyled = new Set<WidgetId>();
        // Scroll containers a sparse pass restyled: the only bars it decides.
        const rescrolled = new Set<WidgetId>();
        let inlineTouched = false;
        if (sparse) {
          // Visit what changed, in the order a full pass would, and what reads
          // it: a node's children read its style and flags, its grandchildren
          // its style, and a flow places every child against its cursor.
          const queued = new DepthQueue();
          const queue = (id: WidgetId) => {
            queued.push(id, layoutEntry(this.#depths, id));
          };
          if (seeds === null) throw new Error("Sparse layout requires dirty seeds");
          for (const id of seeds) queue(id);
          while (queued.size) {
            const id = queued.pop();
            const before = styles.get(id);
            const flagsBefore = subtreeFlags(results, id);
            const barBefore = scrollbarSizes.get(id);
            inlineContexts.delete(id);
            inlineDescendants.delete(id);
            hiddenSubtree.delete(id);
            thinScrollbars.delete(id);
            scrollbarSizes.delete(id);
            flows.delete(id);
            place(id);
            const after = styles.get(id);
            const flagsAfter = subtreeFlags(results, id);
            if ((flagsBefore | flagsAfter) & 3) inlineTouched = true;
            if (
              scrollbarSizes.has(id) &&
              (after !== before || scrollbarSizes.get(id) !== barBefore)
            )
              rescrolled.add(id);
            const children = scene.get(id).children;
            if (after !== before) restyled.add(id);
            // Children read its layout and paint, grandchildren its layout.
            // A px-only left/top move changes only this node's own placement;
            // non-inherited paint changes (such as maskImage or background)
            // never affect descendants.
            if (after?.layout !== before?.layout) {
              if (!before || !after || !isPxPositionOnlyChange(before.layout, after.layout)) {
                // Inline intrinsic sizing can read beyond the grandparent. Only
                // its recorded dependents need revisiting for this ancestor.
                for (const dependent of this.#inlineHugDependents.get(id) ?? []) {
                  this.#inlineDependencyVisits++;
                  if (dependent !== id) queue(dependent);
                }
                for (const child of children) {
                  queue(child);
                  for (const grandchild of scene.get(child).children) queue(grandchild);
                }
              }
            } else if (
              !sameInheritedPaint(before?.paint, after?.paint) ||
              flagsAfter !== flagsBefore ||
              flows.has(id)
            )
              for (const child of children) queue(child);
          }
          // A flow places its children one by one against its cursor, in
          // their order: one that appeared is laid out by a full pass (this
          // one, begun again; the settled results it wrote are replaced).
          if (flows.size) {
            seeds = null;
            pass--;
            continue;
          }
        } else for (const id of order()) place(id);
        this.#mark("style");
        this.#tally("n:passes", 1);
        this.#settled = results;
        const floatBottoms = new Map<WidgetId, number>();
        for (const [id, flow] of flows)
          if (flow.floatBottom > 0) floatBottoms.set(id, flow.floatBottom);
        const rootBox =
          this.#windowBodyViewports.get(scene.rootId) ?? layoutEntry(this.#boxes, scene.rootId);
        // Nothing Yoga reads changed since its last calculation: every box is
        // where it was, and a node laid out from the same style under the same
        // origin is the node it was (no Yoga reads, #1991).
        let yogaClean = false;
        const rootStyle = layoutEntry(styles, scene.rootId).layout;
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
          yogaClean = !this.#rootContainingBox.dirty;
          this.#rootContainingBox.calculate();
        } else {
          if (this.#attached.has(this.#rootContainingBox)) {
            this.#rootContainingBox.children([]);
            this.#attached.delete(this.#rootContainingBox);
          }
          yogaClean = !rootBox.dirty;
          rootBox.calculate();
        }
        // Nothing Yoga reads changed after a sparse pass, and nothing in an
        // inline paragraph: every box is where it was, so only the restyled
        // nodes lay out anew, in the maps of the pass before (#2014).
        // Not after a structural change: a box moved into a hidden subtree
        // leaves Yoga's root clean (see `lay`), and has to be laid out anew.
        this.#mark("yoga");
        // Otherwise the pass lays out, in the maps of the pass before, what
        // changed: the restyled nodes, the nodes that joined, the boxes Yoga
        // flagged as laid out anew, and what sits under a box that moved.
        const inPlace = sparse && delta !== null && !inlineTouched && !readsFlow && !moved;
        const quiet = inPlace && structureKnown && yogaClean;
        const whole = delta === null;
        const structure: StructureDelta = delta ?? NO_DELTA;
        // Later passes of this flush lay out the tree as it now is.
        delta = NO_DELTA;
        const next = inPlace ? previous : new Map<WidgetId, LaidOutNode>();
        const nextStyles = inPlace ? previousStyles : new Map<WidgetId, unknown>();
        const nextOrigins = inPlace
          ? previousOrigins
          : new Map<WidgetId, { readonly left: number; readonly top: number }>();
        const inlineHeights = inPlace ? previousInlineHeights : new Map<WidgetId, number>();
        const viewportRects = inPlace ? previousViewports : new Map<WidgetId, Rect>();
        if (inPlace) wroteInPlace = true;
        this.#layReason = quiet
          ? "in place"
          : inPlace
            ? "changed"
            : !sparse
              ? "full pass"
              : whole
                ? "structure"
                : inlineTouched
                  ? "inline"
                  : readsFlow
                    ? "flow"
                    : "inputs";
        this.#layReasons.push(this.#layReason);
        let stable =
          (inPlace && structure.left.size === 0) ||
          (previous.size === count &&
            previousViewports.size === this.#windowBodyViewports.size &&
            // A float that moved or grew changes its container's floor next pass.
            plainEqual([...floatBottoms], [...previousFloatBottoms]));
        const hiddenBefore = this.#laidHidden;
        if (!inPlace) hiddenBefore.clear();
        const lay = (id: WidgetId, clean: boolean): void => {
          this.#laid++;
          const node = scene.get(id);
          // A node in a hidden subtree has no box (CSS display: none), and is
          // never read from Yoga: Yoga zeroes such a subtree only when it
          // lays the subtree's root out again, and the nodes inside keep
          // their dirty flags, so a box moved in after that stays as its
          // removal left it (NaN) while the root reports clean (#2014).
          const noBox = hiddenSubtree.has(id);
          if (noBox) hiddenBefore.add(id);
          else if (hiddenBefore.size) hiddenBefore.delete(id);
          const boundsOf = (box: EngineLayoutBox) => (noBox ? NO_BOX : box.bounds());
          // What the pass before left, read before this one writes (they are
          // the same maps when it lays out in place).
          const prior = previous.get(id);
          const priorStyle = previousStyles.get(id);
          const origin = previousOrigins.get(id);
          const beforeViewport = previousViewports.get(id);
          const parent = node.parent === null ? undefined : next.get(node.parent)?.rect;
          let parentLeft = parent?.left ?? 0;
          let parentTop = parent?.top ?? 0;
          const viewport = this.#windowBodyViewports.get(id);
          const style = layoutEntry(styles, id);
          if (priorStyle !== style || !inPlace) nextStyles.set(id, style);
          if (!origin || origin.left !== parentLeft || origin.top !== parentTop)
            nextOrigins.set(id, { left: parentLeft, top: parentTop });
          else if (!inPlace) nextOrigins.set(id, origin);
          const sameStyle = prior !== undefined && !viewport && priorStyle === style;
          if (sameStyle && clean && !noBox) {
            if (origin && origin.left === parentLeft && origin.top === parentTop) {
              next.set(id, prior);
              return;
            }
          }
          const local = boundsOf(layoutEntry(this.#boxes, id));
          if (viewport) {
            // The viewport around a Window body is hidden only with what
            // holds it (or by the window's presentation), not with the body.
            const host =
              (node.parent !== null && hiddenSubtree.has(node.parent)) ||
              environment.windowPresentation?.bodyId === id
                ? NO_BOX
                : viewport.bounds();
            const hostLeft = parentLeft + host.left;
            const hostTop = parentTop + host.top;
            viewportRects.set(id, {
              ...host,
              left: hostLeft,
              right: hostLeft + host.width,
              top: hostTop,
              bottom: hostTop + host.height,
            });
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
          if (sameStyle) {
            // Laid out from the same style into the same border box: padding,
            // border, and scrollbar gutter are fixed in `style`, so contentRect
            // is unchanged too.
            if (
              prior.rect.left === left &&
              prior.rect.top === top &&
              prior.rect.width === local.width &&
              prior.rect.height === local.height
            ) {
              next.set(id, prior);
              return;
            }
          }
          // A scrolled node commonly keeps its style but moves its origin.
          // Read its content box once for both comparison and projection, and
          // reuse the border box already read from Yoga in this same pass.
          const content = noBox ? NO_BOX : layoutEntry(this.#boxes, id).contentBounds(local);
          const rect = {
            ...local,
            left,
            top,
            right: left + local.width,
            bottom: top + local.height,
          };
          const before = prior?.rect;
          if (
            !before ||
            Math.abs(before.left - rect.left) > 0.001 ||
            Math.abs(before.top - rect.top) > 0.001 ||
            Math.abs(before.width - rect.width) > 0.001 ||
            Math.abs(before.height - rect.height) > 0.001
          )
            stable = false;
          const contentRect = {
            ...content,
            left: content.left + parentLeft,
            right: content.right + parentLeft,
            top: content.top + parentTop,
            bottom: content.bottom + parentTop,
          };
          const transform = style.paint.transform
            ? paintTransform(style.paint.transform, rect, (value, axis) =>
                resolveLayoutLength(
                  value,
                  {
                    ...environment.metrics,
                    containingWidth: rect.width,
                    containingHeight: rect.height,
                    fontSize: layoutTypography(style.paint).size as number,
                  },
                  axis,
                ),
              )
            : IDENTITY_PAINT_TRANSFORM;
          let checkRect: Rect | undefined,
            textRect: Rect | undefined,
            textClipRect: Rect | undefined;
          if (node.kind === "checkbox" || node.kind === "radio") {
            const checkMetrics = checkControlMetrics(environment.frameOptions?.mobile === true);
            checkRect = rect;
            if (style.text !== null) {
              const size = checkMetrics.size;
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
              const lead = size + (style.layout.gap ?? checkMetrics.gap);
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
              layoutTypography(style.paint),
              contentRect.width,
              style.styledText,
              null,
              id,
            );
            const natural = environment.measureText(
              style.text,
              layoutTypography(style.paint),
              undefined,
              style.styledText,
              null,
              id,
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
              layoutTypography(style.paint),
              contentRect.width,
              style.styledText,
              null,
              id,
            );
            const offset =
              (contentRect.height - height) *
              (style.layout.verticalAlignment === "middle" ? 0.5 : 1);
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
        };
        // What a pass in place laid out, with what each node (and each
        // Window body's viewport) was before.
        const journal = new Map<WidgetId, LaidOutNode | undefined>();
        const viewportsBefore = new Map<WidgetId, Rect | undefined>();
        if (inPlace) {
          for (const id of structure.left) {
            next.delete(id);
            nextStyles.delete(id);
            nextOrigins.delete(id);
            inlineHeights.delete(id);
            hiddenBefore.delete(id);
            if (viewportRects.delete(id)) movedInPlace = metricsInPlace = true;
            if (previousProjected.delete(id)) movedInPlace = metricsInPlace = true;
          }
          /** Lay `id` out if anything says its box may differ: it is
           *  `forced` (restyled, new here, under a box that moved or a
           *  subtree that was or is now hidden) or Yoga laid it out anew.
           *  Its children follow by the same rule. */
          const visit = (id: WidgetId, forced: boolean): void => {
            if (journal.has(id)) return;
            const hidden = hiddenSubtree.has(id);
            const viewport = this.#windowBodyViewports.get(id);
            // Both flags are taken: neither `||` nor `&&` may skip one.
            const freshBox = !hidden && layoutEntry(this.#boxes, id).takeNewLayout();
            const freshViewport = viewport !== undefined && viewport.takeNewLayout();
            const fresh = freshBox || freshViewport;
            const prior = previous.get(id);
            if (!forced && !fresh && prior !== undefined) return;
            const wasHidden = hiddenBefore.has(id);
            const priorStyle = previousStyles.get(id);
            journal.set(id, prior);
            if (viewport) viewportsBefore.set(id, previousViewports.get(id));
            lay(id, !fresh);
            const after = layoutEntry(next, id);
            const carry =
              prior === undefined ||
              hidden !== wasHidden ||
              after.rect.left !== prior.rect.left ||
              after.rect.top !== prior.rect.top;
            const parentLayout = after.layout;
            const skipCleanAbsolute =
              !carry &&
              !hidden &&
              after.rect.width === prior.rect.width &&
              after.rect.height === prior.rect.height &&
              after.contentRect.left === prior.contentRect.left &&
              after.contentRect.top === prior.contentRect.top &&
              after.contentRect.width === prior.contentRect.width &&
              after.contentRect.height === prior.contentRect.height &&
              styles.get(id) === priorStyle &&
              (parentLayout.position === "relative" ||
                parentLayout.position === "absolute" ||
                parentLayout.position === "fixed" ||
                parentLayout.stickyTop !== undefined ||
                parentLayout.mode === "stack");
            for (const child of scene.get(id).children) {
              if (
                skipCleanAbsolute &&
                !yogaTouched.has(child) &&
                previous.has(child) &&
                !this.#windowBodyViewports.has(child) &&
                hiddenSubtree.has(child) === hiddenBefore.has(child)
              ) {
                const childStyle = styles.get(child);
                if (
                  childStyle !== undefined &&
                  childStyle === previousStyles.get(child) &&
                  childStyle.layout.position === "absolute" &&
                  (childStyle.layout.inset !== undefined ||
                    ((childStyle.layout.left !== undefined ||
                      childStyle.layout.right !== undefined ||
                      childStyle.layout.centerLeft !== undefined) &&
                      (childStyle.layout.top !== undefined ||
                        childStyle.layout.bottom !== undefined ||
                        childStyle.layout.centerTop !== undefined)))
                )
                  continue;
              }
              visit(child, carry);
            }
          };
          const seeds = [...restyled, ...structure.joined];
          let ordered = true;
          let deepest = 0;
          for (const id of seeds) {
            const depth = layoutEntry(this.#depths, id);
            if (depth < deepest) {
              ordered = false;
              break;
            }
            deepest = depth;
          }
          // A parent is laid out before its children read where it is.
          if (!ordered)
            seeds.sort((a, b) => layoutEntry(this.#depths, a) - layoutEntry(this.#depths, b));
          if (!quiet) visit(scene.rootId, false);
          for (const id of seeds) visit(id, true);
        } else
          for (const id of order()) {
            // Every box is read, so every flag is taken: the next pass in
            // place then follows only what Yoga lays out after this.
            if (!hiddenSubtree.has(id)) layoutEntry(this.#boxes, id).takeNewLayout();
            this.#windowBodyViewports.get(id)?.takeNewLayout();
            lay(id, yogaClean);
          }
        this.#mark("lay");
        let projected: Map<WidgetId, LaidOutNode>;
        // Inline paragraph heights before a pass in place shaped them again.
        let heightsBefore: Map<WidgetId, number> | null = null;
        if (inPlace) {
          projected = previousProjected;
          const passChanged = new Set<WidgetId>(structure.left);
          const inline = (id: WidgetId) => inlineContexts.has(id) || inlineDescendants.has(id);
          const compare = (before: LaidOutNode | undefined, after: LaidOutNode) => {
            if (before === after) return;
            if (!before || movedBox(before, after)) movedInPlace = metricsInPlace = true;
            else if (scrollMetricsDiffer(before, after)) metricsInPlace = true;
          };
          let reshape = false;
          for (const [id, prior] of journal) {
            const after = layoutEntry(next, id);
            if (after === prior) continue;
            if (inline(id)) {
              reshape = true;
              continue;
            }
            passChanged.add(id);
            compare(projected.get(id), after);
            projected.set(id, after);
          }
          // A box in an inline paragraph changed: every paragraph is shaped
          // again from the boxes Yoga gave its runs, as a full pass shapes
          // them.
          if (reshape && environment.inlineParagraph) {
            heightsBefore = new Map(inlineHeights);
            const shaped = new Map<WidgetId, LaidOutNode | undefined>();
            const unshape = (id: WidgetId): void => {
              if (shaped.has(id)) return;
              shaped.set(id, projected.get(id));
              projected.set(id, layoutEntry(next, id));
              for (const child of scene.get(id).children) unshape(child);
            };
            for (const id of inlineContexts) unshape(id);
            for (const id of inlineContexts) {
              const height = this.#layoutInlineParagraph(scene, id, projected, environment);
              if (height !== null) inlineHeights.set(id, height);
              else inlineHeights.delete(id);
            }
            for (const [id, before] of shaped) {
              const after = layoutEntry(projected, id);
              if (after !== before) passChanged.add(id);
              compare(before, after);
            }
          } else if (reshape)
            for (const [id] of journal)
              if (inline(id)) {
                const after = layoutEntry(next, id);
                passChanged.add(id);
                compare(projected.get(id), after);
                projected.set(id, after);
              }
          for (const [id, before] of viewportsBefore)
            if (!plainEqual(before, viewportRects.get(id))) {
              passChanged.add(id);
              movedInPlace = metricsInPlace = true;
            }
          if (journal.size || structure.left.size) this.#recordNodeChanges(passChanged);
        } else {
          this.#recordNodeChanges(null);
          projected = new Map(next);
          if (environment.inlineParagraph)
            for (const id of inlineContexts) {
              const height = this.#layoutInlineParagraph(scene, id, projected, environment);
              if (height !== null) inlineHeights.set(id, height);
            }
        }
        this.#mark("project");
        // The scroll containers whose bars a pass in place decides: the ones
        // it restyled, and the ones around a node it laid out (a container
        // reads its descendants' boxes). Every one, once a paragraph was
        // shaped again.
        let decided: Set<WidgetId> | undefined;
        if (inPlace && heightsBefore === null) {
          decided = rescrolled;
          const above = new Set<WidgetId>();
          for (const id of journal.keys())
            for (
              let current: WidgetId | null = id;
              current !== null && !above.has(current);
              current = scene.get(current).parent
            ) {
              above.add(current);
              if (scrollbarSizes.has(current)) decided.add(current);
            }
        }
        // On the boxes paint shows: an inline run's raw Yoga box is unwrapped.
        const barsChanged = this.#decideScrollbars(
          scene,
          projected,
          scrollbarSizes,
          barsShownThisFlush,
          environment,
          decided,
        );
        this.#mark("bars");
        const heightsWere = heightsBefore ?? previousInlineHeights;
        if (
          heightsWere !== inlineHeights &&
          (heightsWere.size !== inlineHeights.size ||
            [...inlineHeights].some(([id, height]) => heightsWere.get(id) !== height))
        )
          stable = false;
        // What the next pass would read differently from this one: a child its
        // parent's content box, a Window body its viewport, an inline paragraph
        // its height, a scroll container its bars. When every read equals what
        // this pass produced, another pass would compute the same inputs, so it
        // is settled even though boxes moved (a scroll moves them all). Flow
        // containers read previous positions too: they keep the whole-rect
        // comparison. Exactly these, compared exactly, are the next pass's
        // seeds when it may visit only them (#2014).
        const unsettled = new Set<WidgetId>(barsChanged);
        let readsSettled = !readsFlow;
        const sizeChanged = (a: Rect | undefined, b: Rect | undefined, seed: WidgetId) => {
          if (a?.width === b?.width && a?.height === b?.height) return;
          unsettled.add(seed);
          if (!sameSize(a, b)) readsSettled = false;
        };
        if (inPlace && (!stable || barsChanged.size)) {
          // The same reads, of the nodes this pass laid out: the others are
          // as the pass before left them.
          for (const [id, prior] of journal) {
            const node = scene.get(id);
            if (node.kind === "window-body")
              sizeChanged(viewportsBefore.get(id), viewportRects.get(id), id);
            const before = prior?.contentRect;
            const after = layoutEntry(next, id).contentRect;
            if (before?.width === after.width && before.height === after.height) continue;
            for (const child of node.children)
              if (
                scene.get(child).kind !== "window-body" &&
                this.#readsContaining.get(child) !== false
              )
                sizeChanged(before, after, child);
          }
          for (const id of inlineContexts)
            if (heightsWere.get(id) !== inlineHeights.get(id)) {
              unsettled.add(id);
              readsSettled = false;
            }
          if (!stable && readsSettled) stable = true;
        } else if (!inPlace && (!stable || barsChanged.size)) {
          for (const id of order()) {
            const node = scene.get(id);
            if (node.kind === "window-body")
              sizeChanged(previousViewports.get(id), viewportRects.get(id), id);
            // A containing block's new size changes only a node that read it
            // (a percentage or `fill`): a tile placed in px under a frame
            // that is new this pass is placed as it will be next pass.
            else if (node.parent !== null && this.#readsContaining.get(id) !== false)
              sizeChanged(
                previous.get(node.parent)?.contentRect,
                next.get(node.parent)?.contentRect,
                id,
              );
          }
          for (const id of inlineContexts)
            if (previousInlineHeights.get(id) !== inlineHeights.get(id)) {
              unsettled.add(id);
              readsSettled = false;
            }
          if (!stable && readsSettled) stable = true;
        }
        // A bar that came or went changes its container's content box next
        // pass, though nothing read this pass differs yet.
        if (barsChanged.size) stable = false;
        this.#mark("settle");
        previousProjected = projected;
        previous = next;
        previousStyles = nextStyles;
        previousOrigins = nextOrigins;
        previousViewports = viewportRects;
        previousFloatBottoms = floatBottoms;
        previousInlineHeights = inlineHeights;
        if (stable) {
          if (misses?.size)
            console.info(
              `[skia-layoutMemo] root ${String(scene.rootId)}: ${String(count)} nodes, ${String(this.#passes)} passes, ${String(this.#styled)} styled`,
              Object.fromEntries([...misses].sort((a, b) => b[1] - a[1])),
            );
          for (const id of this.#inlineCache.keys())
            if (!inlineContexts.has(id)) this.#inlineCache.delete(id);
          // A layout made in place moved what it says it moved; any other is
          // compared with the last one whole (with anything moved in place
          // before it in this flush).
          const changed =
            projected === this.#output
              ? { moved: false, metrics: false }
              : changedAny(this.#output, projected, this.#windowBodyViewportRects, viewportRects);
          if (movedInPlace || changed.moved) this.#geometryRevision++;
          if (metricsInPlace || changed.metrics) this.#boxRevision++;
          this.#mark("changed");
          this.#tally("n:visited", this.#visited);
          this.#tally("n:laid", this.#laid);
          this.#tally("n:styled", this.#styled);
          this.#rawOutput = next;
          this.#rawStyles = nextStyles;
          this.#rawOrigins = nextOrigins;
          this.#output = projected;
          this.#windowBodyViewportRects = viewportRects;
          this.#floatBottoms = floatBottoms;
          this.#inlineHeights = inlineHeights;
          this.#since =
            changes && !readsFlow
              ? {
                  revision: scene.revision,
                  unrested: new Set(changes.unrested),
                  inputs: plainClone(changes.inputs),
                  extents: changes.extents === undefined ? undefined : plainClone(changes.extents),
                  measuredOutside: new Set(changes.measuredOutside),
                }
              : null;
          return;
        }
        // The next pass visits only what reads a change, unless that is most
        // of the tree (a cold layout's first pass): then a full pass is
        // cheaper than ordering the visit.
        seeds = readsFlow || unsettled.size * 2 > count ? null : unsettled;
      }
      throw new Error("Scene layout did not converge after eight passes");
    } catch (error) {
      // A flush that throws leaves nothing for the next to start from, and a
      // layout made in place has already written over the last one.
      this.#settled = null;
      this.#since = null;
      this.#nodeChanges.length = 0;
      this.#nodeRevision++;
      if (wroteInPlace) {
        this.#rawOutput = new Map();
        this.#rawStyles = new Map();
        this.#rawOrigins = new Map();
      }
      throw error;
    }
  }

  /** Which bars each scroll container shows: a `scroll` axis always, an
   *  `auto` one when its content overflows the room this pass left it, as
   *  the DOM decides for a classic bar. A bar too short for its two buttons
   *  and a thumb is not shown and takes no room, so a tiny scroller keeps
   *  its content box. Returns whether any decision changed. */
  #decideScrollbars(
    scene: RetainedScene,
    laidOut: ReadonlyMap<WidgetId, LaidOutNode>,
    sizes: ReadonlyMap<WidgetId, number>,
    shownThisFlush: Set<string>,
    environment: SceneLayoutEnvironment,
    /** Decide only these (with every bar held by this flush's rule): a
     *  layout made in place, where no other container's inputs changed. */
    only?: ReadonlySet<WidgetId>,
  ): Set<WidgetId> {
    const changed = new Set<WidgetId>();
    for (const id of this.#scrollbars.keys()) if (!sizes.has(id)) this.#scrollbars.delete(id);
    for (const id of this.#barsHeld) if (!sizes.has(id)) this.#barsHeld.delete(id);
    const decide = only ? new Set([...only, ...this.#barsHeld]) : sizes.keys();
    for (const id of decide) {
      if (!sizes.has(id)) continue;
      const item = layoutEntry(laidOut, id);
      const size = layoutEntry(sizes, id);
      const box = paddingBoxRect(item.rect, item.paint);
      const fitsY = box.height >= size * 3 && box.width >= size;
      const fitsX = box.width >= size * 3 && box.height >= size;
      const extent = environment.scrollExtent?.(id);
      const autoX = extent !== undefined || item.layout.overflowX === "auto",
        autoY = extent !== undefined || item.layout.overflowY === "auto";
      const client = clientBoxRect(item.rect, item.paint, item.scrollbarGutter);
      const paddingRight = item.layout.paddingRight ?? item.layout.padding?.right ?? 0;
      const paddingBottom = item.layout.paddingBottom ?? item.layout.padding?.bottom ?? 0;
      let right = client.right,
        bottom = client.bottom;
      const limitRight = client.right + 0.5;
      const limitBottom = client.bottom + 0.5;
      const needX = autoX && fitsX;
      const needY = autoY && fitsY;
      // The renderer's scrollMetrics, before transforms: an axis stops at
      // a nested scroll container, the other may go on into its children.
      // Only a boolean overflow check is needed per axis, so stop walking as
      // soon as every needed axis has already crossed its overflow threshold.
      const visit = (childId: WidgetId, x: boolean, y: boolean, padded: boolean) => {
        const child = laidOut.get(childId);
        if (!child || child.layout.hidden) return;
        // Scroll-free: a child's box is where it would be unscrolled.
        const flows = padded && inFlow(child);
        if (x) right = Math.max(right, child.rect.right + (flows ? paddingRight : 0));
        if (y) bottom = Math.max(bottom, child.rect.bottom + (flows ? paddingBottom : 0));
        const remX = x && right <= limitRight;
        const remY = y && bottom <= limitBottom;
        if (!remX && !remY) return;
        const childX = remX && (child.layout.overflowX ?? "visible") === "visible";
        const childY = remY && (child.layout.overflowY ?? "visible") === "visible";
        if (childX || childY) {
          for (const descendant of scene.get(childId).children) {
            const nextX = childX && right <= limitRight;
            const nextY = childY && bottom <= limitBottom;
            if (!nextX && !nextY) return;
            visit(descendant, nextX, nextY, flows);
          }
        }
      };
      if (extent) {
        right = Math.max(right, client.left + extent.width);
        bottom = Math.max(bottom, client.top + extent.height);
      } else if (needX || needY) {
        for (const child of scene.get(id).children) {
          const remX = needX && right <= limitRight;
          const remY = needY && bottom <= limitBottom;
          if (!remX && !remY) break;
          visit(child, remX, remY, true);
        }
      }
      const shown = this.#scrollbars.get(id) ?? { vertical: false, horizontal: false };
      const keep = (axis: "vertical" | "horizontal", overflows: boolean) => {
        const key = `${String(id)}:${axis}`;
        if (overflows && !shown[axis]) shownThisFlush.add(key);
        return overflows || (shown[axis] && shownThisFlush.has(key));
      };
      const overflowsY = fitsY && bottom > client.bottom + 0.5,
        overflowsX = fitsX && right > client.right + 0.5;
      // A terminal's history bar always shows, as the DOM's scrollback
      // viewport (`overflow-y: scroll`) does, so its columns never change
      // when the first line scrolls into history.
      const alwaysY =
        item.layout.overflowY === "scroll" || scene.get(id).kind === "terminal-surface";
      const next = {
        vertical: alwaysY ? fitsY : autoY && keep("vertical", overflowsY),
        horizontal:
          item.layout.overflowX === "scroll" ? fitsX : autoX && keep("horizontal", overflowsX),
      };
      // A bar kept only because this flush showed it: the next flush, which
      // starts without that memory, decides it again whatever changed.
      const held =
        (next.vertical && !alwaysY && !overflowsY) ||
        (next.horizontal && item.layout.overflowX !== "scroll" && !overflowsX);
      if (held) this.#barsHeld.add(id);
      else this.#barsHeld.delete(id);
      if (next.vertical !== shown.vertical || next.horizontal !== shown.horizontal) {
        this.#scrollbars.set(id, next);
        changed.add(id);
      }
    }
    return changed;
  }

  #shapeInline(
    environment: SceneLayoutEnvironment,
    ...args: Parameters<NonNullable<SceneLayoutEnvironment["inlineParagraph"]>>
  ) {
    if (!environment.inlineParagraph) throw new Error("Inline layout requires a paragraph shaper");
    return environment.inlineParagraph(...args);
  }

  /** A plain block with inline children is one paragraph, even when a Text
   * child contains further inline widgets. Yoga can wrap boxes, but it cannot
   * break a text box between words and continue it on the following line.
   * Shape the whole line with the same paragraph engine as ordinary Skia
   * text, then give embedded widgets their placeholder positions. */
  #layoutInlineParagraph(
    scene: RetainedScene,
    id: WidgetId,
    output: Map<WidgetId, LaidOutNode>,
    environment: SceneLayoutEnvironment,
  ): number | null {
    const parent = output.get(id);
    if (!parent || parent.contentRect.width <= 0) return null;
    const base = layoutTypography(parent.paint);
    const baseSize = typeof base.size === "number" ? base.size : 14;
    const ranges: ParagraphRangeState[] = [];
    const texts: { id: WidgetId; start: number; end: number }[] = [];
    const atoms: { id: WidgetId; placeholder: number; left: number; top: number }[] = [];
    const containers: WidgetId[] = [];
    let value = "";
    let placeholders = 0;
    const metrics = {
      ...environment.metrics,
      containingWidth: parent.contentRect.width,
      containingHeight: parent.contentRect.height,
    };
    const margin = (item: LaidOutNode, side: "left" | "right" | "top" | "bottom") => {
      const own =
        side === "left"
          ? item.layout.marginLeft
          : side === "right"
            ? item.layout.marginRight
            : undefined;
      return own && own.unit !== "auto"
        ? resolveLayoutLength(own, metrics, side === "left" || side === "right" ? "x" : "y")
        : (item.layout.margin?.[side] ?? 0);
    };
    const box = (width: number, height = 1, baseline = height): number => {
      const index = placeholders++;
      const start = value.length;
      value += "\uFFFC";
      ranges.push({ start, end: value.length, format: { box: { width, height, baseline } } });
      return index;
    };
    const spacer = (width: number) => {
      if (width > 0) box(width);
    };
    const plainText = (node: SceneNode, item: LaidOutNode) =>
      node.kind === "text" &&
      !item.styledText &&
      !item.paint.background &&
      !item.paint.border &&
      !item.paint.borderTop &&
      !item.paint.borderRight &&
      !item.paint.borderBottom &&
      !item.paint.borderLeft &&
      !item.paint.transform &&
      !item.layout.padding &&
      item.layout.paddingLeft === undefined &&
      item.layout.paddingRight === undefined &&
      item.layout.paddingTop === undefined &&
      item.layout.paddingBottom === undefined &&
      !item.paint.typography?.pre &&
      !item.paint.typography?.preLine &&
      !item.paint.typography?.uppercase &&
      !item.paint.typography?.ellipsis &&
      !item.paint.typography?.nowrap &&
      !item.paint.typography?.vertical &&
      !item.paint.typography?.tabularNumbers &&
      !item.paint.typography?.textShadow &&
      !item.paint.typography?.underlineColor &&
      (item.paint.typography?.align === undefined || item.paint.typography.align === "left");
    const appendText = (item: LaidOutNode) => {
      if (item.text === null || item.text.length === 0) return;
      // `pre-wrap` keeps its spaces and line breaks and still wraps; other
      // text collapses white space as a DOM inline run does.
      const preserved = item.paint.typography?.preWrap === true;
      const text = preserved ? item.text : item.text.replace(/\s+/g, " ");
      const normalized =
        preserved || !(value.length === 0 || value.endsWith(" ")) ? text : text.replace(/^ /, "");
      if (!normalized) return;
      const start = value.length;
      value += normalized;
      const type = layoutTypography(item.paint);
      const size = typeof type.size === "number" ? type.size : baseSize;
      const format: ParagraphRangeFormat = {
        family: type.family,
        scale: size / baseSize,
        weight: type.weight === "medium" ? 500 : type.weight,
        italic: type.italic,
        fontStyle: type.fontStyle,
        underline: type.underline,
        strike: type.strike,
        foreground: item.paint.foreground,
        lineHeight: type.lineHeight,
        letterSpacing: typeof type.letterSpacing === "number" ? type.letterSpacing : undefined,
      };
      ranges.push({ start, end: value.length, format });
      texts.push({ id: item.id, start, end: value.length });
    };
    const collect = (childId: WidgetId): void => {
      const node = scene.get(childId);
      const item = layoutEntry(output, childId);
      if (item.layout.hidden) return;
      const left = margin(item, "left");
      const right = margin(item, "right");
      if (plainText(node, item)) {
        spacer(left);
        appendText(item);
        if (node.children.length) {
          containers.push(childId);
          for (const nested of node.children) collect(nested);
        }
        spacer(right);
        return;
      }
      const top = margin(item, "top");
      const bottom = margin(item, "bottom");
      const height = Math.max(1, item.rect.height + top + bottom);
      const size =
        typeof item.paint.typography?.size === "number" ? item.paint.typography.size : baseSize;
      const alignment = item.layout.lineAlign;
      const baseline =
        typeof alignment === "number"
          ? height + alignment * size
          : alignment === "middle"
            ? height / 2
            : height;
      const placeholder = box(Math.max(0, left + item.rect.width + right), height, baseline);
      atoms.push({ id: childId, placeholder, left, top });
    };
    for (const child of scene.get(id).children) collect(child);
    // Nothing to shape (runs that have no text yet, as a reply typed out
    // from empty): leave the block as Yoga laid it out.
    if (value.length === 0) return null;
    const styled: StyledParagraph = { state: { text: value, ranges, links: [] } };
    const requests = texts.map(({ start, end }) => ({ start, end }));
    const inputs = { value, ranges, base, width: parent.contentRect.width, requests };
    const prior = this.#inlineCache.get(id);
    const geometry =
      prior && plainEqual(prior.inputs, inputs)
        ? prior.geometry
        : this.#shapeInline(environment, value, base, parent.contentRect.width, styled, requests);
    if (!prior || !plainEqual(prior.inputs, inputs))
      this.#inlineCache.set(id, { inputs: plainClone(inputs), geometry });
    const absolute = (rect: InlineRect): Rect => ({
      left: parent.contentRect.left + rect.left,
      top: parent.contentRect.top + rect.top,
      right: parent.contentRect.left + rect.left + rect.width,
      bottom: parent.contentRect.top + rect.top + rect.height,
      width: rect.width,
      height: rect.height,
    });
    for (let index = 0; index < texts.length; index++) {
      const part = checkedInvariant(texts[index], "required texts[index]");
      const rects = geometry.ranges[index] ?? [];
      const union = unionRects(rects.map(absolute));
      const item = layoutEntry(output, part.id);
      output.set(part.id, {
        ...item,
        ...(union ? { rect: union, contentRect: union, textRect: union } : {}),
        textClipRect: parent.contentRect,
        inlineTextPainted: true,
      });
    }
    const move = (childId: WidgetId, dx: number, dy: number): void => {
      const item = layoutEntry(output, childId);
      const [a, b, c, d, e, f] = item.transform;
      output.set(childId, {
        ...item,
        rect: shiftRect(item.rect, dx, dy),
        contentRect: shiftRect(item.contentRect, dx, dy),
        ...(item.textRect ? { textRect: shiftRect(item.textRect, dx, dy) } : {}),
        ...(item.textClipRect ? { textClipRect: shiftRect(item.textClipRect, dx, dy) } : {}),
        transform: [a, b, c, d, e + dx - a * dx - c * dy, f + dy - b * dx - d * dy],
      });
      for (const nested of scene.get(childId).children) move(nested, dx, dy);
    };
    for (const atom of atoms) {
      const placed = atom.placeholder < 0 ? undefined : geometry.placeholders.at(atom.placeholder);
      if (!placed) continue;
      const item = layoutEntry(output, atom.id);
      const dx = parent.contentRect.left + placed.left + atom.left - item.rect.left;
      const dy = parent.contentRect.top + placed.top + atom.top - item.rect.top;
      move(atom.id, dx, dy);
    }
    for (const containerId of containers.reverse()) {
      const childRects = scene
        .get(containerId)
        .children.map((child) => output.get(child)?.rect)
        .filter((rect): rect is Rect => rect !== undefined);
      const union = unionRects(childRects);
      if (union) {
        const item = layoutEntry(output, containerId);
        output.set(containerId, { ...item, rect: union, contentRect: union });
      }
    }
    output.set(id, { ...parent, inlineParagraph: { text: value, styled } });
    return geometry.height;
  }

  /** Number of recorded inline dependents examined by the last sparse flush. */
  get lastFlushInlineDependencyVisits(): number {
    return this.#inlineDependencyVisits;
  }

  #forgetPlacedStyle(id: WidgetId): void {
    for (const ancestor of this.#placedStyles.get(id)?.deps.inlineHug?.ancestors ?? []) {
      const dependents = this.#inlineHugDependents.get(ancestor);
      dependents?.delete(id);
      if (dependents?.size === 0) this.#inlineHugDependents.delete(ancestor);
    }
    this.#placedStyles.delete(id);
  }

  #inlineHugDecision<T extends { readonly layout: LayoutState }>(
    scene: RetainedScene,
    styles: ReadonlyMap<WidgetId, T>,
    id: WidgetId,
    layout: LayoutState,
  ): InlineHugDecision {
    const ancestors: WidgetId[] = [];
    const value = this.#hugsWidth(scene, styles, id, true, layout, ancestors);
    return { value, ancestors };
  }

  /** Whether a box's width is its content's (fit-content): an auto-width
   * item that does not grow in a row, or is not stretched in a column, or
   * one that grows, stretches or fills a block inside a box whose width is
   * its content's. A menu's row is stretched across its column, and the
   * column is as wide as its widest row's content, so the row hugs too
   * (Skia wrapped every menu label that was wider than the 120px minimum).
   * Without `throughContainers`, only a box that hugs by itself counts. */
  #hugsWidth<T extends { readonly layout: LayoutState }>(
    scene: RetainedScene,
    styles: ReadonlyMap<WidgetId, T>,
    id: WidgetId,
    throughContainers: boolean,
    ownLayout?: LayoutState,
    ancestors?: WidgetId[],
  ): boolean {
    if (ancestors && !ancestors.includes(id)) ancestors.push(id);
    const layout = ownLayout ?? styles.get(id)?.layout;
    if (!layout || (layout.width !== undefined && layout.width.unit !== "auto")) return false;
    if (layout.position === "absolute" || layout.position === "fixed")
      return layout.left === undefined || layout.right === undefined;
    const parent = scene.get(id).parent;
    if (parent === null) return false;
    if (ancestors && !ancestors.includes(parent)) ancestors.push(parent);
    const outer = styles.get(parent)?.layout;
    const outward = () =>
      throughContainers && this.#hugsWidth(scene, styles, parent, true, undefined, ancestors);
    if (outer?.mode === "row") return (layout.grow ?? 0) <= 0 || outward();
    if (outer?.mode === "column") {
      const align =
        layout.alignSelf && layout.alignSelf !== "auto" ? layout.alignSelf : outer.align;
      return (align ?? "stretch") !== "stretch" || outward();
    }
    if (outer && (outer.mode === undefined || outer.mode === "block" || outer.mode === "stack"))
      return outward();
    return false;
  }

  /** Whether `row` hugs its content through its containers and `id` is
   *  its only growing child (the content-basis rule's second case). */
  #hugsThrough<T extends { readonly layout: LayoutState }>(
    scene: RetainedScene,
    styles: ReadonlyMap<WidgetId, T>,
    id: WidgetId,
    row: WidgetId,
  ): boolean {
    return this.#onlyGrower(scene, id, row) && this.#hugsWidth(scene, styles, row, true);
  }

  /** Whether `id` is the only child of `row` that grows. */
  #onlyGrower(scene: RetainedScene, id: WidgetId, row: WidgetId): boolean {
    return scene
      .get(row)
      .children.every((child) => child === id || (scene.get(child).state.layout.grow ?? 0) <= 0);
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
        const parentBefore = node.parent === null ? undefined : previous.get(node.parent);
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
            environment.measureText(
              text,
              layoutTypography(paint),
              box.width,
              styled,
              textWrap ?? null,
              id,
            ).height + box.extra;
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

  /** Bring the box tree in line with the scene's structure: boxes for gone
   *  nodes disposed, children reattached where they changed. */
  /** Bring the box tree up to date with the whole scene: every attached
   *  node is found again and every box list compared. */
  #restructureAll(scene: RetainedScene): void {
    const walked: WidgetId[] = [];
    this.#depths.clear();
    this.#childLists.clear();
    this.#holders.clear();
    this.#frameWindows.clear();
    const visit = (id: WidgetId, depth: number, holder: WidgetId | null): void => {
      if (!scene.has(id)) return;
      const node = scene.get(id);
      walked.push(id);
      this.#depths.set(id, depth);
      this.#childLists.set(id, node.children);
      if (holder !== null) this.#holders.set(id, holder);
      if (!this.#boxes.has(id)) this.#boxes.set(id, new EngineLayoutBox(this.#engine));
      if (node.kind === "window-body" && !this.#windowBodyViewports.has(id))
        this.#windowBodyViewports.set(id, new EngineLayoutBox(this.#engine));
      if (node.kind === "application-window") this.#frameWindows.add(id);
      for (const child of node.children) visit(child, depth + 1, id);
    };
    visit(scene.rootId, 0, null);
    this.#mark("structure walk");
    const attachedIds = this.#depths;
    for (const id of this.#inlineCache.keys())
      if (!attachedIds.has(id)) this.#inlineCache.delete(id);
    const staleBoxes = [...this.#boxes].filter(([id]) => !scene.has(id));
    const staleViewports = [...this.#windowBodyViewports].filter(
      ([id]) => !attachedIds.has(id) || scene.get(id).kind !== "window-body",
    );
    const stale = new Set(staleViewports.map(([, box]) => box));
    const viewportOf = (id: WidgetId) => {
      const viewport = this.#windowBodyViewports.get(id);
      return viewport && !stale.has(viewport) ? viewport : undefined;
    };
    const wanted = new Map<EngineLayoutBox, readonly EngineLayoutBox[]>();
    const idOf = new Map<EngineLayoutBox, WidgetId>();
    for (const id of walked) {
      const node = scene.get(id);
      const box = layoutEntry(this.#boxes, id);
      idOf.set(box, id);
      wanted.set(
        box,
        node.children.map((child) => viewportOf(child) ?? layoutEntry(this.#boxes, child)),
      );
      const viewport = viewportOf(id);
      if (viewport) wanted.set(viewport, [box]);
    }
    // A box no longer in the tree (its node released, or held by a released
    // owner) still holds its Yoga children: a child moving on from it would
    // have two owners, and Yoga then lays it out as NaN. Such a box gives
    // its children up; it gets them back if it is attached again.
    const orphans = [...this.#attached.keys()].filter(
      (box) => box !== this.#rootContainingBox && !wanted.has(box),
    );
    // Only the boxes whose children changed are touched (#2014): the rest
    // keep their Yoga cache, their leaf measures and their remembered
    // styles (which check children, parents and containing blocks for
    // themselves).
    const changed = [...wanted]
      .filter(([box, children]) => !sameBoxes(this.#attached.get(box), children))
      .map(([box, children]) => ({ box, id: idOf.get(box), children }));
    // A node moved to another parent may have other scrolled ancestors:
    // its placement (and its subtree's) is no longer known. A new node or
    // one that left needs nothing (a placement remembers its node).
    const formerParent = new Map<EngineLayoutBox, EngineLayoutBox>();
    for (const { box } of changed)
      for (const child of this.#attached.get(box) ?? []) formerParent.set(child, box);
    for (const box of orphans)
      for (const child of this.#attached.get(box) ?? []) formerParent.set(child, box);
    const moved = changed.some(({ box, children }) =>
      children.some((child) => {
        const former = formerParent.get(child);
        return former !== undefined && former !== box;
      }),
    );
    this.#applyStructure(changed, staleBoxes, staleViewports, orphans, moved);
    this.#mark("structure boxes");
    this.#order = walked;
    // A settled pass keeps only what is still laid out.
    const settled = this.#settled;
    if (settled) {
      const gone = (id: WidgetId) => !attachedIds.has(id);
      for (const map of [settled.styles, settled.flows, settled.scrollbarSizes])
        for (const id of map.keys()) if (gone(id)) map.delete(id);
      for (const set of [
        settled.inlineContexts,
        settled.inlineDescendants,
        settled.hiddenSubtree,
        settled.thinScrollbars,
      ])
        for (const id of set) if (gone(id)) set.delete(id);
    }
    for (const id of this.#readsContaining.keys())
      if (!attachedIds.has(id)) this.#readsContaining.delete(id);
  }

  /** Bring the box tree up to date with what the scene logged: `touched`
   *  holds every parent whose child list changed and every node that was
   *  added, moved, released or disposed. A subtree that joins is walked, and
   *  one that leaves; nothing else is. */
  #restructureTouched(scene: RetainedScene, touched: ReadonlySet<WidgetId>): StructureDelta {
    const joined = new Set<WidgetId>();
    const changed = new Map<
      EngineLayoutBox,
      { box: EngineLayoutBox; id: WidgetId | undefined; children: readonly EngineLayoutBox[] }
    >();
    /** Children a parent dropped that nothing holds yet. */
    const dropped = new Set<WidgetId>();
    let moved = false;
    const boxOf = (id: WidgetId) =>
      this.#windowBodyViewports.get(id) ?? layoutEntry(this.#boxes, id);
    /** `id` is attached at `depth`: its own boxes exist and its list is
     *  compared; a child that is new here (or deeper or shallower than it
     *  was) is examined in turn. */
    const examine = (id: WidgetId, depth: number): void => {
      const node = scene.get(id);
      if (!this.#depths.has(id)) {
        if (!this.#boxes.has(id)) this.#boxes.set(id, new EngineLayoutBox(this.#engine));
        if (node.kind === "window-body" && !this.#windowBodyViewports.has(id))
          this.#windowBodyViewports.set(id, new EngineLayoutBox(this.#engine));
        if (node.kind === "application-window") this.#frameWindows.add(id);
      }
      this.#depths.set(id, depth);
      const before = this.#childLists.get(id);
      const after = node.children;
      if (before !== after) {
        this.#childLists.set(id, after);
        if (before) {
          const kept = new Set(after);
          for (const child of before)
            if (!kept.has(child) && this.#holders.get(child) === id) dropped.add(child);
        }
      }
      for (const child of after) {
        const holder = this.#holders.get(child);
        if (holder === id && this.#depths.get(child) === depth + 1) continue;
        if (holder !== undefined && holder !== id) moved = true;
        this.#holders.set(child, id);
        dropped.delete(child);
        joined.add(child);
        examine(child, depth + 1);
      }
      const box = layoutEntry(this.#boxes, id);
      const children = after.map(boxOf);
      if (!sameBoxes(this.#attached.get(box), children)) changed.set(box, { box, id, children });
      const viewport = this.#windowBodyViewports.get(id);
      if (viewport && !sameBoxes(this.#attached.get(viewport), [box]))
        changed.set(viewport, { box: viewport, id: undefined, children: [box] });
    };
    const staleBoxes = new Map<WidgetId, EngineLayoutBox>();
    for (const id of touched) {
      if (!scene.has(id)) {
        // Disposed. One that was attached leaves with its subtree, below.
        const box = this.#boxes.get(id);
        if (box && !this.#depths.has(id)) staleBoxes.set(id, box);
        continue;
      }
      const depth = this.#depths.get(id);
      if (depth !== undefined) examine(id, depth);
    }
    // What was dropped and not taken up again leaves, with all it holds.
    const staleViewports: [WidgetId, EngineLayoutBox][] = [];
    const orphans: EngineLayoutBox[] = [];
    const settled = this.#settled;
    const left = new Set<WidgetId>();
    const leaving = [...dropped];
    for (let id = leaving.pop(); id !== undefined; id = leaving.pop()) {
      left.add(id);
      joined.delete(id);
      for (const child of this.#childLists.get(id) ?? [])
        if (this.#holders.get(child) === id) leaving.push(child);
      this.#depths.delete(id);
      this.#childLists.delete(id);
      this.#holders.delete(id);
      this.#frameWindows.delete(id);
      this.#inlineCache.delete(id);
      this.#readsContaining.delete(id);
      if (settled) {
        settled.styles.delete(id);
        settled.flows.delete(id);
        settled.scrollbarSizes.delete(id);
        settled.inlineContexts.delete(id);
        settled.inlineDescendants.delete(id);
        settled.hiddenSubtree.delete(id);
        settled.thinScrollbars.delete(id);
      }
      const box = this.#boxes.get(id);
      if (box) changed.delete(box);
      const viewport = this.#windowBodyViewports.get(id);
      if (viewport) {
        changed.delete(viewport);
        staleViewports.push([id, viewport]);
      }
      if (!box) continue;
      if (!scene.has(id)) staleBoxes.set(id, box);
      else if (this.#attached.has(box)) orphans.push(box);
    }
    this.#mark("structure walk");
    const parents = new Set<WidgetId>();
    for (const entry of changed.values()) if (entry.id !== undefined) parents.add(entry.id);
    this.#applyStructure([...changed.values()], [...staleBoxes], staleViewports, orphans, moved);
    this.#mark("structure boxes");
    this.#order = null;
    return { joined, left, parents };
  }

  /** Re-attach the boxes whose children changed and let go of the ones that
   *  left. Every changed box first gives up the children it no longer
   *  holds, so a box moving elsewhere in the same batch (even to a former
   *  descendant) is free before it is attached, and a leaf that gains
   *  children sheds its measure function first. */
  #applyStructure(
    changed: readonly {
      readonly box: EngineLayoutBox;
      readonly id: WidgetId | undefined;
      readonly children: readonly EngineLayoutBox[];
    }[],
    staleBoxes: readonly (readonly [WidgetId, EngineLayoutBox])[],
    staleViewports: readonly (readonly [WidgetId, EngineLayoutBox])[],
    orphans: readonly EngineLayoutBox[],
    moved: boolean,
  ): void {
    if (moved) this.#placement.forgetAll();
    for (const { box, id, children } of changed) {
      if (children.length && id !== undefined && this.#measures.delete(id)) box.measure(null);
      // The oracle's shadow re-attaches every child, as a first layout does.
      box.release(this.#exhaustive ? NO_BOXES : new Set(children));
      this.#attached.set(box, []);
    }
    for (const [id, box] of staleBoxes) {
      box.measure(null);
      box.children([]);
      this.#attached.delete(box);
      this.#measures.delete(id);
      this.#resolvedStyles.delete(id);
      this.#forgetPlacedStyle(id);
      this.#placement.forget(id);
    }
    for (const [, box] of staleViewports) {
      box.children([]);
      this.#attached.delete(box);
    }
    for (const box of orphans) {
      if (!this.#attached.has(box)) continue;
      box.children([]);
      this.#attached.delete(box);
    }
    for (const { box, children } of changed) {
      box.children(children);
      this.#attached.set(box, children);
    }
    for (const [id, box] of staleBoxes) {
      box.dispose();
      this.#boxes.delete(id);
    }
    for (const [id, box] of staleViewports) {
      box.dispose();
      this.#windowBodyViewports.delete(id);
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#shadow?.dispose();
    this.#shadow = null;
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
    this.#inlineHeights.clear();
    this.#inlineCache.clear();
    this.#rawOutput.clear();
    this.#rawStyles.clear();
    this.#rawOrigins.clear();
    this.#output.clear();
    this.#nodeChanges.length = 0;
    this.#placement.forgetAll();
    this.#forgetStyles();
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
  if (mode === undefined || mode === "block" || mode === "flow" || mode === "stack") return true;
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

/** Inline elements that can share a line in a plain DOM block. An authored
 * inline layout wins; text styles and native inline controls provide the
 * browser defaults that are absent from the semantic layout state. */
function inlineFormattingChild(node: SceneNode): boolean {
  if (node.state.layout.position === "absolute" || node.state.layout.position === "fixed")
    return false;
  if (node.state.layout.inline !== undefined) return node.state.layout.inline;
  if (node.kind === "text" || node.kind === "link")
    // An authored mode without `inline` is block-level, as the DOM lowers it
    // (`display: block`/`flex`/`grid`), whatever the text style's default.
    return (
      node.state.layout.mode === undefined &&
      (node.kind === "link" ||
        node.state.content.textStyle === "inline" ||
        node.state.content.textStyle === "bold" ||
        node.state.content.textStyle === "code")
    );
  return (
    node.kind === "image" ||
    node.kind === "icon" ||
    node.kind === "button" ||
    node.kind === "text-field" ||
    node.kind === "text-area" ||
    node.kind === "checkbox" ||
    node.kind === "radio"
  );
}

function shiftRect(rect: Rect, dx: number, dy: number): Rect {
  return {
    ...rect,
    left: rect.left + dx,
    right: rect.right + dx,
    top: rect.top + dy,
    bottom: rect.bottom + dy,
  };
}

function unionRects(rects: readonly Rect[]): Rect | null {
  if (!rects.length) return null;
  const left = Math.min(...rects.map((rect) => rect.left));
  const top = Math.min(...rects.map((rect) => rect.top));
  const right = Math.max(...rects.map((rect) => rect.right));
  const bottom = Math.max(...rects.map((rect) => rect.bottom));
  return { left, top, right, bottom, width: right - left, height: bottom - top };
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

function sliderLayout(
  orientation: "horizontal" | "vertical" | undefined,
  marks: ControlState["marks"],
  mobile = false,
) {
  const { width, height, margin } = sliderIntrinsicSize(orientation, marks, mobile);
  return {
    width: { unit: "px" as const, value: width },
    height: { unit: "px" as const, value: height },
    margin,
  };
}

interface ResolvedStyleMemo {
  readonly state: SceneNode["state"];
  readonly firstSibling: boolean;
  readonly lastSibling: boolean;
  readonly iconChild: boolean;
  readonly interaction: WidgetPaintContext | undefined;
  readonly layout: LayoutState;
  readonly paint: PaintState;
}

interface MeasureSpec {
  readonly inputs: unknown;
  readonly callback: MeasureCallback;
  readonly intrinsicMinimum?: number;
  readonly intrinsicWidth?: () => number;
}

interface InlineHugDecision {
  readonly value: boolean;
  readonly ancestors: readonly WidgetId[];
}

/** Everything a node's placement reads besides what a flush shares. */
interface PlacedStyleDeps {
  readonly layout: LayoutState;
  readonly paint: PaintState;
  readonly state: SceneNode["state"];
  readonly children: readonly WidgetId[];
  /** Inline formatting and a sole text leaf read the children's state;
   *  null when this placement did not inspect children beyond emptiness. */
  readonly childStates: readonly SceneNode["state"][] | null;
  readonly childChildren: readonly (readonly WidgetId[])[] | null;
  /** What a node reads of its parent's style: its layout and paint (not
   *  whether it is hovered), compared by identity. */
  readonly parentLayout: LayoutState | undefined;
  readonly parentPaint: PaintState | undefined;
  /** `#hugsWidth` reads the grandparent's layout. */
  readonly grandparentLayout: LayoutState | undefined;
  /** What the content-basis rule found hugging through containers, which
   *  reads further ancestors and the row's other children; absent when it
   *  did not look that far. Checked again before the placement is reused. */
  readonly hugsThrough?: boolean;
  readonly inlineHug?: InlineHugDecision;
  readonly withinInline: boolean;
  readonly parentInline: boolean;
  readonly parentHidden: boolean;
  readonly parentThin: boolean;
  readonly inlineHeight: number | undefined;
  readonly barV: boolean | undefined;
  readonly barH: boolean | undefined;
  /** Whether its style resolves a length against the containing block:
   *  the containing size is an input only then. */
  readonly readsContaining: boolean;
  readonly containingWidth: number;
  readonly containingHeight: number;
  readonly hovered: boolean | undefined;
  readonly pressed: boolean | undefined;
  readonly focusVisible: boolean | undefined;
  readonly frameBody: boolean;
  readonly imageWidth: number | undefined;
  readonly imageHeight: number | undefined;
}

interface PlacedStyleMemo {
  readonly deps: PlacedStyleDeps;
  readonly item: Omit<LaidOutNode, "rect" | "contentRect" | "transform">;
  readonly inlineContext: boolean;
  readonly hidden: boolean;
  readonly thin: boolean;
  readonly scrollbarSize: number | undefined;
}

/** Content fields that layout or style resolution actually inspect; non-layout
 *  metadata such as `tooltip` does not affect placement. */
function sameLayoutContent(
  a: SceneNode["state"]["content"],
  b: SceneNode["state"]["content"],
): boolean {
  return (
    a === b ||
    (a.text === b.text &&
      a.windowTitleLabel === b.windowTitleLabel &&
      a.styledText === b.styledText &&
      a.glyph === b.glyph &&
      a.canvasSurface === b.canvasSurface &&
      a.icon === b.icon &&
      a.textStyle === b.textStyle &&
      a.windowPaper === b.windowPaper)
  );
}

function sameLayoutSemantics(
  a: SceneNode["state"]["semantics"],
  b: SceneNode["state"]["semantics"],
): boolean {
  return (
    a === b ||
    (a.hasPopup === b.hasPopup &&
      a.expanded === b.expanded &&
      a.pressed === b.pressed &&
      a.selected === b.selected)
  );
}

function sameLayoutState(a: SceneNode["state"], b: SceneNode["state"]): boolean {
  return (
    a === b ||
    (a.layout === b.layout &&
      a.paint === b.paint &&
      sameLayoutSemantics(a.semantics, b.semantics) &&
      a.control === b.control &&
      a.interactions === b.interactions &&
      sameLayoutContent(a.content, b.content))
  );
}

/** True when two LayoutStates differ at most in existing px left/top offsets. */
function isPxPositionOnlyChange(a: LayoutState, b: LayoutState): boolean {
  if (a === b) return true;
  if (a.left !== b.left && (a.left?.unit !== "px" || b.left?.unit !== "px")) return false;
  if (a.top !== b.top && (a.top?.unit !== "px" || b.top?.unit !== "px")) return false;
  for (const key of Object.keys(a) as (keyof LayoutState)[]) {
    if (key === "left" || key === "top") continue;
    if (a[key] !== b[key]) return false;
  }
  for (const key of Object.keys(b) as (keyof LayoutState)[]) {
    if (key === "left" || key === "top") continue;
    if (a[key] !== b[key]) return false;
  }
  return true;
}

function sameParentLayout(a: LayoutState | undefined, b: LayoutState | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && isPxPositionOnlyChange(a, b));
}

function sameInheritedPaint(a: PaintState | undefined, b: PaintState | undefined): boolean {
  return (
    a === b ||
    (a !== undefined &&
      b !== undefined &&
      a.typography === b.typography &&
      a.foreground === b.foreground)
  );
}

function isMaskImageOnlyPaintChange(a: PaintState, b: PaintState): boolean {
  if (a === b) return true;
  if (
    a.recipe !== b.recipe ||
    (a.recipe !== undefined && a.recipe !== "plain") ||
    a.states !== undefined ||
    b.states !== undefined
  )
    return false;
  for (const key of Object.keys(a) as (keyof PaintState)[]) {
    if (key === "maskImage") continue;
    if (a[key] !== b[key]) return false;
  }
  for (const key of Object.keys(b) as (keyof PaintState)[]) {
    if (key === "maskImage") continue;
    if (a[key] !== b[key]) return false;
  }
  return true;
}

/** The children a placement read are the ones it reads now, in the same
 *  states, without allocating a list for the comparison. */
function sameChildState(
  scene: RetainedScene,
  children: readonly WidgetId[],
  deps: PlacedStyleDeps,
): boolean {
  if (deps.childStates === null || deps.childChildren === null)
    return (deps.children.length === 0) === (children.length === 0);
  if (deps.children !== children) {
    if (deps.childStates.length !== children.length) return false;
    for (let i = 0; i < children.length; i++) if (deps.children[i] !== children[i]) return false;
  }
  for (let i = 0; i < children.length; i++) {
    const child = scene.get(checkedInvariant(children[i], "required children[i]"));
    const prev = checkedInvariant(deps.childStates[i], "required deps.childStates[i]");
    if (!sameLayoutState(prev, child.state) || deps.childChildren[i] !== child.children)
      return false;
  }
  return true;
}

/** Every field of the closed WidgetPaintContext, so a comparison misses none. */
const PAINT_CONTEXT_KEYS = [
  "kind",
  "enabled",
  "hovered",
  "parentHovered",
  "pressed",
  "selected",
  "semanticPressed",
  "semanticSelected",
  "directIconChild",
  "menuOpen",
  "firstSibling",
  "lastSibling",
  "focused",
  "focusVisible",
  "focusWithin",
  "focusWithinVisible",
  "focusMarkVisible",
  "fileDropActive",
  "multiline",
] as const satisfies readonly (keyof WidgetPaintContext)[];
// A field added to WidgetPaintContext and not listed above fails here.
const PAINT_CONTEXT_COMPLETE: Exclude<
  keyof WidgetPaintContext,
  (typeof PAINT_CONTEXT_KEYS)[number]
> extends never
  ? true
  : never = true;
void PAINT_CONTEXT_COMPLETE;

function sameInteraction(
  a: WidgetPaintContext | undefined,
  b: WidgetPaintContext | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  for (const key of PAINT_CONTEXT_KEYS) if (a[key] !== b[key]) return false;
  return true;
}

/** Whether a layout moved, resized, transformed, added or removed any box.
 *  A transform counts: observers project boxes through every ancestor's
 *  transform, and a transform transition moves boxes without moving a rect. */
/** Whether a layout moved, resized, transformed, added or removed any box,
 *  and whether it changed anything a scroll extent reads (that, or a
 *  container's overflow or end padding). */
function changedAny(
  before: ReadonlyMap<WidgetId, LaidOutNode>,
  after: ReadonlyMap<WidgetId, LaidOutNode>,
  viewportsBefore: ReadonlyMap<WidgetId, Rect>,
  viewportsAfter: ReadonlyMap<WidgetId, Rect>,
): { moved: boolean; metrics: boolean } {
  if (before.size !== after.size || !plainEqual([...viewportsBefore], [...viewportsAfter]))
    return { moved: true, metrics: true };
  let metrics = false;
  for (const [id, node] of after) {
    const old = before.get(id);
    if (old === node) continue;
    if (!old || movedBox(old, node)) return { moved: true, metrics: true };
    if (!metrics && scrollMetricsDiffer(old, node)) metrics = true;
  }
  return { moved: false, metrics };
}

/** Whether a scroll container's own padding comes after this box. It does not
 *  after one placed at offsets of its own, as in CSS: a note laid over a whole
 *  padded pane fills it and makes nothing to scroll to. */
export function inFlow(item: Pick<LaidOutNode, "layout">): boolean {
  return item.layout.position !== "absolute" && item.layout.position !== "fixed";
}

/** Whether a node differs in what a scroll extent reads: its box, or its
 *  overflow, position and end padding (the threaded layout's `scrollMetricDiffers`). */
function scrollMetricsDiffer(old: LaidOutNode, node: LaidOutNode): boolean {
  return (
    movedBox(old, node) ||
    old.layout.overflowX !== node.layout.overflowX ||
    old.layout.overflowY !== node.layout.overflowY ||
    old.layout.position !== node.layout.position ||
    old.layout.paddingRight !== node.layout.paddingRight ||
    old.layout.paddingBottom !== node.layout.paddingBottom ||
    !plainEqual(old.layout.padding, node.layout.padding)
  );
}

/** Whether one node's box moved, resized, transformed or was hidden. */
function movedBox(old: LaidOutNode, node: LaidOutNode): boolean {
  return (
    !plainEqual(old.rect, node.rect) ||
    !plainEqual(old.contentRect, node.contentRect) ||
    !plainEqual(old.transform, node.transform) ||
    !plainEqual(old.scrollbarGutter, node.scrollbarGutter) ||
    old.layout.hidden !== node.layout.hidden
  );
}
