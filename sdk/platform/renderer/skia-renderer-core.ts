import { pointerButtonBit } from "../pointer-buttons.ts";
import { requiredValue as checkedInvariant } from "../required-value.ts";
import {
  PROSE_TEXT_ENTRY,
  textEntryForControl,
  VERBATIM_TEXT_ENTRY,
  type TextEntryTraits,
} from "./text-entry.ts";
import { ownerDbg, ownerDebugEnabled } from "../tab-routing-debug.ts";
import { debugFlag, flagLog } from "../perf-debug.ts";
import { noteTurn, timeTurn, turnWatching } from "../turn-watch.ts";
import type { TextCaretStyle } from "./text-caret.ts";
import { pagesOfPicture, type DocumentPages, type PrintDocument } from "./document-pages.ts";
import { pdfPrintableHeight, pdfPrintableWidth, type PdfPageSetup } from "./pdf-image-pages.ts";
import { inheritedTypography, printedPages, printedSnapshot } from "./skia-widget-print.ts";
import {
  installSkiaPerformance,
  skiaFrameProfiler,
  profileSkiaFrame,
  noteSkiaPhase,
} from "./skia-performance.ts";
import { nearestPixel } from "./device-grid.ts";
import { SkiaVideos, type SkiaVideoProvider } from "./skia-video.ts";
import type { TextMeasureScope } from "./skia-deferred-measure.ts";
import { isPressTarget } from "./interaction-tracker.ts";
import { prepareCopiedText, prepareCopiedRichText, preparePastedText } from "../clipboard.ts";
import { interactionKeyIsLocal } from "../local-keys.ts";
import type { TypographyState } from "./types.ts";
import { SkiaDrawingSurface, pixelsWithin } from "../drawing/skia-surface.ts";
import {
  hasLayerMutation,
  replayLayerMutations,
  replayPicture,
  type FontSpec,
} from "../drawing/surfaces.ts";
import type { DrawingPicture } from "../drawing/thread.ts";
import {
  boxAround,
  joinedChange,
  pictureChange,
  type CanvasChange,
  type ChangedBox,
} from "../drawing/picture-change.ts";
import { heldMouseButton } from "../terminal/term-protocol.ts";
import { continuesClickSequence, withinClickSlop } from "./click-sequence.ts";
import type { CodeEditorBounds } from "./code-editor-contract.ts";
import { SkiaTerminal } from "./skia-terminal.ts";
import { richTextDropCopies } from "./rich-text-drag.ts";
import { editorPrimaryModifier, type EditorKeyboardPlatform } from "./editor-key.ts";
import {
  editingAccessibility,
  editingAccessibilityInput,
  type EditingAccessibilitySnapshot,
  type EditingAccessibilityAction,
} from "./editing-accessibility.ts";
import { SkiaEditorSurface } from "./skia-editor.ts";
import type { EditorChrome } from "./editor-chrome-contract.ts";
import { SkiaRichText } from "./skia-rich-text.ts";
import { RICH_TEXT_PROFILE_LOOKS } from "./rich-text-profiles.ts";
import type { EditingInput } from "./editing-contract.ts";
import type { SkiaWindowEffects } from "./skia-window-effects.ts";
import type {
  ExternalDropFile,
  FileDragSnapshot,
  FileDropPoint,
  HeldFileDrop,
} from "./file-transfer-contract.ts";
import {
  frameEdgeAt,
  WINDOW_RESIZE_GRIP,
  windowResizeGeometry,
  withContentSizeLimits,
  type WindowResizeEdge,
  type WindowResizeMetrics,
} from "./window-resize.ts";
import {
  windowDragPosition,
  windowDragEndPosition,
  type WindowDragEnd,
  windowDragStarted,
} from "./window-frame-math.ts";
import { FRAME_EDGE } from "./frame-defaults.ts";
import {
  WINDOW_FRAME_MOTION,
  windowCollapseProgress,
  windowMoveProgress,
} from "./window-motion.ts";
import { inverseTransformPoint, isIdentityTransform, transformPoint } from "./paint-transform.ts";
import { SLIDER_DEFAULTS, sliderGeometry, sliderPointerFraction } from "./slider-defaults.ts";
import { glyphRaster } from "./glyph-layout.ts";
import {
  clientBoxRect,
  outlineRect,
  paddingBoxRect,
  roundedBox,
  roundedBoxContains,
} from "./box-geometry.ts";
import type {
  SkiaApi as CanvasKit,
  SkiaSurface as Surface,
  SkiaCanvas,
  SkiaImage as Image,
  SkiaPaint,
  SkiaPicture,
  ClipOp,
} from "./skia-api.ts";
import type {
  CanvasTextInputArea,
  EventModifiers,
  HostFocusRequest,
  HostFocusRequestResult,
  HeldKeyOperationReceipt,
  KeyDefaultResult,
  KeyDeliveryResult,
  KeyValueSample,
  LayoutState,
  PaintState,
  PrintOptions,
  Rect,
  WindowFramePaperPalette,
  RenderCommand,
  RenderPatch,
  RenderResult,
  RenderSnapshot,
  RendererInputConfig,
  WidgetEventSink,
  WidgetEventResponse,
  WidgetHostInputSink,
  WidgetId,
  WidgetKind,
  WidgetRenderer,
  WidgetState,
  CanvasWorkerContext,
} from "./types.ts";
import type { DesktopPointerSample, DesktopWheelSample } from "../desktop-input-routing.ts";
import type { UiEnvironmentServices } from "../ui-environment.ts";
import {
  RENDERER_SNAPSHOT_ADMISSION,
  type RendererSnapshotAdmission,
} from "./renderer-admission.ts";
import {
  consoleSkiaDegradationSink,
  requireSkiaSnapshots,
  SkiaDegradationReporter,
  skiaPaintDegradation,
  type SkiaDegradationSink,
} from "./skia-capability-admission.ts";
import type {
  CheckProjectionValue,
  CheckRendererContract,
  PreparedCheckProjection,
} from "./check-control-contract.ts";
import type {
  PreparedSliderProjection,
  SliderControlEffect,
  SliderControlResult,
  SliderProjectionValue,
  SliderRendererContract,
} from "./slider-control-contract.ts";
import type {
  ClientDecoration,
  PreparedWindowFrameProjection,
  WindowFrameCommand,
  WindowFrameCommandResult,
  WindowFrameContextHandler,
  WindowFrameGeometry,
  WindowFrameAuthoredGeometry,
  WindowFrameIdentity,
  WindowFrameProjectionInput,
  WindowFrameProjectionState,
  WindowFrameRendererContract,
  WindowFrameRect,
  WindowFramePacer,
  WindowFramePositionClamp,
  WindowFrameBooleanSource,
  WindowContentSizeLimits,
  WindowInputMargins,
  WindowFrameAppearance,
} from "./window-frame-contract.ts";
import {
  boundedInputMargins,
  normalizeWindowFrameGeometry,
  copyWindowFramePaperAppearance,
  copyWindowFramePaperSnapshot,
  resolveWindowFrameLength,
  validateWindowFrameBodySize,
  validateWindowFrameSnapshotGeometry,
  type WindowFrameLength,
} from "./window-frame-contract.ts";
import { RetainedScene, type SceneNode } from "./retained-scene.ts";
import {
  validateGridAutoFillLayoutInput,
  validateGridAutoFillSnapshot,
} from "./layout-contract.ts";
import {
  EngineSceneLayout,
  inFlow,
  type LaidOutNode,
  type SceneLayoutEnvironment,
} from "./scene-layout-core.ts";
import type { LayoutYogaEngine } from "./yoga-engine.ts";
import type { WidgetPaintContext } from "./widget-defaults.ts";
import {
  ESCALATE_FLUSH_MS,
  ESCALATE_NODES,
  ThreadedSceneLayout,
  hitDiffers,
  layoutThreadMode,
  type LayoutThreadMode,
} from "./threaded-scene-layout.ts";
import { layoutThreadDebug } from "./skia-layout-thread-debug.ts";
import {
  layoutPhaseDebugEnabled,
  legacyVisibilityWalk,
  noteLayoutPhase,
} from "./skia-layout-phase-debug.ts";
import { plainClone, plainEqual } from "./plain-equal.ts";
import {
  flushDebugEnabled,
  noteFlush,
  noteFlushPhase,
  noteSkippedFlush,
} from "./skia-flush-debug.ts";
import { hitDebugEnabled, noteHitReuse, noteHitWalk } from "./skia-hit-debug.ts";
import {
  legacyScrollMetricsKey,
  noteScrollMetrics,
  scrollMetricsDebugEnabled,
} from "./skia-scroll-metrics-debug.ts";
import {
  noteWindowPicture,
  forgetWindowPicture,
  installPictureDebug,
  damageDebugEnabled,
  damageVerifyEnabled,
  noteDamageDebug,
  noteDamageVerified,
  noteScrollCopy,
  pictureCachingEnabled,
} from "./skia-picture-debug.ts";
import { maskPictures, windowPictures, type PictureOwner } from "./skia-picture-budget.ts";
import {
  beginPaintTraceFrame,
  endPaintTraceFrame,
  BLIT_OCCLUDED,
  BLIT_SKIPPED,
  noteBlitSkipped,
  notePaint,
  paintTraceEnabled,
  type PaintOutcome,
  type PaintTraceGeometry,
} from "./skia-paint-trace.ts";
import {
  drainHeldWindowPatch,
  setFramePatchDrainCapable,
  onWindowPresentationResumed,
  windowPresentationHeld,
  windowWorkDeferred,
} from "../window-work.ts";
import { windowBudget } from "../window-budget.ts";
import { frameDebug, frameDebugUnmount } from "./skia-frame-debug.ts";
import { scrollAlignmentDelta } from "./scroll-alignment.ts";
import {
  skiaScrollbarGeometry,
  skiaScrollbarHover,
  type SkiaScrollbarAxis,
  type SkiaScrollbarHover,
} from "./skia-scrollbar.ts";
import {
  countImageDraws,
  imageDrawsCounted,
  SkiaImages,
  type SkiaImageResult,
  type SkiaImageSource,
} from "./skia-images.ts";
import { beginMaskFrame, iconAtlasPictures, SkiaMasks } from "./skia-masks.ts";
import { SkiaText } from "./skia-text.ts";
import {
  SkiaPainter,
  glyphFilterBoundsSupported,
  type PaintViewportExtent,
  type ThemePalette,
} from "./skia-painter.ts";
import {
  animatedPaintExtent,
  animatedRootExtent,
  ownScrollFreePaintExtent,
  placeExtent,
  scrollFreePaintExtents,
  updateScrollFreePaintExtents,
  unionRects,
  type PaintCull,
  type PaintExtent,
  type ScrollFreeExtents,
} from "./paint-extent.ts";
import { PaintExtentIndex } from "./paint-extent-index.ts";
import { BOX_PAINT_KINDS } from "./own-paint.ts";
import { scrollShift, shiftLaidOut } from "./layout-delta.ts";
import {
  carriedDamage,
  edgeBand,
  edgeOverlap,
  planScrollCopy,
  type ScrollCopy,
  type ScrollMove,
} from "./scroll-shift.ts";
import {
  FULL_DAMAGE,
  NO_DAMAGE,
  WINDOW_PICTURE_GUTTER,
  bounds as damageBounds,
  clipRegion,
  subtractOpaque,
  toDeviceInner,
  diffRoots,
  isEmpty as damageIsEmpty,
  occludeContent,
  regionFor,
  toDevice,
  unionDamage,
  type OutputDamage,
  type RootPresentation,
  type StackKey,
} from "./output-damage.ts";
import {
  installOutputDamageDebug,
  noteOutputDamageFrame,
  leftBehind,
  noteCanvasCheck,
  pictureDelta,
  outputDamageDebug,
  outputDamageDisabled,
  opaqueRegionsDisabled,
} from "./output-damage-debug.ts";
import { unpaintedLayoutMetadataOnly } from "./skia-damage-change.ts";
import { SkiaWidgetMotion } from "./skia-widget-motion.ts";
import { printPalette, resolveThemeColor } from "../theme-palette.ts";
import { vectorHitAt, vectorScenePoint } from "./vector-canvas-geometry.ts";
import { SkiaCanvasSurface } from "./skia-canvas-surface.ts";
import { SkiaPdfPages } from "./skia-pdf-pages.ts";
import { storageHost } from "../storage-host.ts";
import { SkiaTextShadowError, type StyledParagraph } from "./skia-paragraph.ts";
import type { WrapBand } from "./float-wrap.ts";
import {
  TextSelection,
  compareDocumentOrder,
  wordRange,
  type SelectableText,
} from "./text-selection.ts";
import { SkiaMediaPlayers } from "./skia-media.ts";
import type { AudioMedia } from "../media-contract.ts";
import { PDF_PAGE_DEFAULT } from "./pdf-page-contract.ts";
import type { CanvasWorkerTransfer } from "./canvas-values-contract.ts";
import { validateCanvasSurfaceAction } from "./canvas-surface-contract.ts";
import { nextPointerPress } from "./pointer-press.ts";

/** Steps per device pixel a window raster's placement is compared in. Finer
 *  than any visible offset (a 2^-20 px error changes no 8-bit value), far
 *  coarser than floating-point drift (~1e-13 px). */
const PLACEMENT_STEPS = 2 ** 20;
/** Lengths that do not depend on content: an image box sized in them keeps
 *  its size whatever the image's natural size turns out to be. */
const CONTENT_INDEPENDENT_UNITS: ReadonlySet<string> = new Set([
  "px",
  "em",
  "character",
  "viewport-width",
  "viewport-height",
]);
function imageBoxFixed(layout: LayoutState): boolean {
  return (
    !!layout.width &&
    CONTENT_INDEPENDENT_UNITS.has(layout.width.unit) &&
    !!layout.height &&
    CONTENT_INDEPENDENT_UNITS.has(layout.height.unit)
  );
}

/** A device coordinate within float drift of a whole pixel is that pixel, so
 *  `floor`/`ceil` of the raster's bounds cannot flip on rounding error. */
function nearDevicePixel(value: number): number {
  const whole = Math.round(value);
  return Math.abs(value - whole) < 1e-6 ? whole : value;
}

/** Keep nearby changes together without repainting a whole window for many
 * scattered small invalidations. Each region is a separate root traversal.
 * Touching regions merge unless their union mostly covers neither: a
 * scroll's exposed strip and its scrollbar column meet at a corner, and
 * their union is the whole view the copy just kept (overlapping regions
 * are each cleared and painted, so the overlap is painted twice, alike). */
function addBoundedDamage(regions: Rect[], next: Rect, maxArea: number): boolean {
  let merged = next;
  for (let i = 0; i < regions.length; ) {
    const region = checkedInvariant(regions[i], "required regions[i]");
    if (
      merged.right < region.left ||
      region.right < merged.left ||
      merged.bottom < region.top ||
      region.bottom < merged.top ||
      unionWaste(merged, region) > Math.min(area(merged), area(region))
    ) {
      i++;
      continue;
    }
    merged = unionRects(merged, region);
    regions.splice(i, 1);
    i = 0;
  }
  regions.push(merged);
  // A small window can record its whole picture faster than walking it a
  // dozen times. On ANGLE Metal four coalesced regions had lower median paint
  // cost than a full record in both a 35-node window and Glyphs (design §19).
  if (regions.length > 4) {
    let bestI = 0;
    let bestJ = 1;
    let best = unionRects(
      checkedInvariant(regions[0], "required regions[0]"),
      checkedInvariant(regions[1], "required regions[1]"),
    );
    let bestAdded =
      best.width * best.height -
      checkedInvariant(regions[0], "required regions[0]").width *
        checkedInvariant(regions[0], "required regions[0]").height -
      checkedInvariant(regions[1], "required regions[1]").width *
        checkedInvariant(regions[1], "required regions[1]").height;
    for (let i = 0; i < regions.length; i++)
      for (let j = i + 1; j < regions.length; j++) {
        const union = unionRects(
          checkedInvariant(regions[i], "required regions[i]"),
          checkedInvariant(regions[j], "required regions[j]"),
        );
        const added =
          union.width * union.height -
          checkedInvariant(regions[i], "required regions[i]").width *
            checkedInvariant(regions[i], "required regions[i]").height -
          checkedInvariant(regions[j], "required regions[j]").width *
            checkedInvariant(regions[j], "required regions[j]").height;
        if (added < bestAdded) {
          bestI = i;
          bestJ = j;
          best = union;
          bestAdded = added;
        }
      }
    regions.splice(bestJ, 1);
    regions.splice(bestI, 1);
    return addBoundedDamage(regions, best, maxArea);
  }
  return regions.reduce((area, region) => area + region.width * region.height, 0) <= maxArea;
}

function sameRect(a: Rect, b: Rect): boolean {
  return a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;
}

function area(rect: Rect): number {
  return rect.width * rect.height;
}
/** What a union of two rects covers that neither does. */
function unionWaste(first: Rect, second: Rect): number {
  const overlap =
    Math.max(0, Math.min(first.right, second.right) - Math.max(first.left, second.left)) *
    Math.max(0, Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top));
  return area(unionRects(first, second)) - area(first) - area(second) + overlap;
}

/** The interaction values a painter reads directly, whether or not the
 *  scene or layout changed: a hovered node, a hovered link or scrollbar,
 *  the focused node and its look. A window's picture inputs and a display
 *  list's presentation inputs both carry them. */
interface InteractionValues {
  readonly hover: WidgetId | null;
  readonly hoverLink: { readonly id: WidgetId } | null;
  readonly scrollbarHover: { readonly id: WidgetId } | null;
  readonly focus: WidgetId | null;
  readonly focusVisible: boolean;
  /** Only a window records it; a display list has no editing look. */
  readonly editingFocused?: boolean;
  readonly active: boolean;
}

/** The paint inputs a cached display list depends on
 *  (`#presentationInputs`); a change to any re-records. */
interface PresentationInputs extends InteractionValues {
  readonly scene: number;
  readonly layout: number;
  readonly paint: number;
  readonly scroll: number;
  readonly fonts: number;
  readonly images: number;
  readonly masks: number;
  readonly palette: ThemePalette;
  readonly colorScheme: "light" | "dark" | undefined;
  readonly reducedMotion: boolean | undefined;
  readonly scale: number;
}

/** Add to `damage` where the interaction values that changed between
 *  `previous` and `current` repaint: the old and new extents of the hovered
 *  node, link, scrollbar and focus target (the painter reads these
 *  directly, so their nodes repaint whether or not they relaid). `before`
 *  gives a node's extent as the picture being replaced drew it, `after` as
 *  the next one will. False when an extent is unbounded or the damage no
 *  longer fits in `maxArea`, and when a paper window's scrollbars (read at
 *  paint time) depend on activation, which changed. One implementation for
 *  window pictures and display lists. */
function addInteractionDamage(
  previous: InteractionValues,
  current: InteractionValues,
  extents: {
    readonly before: (id: WidgetId) => PaintExtent | undefined;
    readonly after: (id: WidgetId) => PaintExtent | undefined;
  },
  damage: Rect[],
  maxArea: number,
  paperScrollbar: boolean,
): boolean {
  const add = (id: WidgetId | null | undefined): boolean => {
    if (id == null) return true;
    for (const extent of [extents.before(id), extents.after(id)]) {
      if (extent === null) return false;
      if (extent && !addBoundedDamage(damage, extent, maxArea)) return false;
    }
    return true;
  };
  let bounded = true;
  if (previous.hover !== current.hover) bounded = add(previous.hover) && add(current.hover);
  if (bounded && !plainEqual(previous.hoverLink, current.hoverLink))
    bounded = add(previous.hoverLink?.id) && add(current.hoverLink?.id);
  if (bounded && !plainEqual(previous.scrollbarHover, current.scrollbarHover))
    bounded = add(previous.scrollbarHover?.id) && add(current.scrollbarHover?.id);
  if (
    bounded &&
    (previous.focus !== current.focus ||
      previous.focusVisible !== current.focusVisible ||
      previous.editingFocused !== current.editingFocused ||
      previous.active !== current.active)
  )
    bounded = add(previous.focus) && add(current.focus);
  // Paper scrollbars read activation at paint time, even when their layout
  // and scene nodes did not change. A paper window may have many scrollers;
  // repaint it rather than scan them on each activation.
  if (bounded && previous.active !== current.active && paperScrollbar) bounded = false;
  return bounded;
}

/** Why a display list cannot be drawn around its animating nodes. */
type RegionsRefused =
  | { readonly refused: "unbounded"; readonly id: WidgetId }
  | { readonly refused: "cover"; readonly share: number }
  | { readonly refused: "none" }
  | { readonly refused: "root" };

/** What `SkiaTree.blit` draws, as the root's last `prepare` decided it:
 *  nothing (not laid out yet), the cached window raster, a live paint, the
 *  retained display list, the list around its animating nodes' regions, or
 *  a list recorded for this frame only (it sampled a surface, or the budget
 *  refused it), deleted at the next `prepare`. */
type BlitPlan =
  | { readonly kind: "none" }
  | { readonly kind: "cached" }
  | { readonly kind: "direct" }
  | { readonly kind: "list" }
  | { readonly kind: "around"; readonly regions: readonly Rect[] }
  | { readonly kind: "once"; readonly picture: SkiaPicture };

const NO_BLIT: BlitPlan = { kind: "none" };

/** What a root's `prepare` changed, before it is put in desktop px:
 *  nothing, everything it presents (old and new bounds), or rects in the
 *  root's own coordinates. */
type RootChange = "none" | "bounds" | readonly Rect[];

/** The running `drawSurface` composition's number (the last one's outside
 *  any). A root prepared in it, whose state has not moved since, blits
 *  without preparing again. Each composition takes a fresh number from
 *  `compositions`; a nested one gives the outer its number back, so the
 *  outer's roots still read as prepared in it. */
let composition = 0;
let compositions = 0;
/** A `drawSurface` composition is running: a second prepare of a root in
 *  it supersedes the first (`SkiaTree.takeLateDamage`). */
let composing = false;
/** The running composition's frame: `nested` once another `drawSurface`
 *  ran inside it, which re-prepares roots under another number and so can
 *  lose their late damage. Such a frame presents full damage. */
let openFrame: { nested: boolean } | null = null;

/** What `drawSurface` did: whether it drew the frame, and what it changed
 *  on the surface, in device pixels. */
export interface SurfaceDrawResult {
  readonly drawn: boolean;
  readonly damage: OutputDamage;
}

/** The caller's word on the frame: `bufferAge` 1 when the surface still
 *  holds the frame this renderer last drew on it, 0 when it may not (just
 *  made, resized, lost). `displayPeriodMs` is the host's frame interval;
 *  the frame-end drain fits inside it (16.7 ms when not given). */
export interface SurfaceFrame {
  readonly bufferAge: 0 | 1;
  readonly displayPeriodMs?: number;
  /** Where nothing is drawn the surface is clear, not the theme's
   *  background: what is behind an OS window shows there. */
  readonly seeThrough?: boolean;
  /** Where the surface's top-left corner lies in the roots' coordinates,
   *  CSS px, when it is not (0, 0): the surface shows part of a larger
   *  plane (a standalone app's popup window shows its menu at the place the
   *  menu has in its opener window's coordinates). A frame with an origin
   *  composes whole, and takes no window effects. */
  readonly origin?: { readonly left: number; readonly top: number };
}

const CLEAR: ThemePalette["background"] = { rgb: [0, 0, 0], opacity: 0 };

const UNDRAWN: SurfaceDrawResult = Object.freeze({ drawn: false, damage: NO_DAMAGE });

/** Device px of a desktop-px damage on a surface: each rect scaled, rounded
 *  out, outset and clamped (`toDevice`), then capped (`unionDamage`). */
function deviceDamage(
  damage: OutputDamage,
  scale: number,
  size: { width: number; height: number },
): OutputDamage {
  if (damage.kind === "full") return FULL_DAMAGE;
  const list: Rect[] = [];
  for (const rect of damage.rects) {
    const device = toDevice(rect, scale, size);
    if (device) list.push(device);
  }
  return unionDamage(rectDamage(list), NO_DAMAGE, size);
}

/** Four device-px strips along a surface's edges: the debug tint of a full
 *  frame, which would otherwise make every later frame full too. */
function surfaceEdges(size: { width: number; height: number }): Rect[] {
  const band = Math.min(6, size.width, size.height);
  const rect = (left: number, top: number, right: number, bottom: number): Rect => ({
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  });
  return [
    rect(0, 0, size.width, band),
    rect(0, size.height - band, size.width, size.height),
    rect(0, band, band, size.height - band),
    rect(size.width - band, band, size.width, size.height - band),
  ];
}

/** What the compositor remembers of the last frame it drew on a surface. */
interface SurfaceRecord {
  readonly presentations: readonly RootPresentation[];
  /** Device px the damage tint covered; repainted by the next frame. */
  readonly tint: readonly Rect[];
  /** Roots that were rolling up or down (`SkiaTree.shade`). */
  readonly shading: ReadonlyMap<number, Rect | null>;
  readonly background: string;
  readonly scale: number;
  readonly width: number;
  readonly height: number;
}

const NO_NODES: ReadonlySet<WidgetId> = new Set();

/** Both damages: full if either is. */
function mergeDamage(a: OutputDamage, b: OutputDamage): OutputDamage {
  if (a.kind === "full" || b.kind === "full") return FULL_DAMAGE;
  if (b.rects.length === 0) return a;
  if (a.rects.length === 0) return b;
  return rectDamage([...a.rects, ...b.rects]);
}

const EMPTY_STAMP = {
  composition: -1,
  scene: -1,
  layout: -1,
  paint: -1,
  scroll: -1,
  left: NaN,
  top: NaN,
  scale: NaN,
  visible: false,
  hover: null as WidgetId | null,
  hoverLink: null as unknown,
  scrollbarHover: null as unknown,
  focus: null as WidgetId | null,
  focusVisible: false,
  active: false,
  damaged: -1,
  fonts: -1,
  images: -1,
  masks: -1,
  effect: null as unknown,
  notResponding: false,
  deferred: false,
  held: false,
  laidOut: false,
};

function offsetRect(rect: Rect, left: number, top: number): Rect {
  return {
    left: rect.left + left,
    top: rect.top + top,
    right: rect.right + left,
    bottom: rect.bottom + top,
    width: rect.width,
    height: rect.height,
  };
}

/** Rects as damage: the empty ones dropped, each one once. */
function rectDamage(list: readonly Rect[]): OutputDamage {
  const kept: Rect[] = [];
  for (const r of list)
    if (
      r.right > r.left &&
      r.bottom > r.top &&
      !kept.some(
        (k) => k.left === r.left && k.top === r.top && k.right === r.right && k.bottom === r.bottom,
      )
    )
      kept.push(r);
  return kept.length ? { kind: "rects", rects: kept } : NO_DAMAGE;
}

/** The same nodes, in any order. */
function sameAnimatingNodes(
  now: readonly { readonly id: WidgetId }[],
  recorded: readonly WidgetId[],
): boolean {
  if (now.length !== recorded.length) return false;
  for (const { id } of now) if (!recorded.includes(id)) return false;
  return true;
}

/** Theme colours as they print (ink on paper). */
const PRINT_PALETTE = printPalette();
/** Paper's pixels to a CSS px, for what is a picture on it: 288 to the inch. */
const PRINT_DENSITY = 3;
/** The longest side a canvas drawn anew for paper has, pixels. */
const PRINT_CANVAS_MAX = 4096;
/** How long a print waits for its icons and pictures, ms. */
const PRINT_LOAD_MS = 5000;

/** `image` as one of its own, whatever surface it came from. */
function copiedImage(kit: CanvasKit, image: Image | null, owned = true): Image | null {
  if (!image) return null;
  try {
    const bytes = image.encodeToBytes();
    const copy = bytes && kit.MakeImageFromEncoded(bytes);
    if (!copy) throw new Error("A picture could not be read for paper");
    return copy;
  } finally {
    if (owned) image.delete();
  }
}

type ScrollOffset = { readonly left: number; readonly top: number };

const NO_SCROLL: ReadonlyMap<WidgetId, ScrollOffset> = new Map();
/** How many changed nodes a repaint's damage is still worked out from, node
 *  by node, against the picture's snapshot. Past it the window is recorded
 *  again in full. A windowed grid's turnover of a row or two (each tile a few
 *  nodes, as many leaving as arriving) must fit, or every row a scroll
 *  crosses costs a full record; the damage's area is bounded separately. */
const SNAPSHOT_DAMAGE_CHANGES = 1024;

/** A presented image's laid-out nodes as if nothing were scrolled, with each
 *  node's parent then: where a node that has since left was drawn. */
interface PictureNodes {
  readonly nodes: Map<WidgetId, LaidOutNode>;
  readonly parents: Map<WidgetId, WidgetId | null>;
  /** Each node's scene state and child list then (both replaced, never
   *  mutated, on a change): a node whose only change is which children it
   *  has paints nothing new itself. */
  readonly scene?: Map<
    WidgetId,
    { readonly state: unknown; readonly children: readonly WidgetId[] }
  >;
  /** Each scroller's content extent then, which its bars show: no node of
   *  its own says when that changes (a row added to the list it holds). */
  scrollSizes?: Map<WidgetId, ScrollSize>;
  /** The layout instance and `nodeRevision` these maps describe, so an
   *  `EngineSceneLayout` can diff and update them in place via `changesSince`. */
  readonly layout?: object;
  nodeRevision?: number;
}
type ScrollSize = { readonly width: number; readonly height: number };

/** Where a scroller's bars paint (scroll-free): its padding box beside the
 *  client box it clips its content to. */
function scrollBarRects(laid: LaidOutNode): Rect[] {
  const padding = paddingBoxRect(laid.rect, laid.paint);
  const view = clientBoxRect(laid.rect, laid.paint, laid.scrollbarGutter);
  const bars: Rect[] = [];
  if (view.right < padding.right)
    bars.push({ ...padding, left: view.right, width: padding.right - view.right });
  if (view.bottom < padding.bottom)
    bars.push({ ...padding, top: view.bottom, height: padding.bottom - view.bottom });
  return bars;
}

/** The box `id`'s clipping ancestors leave it to paint in (window units),
 *  read through `parent`, `laid` (scroll-free) and `shift` (where each
 *  ancestor's box is placed): damage beyond it cannot show. `null` when
 *  nothing clips it, or a transform on the way puts the clips in other
 *  coordinates. A clip only narrows the axis it clips; a rounded one is
 *  within its box. */
function clipChain(
  id: WidgetId,
  parent: (id: WidgetId) => WidgetId | null,
  laid: (id: WidgetId) => LaidOutNode | undefined,
  shift: (id: WidgetId) => { readonly dx: number; readonly dy: number },
): Rect | null {
  let left = -Infinity,
    top = -Infinity,
    right = Infinity,
    bottom = Infinity;
  for (let at = parent(id); at !== null; at = parent(at)) {
    const node = laid(at);
    if (!node) return null;
    const [a, b, c, d, e, f] = node.transform;
    if (a !== 1 || b !== 0 || c !== 0 || d !== 1 || e !== 0 || f !== 0) return null;
    const x = clipsOverflow(node.layout.overflowX),
      y = clipsOverflow(node.layout.overflowY);
    if (!x && !y) continue;
    const { dx, dy } = shift(at);
    const box = paddingBoxRect(node.rect, node.paint);
    if (x) {
      left = Math.max(left, box.left + dx);
      right = Math.min(right, box.right + dx);
    }
    if (y) {
      top = Math.max(top, box.top + dy);
      bottom = Math.min(bottom, box.bottom + dy);
    }
  }
  if (left === -Infinity && top === -Infinity && right === Infinity && bottom === Infinity)
    return null;
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}
function clipsOverflow(value: string | undefined): boolean {
  return value === "hidden" || value === "auto" || value === "scroll";
}
/** `extent` within `clip`: nothing (`undefined`) when they do not meet. */
function clipExtent(extent: PaintExtent | undefined, clip: Rect | null): PaintExtent | undefined {
  if (!extent || !clip) return extent;
  const left = Math.max(extent.left, clip.left),
    top = Math.max(extent.top, clip.top),
    right = Math.min(extent.right, clip.right),
    bottom = Math.min(extent.bottom, clip.bottom);
  if (right <= left || bottom <= top) return undefined;
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

/** The children kept from `before` to `after` stay in the same order. */
function keptInOrder(before: readonly WidgetId[], after: readonly WidgetId[]): boolean {
  const was = new Set(before),
    now = new Set(after);
  const kept = after.filter((id) => was.has(id));
  let i = 0;
  for (const id of before) {
    if (!now.has(id)) continue;
    if (kept[i++] !== id) return false;
  }
  return true;
}

/** Whether two sets of scroll offsets are the same. */
function sameScroll(
  a: ReadonlyMap<WidgetId, ScrollOffset>,
  b: ReadonlyMap<WidgetId, ScrollOffset>,
): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [id, offset] of a) {
    const other = b.get(id);
    if (!other || other.left !== offset.left || other.top !== offset.top) return false;
  }
  return true;
}

function validateSkiaWindowPaperScope(snapshot: RenderSnapshot, rootId: WidgetId): void {
  if (snapshot.state.content.windowPaper !== undefined && snapshot.id !== rootId)
    throw new Error("Skia window paper appearance is supported only on the tree root");
  for (const child of snapshot.children) validateSkiaWindowPaperScope(child, rootId);
}

/** One worker-owned surface the host opened for a Canvas. */
export interface SkiaWorkerSurfaceLease {
  /** Posted to the worker (the platform bridge attaches the native descriptor). */
  readonly transfer: CanvasWorkerTransfer;
  /** The newest frame the worker published since the last take, already
   *  synchronised on the GPU; null when nothing new arrived. The caller owns it. */
  take(): Image | null;
  /** What differs between the last two frames taken, where that is known. */
  changed?(): CanvasChange | null;
  close(): void;
}

export interface SkiaWorkerSurfaces {
  /** A Painter can draw on the surfaces this host opens: they are canvases
   *  the drawing thread's own CanvasKit makes a surface on (the browser's
   *  OffscreenCanvas). A painter worker then draws there and its frames
   *  arrive like an engine worker's, instead of as pictures the renderer
   *  replays on this thread (#1959). Absent where a lease is a native pixel
   *  buffer or GPU context the thread's CanvasKit cannot draw on. */
  readonly painterSurfaces?: true;
  open(
    width: number,
    height: number,
    context: CanvasWorkerContext,
    onFrame: () => void,
  ): SkiaWorkerSurfaceLease;
}

/** Host-specific physical pointer capture; shared Skia stores only the widget
 * identity and observes lock state through this callback. */
export interface SkiaPointerLockHost {
  request(id: WidgetId, changed: (locked: boolean) => void): void;
  exit(id: WidgetId): void;
}

/** Real time for a deadline: what `now()` reads and when `after` runs. */
export interface SkiaDeadlineClock {
  now(): number;
  /** Runs `fn` once `ms` have passed; the returned function cancels it. */
  after(ms: number, fn: () => void): () => void;
}

/** Wall time: `performance.now()` and `setTimeout`. */
const WALL_DEADLINES: SkiaDeadlineClock = {
  now: () => performance.now(),
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    return () => {
      clearTimeout(timer);
    };
  },
};

export interface SkiaTarget {
  readonly kit: CanvasKit;
  readonly surface: Surface;
  /** Stable GPU resource owner; defaults to the presentation surface. */
  readonly pictureContext?: object;
  readonly text: SkiaText;
  readonly palette: ThemePalette;
  readonly colorScheme?: "light" | "dark";
  /** Host-owned live monotonic clock. Its getter must not throw. */
  readonly clock?: {
    now(): number;
    frame?(callback: (time: number) => void): () => void;
  };
  /** The clock real-time deadlines run on (the first-paint hold's), wall
   *  time when absent. Not the host's `clock`, which a host may pace (iOS
   *  advances it per turn): a deadline must pass while nothing draws. A test
   *  gives one it advances itself. */
  readonly deadlines?: SkiaDeadlineClock;
  /** Host-owned live preference sample. Getters must not throw. */
  readonly reducedMotion?: boolean;
  readonly textCaretStyle?: TextCaretStyle;
  readonly environment: Omit<
    SceneLayoutEnvironment,
    | "interaction"
    | "measureText"
    | "intrinsicText"
    | "frameActive"
    | "frameCollapsed"
    | "frameUnsaved"
    | "frameMaximized"
  >;
  readonly assets?: UiEnvironmentServices["assets"];
  readonly invalidate?: () => void;
  readonly retire?: (retirement: Promise<void>) => void;
  /** Host-owned worker drawing surfaces and frame import. */
  readonly workerSurfaces?: SkiaWorkerSurfaces;
  readonly pointerLockHost?: SkiaPointerLockHost;
  /** The host's audio transport for AudioPlayers (`createAudioMedia`). */
  readonly audioMedia?: () => AudioMedia;
  readonly videoMedia?: SkiaVideoProvider;
  readonly editingHost?: {
    readonly keyboardPlatform?: EditorKeyboardPlatform;
    /** Whose text input this is, where several targets share one (an OS
     *  window and its popups); without it, this object's own. */
    readonly place?: object;
    readClipboard(): string | null;
    writeClipboard(text: string): boolean;
    /** The clipboard's HTML, where the host clipboard carries more than text. */
    readClipboardHtml?(): string | null;
    /** Offer plain text and HTML together. A host whose clipboard confirms
     *  writes later answers with a promise of whether it took them. */
    writeClipboardRich?(text: string, html: string): boolean | Promise<boolean>;
    emptyRichSelection?(): void;
    /** `textEntry` is how the keyboard treats what is typed there. */
    textInput(rect: Rect | null, active?: boolean, textEntry?: TextEntryTraits): void;
  };
  /** Presentation hosts print a widget by snapshotting their canvas. Headless
   *  surfaces omit this; `command({ type: "print" })` then fails specifically
   *  instead of falling through to the unsupported-command path. */
  readonly printWidget?: (id: WidgetId, options: PrintOptions) => void;
  /** Hosts that print a finished document lay it out for the paper the user
   *  chooses, as often as they like: `layOut` reads the widget as it is then.
   *  The host shows its print dialog and reports a failure itself; the promise
   *  settles once the print was made or cancelled. */
  readonly printDocument?: PrintDocument;
  readonly scale: number;
  readonly left?: number;
  readonly top?: number;
}

export type SkiaPointerSample = DesktopPointerSample;

export interface SkiaKeySample {
  readonly kind: "down" | "up";
  readonly key: string;
  readonly code: string;
  readonly keyCode?: number;
  readonly location?: number;
  readonly repeat: boolean;
  readonly composing: boolean;
  readonly modifiers: EventModifiers;
}

export type SkiaWheelSample = DesktopWheelSample;

export type SkiaHostInputCancellation =
  | { readonly type: "pointer"; readonly pointerId: number }
  | { readonly type: "session" };

/** A capability that scrolls its own document (a code editor, a terminal's
 *  history): the shared scroll bars read its extent and offsets and move it
 *  through `scrollTo`. */
interface DocumentScroller {
  readonly scrollExtent: { readonly width: number; readonly height: number } | null;
  readonly scrollLeft: number;
  readonly scrollTop: number;
  scrollTo(left: number, top: number): void;
}

interface SkiaPointerLifetime {
  frameResize?: {
    x: number;
    y: number;
    frame: WindowFrameRect;
    metrics: WindowResizeMetrics;
    verticalOnly: boolean;
    /** The edge pulled: the grip's corner, or a frame edge (`edgeResize`). */
    edge: WindowResizeEdge;
  };

  frameDrag?: {
    x: number;
    y: number;
    frame: WindowFrameRect;
    started: boolean;
  };
  generic: { readonly id: WidgetId; readonly bounds: Rect } | null;
  retiring: boolean;
}

interface SkiaFileDragOwner {
  readonly tree: SkiaTree;
  readonly id: WidgetId;
  readonly path: readonly ReturnType<SkiaTree["scene"]["get"]>[];
}

function fileDropInto({ tree, id }: SkiaFileDragOwner): string | undefined {
  return tree.scene.get(id).state.interactions.fileDropInto;
}

/** What takes files at a point, and the point in its root's coordinates. */
interface FileDropPlace {
  readonly owner: SkiaFileDragOwner;
  readonly point: FileDropPoint;
}

interface SkiaFileDrag {
  exported?: FileDragSnapshot | null;
  /** The source refused the export; reported once if the drag leaves. */
  exportRefused?: boolean;
  readonly source: SkiaFileDragOwner;
  readonly pointerId: number;
  readonly lifetime: SkiaPointerLifetime;
  readonly x: number;
  readonly y: number;
  revision: number;
  started: boolean;
  paths: readonly string[];
  itemId?: string;
  target: SkiaFileDragOwner | null;
}

interface SkiaPointerDelivery {
  lifetime?: SkiaPointerLifetime;
}

interface SkiaPointerPresentationSnapshot {
  readonly pointer: SkiaTree["pointerPresentation"];
  readonly path: SkiaTree["presentationPath"];
  readonly hover: WidgetId | null;
  readonly hoverPointerId: number | null;
}

interface SkiaHostPointerSnapshot {
  readonly fileDrag: SkiaFileDrag | null;
  readonly pointerId: number;
  readonly lifetime: SkiaPointerLifetime;
  readonly sample: SkiaPointerSample | undefined;
  readonly terminal: SkiaTree["terminalDrag"];
  readonly button: ReturnType<SkiaTree["buttonPointerOperations"]["get"]>;
  readonly check: ReturnType<SkiaTree["checkPointerOperations"]["get"]>;
  readonly slider: ReturnType<SkiaTree["sliderPointerOperations"]["get"]>;
  readonly capture: ReturnType<SkiaTree["captures"]["get"]>;
  readonly generic: SkiaPointerLifetime["generic"];
  readonly ownsPressed: boolean;
  readonly pressed: WidgetId | null;
  readonly pressedPath: SkiaTree["pressedPath"];
  readonly presentation: SkiaPointerPresentationSnapshot | null;
}

interface SkiaHostInputSessionSnapshot {
  readonly tree: SkiaTree;
  readonly pointers: readonly SkiaHostPointerSnapshot[];
  readonly presentations: readonly SkiaPointerPresentationSnapshot[];
  readonly focus: {
    readonly id: WidgetId;
    readonly visible: boolean;
    readonly revision: number;
    readonly heldKeyOperations: readonly HeldKeyOperationReceipt[];
  } | null;
  readonly keyPressed: {
    readonly id: WidgetId | null;
    readonly revision: number;
  };
}

function snapshotsContainProgress(snapshots: readonly RenderSnapshot[]): boolean {
  return snapshots.some(
    (snapshot) => snapshot.kind === "progress" || snapshotsContainProgress(snapshot.children),
  );
}

function admitProgress(
  target: SkiaTarget,
  snapshots: readonly RenderSnapshot[],
): number | undefined {
  if (!snapshotsContainProgress(snapshots)) return undefined;
  const reducedMotion = target.reducedMotion;
  if (typeof reducedMotion !== "boolean")
    throw new Error("Skia Progress requires a host reduced-motion preference");
  if (!target.clock || typeof target.clock.now !== "function")
    throw new Error("Skia Progress requires a host clock");
  const now = target.clock.now();
  if (!Number.isFinite(now)) throw new Error("Invalid Skia animation time");
  return now;
}

/** Required state established by admission or the current dispatch branch. */
function requireSkiaState<T>(value: T | null | undefined, name: string): T {
  if (value === null || value === undefined) throw new Error(`Missing Skia state: ${name}`);
  return value;
}

// Host callbacks may synchronously dispose a tree. Read its state after each
// callback rather than relying on TypeScript's pre-callback narrowing.
function treeStopped(tree: SkiaTree): boolean {
  return tree.stopped;
}

function sampleProgressClock(target: SkiaTarget): number {
  const now = requireSkiaState(target.clock, "target.clock").now();
  if (!Number.isFinite(now)) throw new Error("Invalid Skia animation time");
  return now;
}

/** The face a Painter's font is drawn in. */
function drawingTypography(font: FontSpec | null): TypographyState {
  return {
    family:
      font?.name === "display"
        ? "display"
        : ["code", "classic-mono", "technical"].includes(font?.name ?? "")
          ? "code"
          : "ui",
    size: font?.size ?? 14,
    weight: font?.bold ? "bold" : "normal",
    italic: font?.italic ?? false,
  };
}

/** A command-stream Canvas's replay state (see `SkiaTree.drawingCanvases`). */
interface SkiaDrawingCanvas {
  surface: SkiaDrawingSurface | null;
  image: Image | null;
  due: boolean;
  pending: DrawingPicture[];
  /** The newest picture there is, drawn or pending. */
  last: DrawingPicture | null;
  /** What `image` does not show yet; null: all of it is to be drawn. */
  stale: CanvasChange | null;
  /** What came since the last commit. */
  news: CanvasChange | null | undefined;
  /** What `image` shows, kept for the check of its parts alone (verify). */
  shown: DrawingPicture | null;
}

/** A worker-owned Canvas surface (see `SkiaTree.workerCanvases`). */
interface SkiaWorkerCanvas {
  readonly lease: SkiaWorkerSurfaceLease;
  image: Image | null;
  due: boolean;
  /** The tree the Canvas is in now: a re-parented Canvas changes trees. */
  owner: SkiaTree;
}

/** Worker and stream canvases a tree released for another root to adopt. */
interface SkiaReleasedCanvas {
  readonly worker?: SkiaWorkerCanvas;
  readonly drawing?: SkiaDrawingCanvas;
}

/** What a display list is charged when its host cannot size it. */
const DISPLAY_LIST_FALLBACK_BYTES = 256 * 1024;

/** Every node's scroll-free painted extent, for one scene revision and one
 *  layout's scroll-free nodes: a scroll keeps it. */
interface ExtentRecord {
  readonly scene: number;
  readonly layout: object;
  readonly nodes: number;
  readonly extents: ScrollFreeExtents;
  /** The scroll-free node each extent was computed from: one that is not the
   *  layout's now has moved (`#updatedExtents` recomputes only those). The
   *  synchronous layout only. */
  readonly laid?: Map<WidgetId, LaidOutNode>;
  /** The entries of the last whole walk: entries left by nodes that went
   *  away without their subtree in the log are bounded by a walk once the
   *  map holds twice as many. */
  readonly walked?: number;
  /** What changed since `from`, the first record of an unbroken run of
   *  updates: the entries set or removed (`touched`) and the nodes whose
   *  children changed (`structural`). A paint index built from `from` is
   *  patched with them rather than rebuilt. */
  readonly since?: {
    readonly from: ScrollFreeExtents;
    readonly touched: ReadonlySet<WidgetId>;
    readonly structural: ReadonlySet<WidgetId>;
  };
}

/** The most changed nodes whose extents are brought up to date rather than
 *  walked again: matches `SNAPSHOT_DAMAGE_CHANGES` so multi-row turnovers in a
 *  wide grid update extents and patch the paint index instead of re-walking. */
const EXTENT_UPDATE_LIMIT = SNAPSHOT_DAMAGE_CHANGES;

/** Every appearance key a Skia frame realizes: typed against the contract,
 *  so a new key is a tsc error here until Skia handles it. */
const SKIA_FRAME_APPEARANCE: Record<keyof WindowFrameAppearance, true> = {
  clientDecorated: true,
  independentStack: true,
  detached: true,
  group: true,
  groupLead: true,
  independentClose: true,
  mobileClusterSeparator: true,
  icon: true,
  iconImage: true,
  iconPixels: true,
  taskLabel: true,
  contentSizeLimits: true,
  inputMargins: true,
};

export interface SkiaLayoutProvider {
  readonly engine: LayoutYogaEngine;
  /** Whether this host supplies matching layout workers. */
  readonly threaded: boolean;
}

/** How many of a root's first frames `yore.skia.firstPaintDebug` logs. */
const FIRST_FRAMES_LOGGED = 8;

/** The longest a new window waits for its first frame to be complete
 *  (`SkiaTree.updateFirstPaintHold`). */
export const FIRST_PAINT_HOLD_MS = 150;
/** What a held window may spend loading its icons synchronously per check,
 *  ms, outside any frame's budget. */
const FIRST_PAINT_LOAD_MS = 8;

/** What a window held back from its first frame still waits for: the
 *  sources of its masks, its images and its named icons' artwork. */
interface FirstPaintMissing {
  readonly masks: Set<string>;
  readonly images: Set<WidgetId>;
  readonly icons: Set<string>;
}

function missingCount(missing: FirstPaintMissing): number {
  return missing.masks.size + missing.images.size + missing.icons.size;
}

export class SkiaTree {
  readonly scene: RetainedScene;
  /** Laid out here, or — for an expensive window — by a layout worker whose
   *  last completed layout this shows (#1974). */
  layout: EngineSceneLayout | ThreadedSceneLayout;
  /** The layout-thread setting, read at this tree's first flush. */
  #layoutThreadMode: LayoutThreadMode | null = null;
  /** A focused widget that had no layout yet: its text input's caret is
   *  placed when the first layout that includes it lands (#1974). */
  pendingTextInput: { readonly id: WidgetId; readonly revision: number } | null = null;
  readonly widgetMotion = new SkiaWidgetMotion();
  readonly motionPalette: () => ThemePalette;
  #motionTime = 0;
  readonly painter: SkiaPainter;
  clientDecorated: ClientDecoration = false;
  /** `appearance({ mobileClusterSeparator })`: replaces the mount option's
   *  separator (null: none); undefined until a program sets one. */
  mobileClusterSeparator: "subtle" | "strong" | null | undefined = undefined;
  /** Guest content-size limits the resize grip keeps to (appearance). */
  contentSizeLimits: WindowContentSizeLimits | null = null;
  inputMargins: WindowInputMargins | null = null;
  pointerLockCanvas: WidgetId | null = null;
  readonly images: SkiaImages;
  /** Mask sources by widget; native artwork is shared by source. */
  readonly masks: SkiaMasks;
  readonly maskSources = new Map<WidgetId, string>();
  /** On a print's own copy of a scene: what each canvas showed when it was
   *  taken (`#printedWidget`). */
  printedCanvases: ReadonlyMap<WidgetId, Image> | null = null;
  /** Exact retained source owners; no captured bitmap or extra native handle. */
  readonly windowMirrors = new Map<WidgetId, SkiaTree>();
  /** Canvases sampled by the painter during this composition, including mirrors. */
  readonly presentedCanvases = new Set<WidgetId>();
  /** Renderer-owned replay surfaces; their callbacks follow presentation. */
  readonly drawingCanvases = new Map<WidgetId, SkiaDrawingCanvas>();
  /** Renderer-owned backings for persistent drawings and pixel blits. */
  readonly canvasSurfaces = new Map<WidgetId, SkiaCanvasSurface>();
  /** Worker-owned Canvas surfaces: the lease, the frame on screen, and
   *  whether a frame callback is owed (delivered after the next frame that
   *  presents this tree, so a window nobody shows parks its worker). */
  readonly workerCanvases = new Map<WidgetId, SkiaWorkerCanvas>();
  /** Latest IME editable/composing state and caret rect reported by text-input Canvases. */
  readonly canvasTextInputAreas = new Map<WidgetId, CanvasTextInputArea>();
  readonly contextMenuListeners = new Set<{
    readonly handler: WindowFrameContextHandler;
  }>();
  readonly terminals = new Map<WidgetId, SkiaTerminal>();
  terminalDrag: { id: WidgetId; pointerId: number } | null = null;
  readonly editors = new Map<WidgetId, SkiaEditorSurface>();
  readonly #editorChrome = new WeakMap<
    SkiaEditorSurface,
    {
      chrome: EditorChrome;
      rect: Rect;
      contentRect: Rect;
      left: number;
      top: number;
    }
  >();
  #chromePlacement: { left: number; top: number } | null = null;
  #chromePlacementPending = false;
  /** Each mounted rich-text editor's projection of its shared owner. */
  readonly richTexts = new Map<WidgetId, SkiaRichText>();
  editorDrag: { id: WidgetId; pointerId: number } | null = null;
  /** The VectorCanvas each pressed pointer pressed: its samples follow that
   *  pointer until it is released, as the DOM's per-pointer capture does. */
  readonly vectorDrags = new Map<number, WidgetId>();
  /** The last primary release on a VectorCanvas, for its double-click. */
  vectorRelease: { id: WidgetId; x: number; y: number; time: number; count: number } | null = null;
  richDrag: { id: WidgetId; pointerId: number } | null = null;
  readonly scrollOffsets = new Map<WidgetId, { left: number; top: number }>();
  /** Images that finished loading since scroll offsets were last
   *  reconciled, and whose natural size may move a scroll extent: their
   *  scroll ancestors are clamped once, at the next frame's observation
   *  (`reconcileLoadedImages`), not once per image. Each keeps the size
   *  layout gave it when it landed (null: not laid out yet), so one whose
   *  box the load does not change reconciles nothing. */
  readonly #loadedImages = new Map<
    WidgetId,
    { readonly width: number; readonly height: number } | null
  >();
  readonly imageSources = new Map<WidgetId, SkiaImageSource>();
  /** Video leases owned by this tree; the shared video host also has leases
   *  for other trees, so release needs this tree's complete live set. */
  readonly videoIds = new Set<WidgetId>();
  /** Progress owners, including determinate bars that may become indeterminate. */
  readonly progressIds = new Set<WidgetId>();
  #paintRevision = 0;
  /** Bumped by every scroll. A scroll moves pixels without repainting
   *  them: the window raster compares the offsets themselves (and can
   *  shift-copy), while the caches below that cannot see offsets key on it. */
  #scrollRevision = 0;
  /** Bumped by every scroll (read-only): what moved widgets without a scene
   *  change, for consumers that keep widget positions (the native
   *  accessibility tree's frames). */
  get scrollRevision(): number {
    return this.#scrollRevision;
  }
  /** PDF pages: their rasters, text runs, highlights and selection. */
  readonly pdfPages: SkiaPdfPages;
  /** The window's text selection: selectable text (`selectableText`) and PDF
   *  pages, one selection across them in document order. */
  readonly textSelection = new TextSelection({
    source: (id) => this.selectableText(id),
    compare: (a, b) =>
      compareDocumentOrder(
        a,
        b,
        (id) => (this.scene.has(id) ? this.scene.get(id).parent : null),
        (id) => (this.scene.has(id) ? this.scene.get(id).children : []),
      ),
    between: (first, last) => {
      const ids: WidgetId[] = [];
      let inside = false;
      this.scene.walk((node) => {
        if (node.id === last) inside = false;
        if (inside && this.hasSelectableText(node.id)) ids.push(node.id);
        if (node.id === first) inside = true;
      });
      return ids;
    },
    changed: () => {
      if (!treeStopped(this)) this.invalidate();
    },
    debug: () => {
      try {
        return storageHost().local.get("yore.skia.selectionDebug") === "1";
      } catch {
        return false; // no storage bound (a headless test)
      }
    },
  });
  /** Audio players' transports (an AudioPlayer draws nothing). */
  readonly media = new SkiaMediaPlayers(
    () => {
      const create = this.target.audioMedia;
      if (!create) throw new Error("This Skia host has no audio media (SkiaTarget.audioMedia)");
      return create();
    },
    (event) => {
      if (!this.stopped && this.scene.has(event.id)) this.events(event);
    },
  );
  readonly imageJobs = new Map<WidgetId, Promise<SkiaImageResult>>();
  readonly reportedImageErrors = new Set<SkiaImageSource>();
  readonly progressStarts = new Map<WidgetId, number>();
  progressReducedMotion: boolean | undefined;
  stopped = false;
  /** The styled-text link under the pointer, and the one a press began on. */
  hoverLink: { readonly id: WidgetId; readonly link: number; readonly href: string } | null = null;
  linkPress: { readonly id: WidgetId; readonly link: number; readonly href: string } | null = null;
  /** The last primary release, to recognise a double-click. */
  lastRelease: { readonly time: number; readonly x: number; readonly y: number } | null = null;
  lastPress: {
    id: WidgetId;
    pointerId: number;
    pointerType: "mouse" | "touch" | "pen" | "unknown";
    x: number;
    y: number;
    time: number;
    count: number;
  } | null = null;
  focus: WidgetId | null = null;
  /** Acquisition identity; advances even when focus is reacquired by the same widget. */
  focusRevision = 0;
  /** What had the focus when the host's keyboard left (`observeHostBlur`). */
  blurredFocus: {
    readonly id: WidgetId;
    readonly visible: boolean;
    readonly revision: number;
  } | null = null;
  focusVisible = false;
  hover: WidgetId | null = null;
  scrollbarHover: ({ readonly id: WidgetId } & SkiaScrollbarHover) | null = null;
  hoverPointerId: number | null = null;
  presentationPath: readonly WidgetId[] = [];
  pointerPresentation: (SkiaPointerSample & { readonly pointerId: number }) | null = null;
  pressed: WidgetId | null = null;
  pressedPath: readonly WidgetId[] | null = null;
  keyPressed: WidgetId | null = null;
  /** Pressed-presentation identity, separate from the projected WidgetId. */
  keyPressedRevision = 0;
  readonly checkPressed = new Set<WidgetId>();
  checkProjectionRevision = 0;
  checkProjectionIssuedRevision = 0;
  checkProjectionToken: object | null = null;
  readonly sliderProjections = new Map<
    WidgetId,
    { issued: number; accepted: number; token: object | null }
  >();
  readonly pendingSliderProjections = new Set<WidgetId>();
  pointerId: number | null = null;
  readonly sliderActive = new Set<WidgetId>();
  readonly sliderPointerOperations = new Map<
    number,
    { id: WidgetId; operation: number; bounds: Rect; onThumb: boolean }
  >();
  readonly captures = new Map<number, { id: WidgetId; bounds: Rect; sliderOperation?: number }>();
  readonly activePointers = new Set<number>();
  readonly pointerSamples = new Map<number, SkiaPointerSample>();
  readonly pointerStreamCaptures = new Map<number, "confirmed" | "refused">();
  readonly pointerLifetimes = new Map<number, SkiaPointerLifetime>();
  readonly scrollbarPointers = new Map<
    number,
    {
      id: WidgetId;
      axis: "horizontal" | "vertical";
      start: number;
      offset: number;
      drag: boolean;
    }
  >();
  readonly buttonPointerOperations = new Map<
    number,
    { id: WidgetId; operation: number; bounds: Rect; clicks: number }
  >();
  readonly checkPointerOperations = new Map<
    number,
    { id: WidgetId; operation: number; bounds: Rect }
  >();
  dragClamp: WindowFramePositionClamp | null = null;
  pacer: WindowFramePacer | null = null;
  snapSource: WindowFrameBooleanSource | null = null;
  /** A press within a resizable frame's outer band resizes it from that
   *  edge or corner, as the grip does from its own. Off by default: a host
   *  whose frame is a borderless OS window of its own turns it on (the OS is
   *  given no resize region of its own). */
  edgeResize = false;
  left: number;
  top: number;
  /** How far `left` and `top` are from where the root was put: under a pixel,
   *  at a scale whose pixels are not whole ones of the screen. */
  #offPlace = { left: 0, top: 0 };
  defaultLeft: number;
  defaultTop: number;
  authoredLeft: WindowFrameLength;
  authoredTop: WindowFrameLength;
  authoredZIndex: number | null = null;
  geometryIssuedRevision = 0;
  frameMotion: { cancel: () => void; resolve: () => void } | null = null;
  effectGeometry: WindowFrameRect | null = null;
  identity: Readonly<Pick<WindowFrameIdentity, "app" | "instanceKey">> | null = null;
  active = true;
  visible = true;
  collapsed = false;
  /** A roll-up or unroll under way (the DOM's CSS height transition). The
   *  expanded layout stays presented while it runs, drawn cut at
   *  `shadeHeight()`; a roll-up's collapsed layout lands when it ends. */
  shade: {
    readonly from: number;
    readonly rollUp: boolean;
    readonly start: number;
    cancel: () => void;
  } | null = null;
  frameProjectionState: Readonly<WindowFrameProjectionState> | null = null;
  frameProjectionIssuedRevision = 0;
  frameProjectionAcceptedRevision = 0;
  frameProjectionToken: object | null = null;
  expandedFrame: Rect | null = null;
  expandedSize: Pick<LayoutState, "width" | "height"> | null = null;
  readonly bodyVisibility = new Map<WidgetId, boolean | undefined>();

  /** The frame's presented height while it rolls up or down, from the
   *  root's top; null when settled. Read from the expanded layout each time,
   *  so a layout that lands mid-motion is followed. */
  shadeHeight(): number | null {
    const shade = this.shade;
    const root = this.scene.rootId;
    if (!shade || !this.layout.has(root)) return null;
    const height = this.layout.get(root).rect.height;
    const body = attachedWindowBody(this, root);
    const to =
      shade.rollUp && body && this.layout.has(body.id)
        ? height - this.layout.get(body.id).rect.height
        : height;
    // The painter's clock: pinned while the output-damage oracle composes.
    const now = this.#pinnedNow ?? this.target.clock?.now() ?? shade.start;
    const elapsed = now - shade.start;
    const progress = Math.min(1, Math.max(0, elapsed / WINDOW_FRAME_MOTION.collapseMs));
    return shade.from + (to - shade.from) * windowCollapseProgress(progress);
  }

  /** The same device-aligned cut used by painting and output damage. */
  shadeCut(): { cut: number; shift: number } | null {
    const height = this.shadeHeight();
    if (height === null) return null;
    const rect = this.layout.get(this.scene.rootId).rect;
    const scale = this.target.scale;
    const edge = Math.round((rect.top + height) * scale) / scale;
    return { cut: Math.max(rect.top, edge - FRAME_EDGE.width), shift: edge - rect.bottom };
  }

  /** Everything below the stationary part of a shaded root, including its
   *  translated bottom shadow. Unknown bounds retain whole-output damage. */
  shadeDamageBand(): Rect | null {
    const cut = this.shadeCut();
    const bounds = this.presentation([0, 0]).bounds;
    if (!cut || !bounds) return null;
    const top = this.top + cut.cut;
    const bottom = Math.max(top, bounds.bottom + cut.shift);
    return { ...bounds, top, bottom, height: bottom - top };
  }

  /** The nodes inside the focused widget that mark where the keyboard is in
   *  it (`PaintState.focusMark`). */
  #focusMarks(): Set<WidgetId> {
    const marks = new Set<WidgetId>();
    if (this.focus === null || !this.scene.has(this.focus)) return marks;
    const walk = (id: WidgetId) => {
      for (const child of this.scene.get(id).children) {
        if (!this.scene.has(child)) continue;
        if (this.scene.get(child).state.paint.focusMark) marks.add(child);
        walk(child);
      }
    };
    walk(this.focus);
    return marks;
  }

  isEditor(id: WidgetId): boolean {
    return (
      this.scene.has(id) &&
      ["code-editor", "text-field", "text-area"].includes(this.scene.get(id).kind)
    );
  }

  /** How the host's keyboard treats what is typed into `id`
   *  (`text-entry.ts`): verbatim in a code editor or a terminal, a field's
   *  declared traits, prose anywhere else (rich text, a text canvas). */
  textEntry(id: WidgetId): TextEntryTraits {
    if (!this.scene.has(id)) return PROSE_TEXT_ENTRY;
    const node = this.scene.get(id);
    if (node.kind === "code-editor" || this.isTerminal(id)) return VERBATIM_TEXT_ENTRY;
    if (node.kind === "text-field" || node.kind === "text-area")
      return textEntryForControl(node.state.control);
    return PROSE_TEXT_ENTRY;
  }

  /** A drawn code editor or terminal: it scrolls its document itself, and
   *  its scroll bars follow its offsets and extent, not `scrollOffsets` and
   *  children. */
  documentScroller(id: WidgetId): DocumentScroller | null {
    if (!this.scene.has(id)) return null;
    const kind = this.scene.get(id).kind;
    const scroller =
      kind === "code-editor"
        ? this.editors.get(id)
        : kind === "terminal-surface"
          ? this.terminals.get(id)
          : undefined;
    return scroller?.scrollExtent ? scroller : null;
  }

  /** Every capability that may scroll its own document. */
  documentScrollerIds(): WidgetId[] {
    return [...this.editors.keys(), ...this.terminals.keys()];
  }

  /** Where a scroll container is scrolled to: a document scroller's own
   *  offsets, or the tree's. */
  scrollPosition(id: WidgetId): { left: number; top: number } {
    const editor = this.documentScroller(id);
    if (editor) return { left: editor.scrollLeft, top: editor.scrollTop };
    return this.scrollOffsets.get(id) ?? { left: 0, top: 0 };
  }

  isTerminal(id: WidgetId): boolean {
    return this.scene.has(id) && this.scene.get(id).kind === "terminal-surface";
  }
  terminal(id: WidgetId): SkiaTerminal {
    let terminal = this.terminals.get(id);
    if (!terminal) {
      const state = this.scene.get(id).state.content.terminalSurface;
      if (!state) throw new Error("Terminal requires initial state");
      terminal = new SkiaTerminal(
        this.target.kit,
        this.target.text,
        state,
        {
          onData: (bytes) => {
            this.events({ type: "terminal-data", id, bytes });
          },
          onReady: (state) => {
            this.events({ type: "terminal-ready", id, state });
          },
          onResize: (size) => {
            this.events({ type: "terminal-resize", id, size });
          },
          onSearch: (result) => {
            this.events({ type: "terminal-search", id, result });
          },
          onError: (message) => {
            this.events({ type: "terminal-error", id, message });
          },
          onTitle: (title) => {
            this.events({ type: "terminal-title", id, title });
          },
          onBell: () => {
            this.events({ type: "terminal-bell", id });
          },
          onCwd: (path) => {
            this.events({ type: "terminal-cwd", id, path });
          },
          onClipboard: (text) => {
            this.events({ type: "terminal-clipboard", id, text });
          },
          onNotification: (notification) => {
            this.events({ type: "terminal-notification", id, notification });
          },
          onLink: (url) => {
            this.events({ type: "terminal-link", id, url });
          },
          onMarks: (marks) => {
            this.events({ type: "terminal-marks", id, marks });
          },
          onViewport: (viewport) => {
            this.events({ type: "terminal-viewport", id, viewport });
          },
          onKey: (key) => {
            const response = this.events({ type: "terminal-key", id, key });
            return response.type !== "consume" && response.type !== "prevent-default";
          },
        },
        () => {
          this.invalidate();
        },
        this.target.palette,
        this.target.colorScheme === "dark",
        id,
      );
      this.terminals.set(id, terminal);
    }
    terminal.theme(this.target.palette, this.target.colorScheme === "dark");
    return terminal;
  }

  editor(id: WidgetId): SkiaEditorSurface {
    let surface = this.editors.get(id);
    if (!surface) {
      if (!this.isEditor(id) || !this.inputs.editing) throw new Error("No shared editing owner");
      surface = new SkiaEditorSurface(
        this.target.kit,
        this.target.text,
        (request) => {
          const inputs = this.inputs;
          if (!inputs.editing) throw new Error("No shared editing owner");
          return inputs.editing(id, request);
        },
        // An editor's caret, selection and text are its own painting.
        () => {
          this.invalidateNode(id);
        },
        this.target.retire,
        this.inputs.prepareEditingNavigation
          ? (session, right, extend) => {
              const inputs = this.inputs;
              if (!inputs.prepareEditingNavigation)
                throw new Error("No editing navigation capability");
              return inputs.prepareEditingNavigation(id, session, right, extend);
            }
          : undefined,
        this.inputs.prepareEditingPointer
          ? (session, offset) => {
              const inputs = this.inputs;
              if (!inputs.prepareEditingPointer) throw new Error("No editing pointer capability");
              return inputs.prepareEditingPointer(id, session, offset);
            }
          : undefined,
      );
      if (this.scene.get(id).kind === "code-editor") {
        const owner = surface;
        surface.onChrome = (chrome) => {
          this.#editorChrome.set(owner, {
            chrome,
            rect: { ...this.layout.get(id).rect },
            contentRect: { ...this.layout.get(id).contentRect },
            left: this.left,
            top: this.top,
          });
          const project = (bounds: CodeEditorBounds) =>
            this.editorFrame(id, {
              ...bounds,
              width: bounds.right - bounds.left,
              height: bounds.bottom - bounds.top,
            });
          let space: CodeEditorBounds = project(chrome.space);
          if (this.scene.get(id).state.content.codeEditor?.commandLine) {
            for (
              let parent = this.scene.get(id).parent;
              parent !== null;
              parent = this.scene.get(parent).parent
            ) {
              const pane = this.scene.get(parent);
              if (pane.state.layout.overflowY && pane.state.layout.overflowY !== "visible") {
                const rect = this.layout.get(parent).rect;
                space = {
                  left: rect.left + this.left,
                  right: rect.right + this.left,
                  top: rect.top + this.top,
                  bottom: rect.bottom + this.top,
                };
                break;
              }
            }
          }
          this.events({
            type: "code-editor-chrome",
            id,
            chrome: {
              ...chrome,
              space,
              caret: project(chrome.caret),
              signature: chrome.signature ? project(chrome.signature) : null,
              tip: chrome.tip ? project(chrome.tip) : null,
            },
          });
        };
        surface.onHoverPosition = (offset) =>
          this.events({ type: "code-editor-hover-position", id, offset });
      }
      surface.keyboardPlatform = this.editingHost?.keyboardPlatform;
      if (this.editingHost) {
        const host = this.editingHost;
        surface.clipboard = {
          read: () => host.readClipboard(),
          write: (text) => host.writeClipboard(text),
        };
      }
      this.editors.set(id, surface);
    }
    return surface;
  }

  isRichText(id: WidgetId): boolean {
    return this.scene.has(id) && this.scene.get(id).kind === "rich-text-editor";
  }

  /** The paragraph a selectable widget draws, as the painter draws it: its
   *  own text, or the one paragraph a block shapes for its inline children
   *  (which then select as that paragraph). Null for a widget whose text the
   *  user may not select (`selectableText`, inherited; none by default, as
   *  the DOM's base `user-select: none`), one inside a hidden box, and an
   *  editor, which selects its own text. */
  selectableParagraph(id: WidgetId): {
    readonly text: string;
    readonly typography: TypographyState;
    readonly styled: StyledParagraph | null;
    readonly box: Rect;
    readonly wrap: readonly WrapBand[] | null;
  } | null {
    if (!this.scene.has(id) || !this.layout.has(id)) return null;
    if (this.isEditor(id) || this.isRichText(id) || this.isTerminal(id)) return null;
    const item = this.layout.get(id);
    const typography = item.paint.typography;
    if (!typography || item.inlineTextPainted) return null;
    let selectable: boolean | undefined;
    for (let at: WidgetId | null = id; at !== null; at = this.scene.get(at).parent) {
      if (!this.layout.has(at)) return null;
      const ancestor = this.layout.get(at);
      if (ancestor.layout.hidden || ancestor.paint.visibility === "hidden") return null;
      selectable ??= ancestor.paint.selectableText;
    }
    if (!selectable) return null;
    if (item.inlineParagraph)
      return {
        text: item.inlineParagraph.text,
        typography,
        styled: item.inlineParagraph.styled,
        box: item.contentRect,
        wrap: null,
      };
    if (item.text === null) return null;
    return {
      text: item.text,
      typography,
      styled: item.styledText ? { state: item.styledText } : null,
      box: item.textRect ?? item.contentRect,
      wrap: item.textWrap ?? null,
    };
  }

  /** Whether a widget has text the selection can take (without building
   *  it: a walk over the tree asks this of every node). */
  hasSelectableText(id: WidgetId): boolean {
    if (!this.scene.has(id)) return false;
    return this.scene.get(id).kind === "pdf-page"
      ? this.pdfPages.source(id) !== null
      : this.selectableParagraph(id) !== null;
  }

  /** A widget's text for the window's selection: a selectable paragraph, or
   *  a PDF page's text layer. */
  selectableText(id: WidgetId): SelectableText | null {
    if (!this.scene.has(id)) return null;
    if (this.scene.get(id).kind === "pdf-page") return this.pdfPages.source(id);
    const paragraph = this.selectableParagraph(id);
    if (!paragraph) return null;
    const text = this.painter.text.selectionText(
      paragraph.text,
      paragraph.typography,
      paragraph.styled,
    );
    return {
      length: text.length,
      text: (range) => text.slice(range.start, range.end),
      wordAt: (offset) => wordRange(text.words, offset),
    };
  }

  /** The editor's projection, attached to its shared owner on first use (the
   * owner needs the mounted environment, which a constructor cannot assume).
   * Callers outside painting flush layout first: the viewport is its content box. */
  richText(id: WidgetId): SkiaRichText {
    let port = this.richTexts.get(id);
    if (!port) {
      if (!this.isRichText(id)) throw new Error("No rich-text editor");
      if (!this.inputs.attachRichEditing)
        throw new Error("Shared rich editing host is unavailable");
      const node = this.scene.get(id);
      port = new SkiaRichText(
        id,
        {
          kit: this.target.kit,
          text: this.target.text,
          look: RICH_TEXT_PROFILE_LOOKS[node.state.content.richTextProfile ?? "word-processor"],
          profile: node.state.content.richTextProfile ?? "word-processor",
          attach: (prepare) => {
            const inputs = this.inputs;
            if (!inputs.attachRichEditing)
              throw new Error("Shared rich editing host is unavailable");
            return inputs.attachRichEditing(id, prepare);
          },
          origin: () => ({ left: this.left, top: this.top }),
          emit: (event) => this.events(event),
          color: (value) => this.painter.themeColor(value),
          printColor: (value) => {
            const palette = PRINT_PALETTE;
            const color = resolveThemeColor(value, palette, palette.foreground, "light");
            return this.target.kit.Color(...color.rgb, color.opacity);
          },
          invalidate: () => {
            this.invalidate();
          },
          keyboardPlatform: this.editingHost?.keyboardPlatform,
          clipboard: this.editingHost
            ? {
                read: () => requireSkiaState(this.editingHost, "this.editingHost").readClipboard(),
                write: (text) =>
                  requireSkiaState(this.editingHost, "this.editingHost").writeClipboard(text),
                ...(this.editingHost.readClipboardHtml
                  ? {
                      readHtml: () => {
                        const host = requireSkiaState(this.editingHost, "editing clipboard");
                        if (!host.readClipboardHtml) throw new Error("No HTML clipboard reader");
                        return host.readClipboardHtml();
                      },
                    }
                  : {}),
                ...(this.editingHost.writeClipboardRich
                  ? {
                      writeRich: (text: string, html: string) => {
                        const host = requireSkiaState(this.editingHost, "editing clipboard");
                        if (!host.writeClipboardRich) throw new Error("No rich clipboard writer");
                        return host.writeClipboardRich(text, html);
                      },
                    }
                  : {}),
                ...(this.editingHost.emptyRichSelection
                  ? {
                      emptyRichSelection: () => {
                        const host = requireSkiaState(this.editingHost, "editing clipboard");
                        if (!host.emptyRichSelection)
                          throw new Error("No rich selection capability");
                        host.emptyRichSelection();
                      },
                    }
                  : {}),
              }
            : undefined,
          ...(this.target.assets
            ? {
                readAsset: (path: string, signal: AbortSignal) =>
                  requireSkiaState(this.target.assets, "this.target.assets").read(path, signal),
              }
            : {}),
          // An absent motion preference keeps the caret steady, as the editor's does.
          reducedMotion: () => this.target.reducedMotion !== false,
        },
        this.layout.get(id).contentRect,
        node.state.content.richTextHtml ?? "",
      );
      this.richTexts.set(id, port);
    }
    return port;
  }

  readonly editingHost: SkiaTarget["editingHost"];
  readonly target: SkiaTarget;
  /** When this root was mounted (`performance.now()`), and how many of its
   *  first frames `yore.skia.firstPaintDebug` has logged. */
  readonly mountedAt = performance.now();
  #firstFramesLogged = 0;
  /** `yore.skia.firstPaintDebug`: one `[first-paint]` line for each of a
   *  root's first frames (and when it is first shown), with its masks and
   *  images still loading and those the frame drew blank. */
  noteFirstFrame(event: string): void {
    if (this.#firstFramesLogged >= FIRST_FRAMES_LOGGED || !debugFlag("yore.skia.firstPaintDebug"))
      return;
    if (event === "frame") this.#firstFramesLogged++;
    const which = event === "frame" ? `frame=${String(this.#firstFramesLogged)}` : event;
    const t = (performance.now() - this.mountedAt).toFixed(1);
    console.log(
      `[first-paint] root=${String(this.scene.rootId)} ${which} t=${t} nodes=${String(this.scene.size)} masks=${String(this.masks.size)} maskPending=${String(this.masks.pendingSources())} imagePending=${String(this.images.pending)}`,
    );
  }

  /** The first-paint hold: a window that has never been presented waits,
   *  for at most `FIRST_PAINT_HOLD_MS`, until a paint of it would draw every
   *  mask, image and icon it shows (the window-system rule of not mapping a
   *  window before its first frame is complete). `unshown` until it is first
   *  shown, `armed` from then until a host first wants to present it,
   *  `holding` from then until the paint is complete or the deadline, then
   *  `released` for the rest of its life. */
  #firstPaint:
    | { readonly state: "unshown" | "armed" | "released" }
    | {
        readonly state: "holding";
        readonly since: number;
        /** Cancels the deadline's timer. */
        readonly cancel: () => void;
        /** What the last probe painted: the scene, layout, scroll and fonts
         *  (`#firstPaintShape`); empty before the first. */
        probed: string;
        /** What the last probe drew blank and has not arrived since. */
        readonly missing: FirstPaintMissing;
        probes: number;
        /** How many times a host asked (`updateFirstPaintHold`), and the
         *  time spent answering, ms. */
        checks: number;
        spentMs: number;
      } = { state: "unshown" };
  /** Whether a first-paint probe is painting (`#probeFirstPaint`): it
   *  records the tree outside any display frame, where a native host has no
   *  GPU canvas to lend, so a drawing's pending pictures wait for the frame. */
  #probingFirstPaint = false;

  /** Whether this root is held back from its first presentation (see
   *  `updateFirstPaintHold`): a host neither composes nor shows it yet. */
  get firstPaintHeld(): boolean {
    const state = this.#firstPaint.state;
    return state === "armed" || state === "holding";
  }

  /** The root was shown (`shown`) or hidden: a window shown for the first
   *  time arms its hold; one hidden before it was ever presented disarms
   *  it, to arm again when it is shown. */
  noteShown(shown: boolean): void {
    const hold = this.#firstPaint;
    if (shown) {
      if (hold.state === "unshown") this.#firstPaint = { state: "armed" };
    } else if (hold.state === "armed" || hold.state === "holding") {
      if (hold.state === "holding") hold.cancel();
      this.#firstPaint = { state: "unshown" };
    }
  }

  /** A host is about to present this root (a composition, or a native host
   *  about to show its OS window). The first time, the hold starts its clock:
   *  the deadline counts from when the window could first be presented, not
   *  from when it was shown, since a program may still be building it then.
   *
   *  While it holds, the root is laid out and painted into a picture that is
   *  thrown away (a probe), which names the masks, images and icons it would
   *  draw blank. Those loads go ahead of anything only prefetched, and each
   *  later check loads masks synchronously for up to `FIRST_PAINT_LOAD_MS`,
   *  outside any frame's budget. Once nothing is missing, the hold ends,
   *  unless the scene, its layout or scroll changed since the probe: then
   *  another probe looks again. It never outlives `FIRST_PAINT_HOLD_MS`: a
   *  timer ends it and asks for a frame. */
  updateFirstPaintHold(): void {
    if (this.stopped) return;
    const deadlines = this.target.deadlines ?? WALL_DEADLINES;
    let hold = this.#firstPaint;
    if (hold.state === "armed") {
      const cancel = deadlines.after(FIRST_PAINT_HOLD_MS, () => {
        if (this.#firstPaint === hold && !this.stopped) this.#releaseFirstPaint("deadline");
      });
      hold = this.#firstPaint = {
        state: "holding",
        since: deadlines.now(),
        cancel,
        probed: "",
        missing: { masks: new Set(), images: new Set(), icons: new Set() },
        probes: 0,
        checks: 0,
        spentMs: 0,
      };
    }
    if (hold.state !== "holding") return;
    const started = performance.now();
    hold.checks++;
    if (deadlines.now() - hold.since >= FIRST_PAINT_HOLD_MS) {
      this.#releaseFirstPaint("deadline");
      return;
    }
    this.flush();
    if (this.#firstPaint !== hold) return;
    if (!this.layout.has(this.scene.rootId)) return;
    const { missing } = hold;
    try {
      if (missingCount(missing)) {
        this.masks.cache.withLoadBudget(FIRST_PAINT_LOAD_MS, () => {
          this.masks.settle(missing.masks);
        });
        for (const id of missing.images) if (!this.images.loading(id)) missing.images.delete(id);
        this.painter.settleIcons(missing.icons);
      }
      const shape = this.#firstPaintShape();
      if (!missingCount(missing) && shape !== hold.probed) {
        hold.probed = shape;
        hold.probes++;
        this.#probeFirstPaint(missing);
      }
    } catch (error) {
      console.error("[first-paint] Unable to probe a window's first paint", error);
      missing.masks.clear();
      missing.images.clear();
      missing.icons.clear();
    } finally {
      hold.spentMs += performance.now() - started;
    }
    if (!missingCount(missing) && this.#firstPaint === hold) this.#releaseFirstPaint("ready");
  }

  /** What a probe's answer depends on besides the loads it names. */
  #firstPaintShape(): string {
    return `${String(this.scene.revision)}|${String(this.#layoutRevision)}|${String(this.#scrollRevision)}|${String(this.target.text.fontRevision)}`;
  }

  /** Paints the root into a picture that is thrown away and adds what it
   *  drew blank to `missing`. Its mask draws load what they can within
   *  `FIRST_PAINT_LOAD_MS` and put the rest ahead of icons only prefetched.
   *  Nothing it does reaches a frame: the per-frame miss counts, image-draw
   *  counting and the canvases a frame presented are put back. */
  #probeFirstPaint(
    missing: FirstPaintMissing,
    // The root paints in its layout's coordinates.
    box: Pick<Rect, "left" | "top" | "right" | "bottom"> = this.layout.get(this.scene.rootId).rect,
  ): void {
    const kit = this.target.kit;
    if (!kit.PictureRecorder) return;
    const cache = this.masks.cache;
    const misses = { ...cache.frameMisses };
    const countingImages = imageDrawsCounted();
    const canvases = [...this.presentedCanvases];
    countImageDraws(false);
    this.masks.collectBlankDraws();
    this.images.collectBlankDraws();
    this.painter.collectBlankIcons();
    const recorder = new kit.PictureRecorder();
    this.#probingFirstPaint = true;
    try {
      const canvas = recorder.beginRecording(
        kit.LTRBRect(box.left, box.top, box.right, box.bottom),
      );
      cache.withLoadBudget(FIRST_PAINT_LOAD_MS, () => {
        this.#paintRoot(canvas, true);
      });
      recorder.finishRecordingAsPicture().delete();
    } finally {
      this.#probingFirstPaint = false;
      for (const source of this.masks.takeBlankDraws()) missing.masks.add(source);
      for (const id of this.images.takeBlankDraws()) missing.images.add(id);
      for (const asset of this.painter.takeBlankIcons()) missing.icons.add(asset);
      recorder.delete();
      countImageDraws(countingImages);
      Object.assign(cache.frameMisses, misses);
      this.presentedCanvases.clear();
      for (const id of canvases) this.presentedCanvases.add(id);
    }
  }

  #releaseFirstPaint(reason: "ready" | "deadline"): void {
    const hold = this.#firstPaint;
    if (hold.state !== "holding") return;
    hold.cancel();
    this.#firstPaint = { state: "released" };
    if (debugFlag("yore.skia.firstPaintDebug")) {
      const now = performance.now();
      const held = (this.target.deadlines ?? WALL_DEADLINES).now() - hold.since;
      console.log(
        `[first-paint] root=${String(this.scene.rootId)} released=${reason} held=${held.toFixed(1)} t=${(now - this.mountedAt).toFixed(1)} missing=${String(missingCount(hold.missing))} probes=${String(hold.probes)} checks=${String(hold.checks)} spentMs=${hold.spentMs.toFixed(1)}`,
      );
    }
    this.invalidate();
  }

  /** A completed window raster, owned by this mounted lifetime. */
  cachedPicture: Image | null = null;
  #pictureInputs: unknown = null;
  /** A non-window root's last complete paint as a display list: the draw
   *  commands, replayed natively while nothing it depends on changes. Such a
   *  root (the desktop's icons, the taskbar, a popup surface) may paint
   *  outside its layout bounds, so it is never rasterized into a bounded
   *  image like a window; a display list needs no bounds. Measured on the
   *  Skia desktop at 1280×577: three such roots cost 1.9 ms of every 3.0 ms
   *  frame through the JS painter, and a worker app's reply waited behind
   *  each such frame (#2013). */
  #displayList: SkiaPicture | null = null;
  #displayListInputs: PresentationInputs | null = null;
  #displayListAtlasPages = new Set<PictureOwner>();
  /** The mask entries the display list drew (`SharedMasks.collectMasks`). */
  #displayListMasks = new Set<PictureOwner>();
  /** The atlas generation of each icon variant the display list drew, as
   *  of its draw (`SharedMasks.collectAtlasVariants`): a re-record that
   *  finds one changed redraws that icon from another generation, wherever
   *  it sits. */
  #displayListAtlasVersions = new Map<string, number>();
  /** The last paint sampled a live surface (a video, a canvas, a worker
   *  canvas, a drawing), whose pixels are read at paint time and are no
   *  presentation input: such a root paints directly, as a window with one
   *  does, until a paint samples none. */
  #samplesSurfaces = false;
  /** Live-surface samples the painter took, over the tree's life. */
  #surfaceSamples = 0;
  /** The surfaces the current paint sampled, while the paint trace is on. */
  #sampledSurfaces: string[] = [];
  /** The nodes the painter reported animating when the display list was
   *  recorded. The list holds their paint of that instant; while they
   *  animate, only their extents repaint over it (`#drawAroundAnimating`).
   *  Once the set changes the list re-records, so a node that stopped
   *  animating is not left at a stale frame. */
  #displayListAnimating: readonly WidgetId[] = [];
  /** What the kept display list was recorded from (its laid-out nodes and
   *  painted extents) and where its last prepare presented it: a re-record
   *  damages only the nodes that changed since (`#displayListDamage`). */
  #listSnapshot: {
    readonly nodes: PictureNodes;
    readonly extents: ScrollFreeExtents;
    readonly scroll: ReadonlyMap<WidgetId, ScrollOffset>;
    left: number;
    top: number;
  } | null = null;
  /** The painter's clock while `yore.skia.damageVerify` compares two paints
   *  of one frame, so both sample the same animation instant. */
  #pinnedNow: number | null = null;
  #pictureBody: Rect | null = null;
  #pictureScale = 1;
  #pictureTitle: { id: WidgetId; rect: Rect; typography: TypographyState } | null = null;
  #pictureBacking: Surface | null = null;
  /** A software backing's partial repaints draw here first, unclipped, and
   *  only their damage is copied back (`#repaintDamage`). Same size as the
   *  backing; none for a GPU backing. */
  #damageScratch: Surface | null = null;
  #pictureContext: object | null = null;
  #pictureOrigin = { left: 0, top: 0 };
  /** `#pictureOrigin` quantized in device pixels, as `prepare` keys it. */
  #pictureOriginKey: { left: number; top: number } | null = null;
  /** This frame's raster placement, kept only while the paint trace is on. */
  #traceGeometry: PaintTraceGeometry | null = null;
  #pictureMisses = 0;
  #pictureStale = true;
  #bulkPictureHold: { since: number; frames: number; replies: number } | null = null;
  #layoutRevision = 0;
  /** The layout revision a display list compares (`#presentationInputs`):
   *  the last layout that changed anything but a paint-only widget motion's
   *  sampled values. A flush whose inputs differ only by the motion clock,
   *  with every running property paint-only, lays out the same boxes and
   *  extents; only the moving nodes paint differently, and a list drawn
   *  around them (`#drawAroundAnimating`) repaints exactly those. */
  #listLayoutRevision = 0;
  /** A widget motion of a layout property ran since the widget motion
   *  last stopped. A display list then paints direct until every motion
   *  ends, even once only paint-only ones are left: kept, it would
   *  re-record for the layout the ended motion left, and again when the
   *  rest end (the taskbar's hover sweep: a button's width settling while
   *  its fade runs on). */
  #listMotionDirect = false;

  /** Any shown layout change that can alter a retained point hit. */
  get hitRevision(): number {
    return this.layout instanceof ThreadedSceneLayout
      ? this.layout.hitRevision
      : this.#layoutRevision;
  }

  /** The last release was the picture budget's (`"evicted"`), not a first
   *  paint or this root's own choice: the trace's `recorded` detail says so. */
  #evicted = false;

  releasePicture(reason?: "evicted"): void {
    this.#evicted = reason === "evicted";
    // A plan that draws a picture cannot be blitted without it: the next
    // blit prepares again. A direct paint needs none.
    if (this.#blitPlan.kind !== "direct") {
      this.#dropFramePicture();
      this.#blitPlan = NO_BLIT;
      // Stale for `#preparedCurrent`, but still of this composition: the
      // prepare the next blit runs supersedes, so its damage is late.
      this.#stamp.scene = -1;
    }
    this.#pictureSnapshotGeneration++;
    windowPictures.forget(this);
    this.#displayList?.delete();
    this.#displayList = null;
    this.#displayListInputs = null;
    this.#displayListAtlasPages.clear();
    this.#displayListMasks.clear();
    this.#displayListAtlasVersions = new Map();
    this.#listSnapshot = null;
    this.cachedPicture?.delete();
    this.cachedPicture = null;
    this.#pictureBacking?.dispose();
    this.#pictureBacking = null;
    this.#damageScratch?.dispose();
    this.#damageScratch = null;
    this.#pictureContext = null;
    this.#pictureNodes = null;
    this.#pictureExtents = null;
    this.#pictureIndex = null;
    this.#pictureSceneNodes = null;
    this.#pictureAtlasVersions.clear();
  }

  invalidate(): void {
    this.#paintRevision++;
    this.#otherPaint++;
    this.target.invalidate?.();
  }

  /** `#paintRevision` without what only canvases drew. */
  #otherPaint = 0;
  /** What canvases drew since this root was last prepared, in each one's own
   *  picture; null: all of it, or nobody knows. */
  readonly #canvasChanges = new Map<WidgetId, CanvasChange | null>();
  /** What the last frame was painted live from, its canvases aside; null when
   *  it was not painted live. */
  #liveInputs: unknown = null;

  /** Canvas `id` has a new picture, and nothing else changed. */
  canvasDrew(id: WidgetId, change: CanvasChange | null): void {
    const before = this.#canvasChanges.get(id);
    this.#canvasChanges.set(id, before === undefined ? change : joinedChange(before, change));
    this.#paintRevision++;
    this.target.invalidate?.();
  }

  /** What a root painted live changed since it last was: where its canvases
   *  drew, when that is all that happened. */
  #liveChange(): RootChange {
    const changes = [...this.#canvasChanges];
    this.#canvasChanges.clear();
    const moving =
      this.painter.animating ||
      this.motionActive ||
      this.shade !== null ||
      !!this.effectGeometry ||
      !!this.frameMotion;
    const inputs = {
      ...this.#presentationInputs(),
      paint: this.#otherPaint,
      left: this.left,
      top: this.top,
      // The frame in which it comes to rest moves nothing any more, and shows
      // another picture than the one before.
      moving,
    };
    const previous = this.#liveInputs;
    this.#liveInputs = plainClone(inputs);
    if (
      previous === null ||
      !plainEqual(inputs, previous) ||
      this.#damaged.size > 0 ||
      this.windowMirrors.size > 0 ||
      this.videoIds.size > 0 ||
      moving ||
      this.#blursItself()
    )
      return "bounds";
    const damage: Rect[] = [];
    for (const [id, change] of changes) {
      if (!this.scene.has(id)) continue;
      const rects = this.#canvasDamage(id, change);
      if (rects === null) return "bounds";
      damage.push(...rects);
    }
    return damage;
  }

  #blurs: { readonly scene: number; readonly layout: number; readonly any: boolean } | null = null;

  /** Whether something in this root blurs what is behind it: then what a
   *  canvas draws shows past the canvas too. */
  #blursItself(): boolean {
    const scene = this.scene.revision;
    const layout = this.#listLayoutRevision;
    if (this.#blurs?.scene === scene && this.#blurs.layout === layout) return this.#blurs.any;
    let any = false;
    const waiting: WidgetId[] = [this.scene.rootId];
    for (let id = waiting.pop(); id !== undefined && !any; id = waiting.pop()) {
      any = this.layout.has(id) && this.layout.get(id).paint.backdropBlur !== undefined;
      waiting.push(...this.scene.get(id).children);
    }
    this.#blurs = { scene, layout, any };
    return any;
  }

  /** This frame is not painted live: what comes after is told whole. */
  #notLive(): void {
    this.#liveInputs = null;
    this.#canvasChanges.clear();
  }

  /** Where `change` of canvas `id` shows, in this root's coordinates; null
   *  when its reach is not known. */
  #canvasDamage(id: WidgetId, change: CanvasChange | null): Rect[] | null {
    const parent = (at: WidgetId) => (this.scene.has(at) ? this.scene.get(at).parent : null);
    const laid = (at: WidgetId) => (this.layout.has(at) ? this.layout.scrollFree(at) : undefined);
    const shift = (at: WidgetId) => this.layout.scrollShift(at);
    const extent = clipExtent(this.#paintExtent(id), clipChain(id, parent, laid, shift));
    if (extent === null) return null;
    if (extent === undefined) return [];
    const { content } = this.scene.get(id).state;
    const box = this.layout.get(id).contentRect;
    let whole = change === null || (content.imageFit ?? content.mediaFit) !== undefined;
    for (let at: WidgetId | null = id; at !== null && !whole; at = parent(at)) {
      const { paint } = this.layout.get(at);
      whole =
        paint.objectFit !== undefined ||
        paint.transform !== undefined ||
        paint.motion !== undefined ||
        paint.animation !== undefined ||
        paint.backdropBlur !== undefined;
    }
    if (change === null || whole) return [extent];
    const across = box.width / change.width;
    const down = box.height / change.height;
    // A picture that is not shown pixel for pixel is smoothed over its edges.
    const past = 1 + Math.max(across, down);
    const rects: Rect[] = [];
    for (const each of change.boxes) {
      const left = box.left + each.left * across - past;
      const top = box.top + each.top * down - past;
      const right = box.left + each.right * across + past;
      const bottom = box.top + each.bottom * down + past;
      const shown = clipExtent(
        { left, top, right, bottom, width: right - left, height: bottom - top },
        extent,
      );
      if (shown) rects.push(shown);
    }
    // Its program waits to hear that the frame was shown, whatever changed.
    if (!rects.length) {
      const { left, top } = extent;
      rects.push({ left, top, right: left + 1, bottom: top + 1, width: 1, height: 1 });
    }
    return rects;
  }

  /** Nodes whose own painting changed and nothing else did (an editor's
   *  caret or text, a mask that arrived): the window's cached raster is
   *  repainted inside their extents only (#2026). */
  readonly #damaged = new Set<WidgetId>();
  /** Every node's scroll-free painted extent, for this scene and these
   *  scroll-free nodes of this layout: a scroll keeps it. */
  #extents: ExtentRecord | null = null;
  /** The layout and painted extents represented by the cached window image,
   *  as if nothing were scrolled, and the offsets it was drawn at. */
  #pictureNodes: PictureNodes | null = null;
  #pictureExtents: ScrollFreeExtents | null = null;
  #pictureScroll: ReadonlyMap<WidgetId, ScrollOffset> = NO_SCROLL;
  #pictureIndex: PaintExtentIndex | null = null;
  /** The cull index the cached image's partial repaints query: patched in
   *  place for what a frame changed, built anew after a full record (tests
   *  compare it with a fresh build). */
  get pictureIndex(): PaintExtentIndex | null {
    return this.#pictureIndex;
  }
  #pictureSceneNodes: Map<
    WidgetId,
    Pick<SceneNode, "kind" | "state" | "children" | "parent">
  > | null = null;
  /** Parents whose last presented picture had a large child list. Detached
   *  nodes can remain retained, so the changed-ID count alone misses a clear. */
  readonly #pictureLargeChildren = new Set<WidgetId>();
  #layoutDamageIds: Set<WidgetId> | null = null;
  #pictureFullLayoutRevision = 0;
  #pictureHitRevision = 0;
  #pictureSnapshotGeneration = 0;
  /** Only atlas variants sampled by this window can invalidate its raster. */
  #pictureAtlasVersions = new Map<string, number>();
  #pictureAtlasCheckedRevision = 0;
  /** The atlas revision a paint leaves checked: the current one, unless a
   *  variant the paint drew has moved on since its draw (a snapshot later
   *  in the same paint), which the next prepare must still find. */
  #atlasCheckedAfter(drawn: ReadonlyMap<string, number>): number {
    const cache = this.masks.cache;
    for (const [variant, version] of drawn) if (cache.atlasVersion(variant) !== version) return -1;
    return cache.atlasRevision;
  }

  #rememberLargeChildren(changed?: ReadonlySet<WidgetId> | null): void {
    if (changed === undefined || changed === null) {
      this.#pictureLargeChildren.clear();
      this.scene.walk((node) => {
        if (node.children.length > 128) this.#pictureLargeChildren.add(node.id);
      });
      return;
    }
    for (const id of changed) {
      if (this.scene.has(id) && this.scene.get(id).children.length > 128)
        this.#pictureLargeChildren.add(id);
      else this.#pictureLargeChildren.delete(id);
    }
  }

  /** Index a completed picture in the next task, off its recording frame.
   * A patch that beats this task takes the safe full-record fallback. */
  #schedulePictureSnapshot(): void {
    const generation = ++this.#pictureSnapshotGeneration;
    this.#pictureNodes = null;
    this.#pictureExtents = null;
    this.#pictureIndex = null;
    this.#pictureSceneNodes = null;
    const scene = this.scene.revision,
      layout = this.#layoutRevision;
    if (hitDebugEnabled())
      console.info("[skia-hit] picture snapshot scheduled", { scene, layout, generation });
    // Use `setImmediate` when available (native Bun) so the snapshot runs FIFO
    // after `present()` and before a busy run loop's `setImmediate` next turn
    // (Bun's `setTimeout(..., 0)` has a ~1.3 ms floor and would be starved by a
    // back-to-back busy turn, forcing a second consecutive full repaint).
    const schedule =
      (globalThis as { setImmediate?: (fn: () => void) => unknown }).setImmediate ??
      ((fn: () => void) => setTimeout(fn, 0));
    schedule(() => {
      if (
        generation !== this.#pictureSnapshotGeneration ||
        !this.cachedPicture ||
        this.#pictureStale ||
        this.scene.revision !== scene ||
        this.#layoutRevision !== layout
      ) {
        if (hitDebugEnabled())
          console.info("[skia-hit] picture snapshot canceled", {
            scene,
            layout,
            generation,
            current: {
              scene: this.scene.revision,
              layout: this.#layoutRevision,
              generation: this.#pictureSnapshotGeneration,
              stale: this.#pictureStale,
              cached: this.cachedPicture !== null,
            },
          });
        return;
      }
      this.#pictureNodes = this.#laidOutNodes("measure");
      this.#pictureExtents = this.#extentMap();
      this.#pictureIndex = new PaintExtentIndex(this.scene, this.#pictureExtents.map);
      this.#indexedFrom(this.#pictureExtents);
      const sceneNodes = new Map<
        WidgetId,
        Pick<SceneNode, "kind" | "state" | "children" | "parent">
      >();
      this.scene.walk((node) =>
        sceneNodes.set(node.id, {
          kind: node.kind,
          state: node.state,
          children: node.children,
          parent: node.parent,
        }),
      );
      this.#pictureSceneNodes = sceneNodes;
      if (hitDebugEnabled())
        console.info("[skia-hit] picture snapshot ready", { scene, layout, generation });
    });
  }

  /** Repaint one node's painted extent. A root that is not a window keeps
   *  its whole display list, so it repaints whole. */
  invalidateNode(id: WidgetId): void {
    if (this.stopped) return;
    if (
      !this.scene.has(this.scene.rootId) ||
      this.scene.get(this.scene.rootId).kind !== "application-window"
    ) {
      this.invalidate();
      return;
    }
    this.#damaged.add(id);
    this.target.invalidate?.();
  }

  /** Whether the scroll-free extents describe this scene and layout. */
  #extentsCurrent(): boolean {
    const extents = this.#extents;
    return (
      extents !== null &&
      extents.scene === this.scene.revision &&
      extents.layout === this.layout &&
      extents.nodes === this.layout.nodeRevision
    );
  }

  /** Every node's painted extent as if nothing were scrolled: a scroll
   *  reuses it (`#paintExtent` places one at the current offsets). */
  #extentMap(): ScrollFreeExtents {
    const current = this.#extents;
    if (current && this.#extentsCurrent()) return current.extents;
    const extents = this.#updatedExtents() ?? this.#walkedExtents();
    this.#extents = extents;
    return extents.extents;
  }

  #walkedExtents(): ExtentRecord {
    const extents = scrollFreePaintExtents(this.scene, this.layout);
    const record = {
      scene: this.scene.revision,
      layout: this.layout,
      nodes: this.layout.nodeRevision,
      extents,
    };
    if (this.layout instanceof ThreadedSceneLayout) return record;
    const laid = new Map<WidgetId, LaidOutNode>();
    for (const id of extents.map.keys()) laid.set(id, this.layout.scrollFree(id));
    return { ...record, laid, walked: extents.map.size };
  }

  /** The last extents brought up to date for what changed since them
   *  (`updateScrollFreePaintExtents`): a windowed list's turnover, a hover.
   *  Null when they cannot say what changed (another layout, a scene log
   *  that no longer reaches them, the window's own box moved): walk. */
  #updatedExtents(): ExtentRecord | null {
    const prior = this.#extents;
    if (
      !prior?.laid ||
      prior.walked === undefined ||
      prior.layout !== this.layout ||
      this.layout instanceof ThreadedSceneLayout ||
      prior.extents.map.size > 2 * prior.walked + 256
    )
      return null;
    const changed = this.scene.changesSince(prior.scene);
    if (!changed || changed.size > EXTENT_UPDATE_LIMIT) return null;
    const root = this.scene.rootId;
    if (!this.layout.has(root) || this.layout.scrollFree(root) !== prior.laid.get(root))
      return null;
    const dirty = new Set(changed);
    const layoutChanged =
      this.layout instanceof EngineSceneLayout ? this.layout.changesSince(prior.nodes) : null;
    if (layoutChanged !== null) {
      for (const id of layoutChanged) {
        if (!prior.laid.has(id) && !this.layout.has(id)) continue;
        const was = prior.laid.get(id);
        const now = this.layout.has(id) ? this.layout.scrollFree(id) : undefined;
        if (now === was && (!this.scene.has(id) || this.scene.get(id).kind !== "window-body"))
          continue;
        dirty.add(id);
        if (dirty.size > EXTENT_UPDATE_LIMIT) return null;
      }
    } else {
      for (const [id, was] of prior.laid) {
        const now = this.layout.has(id) ? this.layout.scrollFree(id) : undefined;
        if (now === was) continue;
        dirty.add(id);
        if (dirty.size > EXTENT_UPDATE_LIMIT) return null;
      }
    }
    const { extents, touched } = updateScrollFreePaintExtents(
      this.scene,
      this.layout,
      prior.extents,
      dirty,
    );
    const laid = prior.laid;
    for (const id of touched)
      if (extents.map.has(id)) laid.set(id, this.layout.scrollFree(id));
      else laid.delete(id);
    for (const id of dirty)
      if (extents.map.has(id) && this.layout.has(id)) laid.set(id, this.layout.scrollFree(id));
    const since = prior.since
      ? {
          from: prior.since.from,
          touched: new Set([...prior.since.touched, ...touched]),
          structural: new Set([...prior.since.structural, ...changed]),
        }
      : { from: prior.extents, touched, structural: new Set(changed) };
    return {
      scene: this.scene.revision,
      layout: this.layout,
      nodes: this.layout.nodeRevision,
      extents,
      laid,
      walked: prior.walked,
      ...(since.touched.size + since.structural.size <= 4 * EXTENT_UPDATE_LIMIT ? { since } : {}),
    };
  }

  /** A rect holding `id`'s border box and every hit box under it that its
   *  clips let through, at the current offsets: a point hit skips a subtree
   *  whose bound misses its point. It is the painted extent (a superset of
   *  the boxes), and only when the extents are current for this scene and
   *  layout: a hit never pays for an extent walk. Null when not known or
   *  unbounded (a transform or an animation on the path), and for a node
   *  that paints nothing, which the hit rejects itself (hidden, not
   *  visible, not laid out). */
  hitBound(id: WidgetId): Rect | null {
    if (!this.#extentsCurrent()) return null;
    return this.#paintExtent(id) ?? null;
  }

  /** Scroll-free paint extents when already current (never triggers a walk). */
  hitExtents(): ReadonlyMap<WidgetId, PaintExtent> | null {
    const record = this.#extents;
    return record && this.#extentsCurrent() ? record.extents.map : null;
  }

  /** Child spatial index when already current with `hitExtents()`. */
  hitIndex(): PaintExtentIndex | null {
    const index = this.#pictureIndex;
    const record = this.#extents;
    return index && record && this.#extentsCurrent() && index.extents === record.extents.map
      ? index
      : null;
  }

  /** Where `id` paints, with everything under it, at the current offsets. */
  #paintExtent(id: WidgetId): PaintExtent | undefined {
    const extent = this.#extentMap().map.get(id);
    return extent ? placeExtent(extent, this.layout.scrollShift(id)) : extent;
  }

  /** The cull children of `parent` near `rect` (window coordinates): the
   *  index holds scroll-free extents, so the rect moves by the shift every
   *  child of `parent` shares (its own and its offset). */
  #indexChildren(parent: WidgetId, rect: Rect): readonly WidgetId[] | null {
    const index = this.#pictureIndex;
    if (!index) return null;
    const shift = this.layout.scrollShift(parent);
    const own = this.layout.scrollOffsets.get(parent);
    const dx = shift.dx - (own?.left ?? 0),
      dy = shift.dy - (own?.top ?? 0);
    return index.children(
      this.scene,
      parent,
      dx === 0 && dy === 0
        ? rect
        : {
            ...rect,
            left: rect.left - dx,
            right: rect.right - dx,
            top: rect.top - dy,
            bottom: rect.bottom - dy,
          },
    );
  }

  /** How far `id` moved for its scrolled ancestors in `snapshot` (its
   *  parents then) at `offsets`. */
  #shiftIn(
    id: WidgetId,
    snapshot: PictureNodes,
    offsets: ReadonlyMap<WidgetId, ScrollOffset>,
  ): { dx: number; dy: number } {
    return scrollShift(
      id,
      (at) => snapshot.parents.get(at) ?? null,
      (at) => offsets.get(at),
    );
  }

  /** Every laid-out node as if nothing were scrolled, with its parent; and,
   *  when `sizes` is given, the scrollers' content extents (the frame just
   *  painted measured them) or `sizes` itself, carried from an earlier
   *  snapshot. */
  #laidOutNodes(sizes?: "measure" | Map<WidgetId, ScrollSize>): PictureNodes {
    const nodes = new Map<WidgetId, LaidOutNode>();
    const parents = new Map<WidgetId, WidgetId | null>();
    const scene = new Map<WidgetId, { state: unknown; children: readonly WidgetId[] }>();
    const scrollSizes =
      sizes === undefined || sizes === "measure" ? new Map<WidgetId, ScrollSize>() : sizes;
    this.scene.walk((node) => {
      if (!this.layout.has(node.id)) return;
      const laid = this.layout.scrollFree(node.id);
      nodes.set(node.id, laid);
      parents.set(node.id, node.parent);
      scene.set(node.id, { state: node.state, children: node.children });
      if (sizes === "measure" && laid.scrollbarGutter) {
        const size = this.#scrollSize(node.id);
        if (size) scrollSizes.set(node.id, size);
      }
    });
    return {
      nodes,
      parents,
      scene,
      ...(sizes === undefined ? {} : { scrollSizes }),
      layout: this.layout,
      nodeRevision: this.layout.nodeRevision,
    };
  }

  /** The content extent a scroller's bars show, when it has bars. */
  #scrollSize(id: WidgetId): ScrollSize | undefined {
    if (!this.layout.has(id) || !this.layout.scrollFree(id).scrollbarGutter) return undefined;
    const { scrollWidth, scrollHeight } = this.#paintScrollMetrics(id);
    return { width: scrollWidth, height: scrollHeight };
  }

  /** The bars of the scrollers at and above `affected` whose content extent
   *  changed since `sizes` (brought up to date): a row added to a list moves
   *  its thumb while the list's own node stays the same. A scroller in
   *  `whole` repaints in full anyway. `add` damages a bar (scroll-free, in
   *  the scroller's units) where the image drew it and where it is now;
   *  false when that does not fit. A scroller without a size then repaints
   *  its bars: nothing said what they showed. */
  #scrollBarDamage(
    affected: Iterable<WidgetId>,
    sizes: Map<WidgetId, ScrollSize>,
    whole: ReadonlySet<WidgetId>,
    add: (id: WidgetId, bar: Rect) => boolean,
  ): boolean {
    const seen = new Set<WidgetId>();
    for (const from of affected)
      for (
        let at: WidgetId | null = this.scene.has(from) ? from : null;
        at !== null && !seen.has(at);
        at = this.scene.get(at).parent
      ) {
        seen.add(at);
        const now = this.#scrollSize(at);
        if (!now) continue;
        const was = sizes.get(at);
        sizes.set(at, now);
        if (whole.has(at) || (was && was.width === now.width && was.height === now.height))
          continue;
        for (const bar of scrollBarRects(this.layout.scrollFree(at)))
          if (!add(at, bar)) return false;
      }
    return true;
  }

  /** A retained point hit survives changes whose old and new hit extents
   * both miss the point. Use the picture snapshot only when it describes the
   * scene and hit geometry in which the hit was found. Unknown extents and large
   * changes take the ordinary walk. */
  hitUnchangedOutsideChanges(
    sceneRevision: number,
    hitRevision: number,
    x: number,
    y: number,
  ): boolean {
    const picture = this.#pictureInputs as { scene?: number } | null;
    const beforeScene = this.#pictureSceneNodes;
    const beforeLayout = this.#pictureNodes;
    const beforeExtents = this.#pictureExtents;
    const layoutChanged = this.#layoutDamageIds;
    const reject = (reason: string): false => {
      if (hitDebugEnabled())
        console.info("[skia-hit] spatial reuse rejected", {
          reason,
          requested: { scene: sceneRevision, hit: hitRevision },
          current: { scene: this.scene.revision, hit: this.hitRevision },
          picture: {
            scene: picture?.scene,
            hit: this.#pictureHitRevision,
            stale: this.#pictureStale,
            cached: this.cachedPicture !== null,
            sceneNodes: beforeScene !== null,
            layoutNodes: beforeLayout !== null,
            extents: beforeExtents !== null,
          },
          layout: {
            changed: layoutChanged?.size ?? null,
            full:
              this.layout instanceof ThreadedSceneLayout ? this.layout.fullDamageRevision : null,
            pictureFull: this.#pictureFullLayoutRevision,
          },
        });
      return false;
    };
    if (
      !this.cachedPicture ||
      this.#pictureStale ||
      picture?.scene !== sceneRevision ||
      this.#pictureHitRevision !== hitRevision
    )
      return reject("picture revision");
    if (!beforeScene || !beforeLayout || !beforeExtents || layoutChanged === null)
      return reject("picture snapshot or layout delta");
    if (!(this.layout instanceof ThreadedSceneLayout)) return reject("synchronous layout");
    if (this.layout.fullDamageRevision !== this.#pictureFullLayoutRevision)
      return reject("full layout revision");
    if (!sameScroll(this.#pictureScroll, this.layout.scrollOffsets)) return reject("scrolled");
    const sceneChanged = this.scene.changesSince(sceneRevision);
    if (!sceneChanged || sceneChanged.size + layoutChanged.size > 128)
      return reject("scene log or changed count");
    // The snapshot is kept as if nothing were scrolled; the offsets are the
    // ones it was drawn at (checked above), along its parents then.
    const pictureScroll = this.#pictureScroll;
    const oldShift = (id: WidgetId) =>
      scrollShift(
        id,
        (at) => beforeScene.get(at)?.parent ?? null,
        (at) => pictureScroll.get(at),
      );
    const outside = (extent: PaintExtent | undefined): boolean =>
      extent !== null &&
      (extent === undefined ||
        x < extent.left ||
        x >= extent.right ||
        y < extent.top ||
        y >= extent.bottom);
    let visited = 0;
    const nodeAt = (id: WidgetId, old: boolean) =>
      old ? beforeScene.get(id) : this.scene.has(id) ? this.scene.get(id) : undefined;
    const layoutAt = (id: WidgetId, old: boolean) => {
      if (!old) return this.layout.has(id) ? this.layout.get(id) : undefined;
      const free = beforeLayout.nodes.get(id);
      if (!free) return undefined;
      const { dx, dy } = oldShift(id);
      return shiftLaidOut(free, dx, dy);
    };
    const projectedRect = (id: WidgetId, old: boolean, rect: Rect): PaintExtent => {
      let corners = [
        { x: rect.left, y: rect.top },
        { x: rect.right, y: rect.top },
        { x: rect.right, y: rect.bottom },
        { x: rect.left, y: rect.bottom },
      ];
      for (let at: WidgetId | null = id; at !== null; ) {
        const node = nodeAt(at, old);
        const item = layoutAt(at, old);
        if (!node || !item || item.paint.animation !== undefined) return null;
        corners = corners.map((point) => transformPoint(item.transform, point));
        at = node.parent;
      }
      const left = Math.min(...corners.map((point) => point.x));
      const right = Math.max(...corners.map((point) => point.x));
      const top = Math.min(...corners.map((point) => point.y));
      const bottom = Math.max(...corners.map((point) => point.y));
      return [left, right, top, bottom].every(Number.isFinite)
        ? { left, right, top, bottom, width: right - left, height: bottom - top }
        : null;
    };
    const projectedSubtree = (id: WidgetId, old: boolean): PaintExtent | undefined => {
      if (++visited > 128) return null;
      const node = nodeAt(id, old);
      const item = layoutAt(id, old);
      if (!node || !item) return undefined;
      if (item.layout.hidden || item.paint.visibility === "hidden") return undefined;
      // A window body hits its viewport rather than its authored border box.
      // The old viewport is not in the picture snapshot.
      if (node.kind === "window-body") return null;
      let extent = projectedRect(id, old, item.rect);
      if (extent === null) return extent;
      for (const child of node.children) {
        const childExtent = projectedSubtree(child, old);
        if (childExtent === null) return null;
        if (childExtent) extent = unionRects(extent, childExtent);
      }
      return extent;
    };
    const outsideOldAndNew = (id: WidgetId): boolean => {
      const oldExtent = placeExtent(beforeExtents.map.get(id), oldShift(id));
      if (!outside(oldExtent === null ? projectedSubtree(id, true) : oldExtent)) return false;
      return outside(projectedSubtree(id, false));
    };
    // Keep these scene-input checks in sync with #admits, #containsSelf and
    // #pointHit. The threaded hit oracle tests compare reuse with a fresh
    // walk after each kind of scene and layout mutation.
    for (const id of sceneChanged) {
      const was = beforeScene.get(id);
      const now = this.scene.has(id) ? this.scene.get(id) : null;
      if (!was || !now) {
        if (!outsideOldAndNew(id)) return false;
        continue;
      }
      if (
        was.state.semantics.inert !== now.state.semantics.inert ||
        was.state.control.enabled !== now.state.control.enabled ||
        was.state.layout.zIndex !== now.state.layout.zIndex
      )
        if (!outsideOldAndNew(id)) return false;
      if (!plainEqual(was.children, now.children)) {
        if (!outsideOldAndNew(id)) return false;
        // A reordered child may become topmost even without moving. A newly
        // attached child may protrude beyond the parent's own box.
        for (const child of new Set([...was.children, ...now.children]))
          if (!outsideOldAndNew(child)) return false;
      }
    }
    for (const id of layoutChanged) {
      const was = beforeLayout.nodes.get(id);
      const now = this.layout.has(id) ? this.layout.scrollFree(id) : null;
      if ((!was || !now || hitDiffers(was, now)) && !outsideOldAndNew(id)) return false;
    }
    return true;
  }

  /** Fast check before `#sceneDamage` when a window scrolled: if `#scrollShiftPlan`
   *  is guaranteed to fail (surface sampling, too many scrollers, non-pixel move,
   *  or an exposed strip already larger than `maxArea`), skip diffing the scene
   *  and go straight to the full record. */
  #scrollExposedFits(
    oldScroll: ReadonlyMap<WidgetId, ScrollOffset>,
    scale: number,
    maxArea: number,
  ): boolean {
    if (this.#samplesSurfaces) return false;
    const newScroll = this.layout.scrollOffsets;
    const moved: WidgetId[] = [];
    for (const id of oldScroll.keys()) {
      const was = oldScroll.get(id),
        now = newScroll.get(id);
      if ((was?.left ?? 0) !== (now?.left ?? 0) || (was?.top ?? 0) !== (now?.top ?? 0))
        moved.push(id);
    }
    for (const id of newScroll.keys()) {
      if (oldScroll.has(id)) continue;
      const now = newScroll.get(id);
      if ((now?.left ?? 0) !== 0 || (now?.top ?? 0) !== 0) moved.push(id);
    }
    if (moved.length > 4) return false;
    const clips = (value: string | undefined) =>
      value === "hidden" || value === "auto" || value === "scroll";
    for (const id of moved) {
      if (!this.scene.has(id) || !this.layout.has(id)) return false;
      const item = this.layout.get(id);
      const was = oldScroll.get(id),
        now = newScroll.get(id);
      const dx = (was?.left ?? 0) - (now?.left ?? 0);
      const dy = (was?.top ?? 0) - (now?.top ?? 0);
      let view = clientBoxRect(item.rect, item.paint, item.scrollbarGutter);
      let child: WidgetId = id;
      for (let at = this.scene.get(id).parent; at !== null; at = this.scene.get(at).parent) {
        if (moved.includes(at) || !this.layout.has(at)) return false;
        const node = this.scene.get(at);
        const laid = this.layout.get(at);
        if (clips(laid.layout.overflowX) || clips(laid.layout.overflowY)) {
          const box = clientBoxRect(laid.rect, laid.paint, laid.scrollbarGutter);
          const left = Math.max(view.left, box.left),
            top = Math.max(view.top, box.top),
            right = Math.max(left, Math.min(view.right, box.right)),
            bottom = Math.max(top, Math.min(view.bottom, box.bottom));
          view = { left, top, right, bottom, width: right - left, height: bottom - top };
        }
        if (node.kind === "application-window") {
          const body = this.scene.get(child);
          if (body.kind === "window-body" && body.parent === at)
            try {
              const box = this.layout.windowBodyViewport(child);
              const left = Math.max(view.left, box.left),
                top = Math.max(view.top, box.top),
                right = Math.max(left, Math.min(view.right, box.right)),
                bottom = Math.max(top, Math.min(view.bottom, box.bottom));
              view = { left, top, right, bottom, width: right - left, height: bottom - top };
            } catch {
              // Not the frame's one body: no viewport clip.
            }
        }
        if (view.width <= 0 || view.height <= 0) break;
        child = at;
      }
      if (view.width <= 0 || view.height <= 0) continue;
      const mx = dx * scale,
        my = dy * scale;
      if (Math.abs(mx - Math.round(mx)) > 1e-3 || Math.abs(my - Math.round(my)) > 1e-3)
        return false;
      const ax = Math.min(view.width, Math.abs(dx));
      const ay = Math.min(view.height, Math.abs(dy));
      if (ax * view.height + ay * view.width - ax * ay > maxArea) return false;
    }
    return true;
  }

  /**
   * How a scroll since the cached raster was drawn moves its pixels
   * (`scroll-shift.ts`): for each scroller whose offset changed, the part of
   * its viewport that stays in view is copied by the scroll distance, and
   * the strip that scrolled in, its scroll bars and whatever paints over its
   * content near its edges are repainted. A reason instead when a copy could
   * show wrong pixels: what lies under or over the moving content must not
   * move with it, so the content may sit only on one opaque solid fill (or
   * on nothing), with nothing painted over it but its own descendants, no
   * transform, filter, partial opacity or rounded clip on the way, no
   * sampled surface, and a move of whole backing pixels.
   */
  #scrollShiftPlan(
    oldScroll: ReadonlyMap<WidgetId, ScrollOffset>,
    origin: { readonly left: number; readonly top: number },
    scale: number,
  ): { copies: ScrollCopy[]; damage: Rect[]; views: Rect[]; moves: ScrollMove[] } | string {
    const newScroll = this.layout.scrollOffsets;
    if (this.#samplesSurfaces) return "the window samples surfaces";
    const moved: WidgetId[] = [];
    for (const id of new Set([...oldScroll.keys(), ...newScroll.keys()])) {
      const was = oldScroll.get(id),
        now = newScroll.get(id);
      if ((was?.left ?? 0) !== (now?.left ?? 0) || (was?.top ?? 0) !== (now?.top ?? 0))
        moved.push(id);
    }
    if (moved.length > 4) return `${String(moved.length)} scrollers moved`;
    const copies: ScrollCopy[] = [],
      damage: Rect[] = [],
      views: Rect[] = [],
      moves: ScrollMove[] = [];
    const rectsMeet = (a: Rect, b: Rect) =>
      a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    const intersect = (a: Rect, b: Rect): Rect => {
      const left = Math.max(a.left, b.left),
        top = Math.max(a.top, b.top),
        right = Math.max(left, Math.min(a.right, b.right)),
        bottom = Math.max(top, Math.min(a.bottom, b.bottom));
      return { left, top, right, bottom, width: right - left, height: bottom - top };
    };
    const clips = (value: string | undefined) =>
      value === "hidden" || value === "auto" || value === "scroll";
    const radius = (paint: PaintState): number => {
      const value = paint.radius;
      if (value === undefined) return 0;
      if (typeof value === "number") return Math.max(0, value);
      return Math.max(0, value.topLeft, value.topRight, value.bottomRight, value.bottomLeft);
    };
    // A rounded box's corners lie within `r` of two edges at once.
    const clearOfCorners = (view: Rect, box: Rect, r: number) =>
      r === 0 ||
      ((view.left >= box.left + r || view.top >= box.top + r) &&
        (view.right <= box.right - r || view.top >= box.top + r) &&
        (view.left >= box.left + r || view.bottom <= box.bottom - r) &&
        (view.right <= box.right - r || view.bottom <= box.bottom - r));
    const identity = (t: readonly number[]) =>
      t[0] === 1 && t[1] === 0 && t[2] === 0 && t[3] === 1 && t[4] === 0 && t[5] === 0;
    for (const id of moved) {
      if (!this.scene.has(id) || !this.layout.has(id)) return `scroller #${String(id)} left`;
      for (let at = this.scene.get(id).parent; at !== null; at = this.scene.get(at).parent)
        if (moved.includes(at)) return "a scroller moved inside another";
      const item = this.layout.get(id);
      const style = item.paint;
      if (radius(style)) return `scroller #${String(id)} is rounded`;
      // What the painter clips the content to: the padding box less the bars.
      let view = clientBoxRect(item.rect, style, item.scrollbarGutter);
      const was = oldScroll.get(id),
        now = newScroll.get(id);
      const move = {
        dx: (was?.left ?? 0) - (now?.left ?? 0),
        dy: (was?.top ?? 0) - (now?.top ?? 0),
      };
      // Content offset along an axis the scroller does not clip moves
      // outside the view as well: the copy would leave those pixels behind.
      if (
        (move.dx !== 0 && !clips(item.layout.overflowX)) ||
        (move.dy !== 0 && !clips(item.layout.overflowY))
      )
        return `scroller #${String(id)} moved along an axis it does not clip`;
      // Walk out from the scroller: everything under the content in the
      // viewport must be one fill, and nothing but its content over it.
      let floor = false;
      const bands: Array<{ box: Rect; depth: number }> = [];
      const overlaps: Rect[] = [];
      let child: WidgetId | null = null;
      for (let at: WidgetId | null = id; at !== null; at = this.scene.get(at).parent) {
        if (!this.layout.has(at)) return `#${String(at)} is not laid out`;
        const node = this.scene.get(at);
        const laid = at === id ? item : this.layout.get(at);
        const paint = laid.paint;
        const root = at === this.scene.rootId;
        // Only nodes that paint box decorations alone, checked one by one.
        if (!BOX_PAINT_KINDS.has(node.kind)) return `a ${node.kind} on the way`;
        if (!identity(laid.transform) || paint.animation !== undefined)
          return `#${String(at)} transforms or animates`;
        if (
          (!root && (paint.opacity ?? 1) !== 1) ||
          (paint.brightness ?? 1) !== 1 ||
          (paint.saturation ?? 1) !== 1 ||
          paint.backdropBlur ||
          paint.maskImage
        )
          return `#${String(at)} composites its content`;
        if (at !== id && (clips(laid.layout.overflowX) || clips(laid.layout.overflowY))) {
          const box = clientBoxRect(laid.rect, paint, laid.scrollbarGutter);
          if (!clearOfCorners(view, box, radius(paint))) return `#${String(at)} clips rounded`;
          view = intersect(view, box);
        }
        if (child !== null && node.kind === "application-window") {
          const body = this.scene.get(child);
          if (body.kind === "window-body" && body.parent === at)
            try {
              view = intersect(view, this.layout.windowBodyViewport(child));
            } catch {
              // Not the frame's one body: no viewport clip.
            }
        }
        if (view.width <= 0 || view.height <= 0) break;
        // Whether something nearer the content covers this node's earlier
        // children. Its own fill does not: they paint over it.
        const covered = floor;
        // Its own paint under its children.
        if (!floor) {
          const fill = paint.background;
          const plain =
            !paint.linearGradient &&
            !paint.repeatingLinearGradient &&
            !paint.radialGradient &&
            !paint.texture &&
            !paint.ruledLines &&
            !paint.gridLines &&
            !paint.titledFrame &&
            !paint.overlay &&
            !(paint.shadows ?? (paint.shadow ? [paint.shadow] : [])).some((s) => s.inset) &&
            laid.text === null;
          if (!plain) return `#${String(at)} paints a pattern under the content`;
          if (fill !== undefined && this.painter.colorOpacity(fill, 1) > 0) {
            const inset = paint.backgroundInset;
            const fillBox = inset
              ? {
                  left: laid.rect.left + inset.left,
                  top: laid.rect.top + inset.top,
                  right: laid.rect.right - inset.right,
                  bottom: laid.rect.bottom - inset.bottom,
                }
              : laid.rect;
            if (
              this.painter.colorOpacity(fill, 0) < 1 ||
              view.left < fillBox.left ||
              view.top < fillBox.top ||
              view.right > fillBox.right ||
              view.bottom > fillBox.bottom ||
              !clearOfCorners(view, laid.rect, radius(paint))
            )
              return `#${String(at)} fills the viewport unevenly`;
            floor = true;
          }
        }
        if (
          at !== id &&
          (paint.border ||
            paint.borderLeft ||
            paint.borderTop ||
            paint.borderRight ||
            paint.borderBottom)
        ) {
          const inner = paddingBoxRect(laid.rect, paint);
          if (
            view.left < inner.left ||
            view.top < inner.top ||
            view.right > inner.right ||
            view.bottom > inner.bottom
          )
            return `#${String(at)}'s border crosses the viewport`;
        }
        // Its other children: under the content (before it) unless a fill
        // nearer the content covers them, over it (after it) always.
        if (child !== null) {
          const siblings = this.scene.paintChildren(at);
          if (siblings.length > 64) return `#${String(at)} has ${String(siblings.length)} children`;
          let after = false;
          for (const sibling of siblings) {
            if (sibling === child) {
              after = true;
              continue;
            }
            if (!after && covered) continue;
            const extent = this.#paintExtent(sibling);
            if (extent === undefined || (extent !== null && !rectsMeet(extent, view))) continue;
            // A neighbour that reaches over one edge of the viewport (a
            // split pane's edge, a shadow) keeps that band out of the copy:
            // the band is repainted, the rest still moves.
            const band = extent === null ? null : edgeOverlap(view, extent);
            if (!band)
              return `#${String(sibling)} (a ${this.scene.get(sibling).kind}) paints ${after ? "over" : "under"} the viewport`;
            if (damageDebugEnabled())
              noteDamageDebug(this.scene.rootId, "scroll band", {
                sibling,
                kind: this.scene.get(sibling).kind,
                over: after,
                extent,
                view,
                overlap: band.overlap,
              });
            overlaps.push(band.overlap);
            view = band.rest;
          }
        }
        // What it paints over its children near its edges: its outline
        // where the painter draws it (beside its scroll bars, or outside
        // it), a pixel either side; its edge strokes.
        const outline = paint.outline;
        if (outline && outline !== "none") {
          const ring = outlineRect(
            laid.rect,
            outline,
            laid.scrollbarGutter,
            node.kind === "code-editor" ? (this.painter.editor(at)?.gutterWidth ?? 0) : 0,
          );
          bands.push({
            box: {
              left: ring.left - 1,
              top: ring.top - 1,
              right: ring.right + 1,
              bottom: ring.bottom + 1,
              width: ring.width + 2,
              height: ring.height + 2,
            },
            depth: outline.width + 2,
          });
        }
        if (paint.edgeStrokes) bands.push({ box: laid.rect, depth: 10 });
        if (node.kind === "application-window" && child !== null)
          try {
            const viewport = this.layout.windowBodyViewport(child);
            bands.push({
              box: {
                ...viewport,
                top: viewport.bottom - FRAME_EDGE.width - 2,
                height: FRAME_EDGE.width + 2,
              },
              depth: FRAME_EDGE.width + 2,
            });
          } catch {
            // Not the frame's one body: no frame edge over it.
          }
        child = at;
      }
      if (view.width <= 0 || view.height <= 0) continue;
      const plan = planScrollCopy(view, move, origin, scale);
      if (!plan) return `a move of part of a pixel (${String(move.dx)}, ${String(move.dy)})`;
      if (plan.copy) copies.push(plan.copy);
      damage.push(...plan.exposed, ...overlaps);
      // Paint over the content near the view's edges stays where it is,
      // so the copy moves its old pixels: repaint them there as well.
      for (const band of bands) {
        const parts = edgeBand(band.box, band.depth, view);
        damage.push(...parts, ...carriedDamage(parts, view, move));
      }
      // The scroll bars, beside the viewport.
      const padding = paddingBoxRect(item.rect, style);
      if (view.right < padding.right)
        damage.push({ ...padding, left: view.right, width: padding.right - view.right });
      if (view.bottom < padding.bottom)
        damage.push({ ...padding, top: view.bottom, height: padding.bottom - view.bottom });
      views.push(view);
      moves.push(move);
    }
    return { copies, damage, views, moves };
  }

  /** A scene batch may restyle, move or remove only some nodes. The old and
   * new subtree extents cover both state changes and layout's moved siblings.
   * A large or unbounded union takes the ordinary full-record path. */
  #sceneDamage(
    previousScene: number,
    maxArea: number,
  ): {
    damage: Rect[] | null;
    before: Rect[] | null;
    nodes: PictureNodes;
    extents: ScrollFreeExtents;
    commit?: () => void;
  } | null {
    if (!(this.layout instanceof ThreadedSceneLayout))
      return this.#syncSceneDamage(previousScene, maxArea);
    const fail = (reason: string): null => {
      noteDamageDebug(this.scene.rootId, "full repaint", reason);
      return null;
    };
    const sceneChanged = this.scene.changesSince(previousScene);
    const snapshot = this.#pictureNodes;
    const before = snapshot?.nodes;
    const extents = this.#pictureExtents;
    const oldExtents = extents?.map;
    const index = this.#pictureIndex;
    const beforeScene = this.#pictureSceneNodes;
    const layoutChanged = this.#layoutDamageIds;
    if (
      !sceneChanged ||
      !snapshot ||
      !before ||
      !extents ||
      !oldExtents ||
      !index ||
      !beforeScene ||
      layoutChanged === null
    )
      return fail(
        !sceneChanged
          ? "scene log"
          : !before || !oldExtents || !index || !beforeScene
            ? "snapshot"
            : "layout delta full",
      );
    if (this.layout.fullDamageRevision !== this.#pictureFullLayoutRevision)
      return fail("full layout revision");
    // A threaded window never shift-copies a scroll: its layout bumps the
    // full-damage revision on every scroll, so one repaints in full. The
    // check names it, since a seeded layout (an escalation) starts at the
    // old picture's revision with offsets it may have scrolled since.
    if (!sameScroll(this.#pictureScroll, this.layout.scrollOffsets)) return fail("scrolled");
    const affected = new Set([...sceneChanged, ...layoutChanged]);
    // A filter may replace thousands of tiles. Re-record rather than index
    // them in the input frame; a normal click changes only a handful of IDs.
    if (affected.size > 128) return fail(`affected ${String(affected.size)}`);
    for (const id of sceneChanged)
      if (this.scene.has(id) && !index.canUpdateChildren(id, this.scene.get(id).children))
        return fail("large child list changed");
    const damage: Rect[] = [];
    const add = (extent: PaintExtent | undefined): boolean =>
      extent !== null && (extent === undefined || addBoundedDamage(damage, extent, maxArea));
    const calculated = new Map<WidgetId, PaintExtent | undefined>();
    let visited = 0;
    const currentExtent = (id: WidgetId): PaintExtent | undefined => {
      if (calculated.has(id)) return calculated.get(id);
      if (++visited > 128) return null;
      if (!this.scene.has(id) || !this.layout.has(id)) return undefined;
      const old = oldExtents.get(id);
      const node = this.scene.get(id);
      const was = before.get(id);
      const now = this.layout.scrollFree(id);
      // A changed container may move or clip unchanged descendants. Its
      // extent needs a full index; ordinary tile/status changes avoid this.
      if (
        node.children.length > 128 ||
        (node.children.length > 0 &&
          was &&
          (!plainEqual(was.rect, now.rect) ||
            !plainEqual(was.transform, now.transform) ||
            was.layout.hidden !== now.layout.hidden ||
            was.layout.overflowX !== now.layout.overflowX ||
            was.layout.overflowY !== now.layout.overflowY))
      )
        return null;
      let extent = ownScrollFreePaintExtent(this.scene, this.layout, id);
      if (extent === undefined || extent === null) {
        calculated.set(id, extent);
        return extent;
      }
      if (old === null) return null;
      if (old) extent = unionRects(extent, old);
      for (const child of node.children) {
        const reach =
          affected.has(child) || !oldExtents.has(child)
            ? currentExtent(child)
            : oldExtents.get(child);
        if (reach === null) return null;
        if (reach) extent = unionRects(extent, reach);
      }
      calculated.set(id, extent);
      return extent;
    };
    const skipUnpaintedMetadata = (id: WidgetId): boolean => {
      const priorScene = beforeScene.get(id);
      const currentScene = this.scene.has(id) ? this.scene.get(id) : null;
      if (!currentScene) return false;
      if (
        sceneChanged.has(id) &&
        (!priorScene ||
          priorScene.state !== currentScene.state ||
          !plainEqual(priorScene.children, currentScene.children))
      )
        return false;
      const was = before.get(id);
      if (!was || !this.layout.has(id)) return false;
      const now = this.layout.scrollFree(id);
      return unpaintedLayoutMetadataOnly(currentScene.kind, id === this.scene.rootId, was, now);
    };
    // Extents are kept as if nothing were scrolled: an old one is placed
    // where the image drew it (its old parents, at the unchanged offsets),
    // a new one where it is now.
    const offsets = this.layout.scrollOffsets;
    const oldParent = (at: WidgetId) => beforeScene.get(at)?.parent ?? null;
    const oldShift = (id: WidgetId) => scrollShift(id, oldParent, (at) => offsets.get(at));
    const repainted = new Set<WidgetId>();
    for (const id of affected) {
      if (skipUnpaintedMetadata(id)) continue;
      repainted.add(id);
      const nextExtent = currentExtent(id);
      if (
        !add(placeExtent(oldExtents.get(id), oldShift(id))) ||
        !add(
          nextExtent && this.layout.has(id)
            ? placeExtent(nextExtent, this.layout.scrollShift(id))
            : nextExtent,
        )
      )
        return fail(`unbounded/area #${String(id)}`);
    }
    if (
      !this.#scrollBarDamage(
        [...sceneChanged, ...affected],
        snapshot.scrollSizes ?? new Map<WidgetId, ScrollSize>(),
        repainted,
        (id, bar) =>
          add(placeExtent(bar, oldShift(id))) && add(placeExtent(bar, this.layout.scrollShift(id))),
      )
    )
      return fail("scroll bars");
    // Extend ancestor cull bounds monotonically. Removing a child need not
    // shrink them: an overestimate costs a visit, never misses a pixel.
    for (const [id, extent] of calculated) {
      if (!extent) continue;
      for (
        let parent = this.scene.get(id).parent;
        parent !== null && this.scene.has(parent);
        parent = this.scene.get(parent).parent
      ) {
        const prior = calculated.has(parent) ? calculated.get(parent) : oldExtents.get(parent);
        if (prior === null) return fail(`unbounded ancestor #${String(parent)}`);
        calculated.set(parent, prior ? unionRects(prior, extent) : extent);
      }
    }
    for (const id of affected) {
      if (this.scene.has(id) && this.layout.has(id)) {
        before.set(id, this.layout.scrollFree(id));
        snapshot.parents.set(id, this.scene.get(id).parent);
      } else {
        before.delete(id);
        snapshot.parents.delete(id);
      }
      if (this.scene.has(id)) {
        const node = this.scene.get(id);
        beforeScene.set(id, {
          kind: node.kind,
          state: node.state,
          children: node.children,
          parent: node.parent,
        });
      } else beforeScene.delete(id);
    }
    for (const id of calculated.keys())
      if (this.scene.has(id) && this.layout.has(id)) before.set(id, this.layout.scrollFree(id));
    for (const [id, extent] of calculated) {
      if (extent === undefined) oldExtents.delete(id);
      else oldExtents.set(id, extent);
    }
    for (const id of affected) if (!this.scene.has(id)) oldExtents.delete(id);
    for (const id of sceneChanged)
      if (this.scene.has(id)) index.updateChildren(id, this.scene.get(id).children);
    for (const id of affected) if (!this.scene.has(id)) index.forget(id);
    for (const [id, extent] of calculated)
      if (this.scene.has(id)) {
        const parent = this.scene.get(id).parent;
        if (parent !== null) index.update(id, parent, extent);
      }
    this.#extents = {
      scene: this.scene.revision,
      layout: this.layout,
      nodes: this.layout.nodeRevision,
      extents,
    };
    return { damage, before: [], nodes: snapshot, extents };
  }

  /** The synchronous layout has no changed-node delta. Keep the existing
   * full comparison for smaller windows and explicit layout-thread=off. */
  #syncSceneDamage(
    previousScene: number,
    maxArea: number,
  ): {
    damage: Rect[] | null;
    before: Rect[] | null;
    nodes: PictureNodes;
    extents: ScrollFreeExtents;
    commit?: () => void;
  } | null {
    // Nothing but a scroll since the picture: no node changed as if nothing
    // were scrolled, so there is nothing to compare (a scroll step's usual
    // case, which this answers without a walk).
    if (
      previousScene === this.scene.revision &&
      this.#pictureNodes &&
      this.#pictureExtents &&
      this.#extents?.extents === this.#pictureExtents &&
      this.#extentsCurrent()
    )
      return {
        damage: [],
        before: [],
        nodes: this.#pictureNodes,
        extents: this.#pictureExtents,
      };
    const change = this.#snapshotDamage(
      previousScene,
      this.#pictureNodes,
      this.#pictureExtents,
      this.#pictureScroll,
      maxArea,
    );
    if (change?.damage) this.#pictureIndex = this.#patchedIndex(change.extents);
    return change;
  }

  /** The picture's cull index for `extents`: the last one patched with what
   *  the extents' run of updates changed since the extents it was built
   *  from, or a new one. */
  #patchedIndex(extents: ScrollFreeExtents): PaintExtentIndex {
    const index = this.#pictureIndex,
      record = this.#extents,
      since = record?.extents === extents ? record.since : undefined;
    if (!index || !since || since.from.map !== index.extents) {
      this.#indexedFrom(extents);
      return new PaintExtentIndex(this.scene, extents.map);
    }
    index.retarget(extents.map);
    // Child lists first: a node's entry goes into its parent's buckets.
    for (const id of [...since.structural, ...since.touched])
      if (extents.map.has(id) && this.scene.has(id))
        index.updateChildren(id, this.scene.get(id).children);
    for (const id of since.touched) {
      const extent = extents.map.get(id);
      const parent = this.scene.has(id) ? this.scene.get(id).parent : null;
      // A node that left the scene takes its child buckets with it; one
      // that paints nothing now (hidden) keeps them for its children.
      if (!this.scene.has(id)) index.forget(id);
      else if (parent !== null) index.update(id, parent, extent);
    }
    this.#indexedFrom(extents);
    return index;
  }

  /** A cull index now holds `extents`: later updates count their changes
   *  from them, so the index can be patched with those. */
  #indexedFrom(extents: ScrollFreeExtents): void {
    const record = this.#extents;
    if (record?.extents === extents && record.laid)
      this.#extents = {
        ...record,
        since: { from: extents, touched: new Set(), structural: new Set() },
      };
  }

  /** What changed since `previousScene` against a snapshot of the laid-out
   *  nodes and painted extents a presented image was drawn from: every node
   *  the scene log names or whose laid-out node differs, at its old and new
   *  extent. `null` without a log or a snapshot, or past
   *  `SNAPSHOT_DAMAGE_CHANGES`; a
   *  `null` damage when an extent is unbounded or the union passes
   *  `maxArea`. The window's synchronous layout and display lists share it. */
  #snapshotDamage(
    previousScene: number,
    snapshot: PictureNodes | null,
    oldExtents: ScrollFreeExtents | null,
    oldScroll: ReadonlyMap<WidgetId, ScrollOffset>,
    maxArea: number,
  ): {
    damage: Rect[] | null;
    before: Rect[] | null;
    nodes: PictureNodes;
    extents: ScrollFreeExtents;
    commit?: () => void;
  } | null {
    const changed = this.scene.changesSince(previousScene);
    const before = snapshot?.nodes;
    if (!changed || !snapshot || !before || !oldExtents || changed.size > SNAPSHOT_DAMAGE_CHANGES) {
      noteDamageDebug(
        this.scene.rootId,
        "full repaint",
        !changed
          ? "scene log"
          : !before || !oldExtents
            ? "snapshot"
            : `changed ${String(changed.size)}`,
      );
      return null;
    }
    const scrollSizes = new Map(snapshot.scrollSizes);
    const thenScene = snapshot.scene;
    const fastLayoutChanged =
      this.layout instanceof EngineSceneLayout &&
      snapshot.layout === this.layout &&
      snapshot.nodeRevision !== undefined &&
      thenScene !== undefined
        ? this.layout.changesSince(snapshot.nodeRevision)
        : null;
    const current = fastLayoutChanged !== null ? snapshot : this.#laidOutNodes(scrollSizes);
    const extents = this.#extentMap();
    const affected = new Set(changed);
    const currentNode = (id: WidgetId): LaidOutNode | undefined =>
      fastLayoutChanged !== null
        ? this.scene.has(id) && this.layout.has(id)
          ? this.layout.scrollFree(id)
          : undefined
        : current.nodes.get(id);
    if (fastLayoutChanged !== null) {
      for (const id of fastLayoutChanged) {
        const now = currentNode(id);
        const was = before.get(id);
        if (!now) {
          if (was !== undefined) affected.add(id);
          continue;
        }
        if (was === now || plainEqual(was, now)) continue;
        if (
          was &&
          was.hovered !== now.hovered &&
          !changed.has(id) &&
          this.scene.has(id) &&
          unpaintedLayoutMetadataOnly(this.scene.get(id).kind, false, was, now)
        )
          continue;
        affected.add(id);
      }
    } else {
      const nodes = current.nodes;
      for (const [id, now] of nodes) {
        const was = before.get(id);
        if (was === now || plainEqual(was, now)) continue;
        // A pointer moving between a tile and its glyph flips the hovered flag
        // of nodes whose pixels never read it; like the layout delta's path,
        // those are not damage (checked only when that flag moved, so a resize
        // pays nothing). Root opacity is not excluded here (`false`):
        // this snapshot also serves pictures that draw the root's opacity.
        if (
          was &&
          was.hovered !== now.hovered &&
          !changed.has(id) &&
          this.scene.has(id) &&
          unpaintedLayoutMetadataOnly(this.scene.get(id).kind, false, was, now)
        )
          continue;
        affected.add(id);
      }
      for (const id of before.keys()) if (!nodes.has(id)) affected.add(id);
    }
    // A node the log names whose box and state are as they were changed only
    // which children it has (a windowed list's turnover): the children that
    // came and went are damage themselves, and it paints nothing new. A
    // reorder of the children it kept changes what paints over what; a
    // window frame (its one body) and a menu button (its caret beside an
    // icon child) read their children to paint themselves.
    if (thenScene && (fastLayoutChanged !== null || current.scene))
      for (const id of changed) {
        const then = thenScene.get(id),
          was = before.get(id);
        if (!then || !was || !this.scene.has(id)) continue;
        const live = this.scene.get(id);
        const nowLaid = currentNode(id);
        const nowEntry = fastLayoutChanged !== null ? live : current.scene?.get(id);
        if (
          nowEntry &&
          nowLaid &&
          live.kind !== "application-window" &&
          !live.state.semantics.hasPopup &&
          then.state === nowEntry.state &&
          then.children !== nowEntry.children &&
          (was === nowLaid || plainEqual(was, nowLaid)) &&
          keptInOrder(then.children, nowEntry.children)
        )
          affected.delete(id);
      }
    const commit =
      fastLayoutChanged !== null && thenScene !== undefined
        ? () => {
            const update = (id: WidgetId) => {
              if (this.scene.has(id) && this.layout.has(id)) {
                const node = this.scene.get(id);
                snapshot.nodes.set(id, this.layout.scrollFree(id));
                snapshot.parents.set(id, node.parent);
                thenScene.set(id, { state: node.state, children: node.children });
              } else {
                snapshot.nodes.delete(id);
                snapshot.parents.delete(id);
                thenScene.delete(id);
              }
            };
            for (const id of changed) update(id);
            for (const id of fastLayoutChanged) if (!changed.has(id)) update(id);
            snapshot.scrollSizes = scrollSizes;
            snapshot.nodeRevision = this.layout.nodeRevision;
          }
        : undefined;
    const damage: Rect[] = [];
    const add = (extent: PaintExtent | undefined): boolean =>
      extent !== null && (extent === undefined || addBoundedDamage(damage, extent, maxArea));
    // The old frame's pixels of what changed and did not move with the
    // scroll (`then` placed at the old offsets, `moved` at the new), where
    // it drew them: a scroll copy that carries them along repaints where
    // they land. What moved with it lands at `moved`, damaged already.
    const stale = { rects: [] as Rect[], bounded: true };
    const addStale = (then: PaintExtent | undefined, moved: PaintExtent | undefined) => {
      if (
        scrolled &&
        then &&
        moved &&
        sameRect(then, moved) &&
        stale.bounded &&
        !addBoundedDamage(stale.rects, then, maxArea)
      )
        stale.bounded = false;
      return then;
    };
    // Extents are kept as if nothing were scrolled: an old one is placed
    // where the image drew it (its parents then, the offsets then) and, if
    // a scroll since moved those pixels, where they are now; a new one at
    // the current offsets.
    const newScroll = this.layout.scrollOffsets;
    const scrolled = !sameScroll(oldScroll, newScroll);
    const oldParent = (id: WidgetId) => snapshot.parents.get(id) ?? null;
    const zeroShift = { dx: 0, dy: 0 };
    const oldShiftCacheOld = new Map<WidgetId, { dx: number; dy: number }>();
    const oldShiftCacheNew = new Map<WidgetId, { dx: number; dy: number }>();
    const cachedOldShift = (
      id: WidgetId,
      offsets: ReadonlyMap<WidgetId, ScrollOffset>,
      cache: Map<WidgetId, { dx: number; dy: number }>,
    ): { dx: number; dy: number } => {
      if (!offsets.size) return zeroShift;
      const parent = oldParent(id);
      if (parent === null) return zeroShift;
      let shift = cache.get(parent);
      if (!shift) {
        shift = scrollShift(id, oldParent, (at) => offsets.get(at));
        cache.set(parent, shift);
      }
      return shift;
    };
    const placedOld = (
      id: WidgetId,
      offsets: ReadonlyMap<WidgetId, ScrollOffset>,
      cache: Map<WidgetId, { dx: number; dy: number }>,
    ) => placeExtent(oldExtents.map.get(id), cachedOldShift(id, offsets, cache));
    const placedNew = (id: WidgetId) =>
      this.layout.has(id)
        ? placeExtent(extents.map.get(id), this.layout.scrollShift(id))
        : undefined;
    // Each within its clipping ancestors then and now: rows a windowed list
    // keeps beyond its viewport change without showing. Both `clipChain` and
    // `scrollShift` walk strict ancestors, so siblings share one cached entry.
    const oldClipCacheOld = new Map<WidgetId, Rect | null>();
    const oldClipCacheNew = new Map<WidgetId, Rect | null>();
    const oldClip = (
      id: WidgetId,
      offsets: ReadonlyMap<WidgetId, ScrollOffset>,
      shiftCache: Map<WidgetId, { dx: number; dy: number }>,
      clipCache: Map<WidgetId, Rect | null>,
    ): Rect | null => {
      const parent = oldParent(id);
      if (parent === null) return null;
      if (clipCache.has(parent)) return clipCache.get(parent) ?? null;
      const clip = clipChain(
        id,
        oldParent,
        (at) => before.get(at),
        (at) => cachedOldShift(at, offsets, shiftCache),
      );
      clipCache.set(parent, clip);
      return clip;
    };
    const newParent = (at: WidgetId) => (this.scene.has(at) ? this.scene.get(at).parent : null);
    const newClipCache = new Map<WidgetId, Rect | null>();
    const newClip = (id: WidgetId): Rect | null => {
      if (!this.scene.has(id)) return null;
      const parent = this.scene.get(id).parent;
      if (parent === null) return null;
      if (newClipCache.has(parent)) return newClipCache.get(parent) ?? null;
      const clip = clipChain(id, newParent, currentNode, (at) => this.layout.scrollShift(at));
      newClipCache.set(parent, clip);
      return clip;
    };
    const barsFit = this.#scrollBarDamage(
      [...changed, ...affected],
      scrollSizes,
      affected,
      (id, bar) => {
        const atNew = scrolled
          ? clipExtent(
              placeExtent(bar, cachedOldShift(id, newScroll, oldShiftCacheNew)),
              oldClip(id, newScroll, oldShiftCacheNew, oldClipCacheNew),
            )
          : undefined;
        return (
          add(
            addStale(
              clipExtent(
                placeExtent(bar, cachedOldShift(id, oldScroll, oldShiftCacheOld)),
                oldClip(id, oldScroll, oldShiftCacheOld, oldClipCacheOld),
              ),
              atNew,
            ),
          ) &&
          (!scrolled || add(atNew)) &&
          add(clipExtent(placeExtent(bar, this.layout.scrollShift(id)), newClip(id)))
        );
      },
    );
    if (!barsFit) {
      noteDamageDebug(this.scene.rootId, "full repaint", "scroll bars");
      return { damage: null, before: null, nodes: current, extents, commit };
    }
    for (const id of affected) {
      const oldAtOld = clipExtent(
        placedOld(id, oldScroll, oldShiftCacheOld),
        oldClip(id, oldScroll, oldShiftCacheOld, oldClipCacheOld),
      );
      const oldAtNew = scrolled
        ? clipExtent(
            placedOld(id, newScroll, oldShiftCacheNew),
            oldClip(id, newScroll, oldShiftCacheNew, oldClipCacheNew),
          )
        : undefined;
      if (
        !add(addStale(oldAtOld, oldAtNew)) ||
        (scrolled && !add(oldAtNew)) ||
        !add(clipExtent(placedNew(id), newClip(id)))
      ) {
        if (damageDebugEnabled())
          noteDamageDebug(this.scene.rootId, "full repaint extent", {
            id,
            kind: this.scene.has(id) ? this.scene.get(id).kind : "removed",
            affected: affected.size,
            maxArea,
            before: placedOld(id, oldScroll, oldShiftCacheOld),
            after: placedNew(id),
          });
        return { damage: null, before: null, nodes: current, extents, commit };
      }
    }
    return {
      damage,
      before: stale.bounded ? stale.rects : null,
      nodes: current,
      extents,
      commit,
    };
  }

  /** Where node-local invalidations paint, preserving distant regions, each
   *  within its clipping ancestors: a windowed list's rows beyond its
   *  viewport (an image arriving there) show nothing. */
  #damageRects(maxArea: number): Rect[] | null {
    const damage: Rect[] = [];
    const parent = (at: WidgetId) => (this.scene.has(at) ? this.scene.get(at).parent : null);
    const laid = (at: WidgetId) => (this.layout.has(at) ? this.layout.scrollFree(at) : undefined);
    const shift = (at: WidgetId) => this.layout.scrollShift(at);
    for (const id of this.#damaged) {
      if (!this.scene.has(id)) continue;
      const extent = clipExtent(this.#paintExtent(id), clipChain(id, parent, laid, shift));
      if (extent === null) return null;
      if (extent !== undefined && !addBoundedDamage(damage, extent, maxArea)) return null;
    }
    return damage;
  }

  /** Geometry used by the frame's not-responding overlay must follow a
   *  partially updated raster just as it follows a full recording. */
  #rememberPictureChrome(): void {
    const children = this.scene.get(this.scene.rootId).children;
    const body = children.find((id) => this.scene.get(id).kind === "window-body");
    this.#pictureBody = body === undefined ? null : { ...this.layout.windowBodyViewport(body) };
    this.#pictureTitle = null;
    const barId = children.find((id) => this.scene.get(id).kind === "window-titlebar");
    if (barId === undefined) return;
    const bar = this.layout.get(barId).contentRect;
    const controls = this.scene.get(barId).children;
    let left = bar.left,
      right = bar.right;
    const nodes = [...controls];
    for (const id of controls) {
      const node = this.scene.get(id);
      if (
        ["window-close", "window-minimize", "window-maximize", "window-collapse"].includes(
          node.kind,
        )
      ) {
        const control = this.layout.get(id).rect;
        if (control.left < bar.left + bar.width / 2) left = Math.max(left, control.right);
        else right = Math.min(right, control.left);
      }
    }
    for (const id of nodes) {
      const node = this.scene.get(id);
      if (node.kind === "window-title-label") {
        const label = this.layout.get(id);
        this.#pictureTitle = {
          id,
          rect: {
            left,
            right,
            top: bar.top,
            bottom: bar.bottom,
            width: right - left,
            height: bar.height,
          },
          typography: label.paint.typography ?? {},
        };
        break;
      }
      nodes.push(...node.children);
    }
  }

  /** Record a paint outcome in the paint trace (`yore.skia.paintTraceDebug`). */
  #tracePaint(
    kind: "window" | "displayList",
    outcome: PaintOutcome,
    detail?: string | (() => string),
  ): void {
    if (!paintTraceEnabled()) return;
    const geometry = kind === "window" ? this.#traceGeometry : null;
    notePaint(
      this.scene.rootId,
      kind,
      outcome,
      detail,
      () => this.#traceLabel(),
      geometry ? () => geometry : undefined,
    );
  }

  /** A root's kind, role, name and box, so a trace line says which it is. */
  #traceLabel(): string {
    const id = this.scene.rootId;
    if (!this.scene.has(id)) return `#${String(id)}`;
    const node = this.scene.get(id);
    const { role, label } = node.state.semantics;
    const rect = this.layout.has(id) ? this.layout.get(id).rect : null;
    return [
      `#${String(id)} ${node.kind}`,
      role ? `role=${role}` : "",
      label ? `"${label}"` : "",
      rect
        ? `${String(Math.round(rect.width))}x${String(Math.round(rect.height))}@${String(Math.round(this.left + rect.left))},${String(Math.round(this.top + rect.top))}`
        : "",
      `children=${String(node.children.length)}`,
    ]
      .filter(Boolean)
      .join(" ");
  }

  /** The nodes that keep the painter animating, by kind. */
  #traceAnimating(): string {
    return this.painter
      .animatingNodes()
      .map(({ id, why }) => {
        const animation =
          why === "animation" && this.layout.has(id) ? this.layout.get(id).paint.animation : null;
        const what =
          why !== "animation"
            ? why
            : animation
              ? `animation:${animation.kind}${"durationMs" in animation ? ` ${String(animation.durationMs)}ms` : ""}`
              : "syncing badge";
        return `${what} #${String(id)} ${this.#traceNode(id)} in ${this.#traceAncestors(id)}`;
      })
      .join(", ");
  }

  /** The nearest ancestors that say what they are (a role or a name). */
  #traceAncestors(id: WidgetId): string {
    const named: string[] = [];
    let parent = this.scene.has(id) ? this.scene.get(id).parent : null;
    while (parent !== null && this.scene.has(parent) && named.length < 3) {
      const node = this.scene.get(parent);
      if (node.state.semantics.role || node.state.semantics.label)
        named.push(`#${String(parent)} ${this.#traceNode(parent)}`);
      parent = node.parent;
    }
    return named.join(" < ") || "(no named ancestor)";
  }

  /** What is in motion: widget motion by node and property, or the layout worker's. */
  #traceMotion(): string {
    const nodes = this.widgetMotion
      .running()
      .map(
        ({ id, properties }) => `#${String(id)} ${this.#traceNode(id)} [${properties.join(",")}]`,
      );
    if (this.layout instanceof ThreadedSceneLayout && this.layout.motionActive)
      nodes.push("layout worker motion");
    if (this.#listMotionDirect && this.widgetMotion.paintOnly())
      nodes.push("a layout motion ran since motion began");
    return nodes.join(", ");
  }

  /** The presentation inputs that differ between two records. */
  #traceChangedInputs(previous: unknown, next: unknown): string {
    const before = previous as Record<string, unknown>,
      after = next as Record<string, unknown>;
    return Object.keys(after)
      .filter((key) => !plainEqual(after[key], before[key]))
      .join(",");
  }

  #traceNode(id: WidgetId): string {
    if (!this.scene.has(id)) return "(gone)";
    const node = this.scene.get(id);
    const { role, label } = node.state.semantics;
    return [node.kind, role ? `role=${role}` : "", label ? `"${label.slice(0, 40)}"` : ""]
      .filter(Boolean)
      .join(" ");
  }

  /** Paint this root straight into `canvas`, culled to `cull` when given.
   *  With `fullVisibility`, rows a scroller has moved out of view are
   *  rejected by their extents. */
  #paintRoot(
    canvas: SkiaCanvas,
    fullVisibility: boolean,
    cull?: PaintCull,
    cacheRootOpacity = false,
  ): void {
    // Do not move the deferred O(n) extent index back into ordinary fresh
    // records. Scrolled trees are where rejecting hidden rows pays for it.
    let viewportExtent: false | PaintViewportExtent = false;
    if (fullVisibility)
      for (const offset of this.scrollOffsets.values())
        if (offset.left !== 0 || offset.top !== 0) {
          viewportExtent = { kind: "map", get: () => this.#extentMap().map };
          break;
        }
    this.painter.paint(
      canvas,
      this.scene,
      this.layout,
      this.pendingSliderProjections,
      this.progressStarts,
      cull,
      cacheRootOpacity,
      viewportExtent,
    );
  }

  /** What `blit` draws, as the last `prepare` decided it. */
  #blitPlan: BlitPlan = NO_BLIT;
  /** The composition (`composition`) and state the plan was prepared in;
   *  mutated in place, so a prepare allocates nothing for it. */
  readonly #stamp = { ...EMPTY_STAMP };
  /** The picture-miss streak before this composition's first prepare: a
   *  prepare the same composition supersedes (its state moved before the
   *  blit) must not reset the streak that sends a window direct. */
  #missesBeforeComposition = 0;
  /** This composition's content damage (every prepare's, merged) and what
   *  prepares after its first one added, desktop CSS px. `undefined`
   *  bounds: never prepared. */
  #contentDamage: OutputDamage = FULL_DAMAGE;
  #lateDamage: OutputDamage = NO_DAMAGE;
  #presentedBounds: Rect | null | undefined = undefined;
  /** Where the last prepare proved every presented pixel opaque, desktop
   *  CSS px on the device grid (`#opaqueNow`); null when it could not. */
  #presentedOpaque: Rect | null = null;
  /** The last window prepare kept a held raster (deferred work, a held
   *  presentation, a pending bulk layout): it may show an older state than
   *  the scene's, so nothing about its opacity is proven. */
  #rasterHeld = false;
  /** The window raster and not-responding overlay the last cached plan
   *  presented, so a held picture that changed under it is damage. */
  #presentedPicture: Image | null = null;
  #presentedOverlay: string | null = null;
  #presentedOpacity = 1;
  /** The animating nodes a display list was prepared around. */
  #preparedAnimating: ReadonlySet<WidgetId> = NO_NODES;
  #listExtent: {
    readonly scene: number;
    readonly layout: number;
    readonly scroll: number;
    readonly animating: string;
    readonly extent: PaintExtent | undefined;
  } | null = null;

  /** Draw this root on its own: `prepare`, then `blit`. A composition
   *  prepares every root first and blits each in stack order. */
  paintCached(canvas: SkiaCanvas, fullVisibility = true): void {
    this.#prepare(this.target.scale, fullVisibility, canvas);
    this.blit(canvas, fullVisibility);
  }

  /** Bring this root's own image up to date off screen and report what
   *  changed, in desktop CSS px. Draws nothing to the output: a window
   *  re-records or repaints its raster, a display list records, a direct
   *  root only decides. Every picture, atlas page and mask the root will
   *  draw is touched here, so the frame's budget generation protects them
   *  until `blit`. `canvas` is the one the root will be blitted into, when
   *  the caller has it (a composition's frame canvas); otherwise the frame
   *  surface's. */
  prepare(scale: number, canvas?: SkiaCanvas): OutputDamage {
    return this.#prepare(scale, true, canvas);
  }

  /** `canvas` is the one the root will be blitted into, when known: a
   *  window's raster is allocated compatible with it. Otherwise the frame
   *  surface every composed root shares. */
  #prepare(scale: number, fullVisibility: boolean, canvas?: SkiaCanvas): OutputDamage {
    this.#dropFramePicture();
    // A second prepare in one composition supersedes the first: effects or
    // the frame-end drain moved the root after it. It starts from the miss
    // streak the composition began with, so a window that changes every
    // frame still goes direct after three.
    const superseding = composing && this.#stamp.composition === composition;
    if (superseding) this.#pictureMisses = this.#missesBeforeComposition;
    else this.#missesBeforeComposition = this.#pictureMisses;
    const previous = this.#presentedBounds;
    const into = canvas ?? this.target.surface.getCanvas();
    const change =
      this.scene.get(this.scene.rootId).kind === "application-window"
        ? this.#prepareWindow(scale, fullVisibility, into)
        : this.#prepareDisplayList(fullVisibility, into);
    const bounds = this.#boundsNow();
    this.#presentedBounds = bounds;
    this.#presentedOpaque = this.#opaqueNow(bounds);
    if (this.#blitPlan.kind === "cached") {
      this.#presentedPicture = this.cachedPicture;
      this.#presentedOverlay = this.#notRespondingTitle();
    } else {
      this.#presentedPicture = null;
      this.#presentedOverlay = null;
    }
    const damage =
      change === "none"
        ? NO_DAMAGE
        : change === "bounds"
          ? bounds === null || previous === null
            ? FULL_DAMAGE
            : rectDamage(previous === undefined ? [bounds] : [previous, bounds])
          : rectDamage(change.map((rect) => offsetRect(rect, this.left, this.top)));
    const opacity = this.#rootOpacity();
    if (superseding) {
      this.#contentDamage = mergeDamage(this.#contentDamage, damage);
      this.#lateDamage = mergeDamage(this.#lateDamage, damage);
      // Moved, resized or faded since the composition's first prepare: the
      // presentation it reported is stale too.
      const moved =
        previous === null || bounds === null
          ? previous !== bounds
          : previous !== undefined &&
            (previous.left !== bounds.left ||
              previous.top !== bounds.top ||
              previous.right !== bounds.right ||
              previous.bottom !== bounds.bottom);
      if (moved || opacity !== this.#presentedOpacity)
        this.#lateDamage = mergeDamage(
          this.#lateDamage,
          previous === null || bounds === null
            ? FULL_DAMAGE
            : rectDamage(previous === undefined ? [bounds] : [previous, bounds]),
        );
    } else {
      this.#contentDamage = damage;
      this.#lateDamage = NO_DAMAGE;
    }
    this.#presentedOpacity = opacity;
    this.#recordStamp();
    return damage;
  }

  /** The plan was prepared in this composition from the current state, so
   *  `blit` will not prepare again. */
  isPrepared(): boolean {
    return this.#preparedCurrent();
  }

  /** What `blit` draws, as the last prepare decided (the output-damage
   *  oracle's per-root diagnosis). */
  blitPlanKind(): BlitPlan["kind"] {
    return this.#blitPlan.kind;
  }

  /** Pin the painter's clock (`null` releases it); returns the old pin. The
   *  output-damage oracle composes a frame twice at one instant. */
  pinClock(now: number | null): number | null {
    const was = this.#pinnedNow;
    this.#pinnedNow = now;
    return was;
  }

  /** What prepares after this composition's first one changed (a blit that
   *  found the root moved, the frame-end drain), desktop CSS px, merged;
   *  emptied by the call: their content damage, and old and new bounds
   *  when the root moved, resized or changed opacity since the first
   *  (its earlier presentation is stale). The composition adds it to what
   *  it repaints. */
  takeLateDamage(): OutputDamage {
    const damage = this.#lateDamage;
    this.#lateDamage = NO_DAMAGE;
    return damage;
  }

  /** What a prepared plan was decided from, among the state that can move
   *  between `prepare` and `blit` in one composition: window effects apply
   *  geometry and lay out, the frame-end drain flushes a worker patch and
   *  re-runs pointer presentation. A plan prepared from other state is
   *  prepared again before it is drawn. */
  #recordStamp(): void {
    const root = this.scene.rootId;
    const stamp = this.#stamp;
    stamp.composition = composition;
    stamp.scene = this.scene.revision;
    stamp.layout = this.#layoutRevision;
    stamp.paint = this.#paintRevision;
    stamp.scroll = this.#scrollRevision;
    stamp.left = this.left;
    stamp.top = this.top;
    stamp.scale = this.target.scale;
    stamp.visible = this.visible;
    stamp.hover = this.hover;
    stamp.hoverLink = this.hoverLink === null ? null : plainClone(this.hoverLink);
    stamp.scrollbarHover = this.scrollbarHover === null ? null : plainClone(this.scrollbarHover);
    stamp.focus = this.focus;
    stamp.focusVisible = this.focusVisible;
    stamp.active = this.active;
    stamp.damaged = this.#damaged.size;
    stamp.fonts = this.target.text.fontRevision;
    stamp.images = this.images.revision;
    stamp.masks = this.masks.revision;
    stamp.effect = this.effectGeometry === null ? null : plainClone(this.effectGeometry);
    stamp.notResponding = this.frameProjectionState?.notResponding ?? false;
    stamp.deferred = windowWorkDeferred(root);
    stamp.held = windowPresentationHeld(root);
    stamp.laidOut = this.layout.has(root);
  }

  /** The plan was prepared in this composition from the current state. */
  #preparedCurrent(): boolean {
    const root = this.scene.rootId;
    const stamp = this.#stamp;
    return (
      stamp.composition === composition &&
      stamp.scene === this.scene.revision &&
      stamp.layout === this.#layoutRevision &&
      stamp.paint === this.#paintRevision &&
      stamp.scroll === this.#scrollRevision &&
      stamp.left === this.left &&
      stamp.top === this.top &&
      stamp.scale === this.target.scale &&
      stamp.visible === this.visible &&
      stamp.hover === this.hover &&
      stamp.focus === this.focus &&
      stamp.focusVisible === this.focusVisible &&
      stamp.active === this.active &&
      stamp.damaged === this.#damaged.size &&
      stamp.fonts === this.target.text.fontRevision &&
      stamp.images === this.images.revision &&
      stamp.masks === this.masks.revision &&
      stamp.notResponding === (this.frameProjectionState?.notResponding ?? false) &&
      stamp.laidOut === this.layout.has(root) &&
      stamp.deferred === windowWorkDeferred(root) &&
      stamp.held === windowPresentationHeld(root) &&
      plainEqual(stamp.hoverLink, this.hoverLink) &&
      plainEqual(stamp.scrollbarHover, this.scrollbarHover) &&
      plainEqual(stamp.effect, this.effectGeometry)
    );
  }

  /** Draw what `prepare` brought up to date under whatever clip and matrix
   *  the caller set: the window raster, the display list, or (for a root
   *  that paints directly) the live paint. A root not prepared in this
   *  composition, or whose state moved since, is prepared first. */
  blit(canvas: SkiaCanvas, fullVisibility = true): void {
    if (!this.#preparedCurrent()) this.#prepare(this.target.scale, fullVisibility, canvas);
    const plan = this.#blitPlan;
    switch (plan.kind) {
      case "none":
        return;
      case "cached":
        this.#drawCachedPicture(canvas);
        return;
      case "direct":
        this.#paintLive(canvas, fullVisibility);
        return;
    }
    // A list may contain bounded glyph filters. Replaying it rotated would
    // invalidate their source bounds; paint under the actual matrix instead.
    // Hosts without matrix queries never record bounded glyph filters.
    if (
      !canvas.drawPicture ||
      (canvas.getTotalMatrix !== undefined && !glyphFilterBoundsSupported(canvas))
    ) {
      this.#paintLive(canvas, fullVisibility);
      return;
    }
    if (plan.kind === "once") {
      canvas.drawPicture(plan.picture);
      return;
    }
    const list = requireSkiaState(this.#displayList, "this.#displayList");
    if (plan.kind === "list") {
      canvas.drawPicture(list);
      return;
    }
    const paint = (target: SkiaCanvas, cull?: PaintCull) => {
      this.#paintRoot(target, fullVisibility, cull);
    };
    this.#drawAroundAnimating(canvas, list, plan.regions, paint);
    if (damageVerifyEnabled()) this.#verifyAroundAnimating(canvas, plan.regions, paint);
  }

  /** The live paint of a root that paints directly. A display-list root's
   *  live paint says whether it sampled a surface (a video, a canvas). */
  #paintLive(canvas: SkiaCanvas, fullVisibility: boolean): void {
    if (this.scene.get(this.scene.rootId).kind === "application-window") {
      this.#paintRoot(canvas, fullVisibility);
      return;
    }
    this.#sampledSurfaces.length = 0;
    const sampled = this.#surfaceSamples;
    this.#paintRoot(canvas, fullVisibility);
    this.#samplesSurfaces = this.#surfaceSamples > sampled;
  }

  /** What this root presents this frame, for the compositor's damage diff:
   *  its bounds and opacity in desktop CSS px, its stacking key, and what
   *  changed inside it (this composition's prepares, merged). */
  presentation(stack: StackKey): RootPresentation {
    const root = this.scene.rootId;
    return {
      id: root,
      bounds: this.#presentedBounds === undefined ? this.#boundsNow() : this.#presentedBounds,
      opacity: this.#rootOpacity(),
      stack,
      visible: this.visible,
      content: this.#presentedBounds === undefined ? FULL_DAMAGE : this.#contentDamage,
      // Only what this composition's prepare proved: a root moved since is
      // drawn where it went, so its old proof says nothing.
      opaque: this.#preparedCurrent() ? this.#presentedOpaque : null,
    };
  }

  /** The root's opaque region (wlroots' `set_opaque_region`): its own
   *  rect, snapped inward to whole device pixels, when every pixel it
   *  presents there is provably opaque. The same conservative test as the
   *  DOM compositor's `hostOpaque`: a root that is settled (no roll, morph,
   *  frame motion or held raster), at composite opacity 1, whose own
   *  background is an opaque solid filling a square border box (no inset,
   *  radius, transform, mask, filter or backdrop), with no mirror or video
   *  and every canvas it holds declared `opaque`. Everything else inside it
   *  paints over that background, so it stays opaque. When in doubt, null:
   *  a false claim leaves stale pixels of the roots below showing through. */
  #opaqueNow(bounds: Rect | null): Rect | null {
    const root = this.scene.rootId;
    if (bounds === null || this.#rasterHeld || !this.layout.has(root)) return null;
    const isWindow = this.scene.get(root).kind === "application-window";
    const plan = this.#blitPlan.kind;
    if (isWindow ? plan !== "cached" && plan !== "direct" : plan === "none") return null;
    // A list that is moving is not where its layout says.
    if (!isWindow && (this.motionActive || this.#preparedAnimating.size)) return null;
    // One that says so of a canvas in it: a saver over everything.
    if (!isWindow && this.workerCanvases.size === 0) return null;
    if (this.shade || this.effectGeometry || this.frameMotion) return null;
    if (this.windowMirrors.size || this.videoIds.size) return null;
    for (const ids of [
      this.canvasSurfaces.keys(),
      this.workerCanvases.keys(),
      this.drawingCanvases.keys(),
    ])
      for (const id of ids)
        if (!this.scene.has(id) || this.scene.get(id).state.content.canvasSurface?.opaque !== true)
          return null;
    const { rect, paint, layout } = this.layout.get(root);
    if (layout.hidden || paint.visibility === "hidden") return null;
    if ((paint.opacity ?? 1) !== 1) return null;
    const background = paint.background;
    if (!background || ("token" in background && background.token === "inherit")) return null;
    const inset = paint.backgroundInset;
    if (inset && (inset.left || inset.top || inset.right || inset.bottom)) return null;
    const radius = paint.radius;
    if (
      radius !== undefined &&
      (typeof radius === "number"
        ? radius !== 0
        : radius.topLeft || radius.topRight || radius.bottomRight || radius.bottomLeft)
    )
      return null;
    if (
      paint.transform ||
      paint.motion ||
      paint.animation ||
      paint.maskImage ||
      paint.backdropBlur ||
      paint.brightness !== undefined ||
      paint.saturation !== undefined
    )
      return null;
    if (
      checkedInvariant(
        this.painter.themeColor(background)[3],
        "required this.painter.themeColor(background)[3]",
      ) < 1
    )
      return null;
    const scale = this.target.scale;
    const place = offsetRect(rect, this.left, this.top);
    const device = toDeviceInner(isWindow ? place : this.#pastOutput(place), scale, {
      width: Infinity,
      height: Infinity,
    });
    if (device === null) return null;
    const left = device.left / scale,
      top = device.top / scale,
      right = device.right / scale,
      bottom = device.bottom / scale;
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  }

  /** `rect` with every side that reaches the output's edge moved past it. The
   *  pixel an opaque region gives up at its rim is then none of the output's,
   *  and a root that covers all of it covers what is beneath. */
  #pastOutput(rect: Rect): Rect {
    const past = 4;
    const across = this.target.surface.width() / this.target.scale;
    const down = this.target.surface.height() / this.target.scale;
    const left = rect.left <= 0 ? rect.left - past : rect.left;
    const top = rect.top <= 0 ? rect.top - past : rect.top;
    const right = rect.right >= across ? rect.right + past : rect.right;
    const bottom = rect.bottom >= down ? rect.bottom + past : rect.bottom;
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  }

  #rootOpacity(): number {
    const root = this.scene.rootId;
    return this.layout.has(root) ? (this.layout.get(root).paint.opacity ?? 1) : 1;
  }

  /** Where this root presents now, desktop CSS px: a window's frame with
   *  its shadow gutter (and, painting directly, everything it paints); a
   *  display list's painted extent, its animating nodes' motion included.
   *  `null` when that cannot be bounded: an unbounded extent, a root that
   *  mirrors a window, or one whose last paint sampled a video. An
   *  empty rect when it paints nothing yet. */
  #boundsNow(): Rect | null {
    const root = this.scene.rootId;
    if (!this.layout.has(root))
      return {
        left: this.left,
        top: this.top,
        right: this.left,
        bottom: this.top,
        width: 0,
        height: 0,
      };
    if (this.scene.get(root).kind === "application-window") {
      const picture = this.cachedPicture;
      if (this.#blitPlan.kind === "cached" && picture) {
        // The raster's own box, as `#drawCachedPicture` places it: a held
        // raster is where it was recorded, not where the layout is now.
        const origin = this.#pictureOrigin,
          scale = this.#pictureScale;
        const width = picture.width() / scale,
          height = picture.height() / scale;
        return offsetRect(
          {
            left: origin.left,
            top: origin.top,
            right: origin.left + width,
            bottom: origin.top + height,
            width,
            height,
          },
          this.left,
          this.top,
        );
      }
      const rect = this.layout.get(root).rect;
      const g = WINDOW_PICTURE_GUTTER;
      let box: Rect = {
        left: rect.left - g,
        top: rect.top - g,
        right: rect.right + g,
        bottom: rect.bottom + g,
        width: rect.width + g * 2,
        height: rect.height + g * 2,
      };
      if (this.#blitPlan.kind === "direct") {
        // A direct paint is not cut to the raster's box: it presents all
        // it paints. Its extent is read only when the map is already
        // current; building the O(n) map for bounds alone would put it
        // back on every direct frame (see `#paintRoot`). Unknown: full.
        const extents = this.#extents;
        if (!extents || !this.#extentsCurrent()) return null;
        // The root is never scrolled: its scroll-free extent is where it is.
        const extent = extents.extents.map.get(root);
        if (extent === null) return null;
        if (extent) box = unionRects(box, extent);
      }
      return offsetRect(box, this.left, this.top);
    }
    if (this.windowMirrors.size > 0) return null;
    // A canvas stays within its box, whatever is drawn in it.
    if (this.#samplesSurfaces && this.videoIds.size > 0) return null;
    const extent = this.#displayListExtent();
    if (extent === null) return null;
    if (extent === undefined)
      return {
        left: this.left,
        top: this.top,
        right: this.left,
        bottom: this.top,
        width: 0,
        height: 0,
      };
    return offsetRect(extent, this.left, this.top);
  }

  /** A display list's painted extent in its own coordinates, with the
   *  nodes it was prepared around at their whole loop's reach. Cached per
   *  scene and layout revision. */
  #displayListExtent(): PaintExtent | undefined {
    const animating = this.#preparedAnimating;
    const key = animating.size ? [...animating].sort((a, b) => a - b).join(",") : "";
    const cached = this.#listExtent;
    if (
      cached &&
      cached.scene === this.scene.revision &&
      cached.layout === this.#layoutRevision &&
      cached.scroll === this.#scrollRevision &&
      cached.animating === key
    )
      return cached.extent;
    const extent = animating.size
      ? animatedRootExtent(this.scene, this.layout, animating)
      : this.#paintExtent(this.scene.rootId);
    this.#listExtent = {
      scene: this.scene.revision,
      layout: this.#layoutRevision,
      scroll: this.#scrollRevision,
      animating: key,
      extent,
    };
    return extent;
  }

  /** A list recorded for one frame (it sampled a surface, or the budget
   *  refused it) is deleted once the next prepare replaces it. */
  #dropFramePicture(): void {
    const plan = this.#blitPlan;
    if (plan.kind !== "once") return;
    this.#blitPlan = NO_BLIT;
    plan.picture.delete();
  }

  /** A window raster (window roots only): run the decision tree, bring the
   *  raster up to date, and set the blit plan. */
  #prepareWindow(scale: number, fullVisibility: boolean, into: SkiaCanvas): RootChange {
    const paint = (canvas: SkiaCanvas, cull?: PaintCull, cacheRootOpacity = false) => {
      this.#paintRoot(canvas, fullVisibility, cull, cacheRootOpacity);
    };
    const { kit } = this.target;
    // Other roots may intentionally paint outside their layout bounds. Window
    // frames use the same capture gutter as window-effect snapshots
    // (`WINDOW_PICTURE_GUTTER`); any other root is replayed from a display
    // list instead (no bounds).
    const gutter = WINDOW_PICTURE_GUTTER;
    this.#traceGeometry = null;
    this.#rasterHeld = false;
    const context = this.target.pictureContext ?? this.target.surface;
    if (this.#pictureContext !== null && this.#pictureContext !== context) {
      this.releasePicture();
      this.#pictureMisses = 0;
      this.#pictureInputs = null;
      this.#pictureScroll = NO_SCROLL;
    }
    if (
      (windowWorkDeferred(this.scene.rootId) || windowPresentationHeld(this.scene.rootId)) &&
      this.cachedPicture
    ) {
      noteWindowPicture(this.scene.rootId, "held");
      this.#tracePaint("window", "held", "deferred or presentation held");
      this.#rasterHeld = true;
      return this.#presentCached("none");
    }
    const previousScene = (this.#pictureInputs as { scene?: number } | null)?.scene;
    const sceneChanges =
      previousScene === undefined ? undefined : this.scene.changesSince(previousScene);
    // A truncated change log is the largest kind of backlog, not an empty one.
    const bulkChange =
      sceneChanges !== undefined &&
      (sceneChanges === null ||
        sceneChanges.size > 128 ||
        [...sceneChanges].some(
          (id) =>
            this.#pictureLargeChildren.has(id) ||
            (this.scene.has(id) && this.scene.get(id).children.length > 128),
        ));
    if (bulkChange && this.layout instanceof ThreadedSceneLayout && !this.layout.current) {
      const canHold =
        this.cachedPicture &&
        !this.#pictureStale &&
        !this.motionActive &&
        !this.painter.animating &&
        !this.#samplesSurfaces &&
        this.workerCanvases.size === 0 &&
        this.drawingCanvases.size === 0 &&
        this.canvasSurfaces.size === 0 &&
        this.videoIds.size === 0 &&
        this.windowMirrors.size === 0 &&
        pictureCachingEnabled();
      const now = performance.now();
      if (canHold) {
        const pending = this.layout.pendingRequest;
        const hold = (this.#bulkPictureHold ??= {
          since: now,
          frames: 0,
          replies: pending?.completedReplies ?? 0,
        });
        const replies = pending ? pending.completedReplies - hold.replies : 0;
        // Eight frames expire in 67 ms at 120 Hz, before even a warm bulk
        // layout can answer. Cover the pending request instead. Two replies
        // that still leave us stale bound a continuously changing scene;
        // one second is a safety cap above the measured 684 ms cold trip,
        // including startup, for a worker that stops answering altogether.
        if (pending && replies < 2 && now - hold.since < 1000) {
          hold.frames++;
          noteWindowPicture(this.scene.rootId, "held");
          this.#tracePaint("window", "held", "bulk layout pending");
          this.#rasterHeld = true;
          return this.#presentCached("none");
        }
        noteDamageDebug(this.scene.rootId, "bulk picture hold expired", {
          reason: !pending ? "no pending request" : replies >= 2 ? "stale replies" : "time cap",
          frames: hold.frames,
          ms: Math.round(now - hold.since),
          replies,
          pendingMs: pending ? Math.round(now - pending.posted) : null,
        });
      } else if (damageDebugEnabled()) {
        noteDamageDebug(this.scene.rootId, "bulk picture cannot hold", {
          cached: this.cachedPicture !== null,
          stale: this.#pictureStale,
          motion: this.motionActive,
          animation: this.painter.animating,
          surfaces:
            this.#samplesSurfaces ||
            this.workerCanvases.size > 0 ||
            this.drawingCanvases.size > 0 ||
            this.canvasSurfaces.size > 0 ||
            this.videoIds.size > 0,
          mirrors: this.windowMirrors.size,
          caching: pictureCachingEnabled(),
        });
      }
      this.#bulkPictureHold = null;
      // The hold expired (or this window paints directly): complete the
      // pending layout before recording, never expose half-restored children.
      const settleStart = damageDebugEnabled() ? performance.now() : null;
      this.exactLayout(() => {
        this.flush();
      });
      if (settleStart !== null)
        noteDamageDebug(this.scene.rootId, "bulk picture layout settled", {
          ms: performance.now() - settleStart,
          nodes: this.scene.size,
        });
    } else this.#bulkPictureHold = null;
    // A threaded window whose first layout has not landed draws nothing yet.
    if (!this.layout.has(this.scene.rootId)) {
      const presented = this.#blitPlan.kind !== "none";
      this.#blitPlan = NO_BLIT;
      return presented ? "bounds" : "none";
    }
    const rect = this.layout.get(this.scene.rootId).rect;
    // Align the backing to the desktop's physical pixel grid. A fractional
    // DPR/window position must keep the same sampling phase as direct paint.
    // The raster's key is its window-relative origin in device pixels,
    // quantized: a window moved by whole device pixels keeps that origin, but
    // recomputed in floating point it drifts (at scale 1.5, 1 move in 7 read a
    // different origin), and the raster was recorded again for nothing.
    const deviceLeft = nearDevicePixel((this.left + rect.left - gutter) * scale);
    const deviceTop = nearDevicePixel((this.top + rect.top - gutter) * scale);
    const pixelLeft = Math.floor(deviceLeft);
    const pixelTop = Math.floor(deviceTop);
    const width = Math.max(
      1,
      Math.ceil(nearDevicePixel((this.left + rect.right + gutter) * scale)) - pixelLeft,
    );
    const height = Math.max(
      1,
      Math.ceil(nearDevicePixel((this.top + rect.bottom + gutter) * scale)) - pixelTop,
    );
    const fresh = { left: pixelLeft / scale - this.left, top: pixelTop / scale - this.top };
    const placement = {
      left: Math.round(fresh.left * scale * PLACEMENT_STEPS),
      top: Math.round(fresh.top * scale * PLACEMENT_STEPS),
    };
    // The same placement at the same scale uses the origin the raster was
    // recorded at, exactly. (Close scales can share a device-pixel key.)
    const origin =
      this.#pictureScale === scale && plainEqual(this.#pictureOriginKey, placement)
        ? this.#pictureOrigin
        : fresh;
    const maskCache = this.masks.cache;
    let atlasChanged = false;
    if (this.cachedPicture && maskCache.atlasRevision !== this.#pictureAtlasCheckedRevision) {
      for (const [variant, version] of this.#pictureAtlasVersions)
        if (maskCache.atlasVersion(variant) !== version) {
          atlasChanged = true;
          break;
        }
      if (!atlasChanged) this.#pictureAtlasCheckedRevision = maskCache.atlasRevision;
    }
    const inputs = {
      origin: placement,
      width,
      height,
      scene: this.scene.revision,
      layout: this.#layoutRevision,
      paint: this.#paintRevision,
      fonts: this.target.text.fontRevision,
      images: this.images.revision,
      // A mask that arrives damages its node (`invalidateNode`); one that
      // changes comes with the scene's revision.
      palette: this.target.palette,
      colorScheme: this.target.colorScheme,
      reducedMotion: this.target.reducedMotion,
      scale,
      hover: this.hover,
      hoverLink: this.hoverLink,
      scrollbarHover: this.scrollbarHover,
      focus: this.focus,
      focusVisible: this.focusVisible,
      editingFocused:
        this.focus === null ? false : (this.inputs.editingFocused?.(this.focus) ?? this.active),
      active: this.active,
    };
    if (paintTraceEnabled()) {
      this.#traceGeometry = {
        left: this.left,
        top: this.top,
        scale,
        origin,
        phase: { x: deviceLeft - pixelLeft, y: deviceTop - pixelTop },
        changed: this.#pictureInputs ? this.#traceChangedInputs(this.#pictureInputs, inputs) : "",
      };
    }
    let unchanged =
      !atlasChanged &&
      plainEqual(inputs, this.#pictureInputs) &&
      sameScroll(this.#pictureScroll, this.layout.scrollOffsets);
    let sceneChange: {
      damage: Rect[] | null;
      before: Rect[] | null;
      nodes: PictureNodes;
      extents: ScrollFreeExtents;
      commit?: () => void;
    } | null = null;
    // Pixels a scroll since the raster moves rather than repaints.
    let shift: { copies: ScrollCopy[]; views: Rect[] } | null = null;
    const previous = this.#pictureInputs as typeof inputs | null;
    if (
      !unchanged &&
      !atlasChanged &&
      previous &&
      this.cachedPicture &&
      !this.#pictureStale &&
      this.#pictureBacking &&
      plainEqual(
        {
          ...inputs,
          scene: 0,
          layout: 0,
          // An image that arrives damages its node (`invalidateNode`); one
          // that leaves goes with its node or its source, a scene change.
          images: 0,
          hover: null,
          hoverLink: null,
          scrollbarHover: null,
          focus: null,
          focusVisible: false,
          editingFocused: false,
          active: false,
        },
        {
          ...previous,
          scene: 0,
          layout: 0,
          // An image that arrives damages its node (`invalidateNode`); one
          // that leaves goes with its node or its source, a scene change.
          images: 0,
          hover: null,
          hoverLink: null,
          scrollbarHover: null,
          focus: null,
          focusVisible: false,
          editingFocused: false,
          active: false,
        },
      )
    ) {
      const oldScroll = this.#pictureScroll;
      const scrolled = !sameScroll(oldScroll, this.layout.scrollOffsets);
      // An old interaction target where the raster drew it and, after a
      // scroll's copy, where those pixels went.
      const priorInteractions = new Map<WidgetId, PaintExtent | undefined>();
      const pictureNodes = this.#pictureNodes;
      const oldParent = (at: WidgetId) => pictureNodes?.parents.get(at) ?? null;
      for (const id of [
        previous.hover,
        previous.hoverLink?.id,
        previous.scrollbarHover?.id,
        previous.focus,
      ])
        if (id != null) {
          const free = this.#pictureExtents?.map.get(id);
          const at = (offsets: ReadonlyMap<WidgetId, ScrollOffset>) =>
            placeExtent(
              free,
              scrollShift(id, oldParent, (owner) => offsets.get(owner)),
            );
          const then = at(oldScroll);
          const moved = scrolled ? at(this.layout.scrollOffsets) : then;
          priorInteractions.set(
            id,
            then && moved ? unionRects(then, moved) : then === null || moved === null ? null : then,
          );
        }
      const maxArea = (width * height) / (scale * scale * 2);
      if (scrolled && !this.#scrollExposedFits(oldScroll, scale, maxArea)) {
        noteDamageDebug(this.scene.rootId, "full repaint", "scroll: damage area");
      } else {
        sceneChange = this.#sceneDamage(previous.scene, maxArea);
      }
      if (sceneChange && sceneChange.damage !== null && scrolled) {
        const plan = this.#scrollShiftPlan(oldScroll, origin, scale);
        if (typeof plan === "string") {
          noteDamageDebug(this.scene.rootId, "full repaint", `scroll: ${plan}`);
          sceneChange.damage = null;
        } else if (sceneChange.before === null) {
          noteDamageDebug(this.scene.rootId, "full repaint", "scroll: changed pixels unbounded");
          sceneChange.damage = null;
        } else {
          // What changed, carried along by the copies, then what they expose.
          const before = sceneChange.before;
          const carried = plan.views.flatMap((view, i) =>
            carriedDamage(before, view, plan.moves[i] ?? { dx: 0, dy: 0 }),
          );
          for (const rect of [...carried, ...plan.damage])
            if (!addBoundedDamage(sceneChange.damage, rect, maxArea)) {
              noteDamageDebug(this.scene.rootId, "full repaint", "scroll: damage area");
              sceneChange.damage = null;
              break;
            }
          if (sceneChange.damage) shift = { copies: plan.copies, views: plan.views };
        }
      }
      if (sceneChange && sceneChange.damage !== null) {
        const changed = sceneChange;
        const bounded = addInteractionDamage(
          previous,
          inputs,
          {
            before: (id) => priorInteractions.get(id),
            after: (id) =>
              this.layout.has(id)
                ? placeExtent(changed.extents.map.get(id), this.layout.scrollShift(id))
                : undefined,
          },
          sceneChange.damage,
          maxArea,
          this.scene.get(this.scene.rootId).state.content.windowPaper !== undefined,
        );
        if (!bounded) {
          noteDamageDebug(this.scene.rootId, "full repaint", "interaction extent");
          sceneChange.damage = null;
        } else unchanged = true;
      }
    }
    // Atlas snapshots can arrive over several frames while icons load. They
    // require a new picture, but are not an animation that should retire the
    // picture cache after three consecutive changes.
    this.#pictureMisses = unchanged || atlasChanged ? 0 : this.#pictureMisses + 1;
    const direct =
      !pictureCachingEnabled() ||
      (this.cachedPicture !== null &&
        (this.windowMirrors.size > 0 ||
          this.painter.animating ||
          this.motionActive ||
          this.#pictureMisses >= 3));
    if (damageDebugEnabled())
      noteDamageDebug(this.scene.rootId, "paint", {
        at: performance.now(),
        atlasChanged,
        stale: this.#pictureStale,
        cached: this.cachedPicture !== null,
        invalidatedNodes: this.#damaged.size,
        changed: previous
          ? Object.keys(inputs).filter(
              (key) =>
                !plainEqual(
                  (inputs as Record<string, unknown>)[key],
                  (previous as Record<string, unknown>)[key],
                ),
            )
          : ["initial"],
        damage: sceneChange?.damage?.map((rect) => Math.round(rect.width * rect.height)),
        layoutChanged: this.#layoutDamageIds?.size ?? null,
        snapshot: this.#pictureIndex !== null,
        misses: this.#pictureMisses,
        direct,
      });
    if (direct) {
      // Keep the bounded last completed image as a recovery fallback, but do
      // not allocate/snapshot on every frame of a game, worker canvas or spin.
      this.#pictureInputs = plainClone(inputs);
      this.#pictureScroll = this.layout.scrollOffsets;
      this.#pictureHitRevision = this.hitRevision;
      this.#pictureStale = true;
      // Before what it asks of is cleared.
      const change = this.#liveChange();
      this.#damaged.clear();
      // A raster recorded after direct paints is a first one again, as a
      // display list's is.
      this.#evicted = false;
      noteWindowPicture(this.scene.rootId, "direct");
      if (paintTraceEnabled())
        this.#tracePaint(
          "window",
          {
            direct: !pictureCachingEnabled()
              ? "caching-off"
              : this.windowMirrors.size > 0
                ? "mirrors"
                : this.painter.animating
                  ? "painter-animating"
                  : this.motionActive
                    ? "motion"
                    : "misses",
          },
          () =>
            !pictureCachingEnabled()
              ? "yoreSkiaPictures.enabled(false)"
              : this.windowMirrors.size > 0
                ? `${String(this.windowMirrors.size)} mirror(s)`
                : this.painter.animating
                  ? this.#traceAnimating()
                  : this.motionActive
                    ? this.#traceMotion()
                    : `${String(this.#pictureMisses)} consecutive input changes`,
        );
      this.#blitPlan = { kind: "direct" };
      return change;
    }
    this.#notLive();
    let reuse = this.cachedPicture !== null && unchanged && !this.#pictureStale;
    if (reuse && (this.#damaged.size || sceneChange)) {
      const maxArea = (width * height) / (scale * scale * 2);
      const nodes = this.#damageRects(Infinity);
      const damage = nodes === null || sceneChange?.damage === null ? null : nodes;
      if (nodes === null) noteDamageDebug(this.scene.rootId, "full repaint", "invalidated node");
      if (damage && sceneChange?.damage)
        for (const rect of sceneChange.damage)
          if (!addBoundedDamage(damage, rect, maxArea)) {
            noteDamageDebug(this.scene.rootId, "full repaint", "damage area");
            reuse = false;
            break;
          }
      if (damageDebugEnabled())
        noteDamageDebug(this.scene.rootId, "repaint sources", {
          invalidated: [...this.#damaged].map((id) => [
            id,
            this.scene.has(id) ? this.scene.get(id).kind : null,
            this.scene.has(id) ? this.#paintExtent(id) : null,
          ]),
          scene: sceneChange?.damage,
          copies: shift?.copies,
        });
      const backing = this.#pictureBacking;
      if (damage?.length === 0 && !shift?.copies.length) this.#damaged.clear();
      else if (damage === null || !backing) reuse = false;
      else if (reuse) {
        // Only the damaged nodes changed: repaint their extents in the
        // cached raster, skipping every subtree that cannot reach them.
        const atlasBefore = maskCache.atlasRevision;
        const drawnVariants = new Map<string, number>();
        const before = maskCache.collectAtlasVariants(drawnVariants, () =>
          this.#repaintDamage(backing, damage, origin, scale, paint, shift?.copies ?? []),
        );
        let relevantAtlasChange = false;
        if (maskCache.atlasRevision !== atlasBefore)
          for (const [variant, version] of this.#pictureAtlasVersions)
            if (maskCache.atlasVersion(variant) !== version) {
              relevantAtlasChange = true;
              break;
            }
        if (relevantAtlasChange) {
          // A newly ready sprite changes the reference full paint. Re-record
          // now instead of presenting a picture with mixed atlas generations.
          this.releasePicture();
          reuse = false;
        } else {
          // Only a repaint that is kept: one the atlas change above throws
          // away was never going to be presented.
          if (damageVerifyEnabled())
            this.#verifyDamage(
              backing,
              damage,
              origin,
              scale,
              paint,
              before,
              Boolean(shift?.copies.length),
            );
          for (const [variant, version] of drawnVariants)
            this.#pictureAtlasVersions.set(variant, version);
          this.#pictureAtlasCheckedRevision = this.#atlasCheckedAfter(drawnVariants);
          if (sceneChange) {
            sceneChange.commit?.();
            this.#pictureInputs = plainClone(inputs);
            this.#pictureScroll = this.layout.scrollOffsets;
            this.#pictureHitRevision = this.hitRevision;
            this.#rememberLargeChildren(sceneChanges);
            this.#pictureNodes = sceneChange.nodes;
            this.#pictureExtents = sceneChange.extents;
            this.#rememberPictureChrome();
          }
          this.#layoutDamageIds = new Set();
          if (this.layout instanceof ThreadedSceneLayout)
            this.#pictureFullLayoutRevision = this.layout.fullDamageRevision;
          noteWindowPicture(this.scene.rootId, "damaged");
          if (paintTraceEnabled())
            this.#tracePaint(
              "window",
              "repainted",
              () =>
                `${String(damage.length)} damage rect(s)` +
                (shift ? `, ${String(shift.copies.length)} scroll copies` : ""),
            );
          // A scroll's copy changed its whole viewport on screen.
          return this.#presentCached(shift ? [...damage, ...shift.views] : damage);
        }
      }
    }
    if (reuse && sceneChange) {
      sceneChange.commit?.();
      this.#pictureInputs = plainClone(inputs);
      this.#pictureScroll = this.layout.scrollOffsets;
      this.#pictureHitRevision = this.hitRevision;
      this.#rememberLargeChildren(sceneChanges);
      this.#pictureNodes = sceneChange.nodes;
      this.#pictureExtents = sceneChange.extents;
      this.#rememberPictureChrome();
      this.#layoutDamageIds = new Set();
      if (this.layout instanceof ThreadedSceneLayout)
        this.#pictureFullLayoutRevision = this.layout.fullDamageRevision;
    }
    if (!reuse) {
      if (damageDebugEnabled())
        noteDamageDebug(this.scene.rootId, "record", {
          at: performance.now(),
          atlasChanged,
          unchanged,
          stale: this.#pictureStale,
          cached: this.cachedPicture !== null,
          sceneDamage: sceneChange?.damage ?? null,
          invalidatedNodes: this.#damaged.size,
        });
      if (
        this.#pictureBacking &&
        (this.#pictureBacking.width() !== width || this.#pictureBacking.height() !== height)
      )
        this.releasePicture();
      if (!this.#pictureBacking) {
        const refused = () => {
          this.releasePicture();
          noteWindowPicture(this.scene.rootId, "direct");
          this.#tracePaint(
            "window",
            { direct: "budget" },
            () => `${String(width)}x${String(height)} raster refused`,
          );
          this.#blitPlan = { kind: "direct" };
          return "bounds" as const;
        };
        // Reserve before allocation; the estimate includes transient COW
        // storage even though a live surface and its snapshot normally share.
        // A software backing repaints damage through a scratch of its size
        // (`#repaintDamage`): another 4 bytes a pixel. The backing is made
        // from the target's canvas, so the target says which it will be.
        const bytes = (software: boolean) => width * height * (software ? 12 : 8);
        const expected = !this.target.surface.reportBackendTypeIsGPU();
        if (!windowPictures.reserve(this, bytes(expected))) return refused();
        const info = {
          width,
          height,
          alphaType: kit.AlphaType.Premul,
          colorType: kit.ColorType.RGBA_8888,
          colorSpace: kit.ColorSpace.SRGB,
        };
        this.#pictureBacking = into.makeSurface(info);
        const software = this.#pictureBacking?.reportBackendTypeIsGPU() === false;
        if (
          this.#pictureBacking &&
          software !== expected &&
          !windowPictures.reserve(this, bytes(software))
        )
          return refused();
        if (this.#pictureBacking && software) {
          this.#damageScratch = into.makeSurface(info);
          if (!this.#damageScratch) {
            this.#pictureBacking.dispose();
            this.#pictureBacking = null;
          }
        }
      }
      const backing = this.#pictureBacking;
      if (!backing) {
        this.releasePicture();
        noteWindowPicture(this.scene.rootId, "allocationFailed");
        this.#tracePaint("window", { direct: "budget" }, "surface allocation failed");
        this.#blitPlan = { kind: "direct" };
        return "bounds";
      }
      // Release the shared snapshot before writing, avoiding copy-on-write
      // texture allocation when a caret or low-frequency producer changes.
      this.cachedPicture?.delete();
      this.cachedPicture = null;
      // Painting may itself finish an image or update editor scroll metrics.
      // Keep those newly issued invalidations for the following frame.
      this.#damaged.clear();
      const target = backing.getCanvas();
      target.clear(kit.TRANSPARENT);
      target.save();
      let completed = false;
      try {
        target.scale(scale, scale);
        target.translate(-origin.left, -origin.top);
        const drawnVariants = new Map<string, number>();
        // A large structural edit invalidates the picture, but its thousands
        // of offscreen children cannot affect pixels in this backing. Cull
        // the re-recording against the backing's bounds using the new layout.
        // The old picture's child index cannot be used: it predates inserts.
        const cull: PaintCull | undefined = bulkChange
          ? {
              rect: {
                left: origin.left,
                top: origin.top,
                right: origin.left + width / scale,
                bottom: origin.top + height / scale,
                width: width / scale,
                height: height / scale,
              },
              extent: (id) => this.#paintExtent(id),
              scrollFreeExtents: this.#extentMap().map,
            }
          : undefined;
        if (cull)
          noteDamageDebug(this.scene.rootId, "bulk record cull", {
            changed: sceneChanges?.size ?? "truncated",
          });
        maskCache.collectAtlasVariants(drawnVariants, () => {
          paint(target, cull, true);
        });
        this.cachedPicture = backing.makeImageSnapshot();
        this.#pictureContext = context;
        this.#pictureStale = false;
        this.#pictureOrigin = origin;
        this.#pictureOriginKey = placement;
        this.#pictureScale = scale;
        this.#rememberPictureChrome();
        this.#pictureInputs = plainClone(inputs);
        this.#pictureScroll = this.layout.scrollOffsets;
        this.#pictureHitRevision = this.hitRevision;
        this.#rememberLargeChildren();
        this.#pictureAtlasVersions = drawnVariants;
        this.#pictureAtlasCheckedRevision = this.#atlasCheckedAfter(drawnVariants);
        this.#layoutDamageIds = new Set();
        if (this.layout instanceof ThreadedSceneLayout)
          this.#pictureFullLayoutRevision = this.layout.fullDamageRevision;
        this.#schedulePictureSnapshot();
        noteWindowPicture(this.scene.rootId, "recorded");
        if (paintTraceEnabled()) {
          const evicted = this.#evicted;
          this.#tracePaint("window", "recorded", () => {
            const changed = previous ? this.#traceChangedInputs(previous, inputs) : "";
            return evicted
              ? changed
                ? `evicted; changed: ${changed}`
                : "evicted"
              : previous
                ? `changed: ${changed}`
                : "first record";
          });
        }
        this.#evicted = false;
        completed = true;
      } finally {
        target.restore();
        if (!completed) this.releasePicture();
      }
      return this.#presentCached("bounds");
    }
    noteWindowPicture(this.scene.rootId, "reused");
    this.#tracePaint("window", "reused");
    return this.#presentCached("none");
  }

  /** A window presents its cached raster: keep it in this frame's budget
   *  generation until `blit`. A reused or held raster that is not the one
   *  presented last (or under a changed not-responding overlay) changed
   *  everything it presents. */
  #presentCached(change: RootChange): RootChange {
    windowPictures.touch(this);
    // A bounded repaint replaced the raster on purpose: its rects are the
    // change.
    const unchanged =
      this.#blitPlan.kind === "cached" &&
      (typeof change !== "string" || this.#presentedPicture === this.cachedPicture) &&
      this.#presentedOverlay === this.#notRespondingTitle();
    this.#blitPlan = { kind: "cached" };
    return unchanged ? change : "bounds";
  }

  /** The title band text a not-responding window shows over its raster;
   *  null while it responds. */
  #notRespondingTitle(): string | null {
    if (!this.frameProjectionState?.notResponding) return null;
    const titleBand = this.#pictureTitle;
    if (!titleBand || !this.scene.has(titleBand.id)) return "";
    const label = this.scene.get(titleBand.id);
    const suffix = label.children.map((id) => this.scene.get(id).state.content.text ?? "").join("");
    return `${label.state.content.windowTitleLabel ?? ""}${suffix} (Not Responding)`;
  }
  /** Repaint `damage` (window coordinates) in the cached raster: clear it
   *  and paint only what reaches it. Everything outside keeps its pixels. */
  #repaintDamage(
    backing: Surface,
    damage: readonly Rect[],
    origin: { readonly left: number; readonly top: number },
    scale: number,
    paint: (canvas: SkiaCanvas, cull?: PaintCull, cacheRootOpacity?: boolean) => void,
    copies: readonly ScrollCopy[] = [],
  ): Uint8Array | Float32Array | null {
    const { kit } = this.target;
    // Release the shared snapshot before writing, as a full record does,
    // unless a scroll copies the raster onto itself: then the snapshot is
    // the copy's source (writing gives the backing pixels of its own).
    const source = copies.length ? this.cachedPicture : null;
    if (!source) this.cachedPicture?.delete();
    this.cachedPicture = null;
    this.#damaged.clear();
    const target = backing.getCanvas();
    if (source) {
      const copy = new kit.Paint();
      copy.setBlendMode(kit.BlendMode.Src);
      try {
        for (const { from, dx, dy } of copies) {
          target.save();
          target.clipRect(
            kit.LTRBRect(from.left + dx, from.top + dy, from.right + dx, from.bottom + dy),
            kit.ClipOp.Intersect,
            false,
          );
          target.drawImage(source, dx, dy, copy);
          target.restore();
        }
      } finally {
        copy.delete();
        source.delete();
      }
      noteScrollCopy(copies.length);
    }
    // `yore.skia.damageVerify`: the raster before the repaint, so a
    // difference can say whether its pixels were repainted at all. The
    // caller verifies once it knows the repaint is kept.
    const before = damageVerifyEnabled()
      ? target.readPixels(0, 0, {
          width: backing.width(),
          height: backing.height(),
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Premul,
          colorSpace: kit.ColorSpace.SRGB,
        })
      : null;
    // A software raster clips a path's edges to the clip whenever the path
    // is not inside it, so a stroke or rounded corner the damage rect cuts
    // would rasterize differently from a full paint, inside the rect too
    // (a scroll bar's arrow 8 levels apart, a rounded corner 45). There the
    // damage paints into the scratch with no clip, as a full paint does,
    // and only its pixels are copied in. A GPU raster does not depend on
    // the clip (Metal and WebGL: 0), so it paints in place, clipped.
    const scratch = this.#damageScratch;
    const copyBack = scratch ? new kit.Paint() : null;
    copyBack?.setBlendMode(kit.BlendMode.Src);
    try {
      for (const damaged of damage) {
        // Out to whole raster pixels. At a fractional scale an edge can land
        // on a pixel's centre (window x 481 at 1.5: raster 745.5), and the
        // GPU decides that tie one way for the clear and another for the
        // draws: the pixel is drawn over without being cleared, and a
        // shadow there darkens with every repaint (dpr 1.5, Text's right
        // edge). A pixel-aligned clip has no tie; the paint below covers it.
        const left = Math.floor((damaged.left - origin.left) * scale);
        const top = Math.floor((damaged.top - origin.top) * scale);
        const right = Math.ceil((damaged.right - origin.left) * scale);
        const bottom = Math.ceil((damaged.bottom - origin.top) * scale);
        const rect: Rect = {
          left: left / scale + origin.left,
          top: top / scale + origin.top,
          right: right / scale + origin.left,
          bottom: bottom / scale + origin.top,
          width: (right - left) / scale,
          height: (bottom - top) / scale,
        };
        const scrollFreeExtents = this.#extentMap().map;
        const cull: PaintCull = {
          rect,
          extent: (id) => this.#paintExtent(id),
          scrollFreeExtents,
          children: (id) => this.#indexChildren(id, rect),
        };
        const bounds = kit.LTRBRect(left, top, right, bottom);
        if (scratch && copyBack) {
          const canvas = scratch.getCanvas();
          canvas.save();
          try {
            canvas.clipRect(bounds, kit.ClipOp.Intersect, false);
            canvas.clear(kit.TRANSPARENT);
          } finally {
            canvas.restore();
          }
          canvas.save();
          try {
            canvas.scale(scale, scale);
            canvas.translate(-origin.left, -origin.top);
            paint(canvas, cull, true);
          } finally {
            canvas.restore();
          }
          // A snapshot is cut to the surface: copy only what is on it.
          const keptLeft = Math.max(0, left),
            keptTop = Math.max(0, top),
            keptRight = Math.min(scratch.width(), right),
            keptBottom = Math.min(scratch.height(), bottom);
          if (keptLeft < keptRight && keptTop < keptBottom) {
            const pixels = scratch.makeImageSnapshot([keptLeft, keptTop, keptRight, keptBottom]);
            try {
              target.drawImage(pixels, keptLeft, keptTop, copyBack);
            } finally {
              pixels.delete();
            }
          }
          continue;
        }
        target.save();
        try {
          target.clipRect(bounds, kit.ClipOp.Intersect, false);
          target.scale(scale, scale);
          target.translate(-origin.left, -origin.top);
          target.clear(kit.TRANSPARENT);
          paint(target, cull, true);
        } finally {
          target.restore();
        }
      }
      this.cachedPicture = backing.makeImageSnapshot();
    } finally {
      copyBack?.delete();
      if (!this.cachedPicture) this.releasePicture();
    }
    return before;
  }

  /** `yore.skia.damageVerify`: paint the whole window into a scratch surface
   *  and compare it with the partly repainted raster. */
  #verifyDamage(
    backing: Surface,
    damage: readonly Rect[],
    origin: { readonly left: number; readonly top: number },
    scale: number,
    paint: (canvas: SkiaCanvas, cull?: PaintCull, cacheRootOpacity?: boolean) => void,
    before: Uint8Array | Float32Array | null = null,
    shifted = false,
  ): void {
    const { kit } = this.target;
    const scratch = backing.getCanvas().makeSurface({
      width: backing.width(),
      height: backing.height(),
      alphaType: kit.AlphaType.Premul,
      colorType: kit.ColorType.RGBA_8888,
      colorSpace: kit.ColorSpace.SRGB,
    });
    if (!scratch) return;
    try {
      const canvas = scratch.getCanvas();
      canvas.clear(kit.TRANSPARENT);
      canvas.save();
      canvas.scale(scale, scale);
      canvas.translate(-origin.left, -origin.top);
      // A scratch comparison must not make a new atlas snapshot that the
      // just-finished partial paint could not have sampled.
      this.masks.cache.withoutAtlasChanges(() => {
        paint(canvas, undefined, true);
      });
      canvas.restore();
      const pixels = {
        width: backing.width(),
        height: backing.height(),
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Premul,
        colorSpace: kit.ColorSpace.SRGB,
      };
      const ours = backing.getCanvas().readPixels(0, 0, pixels);
      const theirs = canvas.readPixels(0, 0, pixels);
      let maximum = 0;
      let left = pixels.width,
        top = pixels.height,
        right = 0,
        bottom = 0;
      let first = -1;
      if (ours && theirs && ours.length === theirs.length) {
        for (let i = 0; i < ours.length; i += 4) {
          let delta = 0;
          for (let channel = 0; channel < 4; channel++)
            delta = Math.max(
              delta,
              Math.abs(
                checkedInvariant(ours[i + channel], "required ours[i + channel]") -
                  checkedInvariant(theirs[i + channel], "required theirs[i + channel]"),
              ),
            );
          maximum = Math.max(maximum, delta);
          if (delta <= 1) continue;
          if (first < 0) first = i;
          const x = (i / 4) % pixels.width,
            y = Math.floor(i / 4 / pixels.width);
          left = Math.min(left, x);
          top = Math.min(top, y);
          right = Math.max(right, x + 1);
          bottom = Math.max(bottom, y + 1);
        }
      } else maximum = Infinity;
      noteDamageVerified(shifted, maximum <= 1);
      console.info(
        `[skia-damage] window #${String(this.scene.rootId)}: ${maximum <= 1 ? "within 1/channel" : "DIFFERS from a full paint"} ` +
          `after ${shifted ? "shift-copying and " : ""}repainting ${String(damage.length)} rect(s), ${String(Math.round(damage.reduce((sum, rect) => sum + rect.width * rect.height, 0)))} px² (max delta ${String(maximum)}` +
          `${maximum > 1 && Number.isFinite(maximum) ? `, difference bbox ${String(left)},${String(top)}–${String(right)},${String(bottom)}` : ""})`,
      );
      if (first >= 0 && ours && theirs) {
        // Where the repaint's clip fell, in raster pixels, and the first
        // differing pixel before the repaint, after it, and as a full paint
        // draws it: `before` equal to `repainted` means the clip left it
        // out; `repainted` darker than `before` and climbing over repaints
        // means it was drawn over without being cleared (a clip-edge tie).
        const device = (rect: Rect) => ({
          window: [rect.left, rect.top, rect.right, rect.bottom],
          raster: [
            (rect.left - origin.left) * scale,
            (rect.top - origin.top) * scale,
            (rect.right - origin.left) * scale,
            (rect.bottom - origin.top) * scale,
          ],
        });
        const at = (data: ArrayLike<number> | null) =>
          data
            ? Array.from({ length: 4 }, (_, c) =>
                checkedInvariant(data[first + c], "required data[first + c]"),
              )
            : null;
        const detail = {
          root: this.scene.rootId,
          scale,
          origin,
          rects: damage.map(device),
          pixel: [(first / 4) % pixels.width, Math.floor(first / 4 / pixels.width)],
          before: at(before),
          repainted: at(ours),
          full: at(theirs),
        };
        // Its own prefix: the `[skia-damage]` lines are one per check.
        console.info("[skia-damage-detail]", detail);
        // The last few, for a harness (`--dump yoreSkiaDamageDetail`).
        const ring = ((globalThis as { yoreSkiaDamageDetail?: unknown[] }).yoreSkiaDamageDetail ??=
          []);
        ring.push(detail);
        if (ring.length > 20) ring.splice(0, ring.length - 20);
      }
    } finally {
      scratch.dispose();
    }
  }

  /** The paint inputs a cached presentation depends on; a change to any
   *  re-records. The picture's own geometry is the window cache's to add. */
  #presentationInputs(): PresentationInputs {
    return {
      scene: this.scene.revision,
      layout: this.#listLayoutRevision,
      paint: this.#paintRevision,
      scroll: this.#scrollRevision,
      fonts: this.target.text.fontRevision,
      images: this.images.revision,
      masks: this.masks.revision,
      palette: this.target.palette,
      colorScheme: this.target.colorScheme,
      reducedMotion: this.target.reducedMotion,
      scale: this.target.scale,
      hover: this.hover,
      hoverLink: this.hoverLink,
      scrollbarHover: this.scrollbarHover,
      focus: this.focus,
      focusVisible: this.focusVisible,
      active: this.active,
    };
  }

  /** Prepare a non-window root's display list, recording one when its
   *  inputs changed; a root that mirrors a window, moves, samples a live
   *  surface or has no recorder on its host paints directly, as a window
   *  would. A root whose painter animates keeps its list too when the
   *  animating nodes' extents are bounded and small: the list is drawn
   *  around them and only they repaint (`#drawAroundAnimating`). The list is
   *  charged to the same budget and LRU as the window rasters, by its
   *  command storage (`approximateBytesUsed`, which leaves out referenced
   *  images) — so `yoreSkiaPictures.memory()` counts it and an oversized
   *  desktop evicts the oldest window before it; one that does not fit at
   *  all paints directly. */
  #prepareDisplayList(fullVisibility: boolean, into: SkiaCanvas): RootChange {
    const { kit } = this.target;
    const paint = (canvas: SkiaCanvas, cull?: PaintCull) => {
      this.#paintRoot(canvas, fullVisibility, cull);
    };
    // A canvas that cannot replay a list under its matrix (rotated) paints
    // it live at `blit`; this decides only what the host can do.
    const cachingOff = !pictureCachingEnabled() || !kit.PictureRecorder || !into.drawPicture;
    // A widget motion of paint-only properties (a tray icon's brightness
    // flash) moves no box and no extent (`#listLayoutRevision`): its nodes
    // are drawn around like animating ones. Any other motion, one that ran
    // since the motion last stopped (`#listMotionDirect`), or a threaded
    // layout's (which `motionOnly` does not reason about) paints the root
    // direct.
    if (!this.widgetMotion.active) this.#listMotionDirect = false;
    const motionKept =
      this.widgetMotion.active &&
      this.widgetMotion.paintOnly() &&
      !this.#listMotionDirect &&
      !(this.layout instanceof ThreadedSceneLayout);
    const motionDirect = this.motionActive && !motionKept;
    const otherwiseCached =
      !cachingOff && this.windowMirrors.size === 0 && !motionDirect && !this.#samplesSurfaces;
    // An animating painter (a tray icon's pulse, a spinner) keeps the list
    // when what animates can be bounded; decided only when nothing else
    // forces a direct paint.
    const animatingNodes =
      otherwiseCached && (this.painter.animating || motionKept) ? this.#listAnimatingNodes() : null;
    const regions = animatingNodes ? this.#animatingRegions(animatingNodes) : null;
    const animatingDirect = regions !== null && !Array.isArray(regions);
    this.#preparedAnimating = animatingNodes?.length
      ? new Set(animatingNodes.map(({ id }) => id))
      : NO_NODES;
    if (!otherwiseCached || animatingDirect) {
      this.#releaseDisplayList();
      // A list recorded after direct paints is a first one again.
      this.#evicted = false;
      noteWindowPicture(this.scene.rootId, "direct", "displayList");
      // Decided before painting; the surfaces sampled are this paint's.
      type Reason = Exclude<PaintOutcome, string>["direct"];
      // Every reason that holds, in the order the conditions above test
      // them: the first is the outcome, the rest are also sufficient.
      // Built only while the trace records, as is everything below that
      // explains it.
      const reasons: Reason[] | null = paintTraceEnabled() ? [] : null;
      // Whether the animation alone would force it, when another reason
      // already does (so it was not decided above).
      const refused =
        reasons && (this.painter.animating || motionKept)
          ? (regions ?? this.#animatingRegions(this.#listAnimatingNodes()))
          : regions;
      // Regions refused for a widget motion alone are the motion's reason.
      const refusedRegions = refused && !Array.isArray(refused) ? refused : null;
      const motionRefused = refusedRegions !== null && !this.painter.animating;
      if (reasons) {
        if (cachingOff) reasons.push("caching-off");
        if (this.windowMirrors.size > 0) reasons.push("mirrors");
        if (refusedRegions && !motionRefused) reasons.push("painter-animating");
        if (motionDirect || motionRefused) reasons.push("motion");
        if (this.#samplesSurfaces) reasons.push("samples-surfaces");
      }
      const animating = reasons?.length ? this.#traceAnimating() : "";
      const motion = reasons?.length ? this.#traceMotion() : "";
      // Painted live at `blit`, which says whether that paint sampled a
      // surface; a reason here describes the last paint.
      this.#blitPlan = { kind: "direct" };
      if (reasons?.length) {
        const explain = (reason: Reason): string => {
          switch (reason) {
            case "mirrors":
              return `${String(this.windowMirrors.size)} mirror(s)`;
            case "painter-animating":
              return refusedRegions
                ? `${animating}; ${this.#explainRegionsRefused(refusedRegions)}`
                : animating;
            case "motion":
              return refusedRegions && !motionDirect
                ? `${motion}; ${this.#explainRegionsRefused(refusedRegions)}`
                : motion;
            case "samples-surfaces":
              return this.#sampledSurfaces.length
                ? `sampled ${this.#sampledSurfaces.join(", ")} last paint`
                : "sampled last paint";
            default:
              return !pictureCachingEnabled()
                ? "yoreSkiaPictures.enabled(false)"
                : !kit.PictureRecorder
                  ? "engine has no PictureRecorder"
                  : "canvas has no drawPicture";
          }
        };
        const [primary, ...also] = reasons;
        this.#tracePaint(
          "displayList",
          { direct: checkedInvariant(primary, "required primary") },
          () =>
            [
              explain(checkedInvariant(primary, "required primary")),
              ...also.map((reason) => `also ${reason}: ${explain(reason)}`),
            ].join("; "),
        );
      }
      return this.#liveChange();
    }
    this.#notLive();
    const inputs = this.#presentationInputs();
    const previousInputs = this.#displayListInputs;
    const nowAnimating = animatingNodes ?? [];
    if (
      this.#displayList &&
      plainEqual(inputs, previousInputs) &&
      sameAnimatingNodes(nowAnimating, this.#displayListAnimating)
    ) {
      noteWindowPicture(this.scene.rootId, "reused", "displayList");
      windowPictures.touch(this);
      if (this.#listSnapshot) {
        this.#listSnapshot.left = this.left;
        this.#listSnapshot.top = this.top;
      }
      // SkPicture playback does not call SkiaMasks.draw. Keep its sampled
      // atlas pages recent without pinning them or increasing the budget.
      for (const page of this.#displayListAtlasPages) iconAtlasPictures.touch(page);
      for (const mask of this.#displayListMasks) maskPictures.touch(mask);
      const presented = this.#blitPlan.kind === "list" || this.#blitPlan.kind === "around";
      if (Array.isArray(regions)) {
        if (paintTraceEnabled())
          this.#tracePaint(
            "displayList",
            "reused",
            () => `animating extents: ${String(regions.length)}`,
          );
        // Each frame repaints the animating nodes' extents over the list.
        this.#blitPlan = { kind: "around", regions };
        return presented ? regions : "bounds";
      }
      this.#tracePaint("displayList", "reused");
      this.#blitPlan = { kind: "list" };
      return presented ? "none" : "bounds";
    }
    // Diffed before the record, from the state its inputs describe: a
    // paint that changes the scene describes a later revision.
    const change = this.#displayListDamage(previousInputs, inputs, nowAnimating, regions);
    const recorder = new kit.PictureRecorder();
    let recorded: SkiaPicture | null = null;
    const atlasPages = new Set<PictureOwner>();
    const masks = new Set<PictureOwner>();
    const variants = new Map<string, number>();
    const maskCache = this.masks.cache;
    this.#sampledSurfaces.length = 0;
    const sampled = this.#surfaceSamples;
    try {
      // The cull rect only bounds what may be drawn; a root may paint
      // anywhere on the desktop.
      maskCache.collectAtlasPages(atlasPages, () => {
        maskCache.collectMasks(masks, () => {
          maskCache.collectAtlasVariants(variants, () => {
            paint(recorder.beginRecording(kit.LTRBRect(-1e6, -1e6, 1e6, 1e6)));
          });
        });
      });
      recorded = recorder.finishRecordingAsPicture();
    } finally {
      recorder.delete();
    }
    // An icon the replaced list drew from one atlas generation (or from its
    // mask, before its sprite was snapshotted) is drawn from another now,
    // though no node changed: the atlas snapshots inline once its additions
    // are quiet and tells its owners (the `masks` input) only on a timer.
    // The changed nodes' damage does not cover it, so this record damages
    // the bounds. (The Start menu's icon column, re-recorded for a hover.)
    if (change.damage)
      for (const [variant, version] of this.#displayListAtlasVersions)
        if (maskCache.atlasVersion(variant) !== version) {
          noteDamageDebug(this.scene.rootId, "display list bounds", "atlas generation");
          change.damage = null;
          break;
        }
    const atlasVersions = variants;
    this.#releaseDisplayList();
    this.#samplesSurfaces = this.#surfaceSamples > sampled;
    if (this.#samplesSurfaces) {
      // A sampled surface's pixels are in this picture, not in its inputs: a
      // replay would show this frame of the video forever (#2017 regressed
      // the VideoPlayer gate case this way). Draw it once and keep nothing.
      this.#evicted = false;
      noteWindowPicture(this.scene.rootId, "direct", "displayList");
      this.#tracePaint(
        "displayList",
        { direct: "samples-surfaces" },
        () => `sampled ${this.#sampledSurfaces.join(", ")}`,
      );
      this.#blitPlan = { kind: "once", picture: recorded };
      this.#liveChange();
      return "bounds";
    }
    const bytes = Math.max(1, recorded.approximateBytesUsed?.() ?? DISPLAY_LIST_FALLBACK_BYTES);
    if (!windowPictures.reserve(this, bytes)) {
      // Too big for the whole budget: draw it once and keep nothing.
      this.#evicted = false;
      noteWindowPicture(this.scene.rootId, "allocationFailed", "displayList");
      this.#tracePaint("displayList", { direct: "budget" }, () => `${String(bytes)} bytes refused`);
      this.#blitPlan = { kind: "once", picture: recorded };
      return "bounds";
    }
    this.#displayList = recorded;
    this.#displayListAtlasPages = atlasPages;
    this.#displayListMasks = masks;
    this.#displayListAtlasVersions = atlasVersions;
    this.#displayListInputs = plainClone(inputs);
    change.commit?.();
    this.#listSnapshot = { ...change.snapshot, left: this.left, top: this.top };
    // The record was a full paint: the painter's animating set is now this
    // instant's.
    this.#displayListAnimating = this.#listAnimatingNodes().map(({ id }) => id);
    noteWindowPicture(this.scene.rootId, "recorded", "displayList");
    const evicted = this.#evicted;
    this.#evicted = false;
    if (paintTraceEnabled())
      this.#tracePaint("displayList", "recorded", () =>
        !previousInputs
          ? evicted
            ? "evicted"
            : "first record"
          : plainEqual(inputs, previousInputs)
            ? "changed: animating nodes"
            : `changed: ${this.#traceChangedInputs(previousInputs, inputs)}`,
      );
    this.#blitPlan = { kind: "list" };
    return change.damage ?? "bounds";
  }

  /** What a display list about to re-record changed on screen, in its own
   *  coordinates: the old and new extents of the nodes that changed since
   *  the list it replaces was recorded (`#snapshotDamage`), the old and new
   *  interaction targets the painter reads directly, and the animating
   *  nodes' regions (painted at a new instant). `null` damage, for old ∪
   *  new bounds, unless the list presented last frame was drawn from the
   *  snapshot at the same offset, only the scene, layout and interaction
   *  inputs changed, the animating set is the one recorded, and every
   *  extent is bounded within half the root. Also the snapshot the new
   *  list is recorded from. */
  #displayListDamage(
    previousInputs: PresentationInputs | null,
    inputs: PresentationInputs,
    animating: readonly { readonly id: WidgetId }[],
    regions: Rect[] | RegionsRefused | null,
  ): {
    damage: Rect[] | null;
    snapshot: {
      nodes: PictureNodes;
      extents: ScrollFreeExtents;
      scroll: ReadonlyMap<WidgetId, ScrollOffset>;
    };
    commit?: () => void;
  } {
    const scroll = this.layout.scrollOffsets;
    const unbounded = (reason: string) => {
      noteDamageDebug(this.scene.rootId, "display list bounds", reason);
      return {
        damage: null,
        snapshot: { nodes: this.#laidOutNodes("measure"), extents: this.#extentMap(), scroll },
      };
    };
    const snapshot = this.#listSnapshot;
    const previous = previousInputs;
    const root = this.scene.rootId;
    const rect = this.layout.has(root) ? this.layout.get(root).rect : null;
    if (!snapshot || !previous || !this.#displayList) return unbounded("first record");
    if (this.#blitPlan.kind !== "list" && this.#blitPlan.kind !== "around")
      return unbounded("not presented as a list");
    if (snapshot.left !== this.left || snapshot.top !== this.top) return unbounded("moved");
    if (!sameAnimatingNodes(animating, this.#displayListAnimating))
      return unbounded("animating set changed");
    if (animating.length && !Array.isArray(regions)) return unbounded("animating unbounded");
    if (!rect || rect.width <= 0 || rect.height <= 0) return unbounded("root area");
    // A scroll moves every node under the scroller on screen, which the
    // scroll-free snapshot does not see as a change.
    if (!sameScroll(snapshot.scroll, scroll)) return unbounded("scrolled");
    const interaction = {
      scene: 0,
      layout: 0,
      hover: null,
      hoverLink: null,
      scrollbarHover: null,
      focus: null,
      focusVisible: false,
      active: false,
    };
    if (!plainEqual({ ...inputs, ...interaction }, { ...previous, ...interaction }))
      return unbounded(`changed: ${this.#traceChangedInputs(previous, inputs)}`);
    const maxArea = (rect.width * rect.height) / 2;
    const change = this.#snapshotDamage(
      previous.scene,
      snapshot.nodes,
      snapshot.extents,
      snapshot.scroll,
      maxArea,
    );
    if (!change) return unbounded("scene log or snapshot");
    const fresh = { nodes: change.nodes, extents: change.extents, scroll };
    const damage = change.damage;
    if (damage === null) return { damage: null, snapshot: fresh, commit: change.commit };
    // The painter reads these directly (a link's hover, a scrollbar's hover,
    // an editor's focus): their nodes repaint whether or not they relaid.
    let bounded = addInteractionDamage(
      previous,
      inputs,
      {
        before: (id) => snapshot.extents.placed(id, this.#shiftIn(id, snapshot.nodes, scroll)),
        after: (id) =>
          this.layout.has(id) ? change.extents.placed(id, this.layout.scrollShift(id)) : undefined,
      },
      damage,
      maxArea,
      // A paper scrollbar reads activation at paint time (`paperScrollbar`).
      this.scene.get(root).state.content.windowPaper !== undefined,
    );
    if (bounded && Array.isArray(regions))
      for (const region of regions)
        if (!addBoundedDamage(damage, region, maxArea)) {
          bounded = false;
          break;
        }
    if (!bounded) {
      noteDamageDebug(root, "display list bounds", "interaction or animating extent");
      return { damage: null, snapshot: fresh, commit: change.commit };
    }
    return { damage, snapshot: fresh, commit: change.commit };
  }
  /** Where the animating nodes paint, as at most a few disjoint rects in the
   *  tree's coordinates (merged as window damage is: `addBoundedDamage`), or
   *  why they cannot be repainted alone: an extent that cannot be bounded
   *  (`animatedPaintExtent`), extents over half the root, or none that
   *  paints. */
  #animatingRegions(nodes: readonly { readonly id: WidgetId }[]): Rect[] | RegionsRefused {
    const root = this.layout.has(this.scene.rootId)
      ? this.layout.get(this.scene.rootId).rect
      : null;
    if (!root || root.width <= 0 || root.height <= 0) return { refused: "root" };
    const area = root.width * root.height;
    const regions: Rect[] = [];
    let fits = true;
    for (const { id } of nodes) {
      const extent = animatedPaintExtent(this.scene, this.layout, id);
      if (extent === undefined) continue;
      if (extent === null) return { refused: "unbounded", id };
      if (!addBoundedDamage(regions, extent, area / 2)) fits = false;
    }
    if (!fits)
      return {
        refused: "cover",
        share: regions.reduce((sum, region) => sum + region.width * region.height, 0) / area,
      };
    if (!regions.length) return { refused: "none" };
    // Out to whole device pixels where the root is drawn: the picture's
    // Difference clip and the live paint's Intersect clip then cut on pixel
    // edges, so every backend splits them alike, whatever clip the
    // compositor wraps around them (a GPU stencil rounds a fractional edge
    // otherwise than a scissor; measured at DPR 1.5 in the taskbar).
    const scale = this.target.scale;
    if (!(scale > 0) || !Number.isFinite(scale)) return regions;
    return regions.map((region) => {
      const left = Math.floor((this.left + region.left) * scale) / scale - this.left;
      const top = Math.floor((this.top + region.top) * scale) / scale - this.top;
      const right = Math.ceil((this.left + region.right) * scale) / scale - this.left;
      const bottom = Math.ceil((this.top + region.bottom) * scale) / scale - this.top;
      return { left, top, right, bottom, width: right - left, height: bottom - top };
    });
  }

  /** The nodes a display list is drawn around: the painter's animating
   *  nodes, and those a paint-only widget motion moves. */
  #listAnimatingNodes(): { readonly id: WidgetId }[] {
    const nodes: { readonly id: WidgetId }[] = this.painter.animating
      ? [...this.painter.animatingNodes()]
      : [];
    if (this.widgetMotion.active && this.widgetMotion.paintOnly())
      for (const { id } of this.widgetMotion.running())
        if (!nodes.some((node) => node.id === id)) nodes.push({ id });
    return nodes;
  }

  #explainRegionsRefused(refused: RegionsRefused): string {
    switch (refused.refused) {
      case "unbounded":
        return `unbounded extent #${String(refused.id)} ${this.#traceNode(refused.id)}`;
      case "cover":
        return `extents cover ${String(Math.round(refused.share * 100))}% of the root`;
      case "none":
        return "no animating node paints";
      case "root":
        return "root has no laid-out area";
    }
  }

  /** Draw the display list everywhere but `regions`, then repaint the
   *  regions directly: one walk culled to them and clipped to exactly them,
   *  so every pixel is painted once and in tree order (a later sibling over
   *  an animating node stays on top). The same non-antialiased clip shape
   *  is used both ways, so the two halves tile without a seam. */
  #drawAroundAnimating(
    canvas: SkiaCanvas,
    picture: SkiaPicture,
    regions: readonly Rect[],
    paint: (canvas: SkiaCanvas, cull?: PaintCull) => void,
  ): void {
    const { kit } = this.target;
    let path: ReturnType<InstanceType<CanvasKit["PathBuilder"]>["detach"]> | null = null;
    if (regions.length > 1) {
      const builder = new kit.PathBuilder();
      for (const region of regions)
        builder.addRect(kit.LTRBRect(region.left, region.top, region.right, region.bottom));
      path = builder.detachAndDelete();
    }
    const clip = (op: ClipOp) => {
      if (path) canvas.clipPath(path, op, false);
      else {
        const region = checkedInvariant(regions[0], "required regions[0]");
        canvas.clipRect(
          kit.LTRBRect(region.left, region.top, region.right, region.bottom),
          op,
          false,
        );
      }
    };
    let bounds = checkedInvariant(regions[0], "required regions[0]");
    for (let i = 1; i < regions.length; i++)
      bounds = unionRects(bounds, checkedInvariant(regions[i], "required regions[i]"));
    try {
      canvas.save();
      try {
        clip(kit.ClipOp.Difference);
        if (!canvas.drawPicture) throw new Error("No Skia picture drawing capability");
        canvas.drawPicture(picture);
      } finally {
        canvas.restore();
      }
      canvas.save();
      try {
        clip(kit.ClipOp.Intersect);
        paint(canvas, {
          rect: bounds,
          extent: (id) => this.#paintExtent(id),
          settlesAnimation: true,
        });
      } finally {
        canvas.restore();
      }
    } finally {
      path?.delete();
    }
  }

  /** `yore.skia.damageVerify` for a display list drawn around its animating
   *  nodes: draw it that way and paint the whole root, each into a scratch
   *  surface of the root's box (with the 16px gutter) at the same instant,
   *  and compare them. */
  #verifyAroundAnimating(
    canvas: SkiaCanvas,
    regions: readonly Rect[],
    paint: (canvas: SkiaCanvas, cull?: PaintCull) => void,
  ): void {
    const { kit, scale } = this.target;
    const picture = this.#displayList;
    if (!picture || !this.layout.has(this.scene.rootId)) return;
    const root = this.layout.get(this.scene.rootId).rect;
    const gutter = WINDOW_PICTURE_GUTTER;
    const width = Math.max(1, Math.ceil((root.width + gutter * 2) * scale)),
      height = Math.max(1, Math.ceil((root.height + gutter * 2) * scale));
    const info = {
      width,
      height,
      alphaType: kit.AlphaType.Premul,
      colorType: kit.ColorType.RGBA_8888,
      colorSpace: kit.ColorSpace.SRGB,
    };
    const ours = canvas.makeSurface(info),
      theirs = canvas.makeSurface(info);
    const pinned = this.#pinnedNow;
    this.#pinnedNow = this.target.clock?.now() ?? null;
    try {
      if (!ours || !theirs) return;
      const read = (surface: Surface, draw: (canvas: SkiaCanvas) => void) => {
        const target = surface.getCanvas();
        target.clear(kit.TRANSPARENT);
        target.save();
        target.scale(scale, scale);
        target.translate(-(root.left - gutter), -(root.top - gutter));
        this.masks.cache.withoutAtlasChanges(() => {
          draw(target);
        });
        target.restore();
        return target.readPixels(0, 0, { ...info, alphaType: kit.AlphaType.Premul });
      };
      const a = read(ours, (target) => {
        this.#drawAroundAnimating(target, picture, regions, paint);
      });
      const b = read(theirs, (target) => {
        paint(target);
      });
      let maximum = 0;
      if (a && b && a.length === b.length)
        for (let i = 0; i < a.length; i++)
          maximum = Math.max(
            maximum,
            Math.abs(
              checkedInvariant(a[i], "required a[i]") - checkedInvariant(b[i], "required b[i]"),
            ),
          );
      else maximum = Infinity;
      console.info(
        `[skia-damage] displayList #${String(this.scene.rootId)}: ${maximum <= 1 ? "within 1/channel" : "DIFFERS from a full paint"} ` +
          `drawn around ${String(regions.length)} animating extent(s), ${String(Math.round(regions.reduce((sum, rect) => sum + rect.width * rect.height, 0)))} px² (max delta ${String(maximum)})`,
      );
    } finally {
      this.#pinnedNow = pinned;
      ours?.dispose();
      theirs?.dispose();
    }
  }

  #releaseDisplayList(): void {
    this.#displayListAtlasPages.clear();
    this.#displayListMasks.clear();
    this.#displayListAtlasVersions = new Map();
    this.#listSnapshot = null;
    if (!this.#displayList) return;
    windowPictures.forget(this);
    this.#displayList.delete();
    this.#displayList = null;
    this.#displayListInputs = null;
    this.#displayListAnimating = [];
  }

  #drawCachedPicture(canvas: SkiaCanvas): void {
    // Blitting a held picture uses it as much as re-recording does: keep it
    // out of this frame's evictions.
    windowPictures.touch(this);
    canvas.save();
    const opacity = this.layout.has(this.scene.rootId)
      ? (this.layout.get(this.scene.rootId).paint.opacity ?? 1)
      : 1;
    const composite = opacity === 1 ? null : new this.target.kit.Paint();
    try {
      composite?.setAlphaf(opacity);
      canvas.translate(this.#pictureOrigin.left, this.#pictureOrigin.top);
      canvas.scale(1 / this.#pictureScale, 1 / this.#pictureScale);
      canvas.drawImage(requireSkiaState(this.cachedPicture, "this.cachedPicture"), 0, 0, composite);
    } finally {
      composite?.delete();
      canvas.restore();
    }
    if (!this.frameProjectionState?.notResponding) return;
    // Frame-owned presentation over the last completed image. No body walk,
    // text remeasurement or app callback is needed to identify the stall.
    const { kit, palette, text } = this.target;
    const paint = new kit.Paint();
    try {
      const body = this.#pictureBody;
      paint.setColor(kit.Color(...palette.background.rgb, 0.55));
      if (body) canvas.drawRect(kit.LTRBRect(body.left, body.top, body.right, body.bottom), paint);
      const titleBand = this.#pictureTitle;
      if (!titleBand || !this.scene.has(titleBand.id) || titleBand.rect.height <= 0) return;
      const title = this.#notRespondingTitle() ?? "";
      const band = titleBand.rect;
      canvas.save();
      try {
        const bounds = kit.LTRBRect(band.left, band.top, band.right, band.bottom);
        canvas.clipRect(bounds, kit.ClipOp.Intersect, false);
        paint.setColor(kit.Color(...palette.background.rgb, 1));
        canvas.drawRect(bounds, paint);
        paint.setColor(kit.Color(...palette.foreground.rgb, 1));
        try {
          text.draw(
            canvas,
            title,
            {
              ...titleBand.typography,
              align: "center",
              resolvedTextShadow: titleBand.typography.textShadow
                ? this.painter.themeColor(titleBand.typography.textShadow.color)
                : undefined,
            },
            band.left,
            band.top,
            band.width,
            paint,
          );
        } catch (error) {
          if (!(error instanceof SkiaTextShadowError)) throw error;
          this.painter.textShadowFailed(titleBand.id, error);
        }
      } finally {
        canvas.restore();
      }
    } finally {
      paint.delete();
    }
  }

  constructor(
    readonly layoutProvider: SkiaLayoutProvider,
    root: RenderSnapshot,
    target: SkiaTarget,
    readonly events: WidgetEventSink,
    readonly inputs: WidgetHostInputSink,
    progressStart?: number,
    readonly videos = new SkiaVideos(),
  ) {
    this.layout = new EngineSceneLayout(layoutProvider.engine);
    this.pdfPages = new SkiaPdfPages({
      changed: () => {
        if (this.stopped) return;
        this.syncImages();
        this.invalidate();
      },
      highlight: (id, placement) => {
        if (!this.stopped && this.scene.has(id))
          this.events({ type: "pdf-page-highlight", id, placement });
      },
      selection: (id) => this.textSelection.rangeFor(id),
    });
    this.target = target;
    const clipboard = target.editingHost;
    let pastedLink = false;
    this.editingHost = clipboard
      ? {
          ...clipboard,
          readClipboard: () => {
            const text = clipboard.readClipboard();
            const prepared = text === null ? null : preparePastedText(text);
            pastedLink = prepared !== text;
            return prepared;
          },
          ...(clipboard.readClipboardHtml
            ? {
                readClipboardHtml: () => {
                  if (pastedLink) return null;
                  if (!clipboard.readClipboardHtml) throw new Error("No HTML clipboard reader");
                  return clipboard.readClipboardHtml();
                },
              }
            : {}),
          writeClipboard: (text) => clipboard.writeClipboard(prepareCopiedText(text)),
          ...(clipboard.writeClipboardRich
            ? {
                writeClipboardRich: (text: string, html: string) => {
                  const prepared = prepareCopiedRichText(text, html);
                  if (!clipboard.writeClipboardRich) throw new Error("No rich clipboard writer");
                  return clipboard.writeClipboardRich(prepared.text, prepared.html);
                },
              }
            : {}),
        }
      : undefined;
    const pendingSliders = new Set<WidgetId>();
    this.scene = new RetainedScene(
      stageSliderSnapshot(stageCheckSnapshot(root), () => undefined, pendingSliders),
    );
    for (const id of pendingSliders) this.pendingSliderProjections.add(id);
    this.#syncWatchers();
    this.images = new SkiaImages(
      target.kit,
      (source, signal) => {
        if (!target.assets) return Promise.reject(new Error("Skia target has no asset service"));
        return target.assets.read(source, signal);
      },
      target.kit.MakeSVG ? (bytes) => target.text.makeSvg(bytes) : undefined,
      target.assets?.rasterizeSvg?.bind(target.assets),
    );
    this.masks = new SkiaMasks(
      target.kit,
      (source, signal) => {
        if (!target.assets) return Promise.reject(new Error("Skia target has no asset service"));
        return target.assets.read(source, signal);
      },
      target.kit.MakeSVG ? (bytes) => target.text.makeSvg(bytes) : undefined,
      target.assets?.rasterizeSvg?.bind(target.assets),
      (id) => {
        this.invalidateNode(id);
      },
      () => target.scale,
      () => target.invalidate?.(),
      target.assets?.readNow?.bind(target.assets),
    );
    let cachedBase: ThemePalette | null = null;
    let cachedPaper: WindowFramePaperPalette | undefined;
    let cachedPalette: ThemePalette = target.palette;
    // A paper window draws in its own accent, on its own paper and ink.
    const windowPalette = (): ThemePalette => {
      const base = target.palette;
      const paper = this.scene.get(this.scene.rootId).state.content.windowPaper?.palette;
      if (base !== cachedBase || paper !== cachedPaper) {
        cachedBase = base;
        cachedPaper = paper;
        cachedPalette = paper
          ? {
              ...base,
              accent: paper.accent,
              paper: paper.paper,
              ink: paper.ink,
              paperLine: paper.lineColor,
            }
          : base;
      }
      return cachedPalette;
    };
    this.motionPalette = windowPalette;
    this.painter = new SkiaPainter(
      target.kit,
      target.text,
      windowPalette,
      this.images,
      () => target.colorScheme ?? "light",
      target.clock
        ? () => this.#pinnedNow ?? requireSkiaState(target.clock, "target.clock").now()
        : undefined,
      () => target.reducedMotion,
      () => target.scale,
      (id) => {
        if (this.printedCanvases) return this.printedCanvases.get(id) ?? null;
        const image =
          this.videos.get(this, id)?.image() ??
          this.drawingImage(id) ??
          this.canvasSurfaces.get(id)?.image() ??
          this.workerCanvases.get(id)?.image ??
          null;
        if (image) {
          this.presentedCanvases.add(id);
          this.#surfaceSamples++;
          if (paintTraceEnabled())
            this.#sampledSurfaces.push(
              `#${String(id)} ${this.#traceNode(id)} (${
                this.videos.get(this, id)
                  ? "video"
                  : this.drawingCanvases.has(id)
                    ? "drawing"
                    : this.canvasSurfaces.has(id)
                      ? "canvas surface"
                      : "worker canvas"
              }) in ${this.#traceAncestors(id)}`,
            );
        }
        return image;
      },
      (source, signal) => {
        if (!target.assets) return Promise.reject(new Error("Skia target has no asset service"));
        return target.assets.read(source, signal);
      },
      () => {
        this.invalidate();
      },
      {
        rasterizeSvg: target.assets?.rasterizeSvg?.bind(target.assets),
        makeSvg: target.kit.MakeSVG ? (bytes) => target.text.makeSvg(bytes) : undefined,
      },
    );
    this.painter.textPaintScope = (id) => this.#textPaintScope(id);
    this.painter.clientDecorated = () => this.clientDecorated !== false;
    this.painter.paperScrollbar = () => {
      const paper = this.scene.get(this.scene.rootId).state.content.windowPaper?.palette;
      return paper ? { thumb: paper.thumb, active: this.active } : null;
    };
    this.painter.drawMask = (id, canvas, rect, color) => {
      this.masks.draw(id, canvas, rect, color);
    };
    this.painter.scrollMetrics = (id) => {
      const offset = this.scrollPosition(id);
      return { ...this.#paintScrollMetrics(id), scrollLeft: offset.left, scrollTop: offset.top };
    };
    this.painter.terminal = (id) => (this.isTerminal(id) ? this.terminal(id) : null);
    this.painter.editor = (id) => (this.isEditor(id) ? this.editor(id) : null);
    this.painter.textCaretStyle = () => this.target.textCaretStyle ?? "block";
    this.painter.richText = (id) => (this.isRichText(id) ? this.richText(id) : null);
    this.painter.richTextFocused = (id) =>
      this.focus === id && (this.inputs.editingFocused?.(id) ?? this.active);
    this.painter.editorFocused = (id) =>
      this.focus === id && (this.inputs.editingFocused?.(id) ?? this.active);
    this.painter.hoveredLink = (id) => (this.hoverLink?.id === id ? this.hoverLink.link : null);
    this.painter.scrollbarHover = (id) =>
      this.scrollbarHover?.id === id ? this.scrollbarHover : null;
    this.painter.pdfOverlay = (id) => this.pdfPages.overlay(id);
    this.painter.textSelection = (id) => this.textSelection.rangeFor(id);
    this.scene.walk((node) => {
      if (node.kind === "progress") this.progressIds.add(node.id);
    });
    if (progressStart !== undefined) {
      this.progressReducedMotion = target.reducedMotion;
      const seedProgress = (id: WidgetId, ancestorHidden: boolean): void => {
        const node = this.scene.get(id);
        const hidden = ancestorHidden || node.state.layout.hidden === true;
        if (node.kind === "progress" && node.state.control.progress == null && !hidden)
          this.progressStarts.set(node.id, progressStart);
        for (const child of node.children) seedProgress(child, hidden);
      };
      seedProgress(this.scene.rootId, false);
    }
    const options = root.state.content.windowFrame;
    this.defaultLeft = target.left ?? 0;
    this.defaultTop = target.top ?? 0;
    this.authoredLeft = target.left === undefined ? (options?.left ?? null) : null;
    this.authoredTop = target.top === undefined ? (options?.top ?? null) : null;
    this.left = this.defaultLeft;
    this.top = this.defaultTop;
    this.visible = !options?.minimized;
    if (options?.width !== undefined || options?.height !== undefined)
      this.scene.apply([
        {
          type: "layout",
          id: root.id,
          changes: {
            ...(options.width === undefined ? {} : { width: { unit: "px", value: options.width } }),
            ...(options.height === undefined
              ? {}
              : { height: { unit: "px", value: options.height } }),
          },
        },
      ]);
  }

  syncImages(changed: ReadonlySet<WidgetId> | null = null): void {
    const attachedCache = new Map<WidgetId, boolean>();
    const isAttached = (id: WidgetId): boolean => {
      if (!this.scene.has(id)) return false;
      const cached = attachedCache.get(id);
      if (cached !== undefined) return cached;
      const node = this.scene.get(id);
      const result = id === this.scene.rootId || (node.parent !== null && isAttached(node.parent));
      attachedCache.set(id, result);
      return result;
    };
    const attachedNode = (id: WidgetId): SceneNode | undefined =>
      isAttached(id) ? this.scene.get(id) : undefined;
    const visit = (node: SceneNode) => {
      if (node.kind === "media-player") {
        if (node.state.content.mediaType === "video") {
          this.videoIds.add(node.id);
          this.videos.sync(this, node.id, node.state.content, this.target.videoMedia?.create);
        } else {
          this.videoIds.delete(node.id);
          this.media.sync(node.id, node.state.content);
        }
      }
      const source =
        node.kind === "image"
          ? node.state.content.imageSource
          : node.kind === "icon"
            ? glyphRaster(node.state.content.glyph)?.source
            : node.kind === "pdf-page"
              ? (this.pdfPages.pixels(
                  node.id,
                  node.state.content.pdfPage ?? PDF_PAGE_DEFAULT,
                  this.target.scale,
                ) ?? undefined)
              : undefined;
      if (!source) {
        this.imageSources.delete(node.id);
        this.imageJobs.delete(node.id);
        this.images.delete(node.id);
        return;
      }
      if (this.imageSources.get(node.id) === source) return;
      this.imageSources.set(node.id, source);
      const job = this.images.set(node.id, source);
      this.imageJobs.set(node.id, job);
      // Shared cache hits and raw pixel sources publish synchronously before
      // this frame lays out and paints. Invalidating in a microtask after paint
      // would damage already-drawn tiles on the following turn; only async
      // arrivals (and pdf-page refreshes outside a scene change) invalidate.
      const readyNow = !this.images.loading(node.id) && this.images.get(node.id) !== null;
      if (readyNow) {
        if (changed === null && node.kind === "pdf-page") this.invalidateNode(node.id);
        if (!node.state.interactions.imageLoad) return;
      }
      void job
        .then((result) => {
          if (this.stopped || this.imageJobs.get(node.id) !== job || result.state === "cancelled")
            return;
          // Only an image's natural size reaches layout (`imageSize`), and
          // only when its box does not fix both sides.
          if (
            !readyNow &&
            node.kind === "image" &&
            !imageBoxFixed(node.state.layout) &&
            !this.#loadedImages.has(node.id)
          )
            this.#loadedImages.set(node.id, this.#laidOutSize(node.id));
          if (treeStopped(this) || this.imageJobs.get(node.id) !== job) return;
          if (result.state === "error" && !this.reportedImageErrors.has(source)) {
            this.reportedImageErrors.add(source);
            console.error("[skia-images] Unable to paint image", result.error);
          }
          this.events({
            type: result.state === "ready" ? "image-load" : "image-error",
            id: node.id,
          });
          // Its own pixels changed; a natural size that moves boxes reaches
          // layout through the images' revision, and the layout's changes
          // are damage of their own.
          if (!readyNow && !treeStopped(this) && this.scene.has(node.id))
            this.invalidateNode(node.id);
        })
        .catch((error: unknown) => {
          console.error("Skia image notification failed", error);
        });
    };
    let hasDetached = changed === null;
    if (changed === null) this.scene.walk(visit);
    else
      for (const id of changed) {
        if (!this.scene.has(id)) continue;
        if (isAttached(id)) visit(this.scene.get(id));
        else hasDetached = true;
      }
    this.#syncMasks(changed, isAttached, hasDetached);
    for (const id of this.pdfPages.ids())
      if (attachedNode(id)?.kind !== "pdf-page") this.pdfPages.forget(id);
    this.textSelection.prune();
    for (const id of this.videoIds)
      if (attachedNode(id)?.state.content.mediaType !== "video") this.videoIds.delete(id);
    this.videos.release(this, this.videoIds);
    for (const id of this.media.ids()) {
      const node = attachedNode(id);
      if (node?.kind !== "media-player" || node.state.content.mediaType === "video")
        this.media.forget(id);
    }
    if (this.imageSources.size) {
      if (hasDetached || changed === null) {
        for (const id of this.imageSources.keys()) {
          if (isAttached(id)) continue;
          this.imageSources.delete(id);
          this.imageJobs.delete(id);
          this.images.delete(id);
        }
      } else {
        for (const id of changed) {
          if (!this.imageSources.has(id) || isAttached(id)) continue;
          this.imageSources.delete(id);
          this.imageJobs.delete(id);
          this.images.delete(id);
        }
      }
    }
  }

  /** Load each widget's `maskImage`; repaint when one arrives. */
  #syncMasks(
    changed: ReadonlySet<WidgetId> | null,
    isAttached: (id: WidgetId) => boolean,
    hasDetached: boolean,
  ): void {
    const visit = (node: SceneNode) => {
      const source = node.state.paint.maskImage;
      if (!source) {
        this.maskSources.delete(node.id);
        this.masks.delete(node.id);
        return;
      }
      if (this.maskSources.get(node.id) === source) return;
      this.maskSources.set(node.id, source);
      const job = this.masks.set(node.id, source);
      // A mask already in the shared cache paints on this frame; invalidating
      // on a microtask after paint would queue a redundant repaint next turn.
      if (this.masks.isReady(node.id)) return;
      void job.then((result) => {
        if (this.stopped || this.maskSources.get(node.id) !== source) return;
        if (result.state === "error" && !this.reportedImageErrors.has(source)) {
          this.reportedImageErrors.add(source);
          console.error("[skia-images] Unable to paint mask", result.error);
        }
        if (result.state === "ready") this.invalidateNode(node.id);
      });
    };
    if (changed === null) this.scene.walk(visit);
    else
      for (const id of changed) {
        if (isAttached(id)) visit(this.scene.get(id));
      }
    if (this.maskSources.size) {
      if (hasDetached || changed === null) {
        for (const id of this.maskSources.keys()) {
          if (isAttached(id)) continue;
          this.maskSources.delete(id);
          this.masks.delete(id);
        }
      } else {
        for (const id of changed) {
          if (!this.maskSources.has(id) || isAttached(id)) continue;
          this.maskSources.delete(id);
          this.masks.delete(id);
        }
      }
    }
  }

  syncCanvasSurfaces(): void {
    const attached = (id: WidgetId) => attachedSceneNode(this, id);
    if (this.pointerLockCanvas !== null && !attached(this.pointerLockCanvas)) {
      this.target.pointerLockHost?.exit(this.pointerLockCanvas);
      this.pointerLockCanvas = null;
    }
    for (const id of this.windowMirrors.keys()) {
      if (attached(id)?.state.content.canvasSurface?.profile !== "mirror")
        this.windowMirrors.delete(id);
    }
    for (const [id, worker] of this.workerCanvases) {
      const node = attached(id);
      if (node?.kind === "canvas" && node.state.content.canvasSurface?.profile === "worker")
        continue;
      this.workerCanvases.delete(id);
      closeWorkerCanvas(worker);
    }
    for (const [id, drawing] of this.drawingCanvases) {
      const node = attached(id);
      if (node?.kind === "canvas" && node.state.content.canvasSurface?.profile === "worker")
        continue;
      drawing.image?.delete();
      drawing.surface?.dispose();
      this.drawingCanvases.delete(id);
    }
    for (const [id, canvas] of this.canvasSurfaces) {
      const node = attached(id);
      if (
        node?.kind === "canvas" &&
        ["drawing", "blit"].includes(node.state.content.canvasSurface?.profile ?? "")
      )
        continue;
      canvas.dispose();
      this.canvasSurfaces.delete(id);
    }
    for (const id of this.canvasTextInputAreas.keys()) {
      if (attached(id)?.kind !== "canvas") this.canvasTextInputAreas.delete(id);
    }
  }

  /** Replay only inside a display paint: a native host lends its GPU canvas
   * for the duration of that frame. Queued superseded frames with layer
   * mutations keep persistent offscreen layers up to date before the final
   * frame paints onto the canvas. */
  drawingImage(id: WidgetId): Image | null {
    const drawing = this.drawingCanvases.get(id);
    if (!drawing) return null;
    if (drawing.pending.length === 0 || this.#probingFirstPaint) return drawing.image;
    const queue = drawing.pending.splice(0);
    const value = queue[queue.length - 1];
    if (!value) return drawing.image;
    const stale = outputDamageDisabled() ? null : drawing.stale;
    const { width: across, height: down } = value.size;
    // Until it is drawn, nothing of it is.
    drawing.stale = null;
    const within = drawing.surface && drawing.image && stale ? boxAround(stale.boxes) : null;
    if (drawing.image && stale && !within) {
      drawing.stale = { width: across, height: down, boxes: [] };
      return drawing.image;
    }
    if (within) {
      // Let go of before it is written over, or the surface would first be
      // copied whole for it.
      drawing.image?.delete();
      drawing.image = null;
    }
    if (!drawing.surface)
      drawing.surface = this.#drawingSurface(value.size, value.appearance, (width, height) => {
        const { kit } = this.target;
        return this.target.surface.getCanvas().makeSurface({
          width,
          height,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Premul,
          colorSpace: kit.ColorSpace.SRGB,
        });
      });
    else drawing.surface.resize(value.size);
    drawing.surface.appearance(value.appearance);
    // A picture with layers is always drawn whole.
    for (let i = 0; i < queue.length - 1 && !within; i++) {
      const prev = queue[i];
      if (prev) replayLayerMutations(drawing.surface.begin(prev.frame), prev.picture);
    }
    replayPicture(drawing.surface.begin(value.frame, within), value.picture);
    drawing.surface.flush();
    const next = drawing.surface.image();
    drawing.image?.delete();
    drawing.image = next;
    drawing.stale = { width: across, height: down, boxes: [] };
    const { verify } = outputDamageDebug();
    if (within && verify) this.#verifyDrawing(id, next, value, drawing.shown, within);
    drawing.shown = verify ? value : null;
    return next;
  }

  /** Compares `drawn`, a picture of which `within` alone was drawn, with it drawn
   *  whole, and what is around that with the picture there was, `before`. */
  #verifyDrawing(
    id: WidgetId,
    drawn: Image,
    value: DrawingPicture,
    before: DrawingPicture | null,
    within: ChangedBox,
  ): void {
    const { kit } = this.target;
    const make = (width: number, height: number) =>
      this.target.surface.getCanvas().makeSurface({
        width,
        height,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Premul,
        colorSpace: kit.ColorSpace.SRGB,
      });
    const pixels = (image: Image): Uint8Array | null => {
      const surface = make(image.width(), image.height());
      if (!surface) return null;
      try {
        const canvas = surface.getCanvas();
        canvas.drawImage(image, 0, 0);
        const read = canvas.readPixels(0, 0, {
          width: image.width(),
          height: image.height(),
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Premul,
          colorSpace: kit.ColorSpace.SRGB,
        });
        return read && Uint8Array.from(read);
      } finally {
        surface.dispose();
      }
    };
    const whole = ({ frame, size, appearance, picture }: DrawingPicture): Uint8Array | null => {
      const surface = this.#drawingSurface(size, appearance, make);
      try {
        replayPicture(surface.begin(frame), picture);
        surface.flush();
        const image = surface.image();
        try {
          return pixels(image);
        } finally {
          image.delete();
        }
      } finally {
        surface.dispose();
      }
    };
    const [ours, theirs, old] = [pixels(drawn), whole(value), before && whole(before)];
    if (!ours || !theirs) return;
    const across = drawn.width();
    noteCanvasCheck(
      id,
      Math.max(
        pictureDelta(ours, theirs, across),
        old ? leftBehind(old, theirs, across, pixelsWithin(within, value.size.density)) : 0,
      ),
    );
  }

  /** What `after` changes where a canvas shows `before`; null: all of it. */
  pictureChange(before: DrawingPicture | null, after: DrawingPicture): CanvasChange | null {
    if (
      !before ||
      !plainEqual(before.size, after.size) ||
      !plainEqual(before.appearance, after.appearance)
    )
      return null;
    return pictureChange(
      before.picture,
      after.picture,
      after.size,
      (value, font) => this.target.text.measureCanvas(value, drawingTypography(font)).width,
    );
  }

  /** Where a canvas's Painter commands are drawn. */
  #drawingSurface(
    size: DrawingPicture["size"],
    appearance: DrawingPicture["appearance"],
    make: (width: number, height: number) => Surface | null,
  ): SkiaDrawingSurface {
    const { kit, text } = this.target;
    const style = drawingTypography;
    return new SkiaDrawingSurface(kit, make, size, appearance, {
      measure: (value, font) => text.measureCanvas(value, style(font)).width,
      ascent: (font) => text.measureCanvas("M", style(font)).baseline,
      draw: (canvas, value, x, y, paint, font) => {
        const metrics = text.measureCanvas(value, style(font));
        text.drawPainted(
          canvas,
          value,
          style(font),
          x,
          y - metrics.baseline,
          Math.max(1, metrics.width),
          { paint, everyRun: true },
        );
      },
    });
  }

  /** A copy of what canvas `id` shows, for paper; null when it shows nothing.
   *  A painted one not yet shown is drawn anew, at paper's resolution. */
  printedCanvas(id: WidgetId): Image | null {
    const { kit } = this.target;
    const drawing = this.drawingCanvases.get(id);
    const last = drawing?.pending.at(-1);
    if (drawing && last && !drawing.surface) {
      const { width, height, density } = last.size;
      const surface = this.#drawingSurface(
        {
          ...last.size,
          density: Math.max(
            density,
            Math.min(PRINT_DENSITY, PRINT_CANVAS_MAX / Math.max(1, width, height)),
          ),
        },
        last.appearance,
        (across, down) => kit.MakeSurface(across, down),
      );
      try {
        for (const each of drawing.pending.slice(0, -1))
          replayLayerMutations(surface.begin(each.frame), each.picture);
        replayPicture(surface.begin(last.frame), last.picture);
        surface.flush();
        // Copied: the image is the surface's, which goes now.
        return copiedImage(kit, surface.image());
      } finally {
        surface.dispose();
      }
    }
    return copiedImage(
      kit,
      drawing?.image ??
        this.canvasSurfaces.get(id)?.image() ??
        this.workerCanvases.get(id)?.image ??
        null,
      false,
    );
  }

  /** Loads what this scene would draw blank: its masks, icons and pictures.
   *  One that takes longer than `wait` ms, or fails, stays blank. */
  async loadedForPaper(wait: number): Promise<void> {
    const started = performance.now();
    const missing: FirstPaintMissing = { masks: new Set(), images: new Set(), icons: new Set() };
    for (let shaped = false; ; ) {
      this.flush();
      // What sticks out of the page's width is printed too.
      const { left, top, right, bottom } = this.layout.get(this.scene.rootId).rect;
      this.#probeFirstPaint(missing, { left, top, right: right * 16, bottom: bottom + right });
      if (!shaped && this.editors.size) {
        // A field's text is shaped apart from its first draw.
        shaped = true;
        await Promise.all([...this.editors.values()].map((editor) => editor.layoutsSettled()));
        if (this.stopped) return;
        continue;
      }
      if (!missingCount(missing) || performance.now() - started >= wait) return;
      while (missingCount(missing) && performance.now() - started < wait) {
        this.masks.cache.withLoadBudget(FIRST_PAINT_LOAD_MS, () => {
          this.masks.settle(missing.masks);
        });
        for (const id of missing.images) if (!this.images.loading(id)) missing.images.delete(id);
        this.painter.settleIcons(missing.icons);
        await new Promise((resolve) => setTimeout(resolve, 8));
        if (this.stopped) return;
      }
    }
  }

  /** Paints the scene as it is laid out straight into `canvas`: what `cull`
   *  reaches of it. For a print's own copy. */
  paintPrinted(canvas: SkiaCanvas, cull: PaintCull): void {
    this.flush();
    this.#paintRoot(canvas, false, cull);
  }

  /** The extent every node paints, for a cull. */
  printedExtents(): ScrollFreeExtents {
    this.flush();
    return this.#extentMap();
  }

  canvasSurface(id: WidgetId): SkiaCanvasSurface {
    const node = attachedSceneNode(this, id);
    if (!node) throw new Error("Skia canvas-surface command requires an attached Canvas");
    const state = node.state.content.canvasSurface;
    if (node.kind !== "canvas" || !state || !["drawing", "blit"].includes(state.profile))
      throw new Error("Skia canvas-surface command requires an admitted drawing or blit Canvas");
    const current = this.canvasSurfaces.get(id);
    if (current) return current;
    if (
      state.profile === "drawing" &&
      (state.width === undefined || state.height === undefined || !state.fixed)
    )
      throw new Error("Skia Canvas requires a fixed backing size");
    let created: SkiaCanvasSurface;
    created = new SkiaCanvasSurface(
      this.target.kit,
      state.width ?? 300,
      state.height ?? 150,
      () =>
        !this.stopped &&
        this.canvasSurfaces.get(id) === created &&
        ["drawing", "blit"].includes(
          attachedSceneNode(this, id)?.state.content.canvasSurface?.profile ?? "",
        ),
      () => {
        if (!treeStopped(this)) this.invalidate();
      },
      (value) => {
        const color = resolveThemeColor(
          value,
          this.target.palette,
          this.target.palette.foreground,
          this.target.colorScheme,
        );
        return color;
      },
    );
    this.canvasSurfaces.set(id, created);
    return created;
  }

  /** Everything the last completed flush laid out from (see `#layoutInputs`). */
  #flushedInputs: unknown = null;

  /**
   * Every input a flush reads, as a plain value. Geometry reads (`rect`, a hit
   * test, the desktop's per-root `measure`) each flush first, so one pointer
   * move asks many times; when nothing here changed the layout already is
   * what a flush would make, and it is skipped. Captured by value, so a field
   * mutated in place still counts as a change. Desktop placement is resolved
   * separately: moving a root does not change its local layout.
   */
  #layoutInputs(expandedOnly: boolean): Record<string, unknown> {
    return {
      revision: this.scene.revision,
      fonts: this.target.text.fontRevision,
      textMeasurements: this.#textMeasurementRevision,
      widgetMotionTime: this.motionActive ? this.#motionTime : null,
      images: this.images.revision,
      environment: this.target.environment,
      expandedOnly,
      effectGeometry: this.effectGeometry
        ? { width: this.effectGeometry.width, height: this.effectGeometry.height }
        : null,
      active: this.active,
      collapsed: this.collapsed,
      shading: this.shade !== null,
      unsaved: this.frameProjectionState?.unsaved ?? false,
      presentationPath: this.presentationPath,
      focus: this.focus,
      focusVisible: this.focusVisible,
      pressed: this.pressed,
      keyPressed: this.keyPressed,
      checkPressed: [...this.checkPressed],
      sliderActive: [...this.sliderActive],
      scrollOffsets: [...this.scrollOffsets],
      // A document scroller's bars follow its document's size, known after a draw.
      documentExtents: this.documentScrollerIds().map((id) => [
        id,
        this.documentScroller(id)?.scrollExtent ?? null,
      ]),
    };
  }

  /** The text renderer's font revision this tree's layout measured with. */
  #measuredFonts = 0;
  #measuredText = 0;
  #textMeasurementRevision = 0;
  readonly #textMeasureScopes = new Map<
    WidgetId,
    {
      version(): unknown;
      active(): boolean;
      changed(): void;
    }
  >();
  #textMeasureScope(id: WidgetId = this.scene.rootId) {
    let scope = this.#textMeasureScopes.get(id);
    if (!scope) {
      scope = {
        // Content snapshots change on text edits, but not unrelated mutations
        // elsewhere in this window. Deleted nodes no longer need an answer.
        version: () => this.scene.get(id).state.content,
        active: () => !this.stopped && this.scene.has(id),
        changed: () => {
          this.#textMeasurementRevision++;
          this.invalidate();
        },
      };
      this.#textMeasureScopes.set(id, scope);
    }
    return scope;
  }

  /** Widget motion is running here, or in this window's layout worker. */
  get motionActive(): boolean {
    return (
      this.widgetMotion.active ||
      (this.layout instanceof ThreadedSceneLayout && this.layout.motionActive)
    );
  }

  /** Run `read` against a layout that answers every current input. A
   *  threaded window lays out synchronously inside it when the shown
   *  layout is stale; a synchronous one already does. */
  exactLayout<T>(read: () => T): T {
    // The layout must not change kind mid-read: a read that iterates its
    // own patches (set-body-size) would otherwise go on against a layout
    // that only posts requests.
    this.#exactDepth++;
    try {
      return this.layout instanceof ThreadedSceneLayout ? this.layout.exact(read) : read();
    } finally {
      this.#exactDepth--;
    }
  }
  #exactDepth = 0;

  /** Move this window's layout to a layout worker (#1974): before its first
   *  layout when its scene is large, or after a slow synchronous one. */
  #escalate(reason: string): void {
    const sync = this.layout;
    if (!(sync instanceof EngineSceneLayout)) return;
    const seeded = sync.has(this.scene.rootId);
    this.layout = new ThreadedSceneLayout(
      this.layoutProvider.engine,
      this.scene,
      this.target.text,
      {
        laidOut: () => {
          this.#threadedLaidOut();
        },
        relayout: () => {
          this.#flushedInputs = null;
          queueMicrotask(() => {
            if (this.stopped) return;
            this.flush();
            this.#threadedLaidOut();
          });
        },
      },
      seeded ? sync : null,
    );
    sync.dispose();
    this.#flushedInputs = null;
    if (layoutThreadDebug())
      console.info(
        `[skia-layoutThread] window #${String(this.scene.rootId)} (${String(this.scene.size)} nodes) escalates: ${reason}`,
      );
  }

  #escalation(): LayoutThreadMode {
    if (!this.layoutProvider.threaded) return "off";
    if (this.#layoutThreadMode === null) layoutThreadDebug();
    return (this.#layoutThreadMode ??=
      this.scene.get(this.scene.rootId).kind === "application-window" ? layoutThreadMode() : "off");
  }

  /** A layout worker's delta landed: what a synchronous flush does after
   *  laying out, then a repaint. */
  #threadedLaidOut(): void {
    if (this.stopped || !this.scene.has(this.scene.rootId)) return;
    if (this.layout instanceof ThreadedSceneLayout) {
      const changed = this.layout.lastDelta;
      if (changed === null || this.#layoutDamageIds === null) this.#layoutDamageIds = null;
      else for (const id of changed) this.#layoutDamageIds.add(id);
    }
    if (this.layout.has(this.scene.rootId)) {
      this.expandedFrame = this.layout.get(this.scene.rootId).rect;
      this.#observeLayout();
    }
    const pending = this.pendingTextInput;
    if (pending) {
      if (
        this.focus !== pending.id ||
        this.focusRevision !== pending.revision ||
        !this.scene.has(pending.id)
      )
        this.pendingTextInput = null;
      else if (this.layout.has(pending.id)) {
        this.pendingTextInput = null;
        const hidden = this.layout.get(pending.id).layout.hidden === true;
        this.editingHost?.textInput(
          hidden
            ? null
            : this.isEditor(pending.id)
              ? this.editorCaret(pending.id)
              : this.isRichText(pending.id)
                ? this.richCaret(pending.id)
                : this.isTerminal(pending.id)
                  ? this.editorFrame(pending.id, this.terminal(pending.id).caret)
                  : this.isTextCanvas(pending.id)
                    ? this.canvasCaret(pending.id)
                    : null,
          !hidden &&
            (this.isEditor(pending.id) ||
              this.isRichText(pending.id) ||
              this.isTerminal(pending.id) ||
              this.canvasTextInputActive(pending.id)),
          this.textEntry(pending.id),
        );
      }
    }
    // The layout revision and changed-node delta describe this repaint.
    this.#layoutRevision++;
    this.#listLayoutRevision = this.#layoutRevision;
    this.target.invalidate?.();
  }

  readonly #textPaintScopes = new WeakMap<TextMeasureScope, TextMeasureScope>();
  #textPaintScope(id: WidgetId): TextMeasureScope {
    const measured = this.#textMeasureScope(id);
    let painted = this.#textPaintScopes.get(measured);
    if (!painted) {
      painted = {
        ...measured,
        changed: () => {
          // #1985 adds a paint-resource revision to invalidate(). Keep this
          // completion correct whichever of the two PRs merges first.
          if ("invalidate" in this && typeof this.invalidate === "function") this.invalidate();
          else this.target.invalidate?.();
        },
        measured: () => {
          measured.changed();
        },
      };
      this.#textPaintScopes.set(measured, painted);
    }
    return painted;
  }

  /** Floating editor chrome is desktop-relative even when its pixels stay cached. */
  #notifyEditorPlacement(): void {
    if (this.#chromePlacement?.left === this.left && this.#chromePlacement.top === this.top) return;
    this.#chromePlacement = { left: this.left, top: this.top };
    if (!this.editors.size || this.#chromePlacementPending) return;
    this.#chromePlacementPending = true;
    // Keep user event handlers out of flush. A handler may read geometry, move
    // the window again, or retire another editor; only live, unchanged local
    // geometry can borrow a previous paint's chrome.
    queueMicrotask(() => {
      this.#chromePlacementPending = false;
      if (this.stopped) return;
      // Snapshot: an event handler may add/remove editors during this delivery.
      // oxlint-disable-next-line unicorn/no-useless-spread
      for (const [id, editor] of [...this.editors]) {
        if (treeStopped(this)) return;
        if (!attachedSceneNode(this, id)) continue;
        let ready = true;
        for (
          let parent: WidgetId | null = id;
          parent !== null;
          parent = this.scene.get(parent).parent
        ) {
          if (!this.layout.has(parent)) {
            ready = false;
            break;
          }
          const item = this.layout.get(parent);
          if (item.layout.hidden || item.paint.visibility === "hidden") {
            ready = false;
            break;
          }
        }
        if (!ready) continue;
        const cached = this.#editorChrome.get(editor);
        if (
          this.editors.get(id) === editor &&
          this.scene.has(id) &&
          cached &&
          plainEqual(cached.rect, this.layout.get(id).rect) &&
          plainEqual(cached.contentRect, this.layout.get(id).contentRect) &&
          (cached.left !== this.left || cached.top !== this.top)
        )
          editor.onChrome?.(cached.chrome);
      }
    });
  }

  /** Puts a root that says nothing of its own place at (left, top) on its
   *  target's plane. */
  moveTo(left: number, top: number): void {
    if (this.defaultLeft === left && this.defaultTop === top) return;
    this.defaultLeft = this.left = left;
    this.defaultTop = this.top = top;
    this.invalidate();
  }

  flush(expandedOnly = false): void {
    if (this.stopped) throw new Error("Skia tree is unmounted");
    if (windowWorkDeferred(this.scene.rootId) && this.cachedPicture) return;
    // Resolve placement even when local layout is reusable, including percent
    // positions and temporary window effects. Rects/hit tests add this origin;
    // raster reuse still checks the physical-pixel sampling phase separately.
    const left = resolveWindowFrameLength(
      this.authoredLeft,
      this.target.environment.metrics.containingWidth,
    );
    const top = resolveWindowFrameLength(
      this.authoredTop,
      this.target.environment.metrics.containingHeight,
    );
    // Between two pixels of the screen, the pictures other processes draw for
    // the window would be drawn again, or lose a line at an edge.
    const { scale } = this.target;
    const placeLeft = this.effectGeometry?.left ?? left ?? this.defaultLeft;
    const placeTop = this.effectGeometry?.top ?? top ?? this.defaultTop;
    this.left = this.effectGeometry ? placeLeft : nearestPixel(placeLeft, scale);
    this.top = this.effectGeometry ? placeTop : nearestPixel(placeTop, scale);
    this.#offPlace.left = this.left - placeLeft;
    this.#offPlace.top = this.top - placeTop;
    this.#notifyEditorPlacement();
    const motionWasActive = this.motionActive;
    if (motionWasActive) this.#motionTime = this.target.clock?.now() ?? performance.now();
    const inputs = this.#layoutInputs(expandedOnly);
    if (
      this.#flushedInputs !== null &&
      plainEqual(this.#flushedInputs, inputs) &&
      // An exact read whose threaded layout is still answering older inputs
      // must reach it, though nothing this tree reads changed since (#1974).
      !(this.layout instanceof ThreadedSceneLayout && this.layout.wantsSettle)
    ) {
      noteSkippedFlush();
      return;
    }
    // Only the motion clock moved, and every running property is
    // paint-only: the same boxes and extents, the moving nodes painted at a
    // new instant (`#listLayoutRevision`). A threaded layout answers later
    // and is not reasoned about.
    const motionOnly =
      this.#flushedInputs !== null &&
      !(this.layout instanceof ThreadedSceneLayout) &&
      this.widgetMotion.paintOnly() &&
      plainEqual(
        { ...(this.#flushedInputs as Record<string, unknown>), widgetMotionTime: null },
        { ...inputs, widgetMotionTime: null },
      );
    for (const id of this.#textMeasureScopes.keys())
      if (!this.scene.has(id)) this.#textMeasureScopes.delete(id);
    if (
      this.#measuredFonts !== this.target.text.fontRevision ||
      this.#measuredText !== this.#textMeasurementRevision
    ) {
      this.#measuredText = this.#textMeasurementRevision;
      this.layout.invalidateTextMeasurements();
      this.#measuredFonts = this.target.text.fontRevision;
    }
    // A flush that throws leaves no layout to trust.
    this.#flushedInputs = null;
    const mode = this.#exactDepth > 0 ? "off" : this.#escalation();
    if (
      mode !== "off" &&
      this.layout instanceof EngineSceneLayout &&
      (mode === "always" || this.scene.size >= ESCALATE_NODES)
    )
      this.#escalate(`${String(this.scene.size)} nodes (mode ${mode})`);
    const started = flushDebugEnabled() ? performance.now() : 0;
    const watching = turnWatching();
    if (this.layout instanceof EngineSceneLayout)
      this.layout.phaseTiming = started !== 0 || watching;
    const timed =
      mode !== "off" && this.layout instanceof EngineSceneLayout ? performance.now() : 0;
    const budget = windowBudget();
    const charge = budget.begin(this.scene.rootId, "layout");
    const layoutMotion = () => this.widgetMotion.active && !this.widgetMotion.paintOnly();
    if (layoutMotion()) this.#listMotionDirect = true;
    try {
      timeTurn("layout", () => {
        this.#flush(expandedOnly, motionWasActive);
      });
    } finally {
      budget.end(charge);
    }
    if (layoutMotion()) this.#listMotionDirect = true;
    this.#layoutRevision++;
    if (!motionOnly || this.layout instanceof ThreadedSceneLayout)
      this.#listLayoutRevision = this.#layoutRevision;
    this.#flushedInputs = plainClone(inputs);
    if (watching && this.layout instanceof EngineSceneLayout)
      for (const [phase, value] of this.layout.lastFlushPhases ?? [])
        noteTurn(phase.startsWith("n:") ? `layout.${phase.slice(2)}` : `layout.${phase}.ms`, value);
    if (started)
      noteFlush(
        performance.now() - started,
        this.layout.size,
        this.layout instanceof EngineSceneLayout ? this.layout.lastFlushLay : undefined,
        this.layout instanceof EngineSceneLayout ? this.layout.lastFlushPhases : null,
      );
    // Shows this layout until the worker's first one lands; the next flush
    // (forced: `#escalate` forgets the inputs) sends the worker its request.
    if (timed && performance.now() - timed >= ESCALATE_FLUSH_MS)
      this.#escalate(`a ${String(Math.round(performance.now() - timed))} ms flush`);
  }

  #flush(expandedOnly: boolean, motionTimeSampled: boolean): void {
    const presentationPath = new Set(this.presentationPath);
    let motionReduced: boolean | null = null;
    const reducedMotionForWidget = () => {
      if (motionReduced === null) motionReduced = this.target.reducedMotion === true;
      return motionReduced;
    };
    const timeForWidget = () => {
      if (!motionTimeSampled) {
        this.#motionTime = this.target.clock?.now() ?? performance.now();
        motionTimeSampled = true;
      }
      return this.#motionTime;
    };
    let widgetPalette: ThemePalette | null = null;
    const paletteForWidget = () => (widgetPalette ??= this.motionPalette());
    let widgetMode: "light" | "dark" | null = null;
    const modeForWidget = () => (widgetMode ??= this.target.colorScheme ?? "light");
    const focusWithin = new Set<WidgetId>();
    for (let id = this.focus; id !== null && this.scene.has(id); id = this.scene.get(id).parent)
      focusWithin.add(id);
    // The focus marks inside the focused widget (a multi-select tree's focus
    // row): they wear the ring while its focus came by keyboard.
    const focusMarks = this.#focusMarks();
    // Focus shows its ring when it came by keyboard, or when it takes text:
    // a caret is always worth showing (the DOM's InteractionTracker rule).
    const visible =
      this.active && (this.focusVisible || (this.focus !== null && this.isEditor(this.focus)));
    // Every node `interaction` may answer other than at rest for: the hover
    // path and its children (parentHovered), what is pressed, the focus and
    // its ancestors. With the scene's change log, a flush visits only what
    // changed instead of every node (#2014).
    const unrested = new Set<WidgetId>([...focusWithin, ...focusMarks]);
    for (const id of presentationPath) {
      unrested.add(id);
      if (this.scene.has(id)) for (const child of this.scene.get(id).children) unrested.add(child);
    }
    for (const id of [this.pressed, this.keyPressed]) if (id !== null) unrested.add(id);
    for (const id of this.checkPressed) unrested.add(id);
    for (const id of this.sliderActive) unrested.add(id);
    // Text measurement is a detail kind: only the debug flag splits it out of
    // `layout` (a clock pair per measured paragraph otherwise).
    const budget = windowBudget();
    const rootId = this.scene.rootId;
    // A document scroller's extent, which its bars are decided from.
    const documentExtents = this.documentScrollerIds().map((id) => [
      id,
      this.documentScroller(id)?.scrollExtent ?? null,
    ]);
    const environment: SceneLayoutEnvironment = {
      ...this.target.environment,
      presentationValues: () => ({
        now: timeForWidget(),
        reduced: reducedMotionForWidget(),
        palette: paletteForWidget(),
        mode: modeForWidget(),
      }),
      present: (id, layout, paint) => {
        const hasMotion = !!paint.motion || this.widgetMotion.active;
        const reduced = hasMotion ? reducedMotionForWidget() : false;
        return this.widgetMotion.present(
          id,
          layout,
          paint,
          hasMotion && !reduced ? timeForWidget() : 0,
          reduced,
          paletteForWidget,
          modeForWidget,
        );
      },
      scrollOffset: (id) => this.scrollOffsets.get(id),
      scrollExtent: (id) => this.documentScroller(id)?.scrollExtent ?? undefined,
      imageSize: (id) => {
        const image = this.images.get(id);
        return image ? { width: image.width(), height: image.height() } : undefined;
      },
      frameActive: this.active,
      frameClientDecorated: this.clientDecorated,
      frameGeometry: this.effectGeometry ?? undefined,
      frameOptions: this.#frameOptions(),
      frameCollapsed: this.collapsed,
      frameUnsaved: this.frameProjectionState?.unsaved ?? false,
      frameMaximized: this.frameProjectionState?.maximized ?? false,
      measureText: (value, style, width, styled, wrap, owner) => {
        const charge = budget.beginDetail(rootId, "text");
        try {
          return this.target.text.measure(
            value,
            style,
            width,
            styled ? { state: styled } : null,
            wrap,
            this.#textMeasureScope(owner),
          );
        } finally {
          budget.end(charge);
        }
      },
      intrinsicText: (value, style, styled, owner) => {
        const charge = budget.beginDetail(rootId, "text");
        try {
          return this.target.text.intrinsic(
            value,
            style,
            styled ? { state: styled } : null,
            this.#textMeasureScope(owner),
          );
        } finally {
          budget.end(charge);
        }
      },
      inlineParagraph: (value, style, width, styled, requests) => {
        const charge = budget.beginDetail(rootId, "text");
        const paragraph = this.target.text.editingLayout(value, style, width, undefined, styled);
        try {
          // A run's boxes stop at each line's last visible character: white
          // space a line ends with hangs past the edge, as in CSS, and makes
          // no box (nor scrollable overflow). An all-space run keeps its own.
          const lines = paragraph.getLineMetrics();
          return {
            height: paragraph.height,
            ranges: requests.map(({ start, end }) => {
              const visible = lines.flatMap((line) => {
                const from = Math.max(start, line.startIndex);
                const to = Math.min(end, line.endExcludingWhitespaces);
                return to > from ? paragraph.ranges(from, to) : [];
              });
              return visible.length ? visible : paragraph.ranges(start, end);
            }),
            placeholders: paragraph.placeholders(),
          };
        } finally {
          paragraph.dispose();
          budget.end(charge);
        }
      },
      interaction: (id) => {
        const parent = this.scene.has(id) ? this.scene.get(id).parent : null;
        const hovered = presentationPath.has(id),
          parentHovered = parent !== null && presentationPath.has(parent),
          pressed =
            this.pressed === id ||
            this.keyPressed === id ||
            this.checkPressed.has(id) ||
            this.sliderActive.has(id),
          focused = this.active && this.focus === id,
          within = this.active && focusWithin.has(id),
          marked = focusMarks.has(id) && visible;
        // Nearly every node is at rest: one shared value, which a layout's
        // remembered style compares by identity (#1991).
        if (!hovered && !parentHovered && !pressed && !focused && !within && !marked)
          return AT_REST;
        return {
          hovered,
          parentHovered,
          pressed,
          focused,
          focusVisible: focused && visible,
          focusWithin: within,
          focusWithinVisible: within && visible,
          focusMarkVisible: marked,
        };
      },
      motionActive: () => this.widgetMotion.active,
      changes: {
        unrested,
        measuredOutside: new Set([
          ...this.images.keys(),
          ...this.scrollOffsets.keys(),
          ...this.documentScrollerIds(),
        ]),
        // What imageSize and scrollExtent answer from.
        inputs: [this.images.revision, documentExtents],
        extents: documentExtents,
      },
    };
    // A collapsed (shaded) window lays out twice, expanded then presented;
    // a threaded one does both here rather than show the expanded layout
    // for a frame (#1974).
    if (
      this.collapsed &&
      !this.shade &&
      !expandedOnly &&
      this.layout instanceof ThreadedSceneLayout
    ) {
      this.layout.exact(() => {
        this.#layOut(environment, expandedOnly);
      });
      return;
    }
    this.#layOut(environment, expandedOnly);
  }

  /** The mount's frame options, with a program's appearance separator. */
  #frameOptions(): SceneLayoutEnvironment["frameOptions"] {
    const options = this.scene.get(this.scene.rootId).state.content.windowFrame;
    if (!options || this.mobileClusterSeparator === undefined) return options;
    const { mobileClusterSeparator: _replaced, ...rest } = options;
    return this.mobileClusterSeparator === null
      ? rest
      : { ...rest, mobileClusterSeparator: this.mobileClusterSeparator };
  }

  #layOut(environment: SceneLayoutEnvironment, expandedOnly: boolean): void {
    const timed = layoutPhaseDebugEnabled();
    const started = timed ? performance.now() : 0;
    this.layout.flush(this.scene, environment);
    if (timed) noteLayoutPhase(this.scene.rootId, "engine", performance.now() - started);
    if (!this.scene.has(this.scene.rootId) || !this.layout.has(this.scene.rootId)) {
      // No root, or a threaded window whose first layout has not landed.
      this.expandedFrame = null;
      return;
    }
    this.expandedFrame = this.layout.get(this.scene.rootId).rect;
    // Sizes and visibility follow geometry and the scene's watch flags: a
    // restyle that moved nothing (a hover) has nothing new to report.
    this.#observeLayout();
    // While it rolls up, the expanded layout is drawn cut (`shadeHeight`).
    if (!this.collapsed || this.shade || expandedOnly) return;
    const body = attachedWindowBody(this, this.scene.rootId);
    if (!body) return;
    this.layout.flush(this.scene, {
      ...environment,
      frameCollapsed: true,
      windowPresentation: {
        rootId: this.scene.rootId,
        bodyId: body.id,
        expandedWidth: this.expandedFrame.width,
      },
    });
  }

  /** The layout geometry and scene revision observers last reported on. */
  #observedLayout: {
    readonly layout: EngineSceneLayout | ThreadedSceneLayout;
    readonly geometry: number;
    readonly box: number;
    readonly scene: number;
  } | null = null;

  /** Sizes and visibility follow geometry (transforms included) and the
   *  scene's watch flags: a restyle that moved nothing (a hover) has nothing
   *  new to report (#1991). */
  #observeLayout(): void {
    const seen = this.#observedLayout;
    if (
      seen?.layout === this.layout &&
      seen.geometry === this.layout.geometryRevision &&
      seen.scene === this.scene.revision
    )
      return;
    // A scroll moves boxes but resizes none: sizes are asked only when a
    // scroll-free box changed.
    const sizes =
      seen?.layout !== this.layout ||
      seen.box !== this.layout.boxRevision ||
      seen.scene !== this.scene.revision;
    this.#observedLayout = {
      layout: this.layout,
      geometry: this.layout.geometryRevision,
      box: this.layout.boxRevision,
      scene: this.scene.revision,
    };
    const timed = layoutPhaseDebugEnabled();
    const watched = flushDebugEnabled();
    const turn = turnWatching();
    const sizesAt = timed || watched || turn ? performance.now() : 0;
    if (sizes) this.#observeSizes();
    if (timed) noteLayoutPhase(this.scene.rootId, "sizes", performance.now() - sizesAt);
    const visibilityAt = timed || watched || turn ? performance.now() : 0;
    this.#observeVisibility();
    if (turn) {
      noteTurn("layout.observe sizes.ms", visibilityAt - sizesAt);
      noteTurn("layout.observe visibility.ms", performance.now() - visibilityAt);
    }
    if (timed) noteLayoutPhase(this.scene.rootId, "visibility", performance.now() - visibilityAt);
    if (watched) {
      noteFlushPhase("tree: observe sizes", visibilityAt - sizesAt);
      noteFlushPhase("tree: observe visibility", performance.now() - visibilityAt);
    }
  }

  /** Nodes declaring `interactions.resize` or `interactions.visibility`, kept
   *  up to date from `scene.changesSince` so layout/scroll observers visit
   *  only subscribed nodes rather than walking the whole scene every turn. */
  #watcherRevision = -1;
  readonly #resizeWatchers = new Set<WidgetId>();
  readonly #visibilityWatchers = new Set<WidgetId>();

  #syncWatchers(): void {
    const rev = this.scene.revision;
    if (this.#watcherRevision === rev) return;
    const changed =
      this.#watcherRevision >= 0 ? this.scene.changesSince(this.#watcherRevision) : null;
    if (changed) {
      for (const id of changed) {
        if (!this.scene.has(id)) {
          this.#resizeWatchers.delete(id);
          this.#visibilityWatchers.delete(id);
          continue;
        }
        const interactions = this.scene.get(id).state.interactions;
        if (interactions.resize) this.#resizeWatchers.add(id);
        else this.#resizeWatchers.delete(id);
        if (interactions.visibility) this.#visibilityWatchers.add(id);
        else this.#visibilityWatchers.delete(id);
      }
    } else {
      for (const id of this.#resizeWatchers)
        if (!this.scene.has(id) || !this.scene.get(id).state.interactions.resize)
          this.#resizeWatchers.delete(id);
      for (const id of this.#visibilityWatchers)
        if (!this.scene.has(id) || !this.scene.get(id).state.interactions.visibility)
          this.#visibilityWatchers.delete(id);
      // Seed from every retained scene node (attached or detached) so a
      // released subtree that reattaches later via an unchanged snapshot
      // retains its descendant resize/visibility watchers; observers check
      // attachment before reporting.
      this.scene.forEachRetained((node) => {
        if (node.state.interactions.resize) this.#resizeWatchers.add(node.id);
        if (node.state.interactions.visibility) this.#visibilityWatchers.add(node.id);
      });
    }
    this.#watcherRevision = rev;
  }

  /** Last padding-box size reported to each widget watching its size. */
  readonly #observedSizes = new Map<WidgetId, { width: number; height: number }>();

  /** The renderer's ResizeObserver: a widget with resize interest hears its
   *  padding-box size (the DOM's clientWidth/Height) when it first has one
   *  and whenever layout changes it. Delivered after the flush, as the DOM
   *  backend does, so a handler that claims and commands a surface sees its
   *  own patch applied first. */
  #observeSizes(): void {
    this.#syncWatchers();
    if (!this.#resizeWatchers.size && !this.#observedSizes.size) return;
    const changed: Array<{ id: WidgetId; width: number; height: number }> = [];
    const seen = new Set<WidgetId>();
    for (const id of this.#resizeWatchers) {
      if (!this.scene.has(id) || !attachedSceneNode(this, id)) continue;
      const node = this.scene.get(id);
      if (!node.state.interactions.resize) continue;
      seen.add(node.id);
      if (!this.layout.has(node.id)) continue;
      const item = this.layout.scrollFree(node.id);
      if (item.layout.hidden) continue;
      const box = clientBoxRect(item.rect, item.paint, item.scrollbarGutter);
      const width = Math.round(box.width),
        height = Math.round(box.height);
      if (!(width > 0 && height > 0)) continue;
      const previous = this.#observedSizes.get(node.id);
      if (previous && previous.width === width && previous.height === height) continue;
      this.#observedSizes.set(node.id, { width, height });
      changed.push({ id: node.id, width, height });
    }
    for (const id of this.#observedSizes.keys()) if (!seen.has(id)) this.#observedSizes.delete(id);
    if (!changed.length) return;
    const waiting = this.#sizeReports.length > 0;
    // A size laid out over before anyone heard of it was never the widget's.
    const again = new Set(changed.map(({ id }) => id));
    const kept = this.#sizeReports.filter(({ id }) => !again.has(id));
    this.#sizeReports.splice(0, Infinity, ...kept, ...changed);
    if (!waiting)
      queueMicrotask(() => {
        this.reportSizes();
      });
  }

  /** Size reports not delivered yet, oldest first. */
  readonly #sizeReports: Array<{ id: WidgetId; width: number; height: number }> = [];

  /** Delivers the size reports the last flushes left, now rather than when
   *  the JavaScript job ends. A host that lays out and draws in one job (the
   *  native pump) calls it between layouts, so content that answers its size
   *  is in the frame drawn at that size; otherwise the frame after.
   *
   *  It never throws: a handler that does is reported as an uncaught error
   *  (`reportError`, the channel a throw in the old microtask reached) and
   *  the other reports are still delivered. The queue holds several
   *  flushes' reports, which a throw would otherwise drop with the rest of
   *  the batch, and the native pump calls this in the middle of a frame. */
  reportSizes(): void {
    for (const { id, width, height } of this.#sizeReports.splice(0)) {
      if (this.stopped || !this.scene.has(id) || !this.scene.get(id).state.interactions.resize)
        continue;
      try {
        this.events({ type: "resize", id, width, height });
      } catch (error) {
        reportError(error);
      }
    }
  }

  /** Whether each widget watching its visibility was last reported in view. */
  readonly #observedVisible = new Map<WidgetId, boolean>();
  readonly #visibilityWatchRoots = new Map<WidgetId, WidgetId>();
  #visibilitySnapshot: {
    readonly layout: ThreadedSceneLayout;
    scene: number;
    readonly offsets: string;
    readonly roots: ReadonlyMap<WidgetId, string>;
  } | null = null;

  /** The renderer's IntersectionObserver: a widget with visibility interest
   *  (`Widget.observeVisibility`) hears whether its box meets its root's
   *  viewport, grown by the margin, when first observed and whenever layout
   *  or a scroll changes that. Lazy loaders (Glyphs' tiles) depend on it;
   *  before this Skia never reported one, so they never loaded. Delivered
   *  after the flush, like resizes. */
  #observeVisibility(): void {
    this.#syncWatchers();
    const legacy = legacyVisibilityWalk();
    if (!legacy && !this.#visibilityWatchers.size && !this.#observedVisible.size) {
      this.#visibilitySnapshot = null;
      return;
    }
    const layout = this.layout;
    const offsets = JSON.stringify([...this.scrollOffsets]);
    const previous = this.#visibilitySnapshot;
    const rootVersion = (root: WidgetId) =>
      `${layout instanceof ThreadedSceneLayout ? layout.scrollRevisionFor(root) : ""}/${String(this.scene.structureRevisionFor(root))}`;
    const sceneChanges =
      previous?.layout === layout ? this.scene.changesSince(previous.scene) : null;
    let candidates: WidgetId[] | null = null;
    if (
      layout instanceof ThreadedSceneLayout &&
      !legacy &&
      previous?.layout === layout &&
      previous.offsets === offsets &&
      sceneChanges !== null &&
      [...previous.roots].every(([root, version]) => rootVersion(root) === version)
    ) {
      candidates = [];
      for (const id of sceneChanges) {
        const watch = this.scene.has(id) ? this.scene.get(id).state.interactions.visibility : null;
        const oldRoot = this.#visibilityWatchRoots.get(id);
        if (oldRoot === undefined && !watch) continue;
        if (
          (oldRoot !== undefined && (!this.scene.has(id) || watch?.root !== oldRoot)) ||
          (watch && (!previous.roots.has(watch.root) || !attachedSceneNode(this, id)))
        ) {
          candidates = null;
          break;
        }
        candidates.push(id);
      }
    }
    const changed: Array<{ id: WidgetId; visible: boolean }> = [];
    const seen = new Set<WidgetId>();
    const roots = candidates ? null : new Map<WidgetId, string>();
    const viewports = new Map<WidgetId, Rect | null>();
    const viewport = (root: WidgetId): Rect | null => {
      if (!viewports.has(root)) {
        const item = this.scene.has(root) && this.layout.has(root) ? this.layout.get(root) : null;
        viewports.set(
          root,
          item && !item.layout.hidden
            ? clientBoxRect(item.rect, item.paint, item.scrollbarGutter)
            : null,
        );
      }
      return requireSkiaState(viewports.get(root), "viewports.get(root)");
    };
    const observe = (node: SceneNode) => {
      const watch = node.state.interactions.visibility;
      if (!watch) {
        if (candidates) {
          this.#observedVisible.delete(node.id);
          this.#visibilityWatchRoots.delete(node.id);
        }
        return;
      }
      seen.add(node.id);
      this.#visibilityWatchRoots.set(node.id, watch.root);
      roots?.set(watch.root, rootVersion(watch.root));
      if (!this.layout.has(node.id)) return;
      let visible = false;
      const area = viewport(watch.root);
      const item = this.layout.get(node.id);
      if (area && !item.layout.hidden && item.rect.width + item.rect.height > 0) {
        let box: Rect | null = null;
        try {
          box = this.projectedRect(node.id, watch.root);
        } catch {
          box = null; // the root is not an ancestor: nothing to intersect
        }
        const m = watch.marginPx;
        visible =
          box !== null &&
          box.right >= area.left - m &&
          box.left <= area.right + m &&
          box.bottom >= area.top - m &&
          box.top <= area.bottom + m;
      }
      if (this.#observedVisible.get(node.id) === visible) return;
      this.#observedVisible.set(node.id, visible);
      changed.push({ id: node.id, visible });
    };
    if (candidates) for (const id of candidates) observe(this.scene.get(id));
    else if (!legacy) {
      for (const id of this.#visibilityWatchers)
        if (this.scene.has(id) && attachedSceneNode(this, id)) observe(this.scene.get(id));
    } else this.scene.walk(observe);
    if (!candidates) {
      for (const id of this.#observedVisible.keys())
        if (!seen.has(id)) this.#observedVisible.delete(id);
      for (const id of this.#visibilityWatchRoots.keys())
        if (!seen.has(id)) this.#visibilityWatchRoots.delete(id);
    }
    this.#visibilitySnapshot =
      layout instanceof ThreadedSceneLayout
        ? {
            layout,
            scene: this.scene.revision,
            offsets,
            roots: roots ?? requireSkiaState(previous, "previous").roots,
          }
        : null;
    if (!changed.length) return;
    queueMicrotask(() => {
      for (const { id, visible } of changed)
        if (!this.stopped && this.scene.has(id) && this.scene.get(id).state.interactions.visibility)
          this.events({ type: "visibility", id, visible });
    });
  }

  /** Each scroll container's metrics, while nothing they read changed: hit
   *  geometry, scene structure, scroll offsets, or a capability's own document
   *  extent. Measuring ordinary containers walks their whole subtree. */
  readonly #scrollMetrics = new Map<WidgetId, { key: string; metrics: ScrollerBox }>();

  #paintScrollMetrics(id: WidgetId): ScrollerBox {
    if (this.layout instanceof ThreadedSceneLayout && !this.layout.current) {
      // Paint still shows the prior layout while its worker answer is pending.
      // Commands and scroll input need current bounds and may settle instead.
      return this.#scrollMetrics.get(id)?.metrics ?? Object.freeze(this.#measureScroll(id, true));
    }
    return this.scrollMetrics(id);
  }

  scrollMetrics(id: WidgetId): ScrollerBox {
    // A threaded layout can complete a paint-only update without moving any
    // scroll extent. A click often does that several times. The old flush
    // revision made each scrollbar measurement walk the whole window again.
    // Subtree layout revision covers geometry and overflow; subtree structure
    // revision covers attached/removed descendants while layout settles. A
    // scroll moves no scroll-free box: only where the scroller itself shows
    // (its scrolled ancestors) is in the key, so a scroll step reuses it.
    const shift = this.layout.scrollShift(id);
    const layoutKey =
      this.layout instanceof ThreadedSceneLayout
        ? legacyScrollMetricsKey()
          ? `legacy:${String(this.layout.hitRevision)}/${String(this.scene.structureRevision)}`
          : `subtree:${this.layout.scrollRevisionFor(id)}/${String(this.scene.structureRevisionFor(id))}`
        : `box:${String(this.layout.boxRevision)}/${String(this.scene.structureRevisionFor(id))}`;
    // CodeEditor supplies its own document extent after painting. Other
    // capabilities may do the same through documentScroller; use the numeric
    // size rather than object identity so even an in-place update is visible.
    const document = this.documentScroller(id)?.scrollExtent;
    const key = `${layoutKey}/${String(shift.dx)},${String(shift.dy)}/${String(document?.width ?? "")}:${String(document?.height ?? "")}`;
    const cached = this.#scrollMetrics.get(id);
    const debug = scrollMetricsDebugEnabled();
    if (cached?.key === key) {
      if (debug) noteScrollMetrics(true);
      return cached.metrics;
    }
    const timed = flushDebugEnabled();
    const started = debug || timed ? performance.now() : 0;
    const metrics = Object.freeze(this.#measureScroll(id));
    if (debug) noteScrollMetrics(false, performance.now() - started, cached?.key, key);
    if (timed) {
      noteFlushPhase("tree: scroll metrics", performance.now() - started);
      noteFlushPhase("n:scroll metrics", 1);
    }
    if (this.#scrollMetrics.size > 256) this.#scrollMetrics.clear();
    this.#scrollMetrics.set(id, { key, metrics });
    return metrics;
  }

  #measureScroll(id: WidgetId, skipPending = false): ScrollerBox {
    // Measured scroll-free, as if nothing were scrolled: the extent is the
    // same at every offset, and a scroll places no descendant to read it.
    const item = this.layout.scrollFree(id),
      shift = this.layout.scrollShift(id);
    // The client box: content scrolls beside the bars, never under them.
    const client = clientBoxRect(item.rect, item.paint, item.scrollbarGutter);
    const { width, height } = client;
    // Where the client box shows.
    const left = client.left + shift.dx,
      top = client.top + shift.dy;
    const document = this.documentScroller(id)?.scrollExtent;
    if (document)
      return {
        left,
        top,
        width,
        height,
        scrollWidth: Math.max(width, document.width),
        scrollHeight: Math.max(height, document.height),
      };
    const paddingRight = item.layout.paddingRight ?? item.layout.padding?.right ?? 0;
    const paddingBottom = item.layout.paddingBottom ?? item.layout.padding?.bottom ?? 0;
    let right = client.right;
    let bottom = client.bottom;
    // Project each descendant once. An axis stops at its own nested scroll
    // container, but the other axis may still need to visit its children.
    // `plain`: no box from the container down to this one's parent has a
    // transform.
    const visit = (childId: WidgetId, x: boolean, y: boolean, plain: boolean, padded: boolean) => {
      // Paint may use the prior shown layout while the worker places newly
      // attached children; command reads instead demand their current boxes.
      if (skipPending && !this.layout.has(childId)) return;
      const child = this.layout.scrollFree(childId);
      if (child.layout.hidden) return;
      // Transforms can extend scrollable overflow but cannot shrink its
      // original layout extent. Project through descendants only: this
      // scroll container's own transform does not change its local units.
      // Nearly every box has no transform above it: its rect is its
      // projection, and nothing is allocated to find that out.
      const untransformed = plain && isIdentityTransform(child.transform);
      const bounds = untransformed
        ? child.rect
        : this.#projectRect(child.rect, childId, id, true, true);
      const flows = padded && inFlow(child);
      if (x) right = Math.max(right, bounds.right + (flows ? paddingRight : 0));
      if (y) bottom = Math.max(bottom, bounds.bottom + (flows ? paddingBottom : 0));
      const childX = x && (!child.layout.overflowX || child.layout.overflowX === "visible");
      const childY = y && (!child.layout.overflowY || child.layout.overflowY === "visible");
      if (childX || childY)
        for (const descendant of this.scene.get(childId).children)
          visit(descendant, childX, childY, untransformed, flows);
    };
    for (const child of this.scene.get(id).children) visit(child, true, true, true, true);
    return {
      left,
      top,
      width,
      height,
      scrollWidth: right - client.left,
      scrollHeight: bottom - client.top,
    };
  }

  /** The size the last layout gave `id`, or null when it has none yet. */
  #laidOutSize(id: WidgetId): { readonly width: number; readonly height: number } | null {
    if (!this.layout.has(id)) return null;
    const { width, height } = this.layout.get(id).rect;
    return { width, height };
  }

  /** Clamp the scroll offsets of the scrollers around images that loaded
   *  since the last reconcile (once per frame, however many landed), and
   *  only where an image's laid-out box changed: one that loads at the size
   *  layout already gave it moves nothing. */
  reconcileLoadedImages(): void {
    if (!this.#loadedImages.size) return;
    const loaded = [...this.#loadedImages];
    this.#loadedImages.clear();
    // Lay out with the new natural sizes (what `scrollTo` would do first).
    this.flush();
    if (treeStopped(this)) return;
    // A layout worker answers later: until it has, no box is known to be
    // unchanged, so every loaded image counts as changed.
    const known = !(this.layout instanceof ThreadedSceneLayout) || this.layout.current;
    const scrollers = new Set<WidgetId>();
    for (const [id, before] of loaded) {
      if (!attachedSceneNode(this, id)) continue;
      const after = known ? this.#laidOutSize(id) : null;
      if (before && after && before.width === after.width && before.height === after.height)
        continue;
      for (let parent = this.scene.get(id).parent; parent !== null; ) {
        if (this.scrollOffsets.has(parent)) scrollers.add(parent);
        parent = this.scene.get(parent).parent;
      }
    }
    // Scroll callbacks may remove nodes, replace assets, or unmount the tree.
    for (const id of scrollers) {
      if (this.stopped) return;
      const offset = this.scrollOffsets.get(id);
      if (offset && attachedSceneNode(this, id)) this.scrollTo(id, offset.left, offset.top);
    }
  }

  reconcileScrollOffsets(): void {
    this.#loadedImages.clear();
    // Scroll callbacks may remove nodes, replace assets, or unmount the tree.
    const ids = [...this.scrollOffsets.keys()];
    for (const id of ids) {
      if (this.stopped) return;
      // Released nodes can remain in the scene map until disposal. Following
      // their parent chain avoids walking the whole scene for each scroller.
      let attached = false;
      for (let current: WidgetId | null = this.scene.has(id) ? id : null; current !== null; ) {
        if (current === this.scene.rootId) {
          attached = true;
          break;
        }
        current = this.scene.get(current).parent;
      }
      if (!attached) this.scrollOffsets.delete(id);
      else {
        const offset = this.scrollOffsets.get(id);
        if (offset) this.scrollTo(id, offset.left, offset.top);
      }
    }
  }

  scrollTo(id: WidgetId, left: number, top: number): void {
    if (!Number.isFinite(left) || !Number.isFinite(top))
      throw new Error("Scroll offsets must be finite");
    const editor = this.documentScroller(id);
    if (editor) {
      editor.scrollTo(left, top);
      return;
    }
    this.flush();
    const metrics = this.scrollMetrics(id),
      layout = this.layout.get(id).layout;
    const previous = this.scrollOffsets.get(id) ?? { left: 0, top: 0 };
    const next = {
      left:
        layout.overflowX && layout.overflowX !== "visible"
          ? Math.max(0, Math.min(left, metrics.scrollWidth - metrics.width))
          : 0,
      top:
        layout.overflowY && layout.overflowY !== "visible"
          ? Math.max(0, Math.min(top, metrics.scrollHeight - metrics.height))
          : 0,
    };
    if (previous.left === next.left && previous.top === next.top) return;
    noteTurn(
      "scroll.distance",
      Math.abs(next.top - previous.top) + Math.abs(next.left - previous.left),
    );
    this.scrollOffsets.set(id, next);
    // Virtualized views replace their visible children in the scroll handler.
    // Let that mutation precede layout instead of placing the old children at
    // the new offset first. Geometry reads inside a handler still flush lazily.
    try {
      timeTurn("scroll", () =>
        this.events({
          type: "scroll",
          id,
          ...next,
          width: metrics.scrollWidth,
          height: metrics.scrollHeight,
        }),
      );
    } finally {
      if (!this.stopped) {
        this.flush();
        this.#observeVisibility();
        // Not `invalidate()`: nothing repaints, the content moves. Caches
        // that read offsets compare them; the rest key on the revision.
        this.#scrollRevision++;
        this.target.invalidate?.();
      }
    }
  }

  scrollIntoView(id: WidgetId, block: "nearest" | "start" | "center" | "end"): void {
    const ancestors: WidgetId[] = [];
    for (
      let parent = this.scene.get(id).parent;
      parent !== null;
      parent = this.scene.get(parent).parent
    )
      ancestors.push(parent);
    for (const parent of ancestors) {
      if (this.stopped || !this.scene.has(id) || !this.scene.has(parent)) return;
      const currentAncestors: WidgetId[] = [];
      for (let owner: WidgetId | null = id; owner !== null; owner = this.scene.get(owner).parent)
        currentAncestors.push(owner);
      if (!currentAncestors.includes(parent) || currentAncestors.at(-1) !== this.scene.rootId)
        return;
      this.flush();
      const target = this.projectedRect(id, parent),
        viewport = this.scrollMetrics(parent);
      const offset = this.scrollOffsets.get(parent) ?? { left: 0, top: 0 };
      // A reveal stops where the browser's does: its furthest scroll is in
      // whole pixels (scrollHeight less clientHeight), so a row revealed at
      // the end of a 150.8px client box over 242px lands at 91, not 91.2,
      // as the DOM renderer and a windowed list's own reveal put it.
      const furthest = (extent: number, size: number) =>
        Math.max(0, Math.round(extent) - Math.round(size));
      this.scrollTo(
        parent,
        Math.min(
          offset.left +
            scrollAlignmentDelta(
              target.left,
              target.right,
              viewport.left,
              viewport.left + viewport.width,
              "nearest",
            ),
          furthest(viewport.scrollWidth, viewport.width),
        ),
        Math.min(
          offset.top +
            scrollAlignmentDelta(
              target.top,
              target.bottom,
              viewport.top,
              viewport.top + viewport.height,
              block,
            ),
          furthest(viewport.scrollHeight, viewport.height),
        ),
      );
    }
  }

  /** Project into an ancestor's untransformed coordinate space. Layout must be current. */
  projectedRect(id: WidgetId, ancestor: WidgetId | null, overflow = false): Rect {
    return this.#projectRect(this.layout.get(id).rect, id, ancestor, overflow);
  }

  #projectRect(
    rect: Rect,
    start: WidgetId | null,
    ancestor: WidgetId | null,
    overflow = false,
    /** `rect` is scroll-free, projected through scroll-free transforms. */
    scrollFree = false,
  ): Rect {
    const corners = (rect: Rect) => [
      { x: rect.left, y: rect.top },
      { x: rect.right, y: rect.top },
      { x: rect.left, y: rect.bottom },
      { x: rect.right, y: rect.bottom },
    ];
    const bounds = (points: { x: number; y: number }[]): Rect => {
      const left = Math.min(...points.map((point) => point.x));
      const right = Math.max(...points.map((point) => point.x));
      const top = Math.min(...points.map((point) => point.y));
      const bottom = Math.max(...points.map((point) => point.y));
      return { left, right, top, bottom, width: right - left, height: bottom - top };
    };
    let points = corners(rect);
    for (let current = start; current !== ancestor; current = this.scene.get(current).parent) {
      if (current === null) throw new Error("Projection target is not an ancestor");
      const matrix = (scrollFree ? this.layout.scrollFree(current) : this.layout.get(current))
        .transform;
      // Nearly every node has none; a scroll extent projects every descendant.
      if (isIdentityTransform(matrix)) continue;
      const projected = points.map((point) => transformPoint(matrix, point));
      points = overflow ? corners(bounds([...points, ...projected])) : projected;
    }
    return bounds(points);
  }

  visualRect(id: WidgetId): Rect {
    this.flush();
    const rect =
      this.scene.get(id).kind === "window-body"
        ? this.#projectRect(this.layout.windowBodyViewport(id), this.scene.get(id).parent, null)
        : this.projectedRect(id, null);
    return {
      ...rect,
      left: rect.left + this.left,
      right: rect.right + this.left,
      top: rect.top + this.top,
      bottom: rect.bottom + this.top,
    };
  }

  editorCaret(id: WidgetId): Rect | null {
    this.flush();
    const caret = this.editor(id).caret;
    return caret ? this.editorFrame(id, caret) : null;
  }

  richCaret(id: WidgetId): Rect | null {
    this.flush();
    const caret = this.richText(id).caret();
    return caret ? this.editorFrame(id, caret) : null;
  }

  isTextCanvas(id: WidgetId): boolean {
    if (!this.scene.has(id)) return false;
    const node = this.scene.get(id);
    return node.kind === "canvas" && node.state.interactions.textInput === true;
  }

  canvasTextInputActive(id: WidgetId): boolean {
    if (!this.isTextCanvas(id)) return false;
    const area = this.canvasTextInputAreas.get(id);
    return area ? area.editable || area.composing : true;
  }

  canvasCaret(id: WidgetId): Rect | null {
    const caret = this.canvasTextInputAreas.get(id)?.caret;
    if (!caret) return null;
    this.flush();
    if (!this.layout.has(id)) return null;
    const box = this.layout.get(id).rect;
    const left = box.left + caret.left;
    const top = box.top + caret.top;
    const width = Math.max(1, caret.width);
    const height = Math.max(1, caret.height);
    return this.editorFrame(id, {
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
    });
  }

  editorFrame(id: WidgetId, frame: Rect): Rect {
    const rect = this.#projectRect(frame, id, null);
    return {
      ...rect,
      left: rect.left + this.left,
      right: rect.right + this.left,
      top: rect.top + this.top,
      bottom: rect.bottom + this.top,
    };
  }

  rect(id: WidgetId): Rect {
    this.flush();
    const rect =
      this.scene.get(id).kind === "window-body"
        ? this.layout.windowBodyViewport(id)
        : this.layout.get(id).rect;
    // Where it was put, which the window system keeps and gives back.
    const left = this.left - this.#offPlace.left;
    const top = this.top - this.#offPlace.top;
    return {
      ...rect,
      left: rect.left + left,
      right: rect.right + left,
      top: rect.top + top,
      bottom: rect.bottom + top,
    };
  }
}

const modifiers: EventModifiers = { shift: false, ctrl: false, alt: false, meta: false };
/** A widget no pointer, press or focus is on. */
const AT_REST: WidgetPaintContext = Object.freeze({
  hovered: false,
  parentHovered: false,
  pressed: false,
  focused: false,
  focusVisible: false,
  focusWithin: false,
  focusWithinVisible: false,
  focusMarkVisible: false,
});
/** Kinds an assistive technology may focus without a declared focusability. */
const ASSISTIVE_FOCUSABLE_KINDS: ReadonlySet<WidgetKind> = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "slider",
  "text-field",
  "text-area",
  "rich-text-editor",
  "code-editor",
  "terminal-surface",
]);
const strongerRoutingResponse = (
  current: WidgetEventResponse,
  next: WidgetEventResponse,
): WidgetEventResponse => {
  if (next.type === "ignored") return current;
  if (
    next.type === "rich-text-paste" ||
    next.type === "rich-text-url-policy" ||
    next.type === "file-drag-start" ||
    next.type === "file-drop-over"
  )
    return next;
  if (
    current.type === "rich-text-paste" ||
    current.type === "rich-text-url-policy" ||
    current.type === "file-drag-start" ||
    current.type === "file-drop-over"
  )
    return current;
  if (current.type === "ignored") return next;
  if (current.type === next.type) return current;
  return { type: "consume" };
};
const frameIntents = {
  "window-close": "close",
  "window-minimize": "minimize",
  "window-maximize": "maximize",
  "window-collapse": "collapse",
} as const;

const isCheckKind = (kind: WidgetKind | undefined): boolean =>
  kind === "checkbox" || kind === "radio";

/** A scroll container's client box and how far its content reaches. */
interface ScrollerBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly scrollWidth: number;
  readonly scrollHeight: number;
}

/** The node, if it is attached: its parent chain reaches the root. A walk of
 *  the whole scene per call made staging a filter's thousands of inserted
 *  rows quadratic (#2014); the chain is the tree's depth. */
function attachedSceneNode(tree: SkiaTree, id: WidgetId) {
  if (!tree.scene.has(id)) return undefined;
  for (let current: WidgetId | null = id; current !== null; ) {
    if (current === tree.scene.rootId) return tree.scene.get(id);
    current = tree.scene.has(current) ? tree.scene.get(current).parent : null;
  }
  return undefined;
}

function jsonPreview(value: unknown, limit: number): string {
  return JSON.stringify(value).slice(0, limit);
}

function applyDebugEnabled(): boolean {
  return debugFlag("yore.skia.applyDebug");
}

function attachedWindowBody(tree: SkiaTree, rootId: WidgetId) {
  const root = attachedSceneNode(tree, rootId);
  if (!root) return undefined;
  for (const id of root.children) {
    const child = tree.scene.get(id);
    if (child.kind === "window-body" && child.parent === rootId) return child;
  }
  return undefined;
}

function requiredAt<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${String(index)} is out of range`);
  return value;
}

function requiredAttachedWindowBody(tree: SkiaTree, rootId: WidgetId) {
  const root = attachedSceneNode(tree, rootId);
  if (!root) throw new Error("Window frame root is detached");
  const bodies = root.children
    .map((id) => tree.scene.get(id))
    .filter((child) => child.kind === "window-body" && child.parent === rootId);
  if (bodies.length !== 1) throw new Error("Window frame requires one attached body");
  const body = bodies[0];
  if (!body) throw new Error("Window frame body disappeared during lookup");
  return body;
}

function stageSliderSnapshot(
  snapshot: RenderSnapshot,
  acceptedState: (id: WidgetId) => WidgetState | undefined,
  fresh: Set<WidgetId>,
): RenderSnapshot {
  const accepted = acceptedState(snapshot.id);
  let state = snapshot.state;
  if (snapshot.kind === "slider") {
    if (accepted) {
      state = {
        ...state,
        control: {
          ...state.control,
          value: accepted.control.value,
          min: accepted.control.min,
          max: accepted.control.max,
          step: accepted.control.step,
        },
        semantics: {
          ...state.semantics,
          valueNow: accepted.semantics.valueNow,
          valueMin: accepted.semantics.valueMin,
          valueMax: accepted.semantics.valueMax,
        },
      };
    } else {
      fresh.add(snapshot.id);
      const { value: _value, min: _min, max: _max, step: _step, ...control } = state.control;
      const {
        valueNow: _valueNow,
        valueMin: _valueMin,
        valueMax: _valueMax,
        ...semantics
      } = state.semantics;
      state = { ...state, control, semantics };
    }
  }
  const children = sameOrMapped(snapshot.children, (child) =>
    stageSliderSnapshot(child, acceptedState, fresh),
  );
  // An untouched subtree stays the object it was: the scene knows it by that.
  return state === snapshot.state && children === snapshot.children
    ? snapshot
    : { ...snapshot, state, children };
}

/** `items` mapped, or `items` itself when the map changed none of them. */
function sameOrMapped<T>(items: readonly T[], map: (item: T) => T): readonly T[] {
  let mapped: T[] | null = null;
  for (let index = 0; index < items.length; index++) {
    const item = items[index] as T;
    const next = map(item);
    if (mapped) mapped.push(next);
    else if (next !== item) {
      mapped = items.slice(0, index);
      mapped.push(next);
    }
  }
  return mapped ?? items;
}

function stageCheckSnapshot(
  snapshot: RenderSnapshot,
  acceptedState?: (id: WidgetId) => WidgetState | undefined,
): RenderSnapshot {
  const accepted = acceptedState?.(snapshot.id);
  const checked = accepted?.control.checked ?? false;
  const state = isCheckKind(snapshot.kind)
    ? {
        ...snapshot.state,
        control: {
          ...snapshot.state.control,
          checked,
          group: accepted?.control.group,
        },
        semantics: { ...snapshot.state.semantics, checked: accepted?.semantics.checked ?? checked },
      }
    : snapshot.state;
  const children = sameOrMapped(snapshot.children, (child) =>
    stageCheckSnapshot(child, acceptedState),
  );
  return state === snapshot.state && children === snapshot.children
    ? snapshot
    : { ...snapshot, state, children };
}

function snapshotScrollOffsets(
  tree: SkiaTree,
): Map<WidgetId, { readonly left: number; readonly top: number }> {
  const copy = new Map<WidgetId, { readonly left: number; readonly top: number }>();
  for (const [id, offset] of tree.scrollOffsets)
    copy.set(id, { left: offset.left, top: offset.top });
  return copy;
}

function scrollOffsetsMoved(
  before: ReadonlyMap<WidgetId, { readonly left: number; readonly top: number }>,
  tree: SkiaTree,
): boolean {
  if (before.size !== tree.scrollOffsets.size) return true;
  for (const [id, offset] of before) {
    const next = tree.scrollOffsets.get(id);
    if (!next || next.left !== offset.left || next.top !== offset.top) return true;
  }
  return false;
}

export class SkiaWidgetRenderer
  implements
    WidgetRenderer<SkiaTarget, SkiaTree>,
    CheckRendererContract<SkiaTree>,
    SliderRendererContract<SkiaTree>,
    WindowFrameRendererContract<SkiaTree>
{
  /** Keyboard was the last way the user acted (a pointer press clears
   *  it): a focus asked for with a ring shows one only then, as the DOM's
   *  InteractionTracker decides. True before any input. */
  #keyboardLastUsed = true;
  readonly inputConfig: RendererInputConfig;
  readonly #trees = new Map<WidgetId, SkiaTree>();
  /** The root that spoke last for each text input (`#tellTextInput`). */
  readonly #textInputs = new WeakMap<object, SkiaTree>();
  readonly #framePatchCosts = new Map<WidgetId, number>();
  #surfaceFlushCost = 1;
  /** Canvases released with `preserve` and not adopted yet; closed after a
   *  microtask unless another root takes them (a full-screen overlay, a
   *  floated panel). */
  readonly #releasedCanvases = new Map<WidgetId, SkiaReleasedCanvas>();
  readonly #pointHitCache = new WeakMap<
    SkiaTree,
    {
      x: number;
      y: number;
      scene: number;
      layout: number;
      layoutObject: SkiaTree["layout"];
      input: WidgetId | null;
      presentation: WidgetId | null;
    }
  >();
  readonly #preparedPath = new WeakMap<
    SkiaTree,
    {
      left: number;
      top: number;
      observation: SkiaTree["pointerPresentation"];
      scene: number;
      layout: number;
      layoutObject: SkiaTree["layout"];
      path: readonly WidgetId[];
    }
  >();
  readonly #presentationResumes = new Map<SkiaTree, () => void>();
  readonly #videos = new SkiaVideos();
  readonly #degradations: SkiaDegradationReporter;
  #fileDrag: SkiaFileDrag | null = null;
  /** Optional host transport. Ordinary in-desktop moves remain shared policy. */
  exportFile?: (file: FileDragSnapshot) => boolean;
  /** Where Yore's files are the machine's own: offers what is dragged to the
   *  host at each move, to hand on as files that stay where they are. True
   *  when the host took the drag. */
  dragPaths?: (paths: readonly string[], x: number, y: number) => boolean;
  #externalDrop: SkiaFileDragOwner | null = null;
  /** Where the external drop is, in its target root's coordinates. */
  #externalPoint: FileDropPoint = { x: 0, y: 0 };
  #externalDropRevision = 0;
  #externalTargetRevision: number | undefined;
  /** Optional host transport: where a point, in the coordinates a file
   *  drag's pointer (or an external drop) arrives in, lies in `tree`'s own.
   *  A host whose roots are separate OS windows, each at its own (0, 0),
   *  gives it so a drag ends on the window under the pointer. Absent, every
   *  root shares one plane. */
  fileDragPoint?: (tree: SkiaTree, x: number, y: number) => { x: number; y: number };

  /** Host file drag ingress uses the same topmost retained roots and toolkit
   * target policy as internal dragging. Host paths never enter this renderer. */
  externalFileOver(x: number, y: number): boolean {
    return this.#hostFilesOver(this.#dropPlaceAt(x, y), null);
  }

  /** The topmost thing at a point that takes files. */
  #dropPlaceAt(x: number, y: number): FileDropPlace | null {
    for (const tree of this.fileDragRoots?.() ?? []) {
      if (!this.#current(tree)) continue;
      const point = this.fileDragPoint?.(tree, x, y) ?? { x, y };
      const hit = this.#hit(tree, point.x, point.y);
      if (hit === null) continue;
      const id = this.#targetWidgets(tree, hit).find(
        (value) => tree.scene.get(value).state.interactions.fileDropTarget,
      );
      const owner = id === undefined ? null : this.#fileDragOwner(tree, id);
      return owner && { owner, point };
    }
    return null;
  }

  /** `paths` when they are known, and the target may take them so. */
  #hostFilesOver(
    place: FileDropPlace | null,
    paths: { readonly paths: readonly string[]; readonly copy: boolean } | null,
  ): boolean {
    const revision = ++this.#externalDropRevision;
    const previous = this.#externalDrop;
    this.#externalDrop = null;
    const owner = place?.owner;
    if (
      previous &&
      (previous.tree !== owner?.tree || previous.id !== owner.id) &&
      this.#fileDragOwnerCurrent(previous, "fileDropTarget")
    )
      previous.tree.events({ type: "file-drop-leave", id: previous.id });
    if (revision !== this.#externalDropRevision || !place || !owner) return false;
    const point = paths ? { ...place.point, modifiers: { alt: paths.copy } } : place.point;
    this.#externalDrop = owner;
    this.#externalPoint = point;
    const response = owner.tree.events({
      type: "file-drop-over",
      id: owner.id,
      paths: paths?.paths ?? [],
      point,
      external: paths === null,
    });
    if (revision !== this.#externalDropRevision || this.#externalDrop !== owner) return false;
    if (
      response.type !== "file-drop-over" ||
      !response.accepted ||
      (paths !== null && response.effect === "none") ||
      !this.#fileDragOwnerCurrent(owner, "fileDropTarget")
    ) {
      this.#externalDrop = null;
      return false;
    }
    this.#externalTargetRevision = response.targetRevision;
    return true;
  }

  cancelExternalFileDrag(): void {
    ++this.#externalDropRevision;
    const owner = this.#externalDrop;
    this.#externalDrop = null;
    if (owner && this.#fileDragOwnerCurrent(owner, "fileDropTarget"))
      owner.tree.events({ type: "file-drop-leave", id: owner.id });
  }

  /** Which set of callbacks the target at `place` has (a folder's view keeps
   *  its widget when its folder's are replaced). */
  #targetRevisionAt({ owner, point }: FileDropPlace): number | undefined {
    const { tree, id } = owner;
    const response = tree.events({
      type: "file-drop-over",
      id,
      paths: [],
      point,
      external: true,
    });
    const isOver = this.#externalDrop?.tree === tree && this.#externalDrop.id === id;
    if (!isOver) tree.events({ type: "file-drop-leave", id });
    return response.type === "file-drop-over" ? response.targetRevision : undefined;
  }

  /** What a host's files are let go on: only that gets them, however long it
   *  takes until they are known. */
  holdFileDrop(x: number, y: number): HeldFileDrop {
    let place = this.#dropPlaceAt(x, y);
    const held = place ? this.#targetRevisionAt(place) : undefined;
    const into = place ? fileDropInto(place.owner) : undefined;
    // It shows that the files are its, until they come.
    this.#hostFilesOver(place, null);
    return {
      isThere: () => {
        if (!place) return true;
        const { owner } = place;
        if (!this.#current(owner.tree)) return false;
        owner.tree.flush();
        if (into === undefined)
          return (
            this.#fileDragOwnerCurrent(owner, "fileDropTarget") &&
            this.#targetRevisionAt(place) === held
          );
        const now = this.#dropOwnerInto(owner, into);
        if (now) place = { ...place, owner: now };
        return now !== null;
      },
      dropPaths: (paths, copy) => {
        if (!paths.length || !this.#hostFilesOver(place, { paths, copy })) return false;
        const owner = requireSkiaState(this.#externalDrop, "this.#externalDrop");
        const point = this.#externalPoint;
        this.#externalDrop = null;
        ++this.#externalDropRevision;
        owner.tree.events({
          type: "file-drop",
          id: owner.id,
          point,
          drop: { type: "internal", paths },
        });
        return true;
      },
      accept: () => this.#acceptFiles(place),
    };
  }

  /** The target whose files go into `into`: `owner`, or, when its view was drawn
   *  anew, the one that took its place in the same root. */
  #dropOwnerInto(owner: SkiaFileDragOwner, into: string): SkiaFileDragOwner | null {
    const { tree } = owner;
    if (this.#fileDragOwnerCurrent(owner, "fileDropTarget") && fileDropInto(owner) === into)
      return owner;
    let found: SkiaFileDragOwner | null = null;
    tree.scene.walk(({ id, state: { interactions } }) => {
      if (found || !interactions.fileDropTarget || interactions.fileDropInto !== into) return;
      const next = this.#fileDragOwner(tree, id);
      if (this.#fileDragOwnerCurrent(next, "fileDropTarget")) found = next;
    });
    return found;
  }

  /** Capture a one-shot target before asynchronous host file reads. Replaced
   * callbacks, removed roots and subsequent drag sessions invalidate delivery. */
  #acceptFiles(
    place: FileDropPlace | null,
  ): ((files: readonly ExternalDropFile[]) => boolean) | null {
    if (!this.#hostFilesOver(place, null)) return null;
    const owner = requireSkiaState(this.#externalDrop, "this.#externalDrop");
    const point = this.#externalPoint;
    const revision = this.#externalDropRevision;
    const targetRevision = this.#externalTargetRevision;
    let used = false;
    return (files) => {
      if (used) return false;
      used = true;
      if (this.#current(owner.tree)) owner.tree.flush();
      if (
        revision !== this.#externalDropRevision ||
        this.#externalDrop !== owner ||
        !this.#fileDragOwnerCurrent(owner, "fileDropTarget")
      )
        return false;
      this.#externalDrop = null;
      ++this.#externalDropRevision;
      if (!files.length) {
        owner.tree.events({ type: "file-drop-leave", id: owner.id });
        return false;
      }
      const response = owner.tree.events({
        type: "file-drop",
        targetRevision,
        id: owner.id,
        point,
        drop: { type: "external", files },
      });
      return response.type !== "ignored";
    };
  }

  constructor(
    readonly layoutProvider: SkiaLayoutProvider,
    keyboardDelivery: "direct" | "broker" = "direct",
    /** Existing presentation order, topmost first; no independent root routing state. */
    readonly fileDragRoots?: () => readonly SkiaTree[],
    /** Where a capability Skia admits but only partly realizes is reported,
     *  once per gap (a recipe painted plain, a link, a form submit). */
    degradations: SkiaDegradationSink = consoleSkiaDegradationSink,
  ) {
    this.#degradations = new SkiaDegradationReporter(degradations);
    this.inputConfig = {
      keyboardDelivery,
      tabExecutor: "shared",
      pressFocusExecutor: "shared",
      buttonExecutor: { pointer: "shared", key: "shared", programmatic: "shared" },
      checkExecutor: {
        checkbox: { pointer: "shared", key: "shared", programmatic: "shared" },
        radio: { pointer: "shared", key: "shared", programmatic: "shared", arrows: "shared" },
      },
      sliderExecutor: { pointer: "shared", key: "shared" },
      editingExecutor: "shared",
      scrollExecutor: { wheel: "shared", key: "shared", reveal: "shared" },
    };
  }

  [RENDERER_SNAPSHOT_ADMISSION](request: RendererSnapshotAdmission<SkiaTarget, SkiaTree>): void {
    requireSkiaSnapshots(
      request.type === "initial-snapshot" ? [request.root] : request.subtrees,
      request.type === "initial-snapshot" ? "initial-snapshot" : "inserted-subtree",
      request.target.videoMedia?.available() === true,
    );
  }

  tree(id: WidgetId): SkiaTree {
    const tree = this.#trees.get(id);
    if (!tree) throw new Error(`No Skia tree mounted for ${String(id)}`);
    return tree;
  }
  mount(
    root: RenderSnapshot,
    target: SkiaTarget,
    events: WidgetEventSink,
    inputs: WidgetHostInputSink,
  ): SkiaTree {
    requireSkiaSnapshots([root], "initial-snapshot", target.videoMedia?.available() === true);
    if (!Number.isFinite(target.scale) || target.scale <= 0)
      throw new Error("Surface scale must be positive");
    if (target.left !== undefined && !Number.isFinite(target.left))
      throw new Error("Surface left must be finite");
    if (target.top !== undefined && !Number.isFinite(target.top))
      throw new Error("Surface top must be finite");
    const admittedRoot = copyWindowFramePaperSnapshot(root);
    validateWindowFrameSnapshotGeometry(admittedRoot);
    validateSkiaWindowPaperScope(admittedRoot, admittedRoot.id);
    validateGridAutoFillSnapshot(admittedRoot);
    if (this.#trees.has(root.id)) throw new Error("Root is already mounted");
    const progressStart = admitProgress(target, [admittedRoot]);
    const tree = new SkiaTree(
      this.layoutProvider,
      admittedRoot,
      target,
      events,
      inputs,
      progressStart,
      this.#videos,
    );
    tree.painter.paintMirror = (canvas, id, rect) => {
      this.#paintMirror(tree, canvas, id, rect);
    };
    tree.painter.vectorTextFailed = (id) => {
      this.#degradations.report([skiaPaintDegradation(id, "vector-canvas", "vector-text")]);
    };
    tree.painter.textShadowFailed = (id, error) => {
      this.#degradations.report([
        skiaPaintDegradation(id, tree.scene.get(id).kind, "text-shadow", error.message),
      ]);
    };
    this.#trees.set(admittedRoot.id, tree);
    setFramePatchDrainCapable(admittedRoot.id, true);
    this.#presentationResumes.set(
      tree,
      onWindowPresentationResumed(admittedRoot.id, () => {
        if (!tree.stopped) tree.target.invalidate?.();
      }),
    );
    try {
      tree.syncImages();
      return tree;
    } catch (error) {
      this.unmount(tree);
      throw error;
    }
  }

  /**
   * Applies a batch of patches to a tree. Answers whether the batch changed
   * anything the renderer draws or lays out. A batch that re-sends the values
   * a node already holds is not a change: the host schedules no frame for it
   * (an app that re-sends an unchanged value once a second is legal, and must
   * not cost a frame each time). Any doubt answers true: a missed frame is a
   * visual bug, an extra frame is only cost.
   */
  apply(tree: SkiaTree, patches: readonly RenderPatch[]): boolean {
    noteTurn("apply.patches", patches.length);
    return timeTurn("apply", () => this.#apply(tree, patches));
  }

  #apply(tree: SkiaTree, patches: readonly RenderPatch[]): boolean {
    if (tree.stopped) throw new Error("Skia tree is unmounted");
    const debug = applyDebugEnabled();
    const started = debug ? performance.now() : 0;
    // A children patch re-sends every child its parent keeps. One the scene
    // was last realized from, object for object, and still shows is as this
    // tree admitted it: nothing below is asked of it again (a windowed grid
    // keeps hundreds of tiles each time a row turns over).
    const attachedNow = new Map<WidgetId, boolean>();
    const attached = (id: WidgetId): boolean => {
      const cached = attachedNow.get(id);
      if (cached !== undefined) return cached;
      const parent = tree.scene.has(id) ? tree.scene.get(id).parent : null;
      const answer = id === tree.scene.rootId || (parent !== null && attached(parent));
      attachedNow.set(id, answer);
      return answer;
    };
    // Kept means in place through the whole batch: under the same parent,
    // which no other patch of the batch gives children, and not let go of.
    const kept = new Set<RenderSnapshot>();
    const childPatches = new Map<WidgetId, number>();
    const letGo = new Set<WidgetId>();
    for (const patch of patches)
      if (patch.type === "children")
        childPatches.set(patch.id, (childPatches.get(patch.id) ?? 0) + 1);
      else if (patch.type === "release" || patch.type === "dispose") letGo.add(patch.id);
    for (const patch of patches)
      if (patch.type === "children" && childPatches.get(patch.id) === 1)
        for (const child of patch.children)
          if (
            tree.scene.holds(child) &&
            tree.scene.get(child.id).parent === patch.id &&
            !letGo.has(child.id) &&
            attached(child.id)
          )
            kept.add(child);
    const arriving = (patch: Extract<RenderPatch, { type: "children" }>) =>
      kept.size ? patch.children.filter((child) => !kept.has(child)) : patch.children;
    const inserted = patches.flatMap((patch) => (patch.type === "children" ? arriving(patch) : []));
    requireSkiaSnapshots(
      inserted,
      "inserted-subtree",
      tree.target.videoMedia?.available() === true,
    );
    // Ids a `preserve` release takes out of this tree: another root may adopt them.
    const preserved = new Set<WidgetId>();
    const collectPreserved = (id: WidgetId): void => {
      if (!tree.scene.has(id)) return;
      preserved.add(id);
      for (const child of tree.scene.get(id).children) collectPreserved(child);
    };
    for (const patch of patches) if (patch.type === "release") collectPreserved(patch.id);
    // A children patch can attach a previously detached subtree. The scene
    // change log names its root, but descendants' image, mask and media
    // leases were released while it was away from this window.
    const reattached = new Set<WidgetId>();
    const findReattached = (snapshot: RenderSnapshot): void => {
      if (!attached(snapshot.id)) {
        reattached.add(snapshot.id);
        return;
      }
      for (const child of snapshot.children) findReattached(child);
    };
    for (const snapshot of inserted) findReattached(snapshot);
    patches = patches.map((patch): RenderPatch => {
      if (patch.type === "children")
        return {
          ...patch,
          children: patch.children.map((child) =>
            kept.has(child) ? child : copyWindowFramePaperSnapshot(child),
          ),
        };
      if (patch.type === "content" && "windowPaper" in patch.changes) {
        const { windowPaper, ...changes } = patch.changes;
        return {
          ...patch,
          changes: {
            ...changes,
            windowPaper:
              windowPaper === undefined ? undefined : copyWindowFramePaperAppearance(windowPaper),
          },
        };
      }
      return patch;
    });
    const paperAppearanceChanged = patches.some(
      (patch) => patch.type === "content" && "windowPaper" in patch.changes,
    );
    const futureKinds = new Map<WidgetId, WidgetKind>();
    const futureKind = (id: WidgetId) =>
      futureKinds.get(id) ?? (tree.scene.has(id) ? tree.scene.get(id).kind : undefined);
    const collectKinds = (snapshot: RenderSnapshot): void => {
      futureKinds.set(snapshot.id, snapshot.kind);
      for (const child of snapshot.children) collectKinds(child);
    };
    for (const patch of patches)
      if (patch.type === "children") for (const child of arriving(patch)) collectKinds(child);
    for (const patch of patches) {
      if (
        patch.type === "content" &&
        tree.scene.has(patch.id) &&
        ("canvasSurface" in patch.changes ||
          "canvasScene" in patch.changes ||
          "codeEditor" in patch.changes)
      ) {
        const node = tree.scene.get(patch.id);
        if (node.kind === "canvas" || node.kind === "code-editor")
          requireSkiaSnapshots(
            [
              {
                id: node.id,
                kind: node.kind,
                state: { ...node.state, content: { ...node.state.content, ...patch.changes } },
                children: [],
              },
            ],
            "inserted-subtree",
          );
      }
      if (patch.type === "layout") validateGridAutoFillLayoutInput(patch.changes);
      if (patch.type === "children")
        for (const child of arriving(patch)) {
          validateGridAutoFillSnapshot(child);
          validateSkiaWindowPaperScope(child, tree.scene.rootId);
        }
      if (patch.type === "content" && "windowPaper" in patch.changes) {
        if (futureKind(patch.id) !== "application-window")
          throw new Error("window paper appearance requires an application-window");
        if (patch.id !== tree.scene.rootId)
          throw new Error("Skia window paper appearance is supported only on the tree root");
      }
    }
    for (const snapshot of inserted) validateWindowFrameSnapshotGeometry(snapshot);
    const insertedStart = admitProgress(tree.target, inserted);
    const insertedReducedMotion =
      insertedStart === undefined ? undefined : tree.target.reducedMotion;
    const kinds = new Map<WidgetId, WidgetKind>();
    const kindOf = (id: WidgetId) =>
      kinds.get(id) ?? (tree.scene.has(id) ? tree.scene.get(id).kind : undefined);
    const acceptedState = (id: WidgetId) =>
      tree.scene.has(id) && isCheckKind(tree.scene.get(id).kind)
        ? tree.scene.get(id).state
        : undefined;
    const staged: RenderPatch[] = [];
    for (const patch of patches) {
      if (patch.type === "children") {
        const children = patch.children.map((child) => {
          if (kept.has(child)) return child;
          const collect = (snapshot: RenderSnapshot): void => {
            kinds.set(snapshot.id, snapshot.kind);
            for (const nested of snapshot.children) collect(nested);
          };
          collect(child);
          return stageCheckSnapshot(child, acceptedState);
        });
        staged.push({ ...patch, children });
        continue;
      }
      if (patch.type === "control" && isCheckKind(kindOf(patch.id))) {
        const { checked: _checked, group: _group, ...changes } = patch.changes;
        if (Object.keys(changes).length) staged.push({ ...patch, changes });
        continue;
      }
      if (patch.type === "semantics" && isCheckKind(kindOf(patch.id))) {
        const { checked: _checked, ...changes } = patch.changes;
        if (Object.keys(changes).length) staged.push({ ...patch, changes });
        continue;
      }
      staged.push(patch);
    }
    const sliderStaging = this.prepareSliderPatchStaging(tree, staged);
    // Check and Slider values are not applied by the scene: staging holds them
    // back as a projection the next paint accepts. Any patch the staging kept
    // out of the scene (or rewrote) is therefore a change the scene revision
    // cannot see.
    const stagedPatches = new Set<RenderPatch>(sliderStaging.patches);
    const projected = patches.some((patch) => !stagedPatches.has(patch));
    // An empty `changes` object is a deliberate poke (an editing session with
    // no scene state asks for a repaint): the scene sees no change, but it is
    // one.
    const poked = patches.some(
      (patch) =>
        patch.type !== "children" &&
        patch.type !== "release" &&
        patch.type !== "dispose" &&
        Object.keys(patch.changes).length === 0,
    );
    const interaction = [tree.focus, tree.pressed, tree.keyPressed];
    type ProgressObservation = {
      readonly path: readonly WidgetId[];
      readonly progress: number | null | undefined;
      readonly layoutHidden: boolean;
    };
    // The Progress widgets this batch can touch: those in the scene now, and
    // any a children patch inserts. Each observation walks up from them, not
    // down the whole scene: observing once per patch was a scene walk per
    // patch, quadratic in a filter that disposes thousands of nodes (#2014).
    const progressIds = tree.progressIds;
    const collectProgress = (snapshot: RenderSnapshot): void => {
      if (snapshot.kind === "progress") progressIds.add(snapshot.id);
      for (const child of snapshot.children) collectProgress(child);
    };
    for (const snapshot of inserted) collectProgress(snapshot);
    const observeProgress = (): Map<WidgetId, ProgressObservation> => {
      const result = new Map<WidgetId, ProgressObservation>();
      for (const id of progressIds) {
        if (!tree.scene.has(id)) continue;
        const path: WidgetId[] = [];
        let hidden = false;
        for (let current: WidgetId | null = id; current !== null; ) {
          const node = tree.scene.get(current);
          path.push(current);
          if (node.state.layout.hidden === true) hidden = true;
          current = node.parent;
        }
        // Attached only: a released subtree is not shown.
        if (path[path.length - 1] !== tree.scene.rootId) continue;
        path.reverse();
        result.set(id, {
          path,
          progress: tree.scene.get(id).state.control.progress,
          layoutHidden: hidden,
        });
      }
      return result;
    };
    let progressBefore = observeProgress();
    const beforeRevision = tree.scene.revision;
    const progressRelevant = (patch: RenderPatch): boolean =>
      patch.type === "children" ||
      patch.type === "release" ||
      patch.type === "dispose" ||
      (patch.type === "control" && "progress" in patch.changes) ||
      (patch.type === "layout" && "hidden" in patch.changes);
    if (
      (progressBefore.size === 0 && insertedStart === undefined) ||
      !sliderStaging.patches.some(progressRelevant)
    ) {
      timeTurn("apply.scene", () => {
        tree.scene.apply(sliderStaging.patches);
      });
    } else {
      const needsFreshStart =
        insertedStart !== undefined ||
        sliderStaging.patches.some(
          (patch) =>
            (patch.type === "control" &&
              "progress" in patch.changes &&
              patch.changes.progress == null) ||
            (patch.type === "layout" && "hidden" in patch.changes && patch.changes.hidden !== true),
        );
      const progressStart =
        insertedStart ?? (needsFreshStart ? sampleProgressClock(tree.target) : undefined);
      for (const patch of sliderStaging.patches) {
        const relevant = progressRelevant(patch);
        tree.scene.apply([patch]);
        if (!relevant) continue;
        const progressAfter = observeProgress();
        if (tree.progressReducedMotion === undefined && progressAfter.size > 0)
          tree.progressReducedMotion = insertedReducedMotion;
        for (const id of progressBefore.keys())
          if (!progressAfter.has(id)) tree.progressStarts.delete(id);
        for (const [id, after] of progressAfter) {
          const before = progressBefore.get(id);
          const fresh =
            !before ||
            before.path.length !== after.path.length ||
            before.path.some((part, index) => part !== after.path[index]);
          if (after.layoutHidden || after.progress != null) tree.progressStarts.delete(id);
          else if (
            progressStart !== undefined &&
            (fresh || before.layoutHidden || before.progress != null)
          )
            tree.progressStarts.set(id, progressStart);
        }
        progressBefore = progressAfter;
      }
    }
    for (const id of progressIds) if (!tree.scene.has(id)) progressIds.delete(id);
    sliderStaging.complete();
    const sceneChanged = tree.scene.revision !== beforeRevision;
    tree.widgetMotion.prune((id) => attachedSceneNode(tree, id) !== undefined);
    this.#handOffCanvases(tree, preserved, (id) => attachedSceneNode(tree, id) !== undefined);
    this.#adoptCanvases(tree, inserted);
    tree.syncCanvasSurfaces();
    if (!tree.scene.has(tree.scene.rootId)) return true;
    if (treeStopped(tree)) return true;
    const logged = tree.scene.changesSince(beforeRevision);
    const changed = logged ? new Set(logged) : null;
    if (changed && reattached.size) {
      const visited = new Set<WidgetId>();
      const include = (id: WidgetId): void => {
        if (!tree.scene.has(id) || visited.has(id)) return;
        visited.add(id);
        changed.add(id);
        for (const child of tree.scene.get(id).children) include(child);
      };
      for (const id of reattached) include(id);
    }
    timeTurn("apply.images", () => {
      tree.syncImages(changed);
    });
    if (debug)
      console.info(
        `[skia-apply] window #${String(tree.scene.rootId)}: ${String(patches.length)} patches, ` +
          `${String(changed?.size ?? "full")}/${String(tree.scene.size)} touched, ` +
          `${(performance.now() - started).toFixed(1)} ms through resource sync`,
      );
    timeTurn("apply.scroll", () => {
      tree.reconcileScrollOffsets();
    });
    if (treeStopped(tree)) return true;
    timeTurn("apply.input", () => {
      this.#reconcileInput(tree);
    });
    this.#reconcileFileDrag(tree, patches);
    if (paperAppearanceChanged && !treeStopped(tree)) tree.invalidate();
    return (
      sceneChanged ||
      projected ||
      poked ||
      paperAppearanceChanged ||
      treeStopped(tree) ||
      // A guard: reconciliation moves these only after a scene change, so
      // `sceneChanged` already covers it.
      tree.focus !== interaction[0] ||
      tree.pressed !== interaction[1] ||
      tree.keyPressed !== interaction[2]
    );
  }

  /** Worker and stream canvases a `preserve` release took out of `tree` wait
   *  one microtask for another root to adopt them, then close. */
  #handOffCanvases(
    tree: SkiaTree,
    preserved: ReadonlySet<WidgetId>,
    attached: (id: WidgetId) => boolean,
  ): void {
    for (const id of preserved) {
      if (attached(id)) continue;
      const worker = tree.workerCanvases.get(id);
      const drawing = tree.drawingCanvases.get(id);
      if (!worker && !drawing) continue;
      tree.workerCanvases.delete(id);
      tree.drawingCanvases.delete(id);
      this.#parkCanvas(id, worker, drawing);
    }
  }

  /** Hold a canvas's worker or stream state for one microtask, for a root
   *  that takes the canvas in the same turn; close it if none does. */
  #parkCanvas(
    id: WidgetId,
    worker: SkiaWorkerCanvas | undefined,
    drawing: SkiaDrawingCanvas | undefined,
  ): void {
    this.#releasedCanvases.set(id, {
      ...(worker ? { worker } : {}),
      ...(drawing ? { drawing } : {}),
    });
    queueMicrotask(() => {
      const released = this.#releasedCanvases.get(id);
      if (!released) return;
      this.#releasedCanvases.delete(id);
      if (released.worker) closeWorkerCanvas(released.worker);
      released.drawing?.image?.delete();
      released.drawing?.surface?.dispose();
    });
  }

  /** A worker or stream Canvas inserted into `tree` keeps the surface it had
   *  in another root: the one a release handed off, or (when the new root
   *  flushes before the old one) the one the old root still holds. */
  #adoptCanvases(tree: SkiaTree, inserted: readonly RenderSnapshot[]): void {
    const ids: WidgetId[] = [];
    const collect = (snapshot: RenderSnapshot): void => {
      if (snapshot.kind === "canvas") ids.push(snapshot.id);
      for (const child of snapshot.children) collect(child);
    };
    for (const snapshot of inserted) collect(snapshot);
    for (const id of ids) {
      if (tree.workerCanvases.has(id) || tree.drawingCanvases.has(id)) continue;
      const node = attachedSceneNode(tree, id);
      if (node?.kind !== "canvas" || node.state.content.canvasSurface?.profile !== "worker")
        continue;
      let worker: SkiaWorkerCanvas | undefined;
      let drawing: SkiaDrawingCanvas | undefined;
      const released = this.#releasedCanvases.get(id);
      if (released) {
        this.#releasedCanvases.delete(id);
        ({ worker, drawing } = released);
      } else {
        for (const other of this.#trees.values()) {
          if (other === tree || other.stopped) continue;
          worker = other.workerCanvases.get(id);
          drawing = other.drawingCanvases.get(id);
          if (!worker && !drawing) continue;
          other.workerCanvases.delete(id);
          other.drawingCanvases.delete(id);
          break;
        }
      }
      if (worker) {
        worker.owner = tree;
        tree.workerCanvases.set(id, worker);
      }
      if (drawing) {
        // Its replay surface was made from the old root's target: start a new one,
        // which has nothing on it yet, so that the next picture is drawn whole.
        drawing.surface?.dispose();
        drawing.surface = null;
        drawing.stale = null;
        tree.drawingCanvases.set(id, drawing);
      }
      if (worker || drawing) tree.target.invalidate?.();
    }
  }

  observeProgressMotion(tree: SkiaTree, reduced?: boolean): void {
    if (
      tree.stopped ||
      this.#trees.get(tree.scene.rootId) !== tree ||
      tree.progressReducedMotion === undefined
    )
      return;
    reduced ??= tree.target.reducedMotion;
    if (typeof reduced !== "boolean") {
      throw new Error("Skia Progress requires a host reduced-motion preference");
    }
    const before = tree.progressReducedMotion;
    const start = before && !reduced && tree.visible ? sampleProgressClock(tree.target) : null;
    tree.progressReducedMotion = reduced;
    if (start === null) return;
    const visit = (id: WidgetId, ancestorHidden: boolean): void => {
      if (!tree.scene.has(id)) return;
      const node = tree.scene.get(id);
      const hidden = ancestorHidden || node.state.layout.hidden === true;
      if (node.kind === "progress" && node.state.control.progress == null && !hidden)
        tree.progressStarts.set(id, start);
      for (const child of node.children) visit(child, hidden);
    };
    visit(tree.scene.rootId, false);
  }

  /** Preserve accepted Slider projections while ordinary structural and
   * presentation patches apply. The caller completes staging only after the
   * scene update succeeds. */
  prepareSliderPatchStaging(tree: SkiaTree, patches: readonly RenderPatch[]) {
    if (tree.stopped) throw new Error("Skia tree is unmounted");
    const kinds = new Map<WidgetId, WidgetKind>();
    const kindOf = (id: WidgetId) =>
      kinds.get(id) ?? (tree.scene.has(id) ? tree.scene.get(id).kind : undefined);
    const acceptedState = (id: WidgetId) => {
      const node = attachedSceneNode(tree, id);
      const ledger = tree.sliderProjections.get(id);
      return node?.kind === "slider" && ledger && ledger.accepted > 0 ? node.state : undefined;
    };
    const fresh = new Set<WidgetId>();
    const staged: RenderPatch[] = [];
    for (const patch of patches) {
      if (patch.type === "children") {
        const children = patch.children.map((child) => {
          // The scene's own subtree, object for object: no slider is in it
          // (a staged slider is never the object the widget sent).
          if (tree.scene.holds(child)) return child;
          const collect = (snapshot: RenderSnapshot): void => {
            kinds.set(snapshot.id, snapshot.kind);
            for (const nested of snapshot.children) collect(nested);
          };
          collect(child);
          return stageSliderSnapshot(child, acceptedState, fresh);
        });
        staged.push({ ...patch, children });
        continue;
      }
      if (patch.type === "control" && kindOf(patch.id) === "slider") {
        const { value: _value, min: _min, max: _max, step: _step, ...changes } = patch.changes;
        if (Object.keys(changes).length) staged.push({ ...patch, changes });
        continue;
      }
      if (patch.type === "semantics" && kindOf(patch.id) === "slider") {
        const {
          valueNow: _valueNow,
          valueMin: _valueMin,
          valueMax: _valueMax,
          ...changes
        } = patch.changes;
        if (Object.keys(changes).length) staged.push({ ...patch, changes });
        continue;
      }
      staged.push(patch);
    }
    let completed = false;
    return {
      patches: staged as readonly RenderPatch[],
      complete: () => {
        if (completed) throw new Error("Slider patch staging is already complete");
        completed = true;
        const attached = (id: WidgetId) => attachedSceneNode(tree, id) !== undefined;
        for (const id of tree.sliderProjections.keys())
          if (!attached(id)) tree.sliderProjections.delete(id);
        for (const id of tree.pendingSliderProjections)
          if (!attached(id)) tree.pendingSliderProjections.delete(id);
        for (const id of fresh) if (attached(id)) tree.pendingSliderProjections.add(id);
      },
    };
  }

  #paintMirror(owner: SkiaTree, canvas: SkiaCanvas, id: WidgetId, rect: Rect): void {
    const source = owner.windowMirrors.get(id);
    if (!source || source.stopped || this.#trees.get(source.scene.rootId) !== source) return;
    source.flush();
    if (!this.#current(source) || !this.#current(owner) || owner.windowMirrors.get(id) !== source)
      return;
    const bounds = source.layout.get(source.scene.rootId).rect;
    if (!(bounds.width > 0 && bounds.height > 0 && rect.width > 0 && rect.height > 0)) return;
    this.#presented?.add(source);
    // A preview's cost is its source window's content.
    const budget = windowBudget();
    const charge = budget.begin(source.scene.rootId, "paint");
    try {
      this.#paintInto(source, canvas, rect);
    } finally {
      budget.end(charge);
    }
  }

  #paintInto(source: SkiaTree, canvas: SkiaCanvas, rect: Rect): void {
    const bounds = source.layout.get(source.scene.rootId).rect;
    canvas.save();
    try {
      canvas.clipRect(
        source.target.kit.LTRBRect(rect.left, rect.top, rect.right, rect.bottom),
        source.target.kit.ClipOp.Intersect,
        false,
      );
      canvas.translate(rect.left, rect.top);
      canvas.scale(rect.width / bounds.width, rect.height / bounds.height);
      canvas.translate(-bounds.left, -bounds.top);
      source.painter.paint(
        canvas,
        source.scene,
        source.layout,
        source.pendingSliderProjections,
        source.progressStarts,
      );
    } finally {
      canvas.restore();
    }
  }

  /** The roots someone watches outside the desktop (a window shared in a
   *  call), and the canvases their last picture showed. */
  readonly #watched = new Map<SkiaTree, Set<WidgetId>>();

  /** Until released, root `id` counts as presented in every frame, covered
   *  or hidden as it may be: its programs go on drawing. */
  watchRoot(id: WidgetId): () => void {
    const tree = this.tree(id);
    this.#watched.set(tree, new Set());
    return () => {
      this.#watched.delete(tree);
    };
  }

  /** The size of root `id`, CSS px; null when it is gone. */
  rootSize(id: WidgetId): { readonly width: number; readonly height: number } | null {
    const tree = this.#trees.get(id);
    if (!tree || tree.stopped || !tree.layout.has(id)) return null;
    const { width, height } = tree.layout.get(id).rect;
    return width > 0 && height > 0 ? { width, height } : null;
  }

  /** Draws root `id` as it is now, whole and by itself, over `width` by
   *  `height` of `canvas`. Between frames only (a `postDraw`). */
  paintRoot(id: WidgetId, canvas: SkiaCanvas, width: number, height: number): boolean {
    const tree = this.#trees.get(id);
    if (!tree || !this.rootSize(id)) return false;
    tree.flush();
    if (!this.#current(tree)) return false;
    this.#paintInto(tree, canvas, { left: 0, top: 0, right: width, bottom: height, width, height });
    const watched = this.#watched.get(tree);
    if (watched) {
      watched.clear();
      for (const each of tree.presentedCanvases) watched.add(each);
    }
    return true;
  }

  /** Animated minimized content remains live only while a visible mirror owns it. */
  get mirrorsAnimating(): boolean {
    return [...this.#trees.values()].some(
      (tree) =>
        !tree.stopped &&
        tree.visible &&
        [...tree.windowMirrors.values()].some(
          (source) => !source.stopped && (source.painter.animating || source.motionActive),
        ),
    );
  }

  /** Compose one root on its own surface, in full; false when it was not
   *  drawn (see `drawSurface`). */
  draw(tree: SkiaTree): boolean {
    return this.drawSurface(tree.target, [tree]).drawn;
  }

  /** A window, cut at its roll-up edge while one runs: the expanded picture
   *  above the edge, then the picture's own bottom (the body's rule and the
   *  frame's drop shadow) moved up to it. Both halves replay the one cached
   *  picture, so a moving edge records nothing. */
  #paintShaded(tree: SkiaTree, canvas: SkiaCanvas, fullVisibility: boolean): void {
    const geometry = tree.shadeCut();
    if (geometry === null) {
      tree.blit(canvas, fullVisibility);
      return;
    }
    const { kit } = tree.target;
    const { cut, shift } = geometry;
    const far = 1e6;
    canvas.save();
    try {
      canvas.clipRect(kit.LTRBRect(-far, -far, far, cut), kit.ClipOp.Intersect, false);
      tree.blit(canvas, fullVisibility);
    } finally {
      canvas.restore();
    }
    canvas.save();
    try {
      canvas.clipRect(kit.LTRBRect(-far, cut, far, far), kit.ClipOp.Intersect, false);
      canvas.translate(0, shift);
      tree.blit(canvas, fullVisibility);
    } finally {
      canvas.restore();
    }
  }

  /** The observation step a frame is running, for `[skia-frame]` logs. */
  #observing: string | null = null;

  /** The last frame drawn on each surface: the base of the next frame's
   *  output damage. A surface it does not know (new, or whose last frame
   *  was not presented) composes in full. */
  readonly #surfaces = new WeakMap<object, SurfaceRecord>();

  /** Compose roots back-to-front onto one surface and flush it once.
   *
   *  With `frame.bufferAge` 1 the surface still holds the last frame this
   *  renderer drew on it, so only the frame's output damage is recomposed,
   *  under a clip: what the roots' presentations changed since that frame,
   *  what window effects change, and last frame's debug tint. Otherwise (no
   *  `frame`: age 0) the whole surface is. `damage` is what changed, device
   *  px; a host presents exactly that.
   *
   *  `drawn` is false when observing a root ran a callback that retired or
   *  replaced one of `trees`: the caller skips presenting this frame and
   *  draws the next one with the current roots. Before anything is drawn the
   *  damage is none; after (a frame-end patch retired one) it is full, and
   *  the surface's next frame is full whatever age it is given. */
  drawSurface(
    target: Pick<SkiaTarget, "kit" | "surface" | "scale" | "palette">,
    trees: readonly SkiaTree[],
    effects?: SkiaWindowEffects,
    frame?: SurfaceFrame,
  ): SurfaceDrawResult {
    installSkiaPerformance();
    installOutputDamageDebug();
    // The paint trace's frame: causes raised before it are this frame's.
    beginPaintTraceFrame();
    try {
      if (!skiaFrameProfiler.enabled) return this.#drawSurface(target, trees, effects, frame);
      let result: SurfaceDrawResult = UNDRAWN;
      profileSkiaFrame(trees.length, () => {
        result = this.#drawSurface(target, trees, effects, frame);
        return result.drawn;
      });
      return result;
    } finally {
      endPaintTraceFrame();
    }
  }

  #drawSurface(
    target: Pick<SkiaTarget, "kit" | "surface" | "scale" | "palette">,
    trees: readonly SkiaTree[],
    effects: SkiaWindowEffects | undefined,
    frame: SurfaceFrame | undefined,
  ): SurfaceDrawResult {
    const frameStarted = performance.now();
    // A root prepared in another composition prepares again before its blit.
    const outer = openFrame;
    const outerComposition = composition;
    if (outer) outer.nested = true;
    const state = { nested: false };
    openFrame = state;
    composition = ++compositions;
    const wasComposing = composing;
    composing = true;
    try {
      return this.#composeSurface(frameStarted, target, trees, effects, frame, state);
    } finally {
      composing = wasComposing;
      openFrame = outer;
      if (outer) composition = outerComposition;
    }
  }

  #composeSurface(
    frameStarted: number,
    target: Pick<SkiaTarget, "kit" | "surface" | "scale" | "palette">,
    members: readonly SkiaTree[],
    effects: SkiaWindowEffects | undefined,
    frame: SurfaceFrame | undefined,
    state: { readonly nested: boolean },
  ): SurfaceDrawResult {
    // Reject the complete composition before any tree observation or native
    // surface access. A stopped member must not permit a partial frame.
    installPictureDebug();
    // What is composed: `members`, less any window still held back from its
    // first presentation (decided while observing, below).
    let trees = members;
    // A new generation: pictures this frame uses must not be evicted to
    // make room for another window's.
    windowPictures.beginFrame();
    maskPictures.beginFrame();
    beginMaskFrame(target.kit);
    for (const tree of trees)
      if (tree.stopped || this.#trees.get(tree.scene.rootId) !== tree)
        throw new Error("Skia tree is unmounted");
    for (const tree of trees) if (!tree.visible) tree.releasePicture();
    const current = (tree: SkiaTree) =>
      !tree.stopped && this.#trees.get(tree.scene.rootId) === tree;
    // Observation can synchronously publish semantic events. A callback may
    // dispose a root or replace the same root id; never observe or paint the
    // stale generation after that callback returns.
    const changed = (tree: SkiaTree, step: string) => {
      frameDebug("frame skipped: composition changed during observation", {
        root: tree.scene.rootId,
        step,
      });
      return UNDRAWN;
    };
    // If the worker finished before observation, use its patch in the one
    // ordinary composition. The end-of-frame read below catches later posts.
    for (const tree of trees)
      if (current(tree) && tree.visible) drainHeldWindowPatch(tree.scene.rootId);
    for (const tree of trees) if (!current(tree)) return changed(tree, "frame-start patch");
    const budget = windowBudget();
    try {
      for (const tree of trees) {
        // A prior root's observation may synchronously retire a later member.
        if (!current(tree)) return changed(tree, "before observation");
        if (
          tree.target.surface !== target.surface ||
          tree.target.kit !== target.kit ||
          tree.target.scale !== target.scale
        )
          throw new Error("Composed Skia roots must share a surface, engine, and scale");
        if (
          (windowWorkDeferred(tree.scene.rootId) || windowPresentationHeld(tree.scene.rootId)) &&
          tree.cachedPicture
        )
          continue;
        const charge = budget.begin(tree.scene.rootId, "paint");
        try {
          this.#observing = "flush";
          if (tree.motionActive) tree.flush();
          if (!current(tree)) return changed(tree, "flush");
          // Scroll handlers run here, where a callback may retire the root.
          this.#observing = "loaded images";
          tree.reconcileLoadedImages();
          if (!current(tree)) return changed(tree, "loaded images");
          this.#observing = "progress motion";
          this.observeProgressMotion(tree);
          if (!current(tree)) return changed(tree, "progress motion");
          this.#observing = "pointer presentation";
          this.#preparePointerPresentation(tree);
          if (!current(tree)) return changed(tree, "pointer presentation");
          if (tree.visible && tree.firstPaintHeld) {
            this.#observing = "first paint";
            tree.updateFirstPaintHold();
            if (!current(tree)) return changed(tree, "first paint");
          }
        } finally {
          budget.end(charge);
        }
      }
    } finally {
      this.#observing = null;
    }
    for (const tree of trees) if (!current(tree)) return changed(tree, "after observation");
    // A new window whose first frame is not complete yet stays off screen
    // (and out of window effects, whose reveal of it waits) until it is or
    // its hold's deadline passes.
    if (trees.some((tree) => tree.firstPaintHeld))
      trees = trees.filter((tree) => !tree.firstPaintHeld);
    const { kit, surface, scale, palette } = target;
    const size = { width: surface.width(), height: surface.height() };
    const debug = outputDamageDebug();
    const record = this.#surfaces.get(surface);
    const ground = frame?.seeThrough ? CLEAR : palette.background;
    const backgroundKey = `${ground.rgb.join(",")}/${String(ground.opacity)}`;
    const age = frame?.bufferAge ?? 0;
    // The plane point the surface's top-left corner shows (`SurfaceFrame`).
    const origin =
      frame?.origin && (frame.origin.left !== 0 || frame.origin.top !== 0) ? frame.origin : null;
    if (origin && effects) throw new Error("A surface with an origin takes no window effects");
    // A frame that is not this surface's next one composes in full; so does
    // one with an origin, whose damage is not in surface coordinates.
    const fullBecause = origin
      ? "origin"
      : age !== 1
        ? "age 0"
        : !record
          ? "no previous frame"
          : record.scale !== scale ||
              record.width !== size.width ||
              record.height !== size.height ||
              record.background !== backgroundKey
            ? "surface changed"
            : null;
    // Composing the roots onto the one surface — clearing it, window effects,
    // the GPU flush — belongs to no window: it is the desktop's shared work.
    // Each root's own painting nests inside and is charged to that root.
    const shared = budget.begin(null, "paint");
    const presented = new Set<SkiaTree>();
    for (const tree of this.#trees.values()) tree.presentedCanvases.clear();
    this.#presented = presented;
    // The verify oracle's own full compose: it leaves the mask atlases as
    // the frame left them, so turning the oracle on changes no later frame.
    let verifying = false;
    const paint = (
      tree: SkiaTree,
      canvas: ReturnType<typeof surface.getCanvas>,
      fullVisibility = true,
    ) => {
      if (tree.stopped || this.#trees.get(tree.scene.rootId) !== tree) return;
      presented.add(tree);
      const charge = budget.begin(tree.scene.rootId, "paint");
      canvas.save();
      try {
        canvas.scale(scale, scale);
        canvas.translate(tree.left, tree.top);
        if (verifying)
          tree.masks.cache.withoutAtlasChanges(() => {
            this.#paintShaded(tree, canvas, fullVisibility);
          });
        else this.#paintShaded(tree, canvas, fullVisibility);
      } finally {
        canvas.restore();
        budget.end(charge);
      }
    };
    // Shade damage and paint must sample the same cut, even without verify.
    // The oracle also pins every other root for its second composition.
    let pins: Array<readonly [SkiaTree, number | null]> | null = null;
    for (const tree of trees)
      if (debug.verify || tree.shade !== null)
        (pins ??= []).push([tree, tree.pinClock(tree.target.clock?.now() ?? null)]);
    try {
      for (const text of new Set(trees.map((tree) => tree.target.text))) text.beginFrame();
      const canvas = surface.getCanvas();
      /** Bring a root's image up to date off screen, charged to the root. */
      const prepare = (tree: SkiaTree) => {
        if (tree.stopped || this.#trees.get(tree.scene.rootId) !== tree) return;
        const charge = budget.begin(tree.scene.rootId, "paint");
        try {
          tree.prepare(scale, canvas);
        } finally {
          budget.end(charge);
        }
      };
      // Every shown root prepares before anything is composed, in stack
      // order. Running morphs move to this frame's geometry first, so their
      // roots prepare at it. Window effects and the frame-end drain may
      // still move a root's state; its blit then prepares it again.
      effects?.advance(trees);
      // Read once, after observation and the frame-start patches (their
      // callbacks can queue a run) and after `advance`, which moved the
      // effects to this frame and planned what they draw: bounds the CPU
      // knows (a genie's or wobble's mesh, this frame's and the last's), or
      // full. Non-empty means effects are active this frame.
      const effectsDamage = effects?.outputDamage() ?? NO_DAMAGE;
      for (const tree of trees) if (tree.visible) prepare(tree);
      // `trees` is in stack order; the diff only reads relative order.
      const stacked = () => trees.map((tree, i) => tree.presentation([0, i]));
      const shading = new Map<number, Rect | null>();
      for (const tree of trees)
        if (tree.visible && tree.shade) shading.set(tree.scene.rootId, tree.shadeDamageBand());
      const presentations = stacked();
      // Opaque regions (wlroots' per-node visible region) hold on a clipped
      // frame while the window effects are idle: a running effect draws
      // snapshots in place of live roots, where no root's region is proven.
      const occludes =
        fullBecause === null &&
        !state.nested &&
        damageIsEmpty(effectsDamage) &&
        !(effects?.animating ?? false) &&
        !opaqueRegionsDisabled();
      const lastTint: OutputDamage = record?.tint.length
        ? { kind: "rects", rects: record.tint }
        : NO_DAMAGE;
      // What changed since the last frame on this surface (device px), less
      // the tint, which is the debug view's own and is not tinted again.
      let changes: OutputDamage = FULL_DAMAGE;
      if (fullBecause === null && !state.nested) {
        // A change wholly under an opaque root above it shows nowhere.
        let css = mergeDamage(
          diffRoots(
            requireSkiaState(record, "record").presentations,
            occludes ? occludeContent(presentations) : presentations,
          ),
          effectsDamage,
        );
        // Between two rolling frames the picture above both cuts is
        // unchanged. Recompose the swept bottom band, including its shadow.
        // Entry/exit and unknown geometry keep the conservative whole root.
        for (const presentation of presentations) {
          if (
            !shading.has(presentation.id) &&
            !requireSkiaState(record, "record").shading.has(presentation.id)
          )
            continue;
          const before = requireSkiaState(record, "record").shading.get(presentation.id);
          const after = shading.get(presentation.id);
          css = mergeDamage(
            css,
            before && after && damageIsEmpty(presentation.content)
              ? rectDamage([unionRects(before, after)])
              : presentation.bounds === null
                ? FULL_DAMAGE
                : rectDamage([presentation.bounds]),
          );
        }
        changes = deviceDamage(css, scale, size);
      }
      // Composed under cheap clips (`clipRegion`): its bounding box, or
      // each rect under its own.
      let region1 = clipRegion(
        regionFor(
          unionDamage(changes, lastTint, size),
          fullBecause === null && !state.nested ? 1 : 0,
        ),
      );

      const background = this.#backgroundPaint(kit);
      background.setColor(kit.Color(...ground.rgb, ground.opacity));
      const blitted = new Set<SkiaTree>();
      /** The shown roots wholly under opaque roots above them on screen, as
       *  the last compose found them: not drawn, so not presented, and their
       *  workers' frame callbacks wait (occlusion parks them). */
      let occluded: ReadonlySet<SkiaTree> = new Set();
      /** For each shown root, the device rects of the opaque regions above
       *  it (`toDeviceInner`, so whole pixels painted opaque); `all` is every
       *  one, for the background. Only roots prepared in this composition
       *  have a region: one moved since is drawn where it went. */
      const occlusion = () => {
        const above = new Map<SkiaTree, readonly Rect[]>();
        const covered = new Set<SkiaTree>();
        const all: Rect[] = [];
        for (let i = trees.length - 1; i >= 0; i--) {
          const tree = checkedInvariant(trees[i], "required trees[i]");
          if (!tree.visible || !current(tree)) continue;
          const presentation = tree.isPrepared() ? tree.presentation([0, 0]) : null;
          if (all.length > 0) {
            above.set(tree, all.slice());
            const device = presentation?.bounds && toDevice(presentation.bounds, scale, size);
            if (device && damageIsEmpty(subtractOpaque({ kind: "rects", rects: [device] }, all)))
              covered.add(tree);
          }
          const own = presentation?.opaque && toDeviceInner(presentation.opaque, scale, size);
          if (own) all.push(own);
        }
        return { above, covered, all };
      };
      /** Draw `draw` under each of `region`'s cheap clips, or unclipped when
       *  `region` is just `whole` (nothing was subtracted from it). */
      const underEach = (region: OutputDamage, whole: Rect, draw: () => void) => {
        if (region.kind !== "rects") {
          draw();
          return;
        }
        const only =
          region.rects.length === 1
            ? checkedInvariant(region.rects[0], "required region.rects[0]")
            : null;
        if (
          only &&
          only.left === whole.left &&
          only.top === whole.top &&
          only.right === whole.right &&
          only.bottom === whole.bottom
        ) {
          draw();
          return;
        }
        const clips = clipRegion(region);
        if (clips.kind !== "rects") {
          draw();
          return;
        }
        for (const r of clips.rects) {
          canvas.save();
          try {
            canvas.clipRect(
              kit.LTRBRect(r.left, r.top, r.right, r.bottom),
              kit.ClipOp.Intersect,
              false,
            );
            draw();
          } finally {
            canvas.restore();
          }
        }
      };
      /** Compose every shown root inside `region`, device px (all of the
       *  surface for full damage), in one pass under one clip. A root wholly
       *  outside it is not drawn; it is on screen unchanged, so it still
       *  counts as presented.
       *
       *  `effects.paint` runs in every compose. A clipped compose runs it
       *  once, while the effects are idle or `advance` planned their
       *  damage bounded: such a paint draws inside that damage and moves
       *  no state (it reports `takeOverflow` when it did not), and a later
       *  compose of the frame (R2, the verify oracle) is whole and paints
       *  the same instant again. */
      const compose = (region: OutputDamage) => {
        blitted.clear();
        if (damageIsEmpty(region)) return;
        const passes: readonly (Rect | null)[] = region.kind === "rects" ? region.rects : [null];
        // Device bounds of each root, once per compose: `true` when it must
        // be drawn whatever the clip (no known extent, or its state moved
        // since its prepare, so its blit prepares again and finds its late
        // damage there).
        const placed = new Map<SkiaTree, Rect | null | true>();
        if (region.kind === "rects")
          for (const tree of trees) {
            if (!tree.visible) continue;
            const bounds = tree.isPrepared() ? tree.presentation([0, 0]).bounds : null;
            placed.set(tree, bounds === null ? true : toDevice(bounds, scale, size));
          }
        // A clipped compose draws each root only where the opaque roots above
        // it leave it showing; never the oracle's (or any full) compose,
        // which is the reference a wrong opaque claim must differ from.
        const occluding = occludes && region.kind === "rects" && !verifying ? occlusion() : null;
        occluded = occluding?.covered ?? new Set();
        let pass: Rect | null = null;
        const meets = (tree: SkiaTree) => {
          if (pass === null) return true;
          const r = pass;
          const device = placed.get(tree) ?? true;
          if (device === true) return true;
          return (
            r.left < device.right &&
            device.left < r.right &&
            r.top < device.bottom &&
            device.top < r.bottom
          );
        };
        const draw = (tree: SkiaTree, into: SkiaCanvas) => {
          // A capture's own canvas (window effects) gets every root.
          const kind =
            tree.scene.get(tree.scene.rootId).kind === "application-window"
              ? "window"
              : "displayList";
          if (into === canvas && !meets(tree)) {
            // On screen unchanged, unless opaque roots cover all of it.
            if (current(tree) && !occluded.has(tree)) presented.add(tree);
            if (undrawn && !undrawn.has(tree)) undrawn.set(tree, { kind, outcome: BLIT_SKIPPED });
            return;
          }
          const cover = into === canvas ? occluding?.above.get(tree) : undefined;
          const device = placed.get(tree);
          if (cover?.length && pass && device && device !== true) {
            const inPass: Rect = {
              left: Math.max(pass.left, device.left),
              top: Math.max(pass.top, device.top),
              right: Math.min(pass.right, device.right),
              bottom: Math.min(pass.bottom, device.bottom),
              width: 0,
              height: 0,
            };
            const whole = {
              ...inPass,
              width: inPass.right - inPass.left,
              height: inPass.bottom - inPass.top,
            };
            const showing = subtractOpaque({ kind: "rects", rects: [whole] }, cover);
            if (damageIsEmpty(showing)) {
              if (current(tree) && !occluded.has(tree)) presented.add(tree);
              // What of it the damage meets is all covered: occluded, even
              // where another pass missed it.
              undrawn?.set(tree, { kind, outcome: BLIT_OCCLUDED });
              return;
            }
            blitted.add(tree);
            // A root that paints live walks its whole tree for every clip it
            // is drawn under. The opaque roots above overdraw whatever of it
            // lies under them, so such a root takes one pass under the
            // bounding box of what shows rather than one per sub-clip.
            const box =
              tree.isPrepared() && tree.blitPlanKind() === "direct" ? damageBounds(showing) : null;
            underEach(box ? { kind: "rects", rects: [box] } : showing, whole, () => {
              paint(tree, into);
            });
            return;
          }
          if (into === canvas) blitted.add(tree);
          paint(tree, into);
        };
        /** Roots a pass did not draw, and why: recorded in the paint trace
         *  once the passes are done, for the roots no pass drew. Kept only
         *  while the trace records. */
        const undrawn = paintTraceEnabled()
          ? new Map<
              SkiaTree,
              {
                kind: "window" | "displayList";
                outcome: typeof BLIT_SKIPPED | typeof BLIT_OCCLUDED;
              }
            >()
          : null;
        for (const rect of passes) {
          pass = rect;
          canvas.save();
          try {
            if (rect === null) canvas.clear(kit.Color(...ground.rgb, ground.opacity));
            else {
              // Whole device pixels, not antialiased: the damage edges never
              // blend a fringe into the pixels kept around them.
              canvas.clipRect(
                kit.LTRBRect(rect.left, rect.top, rect.right, rect.bottom),
                kit.ClipOp.Intersect,
                false,
              );
              // Under an opaque root the background is painted over whole.
              if (occluding?.all.length) {
                const bare = subtractOpaque({ kind: "rects", rects: [rect] }, occluding.all);
                if (!damageIsEmpty(bare))
                  underEach(bare, rect, () => {
                    canvas.drawPaint(background);
                  });
              } else canvas.drawPaint(background);
            }
            // Under the clip and the background, both in surface pixels.
            if (origin) canvas.translate(-origin.left * scale, -origin.top * scale);
            if (effects)
              effects.paint(canvas, trees, scale, size.width / scale, size.height / scale, draw);
            else for (const tree of trees) if (tree.visible) draw(tree, canvas);
          } finally {
            canvas.restore();
          }
        }
        if (undrawn)
          for (const [tree, { kind, outcome }] of undrawn)
            if (!blitted.has(tree)) noteBlitSkipped(tree.scene.rootId, kind, outcome);
      };
      /** What prepares after each root's first one in this composition
       *  changed (a blit that found its root moved, the frame-end drain). */
      const takeLate = () => {
        let late: OutputDamage = NO_DAMAGE;
        for (const tree of trees)
          if (current(tree)) late = mergeDamage(late, tree.takeLateDamage());
        return late;
      };
      // The surface is about to hold part of this frame: until the frame
      // completes, nothing may diff against the last one.
      this.#surfaces.delete(surface);
      const composeStarted = performance.now();
      compose(region1);
      // A bounded effect frame that drew outside its plan, or started or
      // ended something while drawing: compose the frame whole.
      if (effects?.takeOverflow() && region1.kind !== "full") {
        if (debug.tint || debug.verify)
          console.warn("[skia-output-damage] window effects drew outside their damage");
        region1 = changes = FULL_DAMAGE;
        compose(region1);
      }
      // Not drawn, but on screen as it was: counted as presented, so its
      // worker callbacks are paid and nothing asks for another frame.
      if (damageIsEmpty(region1)) {
        occluded = occludes ? occlusion().covered : new Set();
        for (const tree of trees)
          if (tree.visible && current(tree) && !occluded.has(tree)) presented.add(tree);
      }
      const firstComposeMs = performance.now() - composeStarted;
      noteSkiaPhase("observe", frameStarted, composeStarted - frameStarted);
      noteSkiaPhase("compose", composeStarted, firstComposeMs);
      // A full first compose drew every root at the state its own blit
      // found (a blit prepares again when effects or the drain moved its
      // root): its late damage is on screen already. A clipped one may
      // have drawn a moved root only partly, so its late damage composes.
      const lateAfterFirst = takeLate();
      let late = region1.kind === "full" ? NO_DAMAGE : lateAfterFirst;
      // The state the second compose starts from: what the first drew.
      const drawnPresentations = region1.kind === "full" ? null : presentations;
      // The worker can finish while we compose other windows. A completed
      // patch in its shared mailbox can still make this same frame if it
      // fits the remaining frame budget; otherwise the port path presents
      // it. Its root prepares again, and what that changed (old and new
      // bounds included when it moved) is recomposed inside its own region.
      const drained: SkiaTree[] = [];
      const regional = damageIsEmpty(effectsDamage);
      const period =
        frame?.displayPeriodMs !== undefined &&
        Number.isFinite(frame.displayPeriodMs) &&
        frame.displayPeriodMs > 0
          ? Math.min(16.7, frame.displayPeriodMs)
          : 16.7;
      // What was presented before the drain: only taken when a drain can
      // happen (a held window), so a frame with none diffs nothing.
      let before: readonly RootPresentation[] | null = drawnPresentations;
      for (const tree of trees)
        if (current(tree) && tree.visible) {
          const estimate =
            this.#framePatchCosts.get(tree.scene.rootId) ??
            (regional ? Math.max(2, firstComposeMs * 0.4) : firstComposeMs + 3);
          if (performance.now() - frameStarted + estimate + this.#surfaceFlushCost > period)
            continue;
          if (before === null && windowPresentationHeld(tree.scene.rootId)) before = stacked();
          if (drainHeldWindowPatch(tree.scene.rootId)) drained.push(tree);
        }
      const patchStarted = performance.now();
      // A drained root's canvases sampled by the first compose: they were
      // on screen, whatever the second compose samples.
      const sampled = new Map<SkiaTree, WidgetId[]>();
      for (const tree of trees) if (!current(tree)) return this.#unpresented(tree);
      for (const tree of drained) {
        sampled.set(tree, [...tree.presentedCanvases]);
        tree.presentedCanvases.clear();
        tree.flush();
        this.#preparePointerPresentation(tree);
        if (!current(tree)) return this.#unpresented(tree);
      }
      for (const tree of trees) if (!current(tree)) return this.#unpresented(tree);
      let css: OutputDamage = late;
      // An effect that ended while it was drawn may have shown or hidden
      // roots that are none of its own (a palette, with its window).
      const turned = trees.some((tree, i) => tree.visible !== presentations[i]?.visible);
      if (drained.length || turned) {
        // A drained root, or one a drain callback moved, prepares again; a
        // root a callback hid does not.
        for (const tree of trees) if (tree.visible && !tree.isPrepared()) prepare(tree);
        late = takeLate();
        // Shown, hidden, moved or restacked meanwhile; content changes
        // are in `late`.
        const geometryOnly = (list: readonly RootPresentation[]) =>
          list.map((presentation) => ({ ...presentation, content: NO_DAMAGE }));
        css = mergeDamage(
          mergeDamage(css, late),
          diffRoots(geometryOnly(before ?? presentations), geometryOnly(stacked())),
        );
      }
      let region2 = state.nested
        ? FULL_DAMAGE
        : origin
          ? damageIsEmpty(css)
            ? NO_DAMAGE
            : FULL_DAMAGE
          : clipRegion(deviceDamage(css, scale, size));
      // While effects run (or a drain callback queued one, which starts in
      // `paint`), a second compose redraws their frame: whole, never cut
      // by a clip that would leave part of the first one's meshes or let
      // their state move only inside it.
      if (
        !damageIsEmpty(region2) &&
        effects &&
        (!damageIsEmpty(effectsDamage) || !damageIsEmpty(effects.outputDamage()))
      )
        region2 = FULL_DAMAGE;
      if (!damageIsEmpty(region2)) {
        compose(region2);
        // Blits that prepared again inside the second compose: their
        // change may lie outside it. Rare; the whole frame then.
        if (region2.kind !== "full" && (!damageIsEmpty(takeLate()) || state.nested)) {
          region2 = FULL_DAMAGE;
          compose(FULL_DAMAGE);
        }
      }
      for (const [tree, ids] of sampled) for (const id of ids) tree.presentedCanvases.add(id);
      if (drained.length) {
        const patchMs = performance.now() - patchStarted;
        noteSkiaPhase("patch", patchStarted, patchMs);
        const observed = patchMs / drained.length;
        for (const tree of drained)
          this.#framePatchCosts.set(
            tree.scene.rootId,
            Math.max(observed, this.#framePatchCosts.get(tree.scene.rootId) ?? 0),
          );
      }
      let damage = unionDamage(region1, region2, size);
      changes = unionDamage(changes, region2, size);
      let verified: "match" | "mismatch" | undefined;
      if (debug.verify && damage.kind === "rects") {
        // The oracle's whole compose draws every root, occluded ones too, and
        // samples the canvases of each one it paints live; on a match the
        // surface holds the same pixels as the frame's own compose, so the
        // frame presents what that compose did: the same roots, occluded
        // roots and sampled canvases (worker callbacks, video presentation).
        const framePresented = new Set(presented);
        const frameOccluded = occluded;
        const frameCanvases = new Map(trees.map((tree) => [tree, [...tree.presentedCanvases]]));
        verified = this.#verifyFrame(target, canvas, trees, damage, (only, clip) => {
          // The frame's own compose path, whole: the same blit plans,
          // pictures and live paints a full frame of this state draws.
          verifying = true;
          try {
            if (only === undefined) compose(FULL_DAMAGE);
            else {
              // The per-root diagnosis: the first `only` roots over the
              // background, whole (`clip` null) or under each of `clip`'s
              // rects in its own pass, as the frame's compose draws them.
              const draw = () => {
                for (const tree of only) if (tree.visible) paint(tree, canvas);
              };
              if (!clip) {
                canvas.clear(kit.Color(...ground.rgb, ground.opacity));
                draw();
              } else
                for (const r of clip) {
                  canvas.save();
                  try {
                    canvas.clipRect(
                      kit.LTRBRect(r.left, r.top, r.right, r.bottom),
                      kit.ClipOp.Intersect,
                      false,
                    );
                    canvas.drawPaint(background);
                    draw();
                  } finally {
                    canvas.restore();
                  }
                }
            }
          } finally {
            verifying = false;
          }
        })
          ? "mismatch"
          : "match";
        if (verified === "mismatch") damage = changes = FULL_DAMAGE;
        else {
          presented.clear();
          for (const tree of framePresented) presented.add(tree);
          occluded = frameOccluded;
          for (const [tree, ids] of frameCanvases) {
            tree.presentedCanvases.clear();
            for (const id of ids) tree.presentedCanvases.add(id);
          }
        }
      }
      // The debug tint: this frame's own changes (a full frame: its edges),
      // repainted by the next frame.
      let tint: readonly Rect[] = [];
      if (debug.tint && !damageIsEmpty(changes)) {
        tint = changes.kind === "full" ? surfaceEdges(size) : changes.rects;
        const wash = new kit.Paint();
        try {
          const accent = palette.accent.rgb;
          wash.setColor(kit.Color(accent[0], accent[1], accent[2], 0.3));
          for (const r of tint)
            canvas.drawRect(kit.LTRBRect(r.left, r.top, r.right, r.bottom), wash);
        } finally {
          wash.delete();
        }
      }
      if (!damageIsEmpty(damage)) {
        const flushStarted = performance.now();
        if (damage.kind === "full") surface.flush();
        else {
          const box = requireSkiaState(damageBounds(damage), "damageBounds(damage)");
          surface.flush([box.left, box.top, box.right, box.bottom]);
        }
        const flushMs = performance.now() - flushStarted;
        noteSkiaPhase("submit", flushStarted, flushMs);
        this.#surfaceFlushCost = Math.max(0.5, this.#surfaceFlushCost * 0.75 + flushMs * 0.25);
      }
      const finalShading = new Map(shading);
      // A shade queued/changed by a late callback needs a whole-root repair
      // next frame; only a cut used by this composition can be retained.
      for (const tree of trees) {
        if (!tree.visible || !tree.shade) continue;
        const band = tree.shadeDamageBand();
        if (!plainEqual(band, shading.get(tree.scene.rootId)))
          finalShading.set(tree.scene.rootId, null);
      }
      this.#surfaces.set(surface, {
        presentations: stacked(),
        tint,
        shading: finalShading,
        background: backgroundKey,
        scale,
        width: size.width,
        height: size.height,
      });
      if (debug.tint || debug.verify)
        noteOutputDamageFrame({
          age,
          damage: damage.kind === "full" ? "full" : damage.rects,
          ...(damage.kind === "full" && age === 1
            ? {
                fullBecause:
                  verified === "mismatch"
                    ? "verify mismatch"
                    : (fullBecause ?? (state.nested ? "nested composition" : "damage")),
              }
            : {}),
          ...(verified ? { verified } : {}),
          occlusion: occludes
            ? {
                opaque: trees
                  .filter((tree) => tree.visible && tree.presentation([0, 0]).opaque)
                  .map((tree) => tree.scene.rootId),
                occluded: [...occluded].map((tree) => tree.scene.rootId),
              }
            : fullBecause !== null || state.nested
              ? "full frame"
              : !damageIsEmpty(effectsDamage) || effects?.animating
                ? "window effects"
                : "switched off",
        });
      // An occluded root's canvases its prepare sampled are in its raster,
      // not on screen: their callbacks wait until it is presented again.
      for (const tree of trees) {
        const parked = this.#occludedCanvases.get(tree);
        if (presented.has(tree)) {
          if (parked) for (const id of parked) tree.presentedCanvases.add(id);
          this.#occludedCanvases.delete(tree);
        } else if (occluded.has(tree) && tree.presentedCanvases.size) {
          const ids = parked ?? new Set<WidgetId>();
          for (const id of tree.presentedCanvases) ids.add(id);
          this.#occludedCanvases.set(tree, ids);
        }
      }
      for (const [tree, ids] of this.#watched) {
        if (tree.stopped || !this.#current(tree)) continue;
        presented.add(tree);
        for (const id of ids) tree.presentedCanvases.add(id);
      }
      this.#deliverWorkerFrames(presented, trees, occluded);
      for (const tree of presented) {
        for (const id of tree.presentedCanvases) {
          const video = tree.videos.get(tree, id);
          if (!video) continue;
          const box = tree.layout.has(id) ? tree.layout.get(id).contentRect : null;
          const { scale } = tree.target;
          video.presented((box?.width ?? 0) * scale, (box?.height ?? 0) * scale);
        }
        tree.noteFirstFrame("frame");
      }
      return { drawn: true, damage };
    } finally {
      if (pins) for (const [tree, previous] of pins) tree.pinClock(previous);
      this.#presented = null;
      budget.end(shared);
    }
  }

  /** A root retired after the composition drew: the frame is not presented,
   *  and the surface holds pixels of it, so its next frame is full. */
  #unpresented(tree: SkiaTree): SurfaceDrawResult {
    frameDebug("frame skipped: composition changed during observation", {
      root: tree.scene.rootId,
      step: "frame-end patch",
    });
    // The surface's record was dropped when the compose began.
    return { drawn: false, damage: FULL_DAMAGE };
  }

  /** The Src paint a clipped compose clears its region with, one per engine;
   *  deleted by `releaseEngineObjects`. */
  readonly #backgrounds = new Map<object, SkiaPaint>();
  /** Delete the engine objects the renderer keeps across frames (the
   *  compose's background paint), when the desktop that drew with it goes.
   *  Roots are unmounted on their own; a later frame makes them again. */
  releaseEngineObjects(): void {
    const paints = [...this.#backgrounds.values()];
    this.#backgrounds.clear();
    for (const paint of paints) paint.delete();
  }
  #backgroundPaint(kit: CanvasKit): SkiaPaint {
    let paint = this.#backgrounds.get(kit);
    if (!paint) {
      paint = new kit.Paint();
      paint.setBlendMode(kit.BlendMode.Src);
      this.#backgrounds.set(kit, paint);
    }
    return paint;
  }

  /** The output-damage oracle (`yore.skia.outputDamageVerify`): read the
   *  clipped frame, compose the whole frame onto the surface through the
   *  frame's own compose path (`composeFull`), read it again and compare.
   *  The first oracle composed into a separate Premul scratch surface
   *  instead; on the CPU raster that read 2-4 levels apart from the frame's
   *  compose (129-132 mismatches per software run, none in the presented
   *  output; Task 8). On a difference, log it; the surface then already
   *  holds the full frame. True when they differed. */
  #verifyFrame(
    target: Pick<SkiaTarget, "kit" | "surface" | "scale">,
    canvas: SkiaCanvas,
    trees: readonly SkiaTree[],
    damage: OutputDamage,
    composeFull: (only?: readonly SkiaTree[], clip?: readonly Rect[] | null) => void,
  ): boolean {
    const { kit, surface, scale } = target;
    const width = surface.width(),
      height = surface.height();
    const info = {
      width,
      height,
      alphaType: kit.AlphaType.Premul,
      colorType: kit.ColorType.RGBA_8888,
      colorSpace: kit.ColorSpace.SRGB,
    };
    const ours = canvas.readPixels(0, 0, info);
    if (!ours) return false;
    composeFull();
    const theirs = canvas.readPixels(0, 0, info);
    if (!theirs || ours.length !== theirs.length) return true;
    let maximum = 0;
    let left = width,
      top = height,
      right = 0,
      bottom = 0;
    for (let i = 0; i < ours.length; i++) {
      const delta = Math.abs(
        checkedInvariant(ours[i], "required ours[i]") -
          checkedInvariant(theirs[i], "required theirs[i]"),
      );
      if (delta <= 1) continue;
      maximum = Math.max(maximum, delta);
      const pixel = i >> 2;
      const x = pixel % width,
        y = (pixel - x) / width;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, y + 1);
    }
    if (maximum === 0) return false;
    const rect = { left, top, right, bottom, width: right - left, height: bottom - top };
    const roots = trees
      .filter((tree) => {
        const bounds = tree.visible ? tree.presentation([0, 0]).bounds : null;
        const device = bounds && toDevice(bounds, scale, { width, height });
        return (
          !bounds ||
          (device !== null &&
            device.left < right &&
            left < device.right &&
            device.top < bottom &&
            top < device.bottom)
        );
      })
      .map((tree) => tree.scene.rootId);
    console.warn(
      "[skia-output-damage] mismatch",
      { rect, roots },
      `max delta ${String(maximum)}; damage ${damage.kind === "full" ? "full" : JSON.stringify(damage.rects)}`,
    );
    if (damage.kind === "rects" && outputDamageDebug().detail) {
      // The presented and the full frame over the difference itself, which
      // may lie outside the clip (damage the frame never reported:
      // `globalThis.yoreOutputDamageCrops`, the last 4).
      const crop = (data: ArrayLike<number>) => {
        const out = new Uint8ClampedArray(rect.width * rect.height * 4);
        for (let y = top; y < bottom; y++)
          for (let x = left; x < right; x++)
            for (let c = 0; c < 4; c++)
              out[((y - top) * rect.width + (x - left)) * 4 + c] =
                data[(y * width + x) * 4 + c] ?? 0;
        return out;
      };
      const store = ((globalThis as { yoreOutputDamageCrops?: unknown[] }).yoreOutputDamageCrops ??=
        []);
      store.push({
        step: "mismatch",
        rect: [left, top, right, bottom],
        full: crop(theirs),
        clipped: crop(ours),
      });
      if (store.length > 4) store.shift();
      this.#diagnoseMismatch(target, canvas, trees, damage.rects, composeFull, info);
    }
    return true;
  }

  /** The oracle's per-root diagnosis (`yore.skia.outputDamageVerifyDetail`):
   *  compose the first k shown roots in full and under the frame's clip, for
   *  each k, and log where the two first differ inside the clip, with that
   *  root's blit plan and device placement. Leaves the surface holding the
   *  full frame. */
  #diagnoseMismatch(
    target: Pick<SkiaTarget, "kit" | "surface" | "scale">,
    canvas: SkiaCanvas,
    trees: readonly SkiaTree[],
    clip: readonly Rect[],
    composeFull: (only?: readonly SkiaTree[], clip?: readonly Rect[] | null) => void,
    info: Parameters<SkiaCanvas["readPixels"]>[2],
  ): void {
    const { scale, surface } = target;
    const width = surface.width();
    const shown = trees.filter((tree) => tree.visible && !tree.stopped);
    const inside = (x: number, y: number) =>
      clip.some((r) => x >= r.left && x < r.right && y >= r.top && y < r.bottom);
    const steps: unknown[] = [];
    try {
      for (let k = 1; k <= shown.length; k++) {
        const only = shown.slice(0, k);
        composeFull(only, null);
        const full = canvas.readPixels(0, 0, info);
        composeFull(only, clip);
        const clipped = canvas.readPixels(0, 0, info);
        if (!full || !clipped) return;
        let maximum = 0,
          count = 0,
          left = Infinity,
          top = Infinity,
          right = -1,
          bottom = -1;
        for (let i = 0; i < full.length; i += 4) {
          const pixel = i >> 2;
          const x = pixel % width,
            y = (pixel - x) / width;
          if (!inside(x, y)) continue;
          let delta = 0;
          for (let c = 0; c < 4; c++)
            delta = Math.max(
              delta,
              Math.abs(
                checkedInvariant(full[i + c], "required full[i + c]") -
                  checkedInvariant(clipped[i + c], "required clipped[i + c]"),
              ),
            );
          if (delta <= 1) continue;
          count++;
          maximum = Math.max(maximum, delta);
          left = Math.min(left, x);
          top = Math.min(top, y);
          right = Math.max(right, x + 1);
          bottom = Math.max(bottom, y + 1);
        }
        const tree = checkedInvariant(shown[k - 1], "required shown[k - 1]");
        const step = {
          k,
          root: tree.scene.rootId,
          kind: tree.scene.get(tree.scene.rootId).kind,
          plan: tree.blitPlanKind(),
          device: { left: tree.left * scale, top: tree.top * scale },
          size: tree.layout.has(tree.scene.rootId) ? tree.layout.get(tree.scene.rootId).rect : null,
          paint: jsonPreview(tree.scene.get(tree.scene.rootId).state.paint, 600),
          children: tree.scene.get(tree.scene.rootId).children.map((id) => {
            const node = tree.scene.get(id);
            return {
              kind: node.kind,
              rect: tree.layout.has(id) ? tree.layout.get(id).rect : null,
              paint: jsonPreview(node.state.paint, 300),
              opacity: node.state.paint.opacity,
            };
          }),
          count,
          maximum,
          rect: count ? [left, top, right, bottom] : null,
        };
        steps.push(step);
        if (count) {
          console.warn("[skia-output-damage] first differing root", step, { clip, scale });
          // The two composes around the difference, for a closer look
          // (`globalThis.yoreOutputDamageCrops`, the last 4).
          const pad = 8;
          const cl = Math.max(0, left - pad),
            ct = Math.max(0, top - pad),
            cr = Math.min(width, right + pad),
            cb = Math.min(surface.height(), bottom + pad);
          const crop = (data: ArrayLike<number>) => {
            const out = new Uint8ClampedArray((cr - cl) * (cb - ct) * 4);
            for (let y = ct; y < cb; y++)
              for (let x = cl; x < cr; x++)
                for (let c = 0; c < 4; c++)
                  out[((y - ct) * (cr - cl) + (x - cl)) * 4 + c] = checkedInvariant(
                    data[(y * width + x) * 4 + c],
                    "required data[(y * width + x) * 4 + c]",
                  );
            return out;
          };
          const store = ((
            globalThis as { yoreOutputDamageCrops?: unknown[] }
          ).yoreOutputDamageCrops ??= []);
          store.push({ step, rect: [cl, ct, cr, cb], full: crop(full), clipped: crop(clipped) });
          if (store.length > 4) store.shift();
          break;
        }
      }
    } finally {
      composeFull();
    }
    if (!steps.some((step) => (step as { count: number }).count))
      console.warn("[skia-output-damage] no root differs alone", { steps, clip, scale });
  }

  /** Mirror sources painted during the current frame (null outside a frame). */
  #presented: Set<SkiaTree> | null = null;
  /** Canvases an occluded root's prepare sampled into its raster while no
   *  frame presented it: presented, for their frame callbacks, with the
   *  first frame that presents the root again. */
  readonly #occludedCanvases = new WeakMap<SkiaTree, Set<WidgetId>>();

  /** Frame callbacks for worker canvases this frame actually sampled.
   *  One per display frame however many commits landed in it; hidden or
   *  clipped canvases keep callbacks owed until shown again. Delivered
   *  after the frame, so a handler cannot reenter the composition. */
  #deliverWorkerFrames(
    presented: ReadonlySet<SkiaTree>,
    composed: readonly SkiaTree[],
    occluded: ReadonlySet<SkiaTree>,
  ): void {
    // A shown tree this frame did not draw (its pixels came from a window
    // effect's snapshot) still owes its worker a callback: ask for another
    // frame rather than parking a worker that is on screen. One under opaque
    // windows is not on screen: occlusion parks it, and the frame that
    // uncovers it (damage over where it shows again) presents it.
    for (const tree of composed)
      if (tree.visible && !presented.has(tree) && !occluded.has(tree) && !tree.stopped)
        for (const [, worker] of [...tree.workerCanvases, ...tree.drawingCanvases])
          if (worker.due) {
            tree.invalidate();
            break;
          }
    const due: Array<{ tree: SkiaTree; id: WidgetId }> = [];
    for (const tree of presented)
      for (const [id, worker] of [...tree.workerCanvases, ...tree.drawingCanvases])
        if (worker.due && tree.presentedCanvases.has(id)) {
          worker.due = false;
          due.push({ tree, id });
        }
    if (!due.length) return;
    queueMicrotask(() => {
      for (const { tree, id } of due)
        if (!tree.stopped && (tree.workerCanvases.has(id) || tree.drawingCanvases.has(id)))
          tree.events({ type: "canvas-worker-frame", id });
    });
  }

  // A retained node can still exist after release. Input requires an attached,
  // visible, enabled ancestry that is not inert, including when a window body
  // is collapsed. Inert matches the DOM renderer's HTMLElement.inert: the
  // subtree is skipped by hit testing (so it cannot cover widgets under it)
  // and reconciliation drops focus and pointer captures it still holds.
  #eligible(
    tree: SkiaTree,
    id: WidgetId,
    { presentation = false }: { presentation?: boolean } = {},
  ): boolean {
    if (!tree.visible || !tree.scene.has(id)) return false;
    const ancestry: WidgetId[] = [];
    let current: WidgetId | null = id;
    while (current !== null) {
      ancestry.push(current);
      current = tree.scene.get(current).parent;
    }
    // A detached subtree is not laid out: reject it before reading layout.
    if (ancestry.at(-1) !== tree.scene.rootId) return false;
    return ancestry.every((ancestor) => this.#admits(tree, ancestor, presentation));
  }

  /** The per-node half of eligibility: what excludes a node and its subtree. */
  #admits(tree: SkiaTree, id: WidgetId, presentation: boolean): boolean {
    // Hit inputs here must also invalidate hitUnchangedOutsideChanges.
    const node = tree.scene.get(id);
    // A threaded window's node with no layout yet is judged by its authored
    // state: resolution can add a `hidden` (frame chrome, a shaded body),
    // never remove one (#1974). Hidden/visibility are scroll-invariant, so
    // scrollFree avoids shifting and allocating a LaidOutNode per check.
    const item = tree.layout.has(id) ? tree.layout.scrollFree(id) : node.state;
    return !(
      item.layout.hidden ||
      item.paint.visibility === "hidden" ||
      node.state.semantics.inert === true ||
      (!presentation && node.state.control.enabled === false)
    );
  }

  /**
   * The topmost eligible widget under a tree-local point: the last one in
   * paint (pre-)order. One walk from the root carries the point down through
   * each ancestor's transform and prunes a subtree at the first ancestor that
   * rejects it (excluded, `pointerEvents: "none"`, or clipping the point
   * away), so a hit costs one visit per reachable node rather than a walk of
   * every node's ancestry.
   */
  #pointHit(tree: SkiaTree, x: number, y: number, presentation: boolean): WidgetId | null {
    // Keep every new hit input here and in #containsSelf in sync with
    // hitUnchangedOutsideChanges; its spatial reuse skips this walk.
    if (!tree.visible || !tree.scene.has(tree.scene.rootId)) return null;
    // A point in its margins is what is at the edge of its frame there.
    const margins = tree.inputMargins;
    if (margins && tree.layout.has(tree.scene.rootId)) {
      const { left, top, right, bottom } = tree.layout.get(tree.scene.rootId).rect;
      if (x < left && x >= left - margins.left) x = left;
      else if (x >= right && x < right + margins.right) x = right - 1;
      if (y < top && y >= top - margins.top) y = top;
      else if (y >= bottom && y < bottom + margins.bottom) y = bottom - 1;
    }
    // Below a rolling edge is the desktop. A body rolling up takes no input
    // from the start, as the DOM's goes inert at once.
    const shaded = tree.shadeHeight();
    if (shaded !== null && tree.layout.has(tree.scene.rootId)) {
      let edge = tree.layout.get(tree.scene.rootId).rect.top + shaded;
      const body = requireSkiaState(tree.shade, "tree.shade").rollUp
        ? attachedWindowBody(tree, tree.scene.rootId)
        : null;
      if (body && tree.layout.has(body.id))
        edge = Math.min(edge, tree.layout.get(body.id).rect.top);
      if (y >= edge) return null;
    }
    const sceneRevision = tree.scene.revision;
    const hitRevision = tree.hitRevision;
    const layoutObject = tree.layout;
    const prior = this.#pointHitCache.get(tree);
    const samePoint =
      prior && prior.x === x && prior.y === y && prior.layoutObject === layoutObject;
    const sameRevision = samePoint && prior.scene === sceneRevision && prior.layout === hitRevision;
    const spatialReuse =
      samePoint &&
      !sameRevision &&
      tree.hitUnchangedOutsideChanges(prior.scene, prior.layout, x, y);
    if (sameRevision || spatialReuse) {
      prior.scene = sceneRevision;
      prior.layout = hitRevision;
      noteHitReuse(spatialReuse);
      return presentation ? prior.presentation : prior.input;
    }
    const timed = hitDebugEnabled();
    const started = timed ? performance.now() : 0;
    let visited = 0;
    let inputHit: WidgetId | null = null;
    let presentationHit: WidgetId | null = null;
    const hitExtents = tree.hitExtents();
    const hitIndex = tree.hitIndex();
    const scrollOffsets = tree.layout.scrollOffsets;
    const visit = (
      id: WidgetId,
      point: { x: number; y: number },
      blocked: boolean,
      inputBlocked: boolean,
      shiftX: number,
      shiftY: number,
      transformed: boolean,
    ) => {
      if (timed) visited++;
      // Not laid out yet (a threaded window): not drawn, so not hit.
      if (!tree.layout.has(id)) return;
      const free = tree.layout.scrollFree(id);
      if (free.layout.hidden || free.paint.visibility === "hidden") return;
      const node = tree.scene.get(id);
      if (node.state.semantics.inert === true) return;
      // Nothing under a node whose bound misses the point can be hit: a
      // windowed grid's walk visits the tiles, not everything inside them.
      // A bound exists only outside any transform, so the scroll-free point
      // here is in the same coordinates as the scroll-free bound.
      const ux = point.x - shiftX;
      const uy = point.y - shiftY;
      if (!transformed && hitExtents !== null) {
        const bound = hitExtents.get(id);
        if (bound && (ux < bound.left || ux >= bound.right || uy < bound.top || uy >= bound.bottom))
          return;
      }
      const cannotInput = inputBlocked || node.state.control.enabled === false;
      // CSS pointer-events is inherited, but a descendant may opt back in.
      // A full-screen pass-through Surface with a small interactive Canvas
      // must not intercept input outside that Canvas.
      const pointerBlocked =
        free.paint.pointerEvents === "none"
          ? true
          : free.paint.pointerEvents === "auto"
            ? false
            : blocked;
      const parent = node.parent === null ? undefined : tree.scene.get(node.parent);
      const frameBody =
        node.kind === "window-body" &&
        parent?.kind === "application-window" &&
        parent.children.filter((child) => tree.scene.get(child).kind === "window-body").length ===
          1;
      if (frameBody) {
        const viewport = tree.layout.windowBodyViewport(id);
        if (
          point.x < viewport.left ||
          point.x >= viewport.right ||
          point.y < viewport.top ||
          point.y >= viewport.bottom
        )
          return;
      }
      const identity = !transformed && isIdentityTransform(free.transform);
      // As the hit itself: inside its own border box (a window body: its
      // viewport, untransformed).
      if (!pointerBlocked) {
        let hitSelf: boolean;
        if (frameBody) hitSelf = true;
        else if (identity && node.kind !== "window-body") {
          const rect = free.rect;
          hitSelf =
            ux >= rect.left &&
            ux < rect.right &&
            uy >= rect.top &&
            uy < rect.bottom &&
            (!free.paint.radius ||
              roundedBoxContains(roundedBox(rect, free.paint, "border"), { x: ux, y: uy }));
        } else {
          hitSelf = this.#containsSelf(tree, node, tree.layout.get(id), point);
        }
        if (hitSelf) {
          presentationHit = id;
          if (!cannotInput) inputHit = id;
        }
      }
      // As an ancestor: its transform, then its padding box where it clips.
      if (!node.children.length) return;
      const { layout } = free;
      const clipX = layout.overflowX && layout.overflowX !== "visible";
      const clipY = layout.overflowY && layout.overflowY !== "visible";
      let local: { x: number; y: number };
      let nextTransformed = transformed;
      if (identity) {
        local = point;
        if (clipX || clipY) {
          const rect = clientBoxRect(free.rect, free.paint, free.scrollbarGutter);
          if (clipX && (ux < rect.left || ux >= rect.right)) return;
          if (clipY && (uy < rect.top || uy >= rect.bottom)) return;
          if (
            clipX &&
            clipY &&
            free.paint.radius &&
            !roundedBoxContains(roundedBox(free.rect, free.paint, "padding"), { x: ux, y: uy })
          )
            return;
        }
      } else {
        const item = tree.layout.get(id);
        const inv = inverseTransformPoint(item.transform, point);
        if (!inv) return;
        local = inv;
        nextTransformed = true;
        if (clipX || clipY) {
          const rect = clientBoxRect(item.rect, item.paint, item.scrollbarGutter);
          if (clipX && (local.x < rect.left || local.x >= rect.right)) return;
          if (clipY && (local.y < rect.top || local.y >= rect.bottom)) return;
          if (
            clipX &&
            clipY &&
            item.paint.radius &&
            !roundedBoxContains(roundedBox(item.rect, item.paint, "padding"), local)
          )
            return;
        }
      }
      const ownScroll = scrollOffsets.get(id);
      const childShiftX = ownScroll ? shiftX - ownScroll.left : shiftX;
      const childShiftY = ownScroll ? shiftY - ownScroll.top : shiftY;
      const children =
        !nextTransformed && hitIndex !== null && node.children.length > 8
          ? (hitIndex.childrenAt(tree.scene, id, local.x - childShiftX, local.y - childShiftY) ??
            tree.scene.paintChildren(id))
          : tree.scene.paintChildren(id);
      for (const child of children)
        visit(child, local, pointerBlocked, cannotInput, childShiftX, childShiftY, nextTransformed);
    };
    visit(tree.scene.rootId, { x, y }, false, false, 0, 0, false);
    noteHitWalk(visited, timed ? performance.now() - started : 0);
    if (
      tree.scene.revision === sceneRevision &&
      tree.hitRevision === hitRevision &&
      tree.layout === layoutObject
    )
      this.#pointHitCache.set(tree, {
        x,
        y,
        scene: sceneRevision,
        layout: hitRevision,
        layoutObject,
        input: inputHit,
        presentation: presentationHit,
      });
    return presentation ? presentationHit : inputHit;
  }

  /** Whether a root has an eligible retained target at a desktop point. The
   * desktop router uses this after the root bounds check, so transparent
   * pass-through surfaces do not mask lower windows. */
  /** Where a root takes the pointer: its frame, and what it asked past it. */
  inputRect(tree: SkiaTree): Rect {
    const rect = tree.rect(tree.scene.rootId);
    const margins = tree.inputMargins;
    if (!margins) return rect;
    const left = rect.left - margins.left;
    const top = rect.top - margins.top;
    const right = rect.right + margins.right;
    const bottom = rect.bottom + margins.bottom;
    return { ...rect, left, top, right, bottom, width: right - left, height: bottom - top };
  }

  pointerHit(tree: SkiaTree, x: number, y: number): boolean {
    return this.#hit(tree, x, y) !== null;
  }

  /** The widget at (x, y) and what it is inside, the root first; empty for none. */
  pointerPath(tree: SkiaTree, x: number, y: number): readonly WidgetId[] {
    return this.#targetWidgets(tree, this.#hit(tree, x, y)).reverse();
  }

  #containsSelf(
    tree: SkiaTree,
    node: SceneNode,
    item: LaidOutNode,
    point: { x: number; y: number },
  ): boolean {
    // Keep hit geometry and special shapes here in sync with
    // hitUnchangedOutsideChanges before allowing spatial reuse.
    if (node.kind === "window-body") {
      const rect = tree.layout.windowBodyViewport(node.id);
      return (
        point.x >= rect.left && point.x < rect.right && point.y >= rect.top && point.y < rect.bottom
      );
    }
    const local = inverseTransformPoint(item.transform, point);
    if (!local) return false;
    const rect = item.rect;
    if (local.x < rect.left || local.x >= rect.right) return false;
    if (local.y < rect.top || local.y >= rect.bottom) return false;
    return (
      !item.paint.radius || roundedBoxContains(roundedBox(item.rect, item.paint, "border"), local)
    );
  }

  /** A rich-text projection's shapes retire with the environment's awaited
   * teardown; its shared owner is retired by the toolkit with the widget. */
  #retireRichText(tree: SkiaTree, port: SkiaRichText): void {
    const work = port.dispose();
    if (tree.target.retire) tree.target.retire(work);
    else
      void work.catch((error: unknown) => {
        console.error("[skia-rich-text] retirement failed:", error);
      });
  }

  #reconcileInput(tree: SkiaTree): void {
    tree.flush();
    for (const [id, terminal] of tree.terminals) {
      if (attachedSceneNode(tree, id)) continue;
      terminal.dispose();
      tree.terminals.delete(id);
      if (tree.terminalDrag?.id === id) tree.terminalDrag = null;
    }
    for (const [id, editor] of tree.editors) {
      if (attachedSceneNode(tree, id)) continue;
      editor.dispose();
      tree.editors.delete(id);
      if (tree.editorDrag?.id === id) tree.editorDrag = null;
    }
    for (const [pointerId, id] of tree.vectorDrags)
      if (!attachedSceneNode(tree, id)) tree.vectorDrags.delete(pointerId);
    for (const [id, port] of tree.richTexts) {
      if (attachedSceneNode(tree, id)) continue;
      tree.richTexts.delete(id);
      if (tree.richDrag?.id === id) tree.richDrag = null;
      this.#retireRichText(tree, port);
    }
    const cancelledButtons = new Set<number>();
    for (const [pointerId, tracked] of tree.buttonPointerOperations) {
      if (tree.scene.has(tracked.id) && this.#eligible(tree, tracked.id)) continue;
      const sample = tree.pointerSamples.get(pointerId);
      if (sample)
        this.#sendButtonPointer(
          tree,
          tracked.id,
          { ...sample, type: "cancel", buttons: 0, pressure: 0 },
          false,
        );
      else tree.buttonPointerOperations.delete(pointerId);
      cancelledButtons.add(pointerId);
      if (tree.stopped) return;
    }
    for (const [pointerId, tracked] of tree.checkPointerOperations) {
      if (tree.scene.has(tracked.id) && this.#eligible(tree, tracked.id)) continue;
      const sample = tree.pointerSamples.get(pointerId);
      if (sample)
        this.#sendCheckPointer(
          tree,
          tracked.id,
          { ...sample, type: "cancel", buttons: 0, pressure: 0 },
          false,
        );
      else tree.checkPointerOperations.delete(pointerId);
      cancelledButtons.add(pointerId);
      if (tree.stopped) return;
    }
    if (tree.focus !== null && !this.#eligible(tree, tree.focus)) this.#focus(tree, null);
    for (const field of ["pressed"] as const) {
      const id = tree[field];
      if (id !== null && !this.#eligible(tree, id)) tree[field] = null;
    }
    if (
      tree.pressed !== null &&
      (tree.pressedPath === null ||
        !tree.inputs.userInteractionEligible(tree.pressed, tree.pressedPath))
    )
      tree.pressed = null;
    if (tree.pressed === null) {
      tree.pressedPath = null;
      tree.pointerId = null;
    }
    for (const [pointerId, tracked] of tree.sliderPointerOperations)
      if (!tree.scene.has(tracked.id) || !this.#eligible(tree, tracked.id)) {
        tree.sliderPointerOperations.delete(pointerId);
        this.releaseSliderCapture(tree, tracked.id, tracked.operation, pointerId);
      }
    if (
      tree.keyPressed !== null &&
      (tree.focus !== tree.keyPressed || !this.#eligible(tree, tree.keyPressed))
    )
      this.#setKeyPressed(tree, null);
    for (const [pointerId, capture] of tree.captures) {
      if (this.#eligible(tree, capture.id)) continue;
      tree.captures.delete(pointerId);
      tree.activePointers.delete(pointerId);
      const sample = tree.pointerSamples.get(pointerId);
      if (sample && tree.scene.has(capture.id) && !cancelledButtons.has(pointerId))
        this.#sendPointer(
          tree,
          capture.id,
          { ...sample, type: "cancel", buttons: 0, pressure: 0 },
          capture.bounds,
        );
      tree.pointerSamples.delete(pointerId);
      if (tree.stopped) return;
    }
  }

  #current(tree: SkiaTree): boolean {
    return !tree.stopped && this.#trees.get(tree.scene.rootId) === tree;
  }

  #setKeyPressed(tree: SkiaTree, id: WidgetId | null): void {
    tree.keyPressed = id;
    tree.keyPressedRevision++;
  }

  /** Turns the text input `tree` shares with the other roots of its place on
   *  or off. A root that only loses its focus (a popover fading away after it
   *  gave the focus back) leaves alone what another root has turned on. */
  #tellTextInput(
    tree: SkiaTree,
    caret: Rect | null,
    active: boolean,
    textEntry?: TextEntryTraits,
  ): void {
    const host = tree.editingHost;
    if (!host) return;
    const place = host.place ?? tree.target.editingHost ?? host;
    const last = this.#textInputs.get(place);
    if (tree.focus === null && last && last !== tree && !last.stopped && last.focus !== null)
      return;
    this.#textInputs.set(place, tree);
    host.textInput(caret, active, textEntry);
  }

  #focus(
    tree: SkiaTree,
    id: WidgetId | null,
    visible = false,
    expected?: {
      readonly id: WidgetId;
      readonly revision: number;
      readonly heldKeyOperations?: readonly HeldKeyOperationReceipt[];
    },
  ): HostFocusRequestResult {
    if (!this.#current(tree)) return "rejected";
    tree.flush();
    if (!this.#current(tree)) return "rejected";
    if (expected && (tree.focus !== expected.id || tree.focusRevision !== expected.revision))
      return "rejected";
    if (
      expected?.heldKeyOperations &&
      this.#hasNewHeldKeyOperation(tree, expected.id, expected.heldKeyOperations)
    )
      return "rejected";
    if (id !== null && !this.#eligible(tree, id)) return "rejected";
    const old = tree.focus;
    if (old !== id && ownerDebugEnabled())
      ownerDbg("tree", {
        root: tree.scene.rootId,
        // The widget that had it may be the one that just went.
        from:
          old === null
            ? null
            : `${String(old)}:${tree.scene.has(old) ? tree.scene.get(old).kind : "gone"}`,
        to: id === null ? null : `${String(id)}:${tree.scene.get(id).kind}`,
      });
    tree.focus = id;
    const revision = ++tree.focusRevision;
    tree.focusVisible = visible && this.#keyboardLastUsed;
    if (old !== id) {
      if (old !== null && tree.terminals.has(old))
        requireSkiaState(tree.terminals.get(old), "tree.terminals.get(old)").focus(false);
      if (id !== null && tree.isTerminal(id)) tree.terminal(id).focus(true);
      if (old !== null && tree.editors.has(old))
        tree.editor(old).apply({ type: "focus", focused: false });
      if (id !== null && tree.isEditor(id)) tree.editor(id).apply({ type: "focus", focused: true });
      if (old !== null && tree.richTexts.has(old))
        requireSkiaState(tree.richTexts.get(old), "tree.richTexts.get(old)").focus(false);
      if (id !== null && tree.isRichText(id)) tree.richText(id).focus(true);
      // A widget a threaded window has not laid out yet takes focus now (keys
      // reach its editing session at once); its caret is placed when its
      // layout lands (#1974).
      const placed = id === null || tree.layout.has(id);
      tree.pendingTextInput = placed ? null : { id, revision };
      this.#tellTextInput(
        tree,
        !placed
          ? null
          : id !== null && tree.isEditor(id)
            ? tree.editorCaret(id)
            : id !== null && tree.isRichText(id)
              ? tree.richCaret(id)
              : id !== null && tree.isTerminal(id)
                ? tree.editorFrame(id, tree.terminal(id).caret)
                : id !== null && tree.isTextCanvas(id)
                  ? tree.canvasCaret(id)
                  : null,
        id !== null &&
          (tree.isEditor(id) ||
            tree.isRichText(id) ||
            tree.isTerminal(id) ||
            tree.canvasTextInputActive(id)),
        id !== null ? tree.textEntry(id) : undefined,
      );
      if (id !== null && tree.scene.get(id).kind === "code-editor")
        tree.events({ type: "code-editor-focus", id });
      this.#setKeyPressed(tree, null);
      if (old !== null) tree.inputs.observeFocus({ id: old, focused: false });
      if (!this.#current(tree) || tree.focus !== id || tree.focusRevision !== revision)
        return "rejected";
      if (id !== null) tree.inputs.observeFocus({ id, focused: true });
      if (!this.#current(tree) || tree.focus !== id || tree.focusRevision !== revision)
        return "rejected";
    } else if (id !== null && tree.inputs.editingFocused?.(id) === false) {
      // The tree kept this widget focused while another root held the
      // desktop's focus (a dialog, another window): focusing it again takes
      // the desktop's focus back, and its text input with it.
      const placed = tree.layout.has(id);
      if (!placed) tree.pendingTextInput = { id, revision: tree.focusRevision };
      this.#tellTextInput(
        tree,
        !placed
          ? null
          : tree.isEditor(id)
            ? tree.editorCaret(id)
            : tree.isRichText(id)
              ? tree.richCaret(id)
              : tree.isTerminal(id)
                ? tree.editorFrame(id, tree.terminal(id).caret)
                : tree.isTextCanvas(id)
                  ? tree.canvasCaret(id)
                  : null,
        tree.isEditor(id) ||
          tree.isRichText(id) ||
          tree.isTerminal(id) ||
          tree.canvasTextInputActive(id),
        tree.textEntry(id),
      );
      tree.inputs.observeFocus({ id, focused: true });
      if (!this.#current(tree) || tree.focus !== id || tree.focusRevision !== revision)
        return "rejected";
    }
    return "confirmed";
  }

  #hasNewHeldKeyOperation(
    tree: SkiaTree,
    id: WidgetId,
    previous: readonly HeldKeyOperationReceipt[],
  ): boolean {
    return tree.inputs
      .heldKeyOperations(id)
      .some(
        (current) =>
          !previous.some(
            (prior) =>
              prior.coordinator === current.coordinator && prior.operation === current.operation,
          ),
      );
  }

  command(tree: SkiaTree, command: RenderCommand): RenderResult {
    if (tree.stopped) throw new Error("Skia tree is unmounted");
    tree.scene.get(command.id);
    switch (command.type) {
      // A program's own read: exact even in a threaded window (#1974).
      case "measure":
        return { type: "rect", rect: tree.exactLayout(() => tree.visualRect(command.id)) };
      case "measure-layout":
        return { type: "rect", rect: tree.exactLayout(() => tree.rect(command.id)) };
      case "scroll-into-view": {
        const before = snapshotScrollOffsets(tree);
        tree.scrollIntoView(command.id, command.block);
        return { type: "scrolled", moved: scrollOffsetsMoved(before, tree) };
      }
      case "scroll-to": {
        const before = snapshotScrollOffsets(tree);
        tree.scrollTo(command.id, command.left, command.top);
        return { type: "scrolled", moved: scrollOffsetsMoved(before, tree) };
      }
      case "scroll-metrics": {
        tree.flush();
        const { overflowX = "visible", overflowY = "visible" } = tree.layout.get(command.id).layout;
        if (overflowX === "visible" && overflowY === "visible")
          return {
            type: "scroll-metrics",
            metrics: {
              overflowX,
              overflowY,
              scrollLeft: 0,
              scrollTop: 0,
              clientWidth: 0,
              clientHeight: 0,
              scrollWidth: 0,
              scrollHeight: 0,
            },
          };
        const metrics = tree.scrollMetrics(command.id),
          offset = tree.scrollOffsets.get(command.id) ?? { left: 0, top: 0 };
        return {
          type: "scroll-metrics",
          metrics: {
            overflowX,
            overflowY,
            scrollLeft: offset.left,
            scrollTop: offset.top,
            clientWidth: metrics.width,
            clientHeight: metrics.height,
            scrollWidth: metrics.scrollWidth,
            scrollHeight: metrics.scrollHeight,
          },
        };
      }
      case "scroll-to-end": {
        const before = snapshotScrollOffsets(tree);
        tree.flush();
        tree.scrollTo(
          command.id,
          tree.scrollOffsets.get(command.id)?.left ?? 0,
          tree.scrollMetrics(command.id).scrollHeight,
        );
        return { type: "scrolled", moved: scrollOffsetsMoved(before, tree) };
      }
      case "capture-pointer":
        tree.flush();
        if (
          !tree.activePointers.has(command.pointerId) ||
          tree.pointerLifetimes.get(command.pointerId)?.retiring
        )
          throw new Error(`Pointer ${String(command.pointerId)} is not active`);
        if (this.#eligible(tree, command.id))
          tree.captures.set(command.pointerId, {
            id: command.id,
            bounds: tree.visualRect(command.id),
          });
        return { type: "none" };
      case "release-pointer":
        if (tree.captures.get(command.pointerId)?.id === command.id)
          tree.captures.delete(command.pointerId);
        return { type: "none" };
      case "focus":
        this.#focus(tree, command.id, true);
        return { type: "none" };
      case "blur":
        if (tree.focus === command.id) this.#focus(tree, null);
        return { type: "none" };
      case "activate":
        if (["button", "checkbox", "radio"].includes(tree.scene.get(command.id).kind))
          throw new Error("Skia control activation must route through its mounted semantic root");
        this.#press(tree, command.id, 0, 0, modifiers);
        return { type: "none" };
      case "read-text-selection": {
        const kind = tree.scene.get(command.id).kind;
        if (kind !== "text-field" && kind !== "text-area")
          return { type: "text-selection", selection: null };
        const { anchor, focus } = tree.editor(command.id).apply({ type: "read" }).state.selection;
        return {
          type: "text-selection",
          selection: {
            start: Math.min(anchor, focus),
            end: Math.max(anchor, focus),
            direction: anchor > focus ? "backward" : anchor < focus ? "forward" : "none",
          },
        };
      }
      case "set-text-selection": {
        const kind = tree.scene.get(command.id).kind;
        if (kind !== "text-field" && kind !== "text-area")
          throw new Error("text selection requires a text control");
        const { start, end, direction } = command.selection;
        const from = Math.min(start, end);
        tree.editor(command.id).apply({
          type: "select",
          anchor: direction === "backward" ? end : from,
          focus: direction === "backward" ? from : end,
        });
        return { type: "none" };
      }
      case "rich-text": {
        if (!tree.isRichText(command.id))
          throw new Error("rich-text command requires a rich-text editor");
        if (command.action.type === "focus") {
          this.#focus(tree, command.id, true);
          return { type: "none" };
        }
        if (command.action.type === "read-host-rect")
          return { type: "rich-text", result: { type: "rect", value: tree.rect(command.id) } };
        if (command.action.type === "read-offset-at") {
          // The point is in the editor's box as `measure` reports it (a
          // drop's place); the editor hit-tests in its tree's coordinates.
          const box = tree.visualRect(command.id);
          const value = tree
            .richText(command.id)
            .offsetAt(
              box.left - tree.left + command.action.x,
              box.top - tree.top + command.action.y,
            );
          return { type: "rich-text", result: { type: "offset", value } };
        }
        tree.flush();
        const result = tree.richText(command.id).command(command.action);
        return result ? { type: "rich-text", result } : { type: "none" };
      }
      case "media-player": {
        const video = tree.videos.get(tree, command.id);
        if (video) video.command(command.action);
        else tree.media.command(command.id, command.action);
        return { type: "none" };
      }
      case "terminal-surface": {
        const terminal = tree.terminal(command.id);
        terminal.sync(tree.layout.get(command.id).contentRect);
        if (command.action.type === "focus") {
          this.#focus(tree, command.id, false);
          return { type: "none" };
        }
        terminal.session.command(command.action);
        if (command.action.type === "fit")
          return { type: "terminal-size", size: terminal.session.size };
        if (command.action.type === "read-marks")
          return { type: "terminal-marks", marks: terminal.session.grid?.marks ?? [] };
        if (command.action.type === "read-viewport")
          return { type: "terminal-viewport", viewport: terminal.session.viewport() };
        return { type: "none" };
      }
      case "code-editor": {
        if (command.action.type === "focus") {
          this.#focus(tree, command.id, true);
          return { type: "none" };
        }
        if (command.action.type === "read-caret-bounds")
          return {
            type: "code-editor",
            result: { type: "bounds", value: tree.editorCaret(command.id) },
          };
        const result = tree
          .editor(command.id)
          .apply({ type: "command", action: command.action }).result;
        return result ? { type: "code-editor", result } : { type: "none" };
      }
      case "canvas-surface": {
        const node = tree.scene.get(command.id);
        const profile = node.state.content.canvasSurface?.profile;
        if (node.kind !== "canvas" || !profile)
          throw new Error("Skia canvas-surface command requires an attached Canvas profile");
        validateCanvasSurfaceAction(profile, command.action);
        if (command.action.type === "stop-mirror") {
          tree.windowMirrors.delete(command.id);
          tree.invalidate();
          return { type: "none" };
        }
        if (command.action.type === "mirror-window") {
          const { frameId, maxWidth, maxHeight } = command.action;
          if (![maxWidth, maxHeight].every((value) => Number.isFinite(value) && value > 0))
            throw new Error("Window mirror bounds must be finite and positive");
          tree.windowMirrors.delete(command.id);
          const source = this.#trees.get(frameId);
          const none = { type: "canvas-mirror", width: 0, height: 0 } as const;
          if (!source || source.stopped || source.scene.get(frameId).kind !== "application-window")
            return none;
          if (source.target !== tree.target)
            throw new Error("Window mirrors require the same presentation host");
          const reaches = (candidate: SkiaTree, seen = new Set<SkiaTree>()): boolean => {
            if (candidate === tree) return true;
            if (seen.has(candidate)) return false;
            seen.add(candidate);
            return [...candidate.windowMirrors.values()].some((next) => reaches(next, seen));
          };
          if (reaches(source)) throw new Error("Window mirrors cannot form a cycle");
          source.flush();
          if (!this.#current(source) || !this.#current(tree)) return none;
          const rect = source.layout.get(frameId).rect;
          if (!(rect.width > 0 && rect.height > 0)) return none;
          const scale = Math.min(maxWidth / rect.width, maxHeight / rect.height, 1);
          tree.windowMirrors.set(command.id, source);
          tree.invalidate();
          return {
            type: "canvas-mirror",
            width: Math.max(1, Math.round(rect.width * scale)),
            height: Math.max(1, Math.round(rect.height * scale)),
          };
        }
        if (command.action.type === "begin-drawing") {
          if (tree.drawingCanvases.has(command.id) || tree.workerCanvases.has(command.id))
            throw new Error("Canvas: rendering control was already claimed");
          const host = tree.target.workerSurfaces;
          if (host?.painterSurfaces) {
            let entry: SkiaWorkerCanvas | undefined;
            // The entry's owner, not this tree: the Canvas may move to another root.
            const lease = host.open(
              Math.max(1, Math.floor(command.action.width)),
              Math.max(1, Math.floor(command.action.height)),
              "offscreen",
              () => {
                if (entry) acceptWorkerCanvasFrame(entry.owner, command.id);
              },
            );
            entry = { lease, image: null, due: false, owner: tree };
            tree.workerCanvases.set(command.id, entry);
            return { type: "canvas-drawing", target: lease.transfer };
          }
          tree.drawingCanvases.set(command.id, {
            surface: null,
            image: null,
            due: false,
            pending: [],
            last: null,
            stale: null,
            news: undefined,
            shown: null,
          });
          return {
            type: "canvas-drawing",
            target: { type: "drawing-command-stream", displayPaced: true },
          };
        }
        if (command.action.type === "drawing-picture") {
          const drawing = tree.drawingCanvases.get(command.id);
          if (!drawing) throw new Error("Canvas: no drawing stream");
          const value = command.action.value;
          const change = tree.pictureChange(drawing.last, value);
          drawing.last = value;
          drawing.stale = joinedChange(drawing.stale, change);
          drawing.news = drawing.news === undefined ? change : joinedChange(drawing.news, change);
          const tail = drawing.pending[drawing.pending.length - 1];
          if (
            tail &&
            (tail.size.width !== value.size.width ||
              tail.size.height !== value.size.height ||
              tail.size.density !== value.size.density ||
              JSON.stringify(tail.appearance) !== JSON.stringify(value.appearance))
          ) {
            drawing.pending.length = 0;
          } else {
            while (drawing.pending.length > 0) {
              const lastQueued = drawing.pending[drawing.pending.length - 1];
              if (!lastQueued || hasLayerMutation(lastQueued.picture)) break;
              drawing.pending.pop();
            }
          }
          drawing.pending.push(value);
          return { type: "none" };
        }
        if (command.action.type === "blit-pixels") {
          tree
            .canvasSurface(command.id)
            .blitPixels(command.action, node.state.paint.imageRendering === "pixelated");
          return { type: "none" };
        }
        if (command.action.type === "transfer-to-worker") {
          const host = tree.target.workerSurfaces;
          if (!host)
            throw new Error("This renderer cannot give a worker a canvas surface (no worker host)");
          if (tree.workerCanvases.has(command.id))
            throw new Error("Canvas: rendering control was already claimed");
          const width = Math.max(1, Math.floor(command.action.width));
          const height = Math.max(1, Math.floor(command.action.height));
          let entry: SkiaWorkerCanvas | undefined;
          // The entry's owner, not this tree: the Canvas may move to another root.
          const lease = host.open(width, height, command.action.context, () => {
            if (entry) acceptWorkerCanvasFrame(entry.owner, command.id);
          });
          entry = { lease, image: null, due: false, owner: tree };
          tree.workerCanvases.set(command.id, entry);
          return { type: "canvas-transfer", transfer: lease.transfer };
        }
        if (command.action.type === "worker-frame-committed") {
          const drawing = tree.drawingCanvases.get(command.id);
          if (drawing) {
            drawing.due = true;
            const { news } = drawing;
            drawing.news = undefined;
            tree.canvasDrew(command.id, news ?? null);
            return { type: "none" };
          }
          acceptWorkerCanvasFrame(tree, command.id);
          return { type: "none" };
        }
        if (command.action.type === "set-backing") {
          tree.canvasSurface(command.id).resize(command.action.width, command.action.height);
          return { type: "none" };
        }
        if (command.action.type === "request-pointer-lock") {
          const host = tree.target.pointerLockHost;
          if (!host) throw new Error("Skia Canvas pointer lock is unavailable on this host");
          tree.pointerLockCanvas = command.id;
          host.request(command.id, (locked) => {
            if (!this.#current(tree) || !tree.scene.has(command.id)) return;
            if (!locked && tree.pointerLockCanvas === command.id) tree.pointerLockCanvas = null;
            tree.events({ type: "canvas-pointer-lock", id: command.id, locked });
          });
          return { type: "none" };
        }
        if (command.action.type === "exit-pointer-lock") {
          tree.target.pointerLockHost?.exit(command.id);
          if (tree.pointerLockCanvas === command.id) tree.pointerLockCanvas = null;
          return { type: "none" };
        }
        if (command.action.type === "set-text-input-area") {
          if (command.action.area) tree.canvasTextInputAreas.set(command.id, command.action.area);
          else tree.canvasTextInputAreas.delete(command.id);
          if (tree.focus === command.id && tree.isTextCanvas(command.id)) {
            this.#tellTextInput(
              tree,
              tree.layout.has(command.id) ? tree.canvasCaret(command.id) : null,
              tree.canvasTextInputActive(command.id),
              tree.textEntry(command.id),
            );
          }
          return { type: "none" };
        }
        switch (command.action.type) {
          case "draw":
          case "read-pixels":
          case "write-pixels":
          case "encode-png":
          case "decode-image":
            return tree.canvasSurface(command.id).command(command.action);
          default: {
            const action: never = command.action;
            throw new Error(`Skia Canvas does not support ${JSON.stringify(action)}`);
          }
        }
      }
      case "vector-canvas": {
        const node = tree.scene.get(command.id);
        const scene = node.state.content.vectorCanvas;
        if (node.kind !== "vector-canvas" || !scene)
          throw new Error("Skia vector-canvas command requires a VectorCanvas");
        const action = command.action;
        if (action.type === "focus") {
          this.#focus(tree, command.id, true);
          return { type: "none" };
        }
        if (action.type === "measure")
          return {
            type: "vector-canvas-measure",
            bounds: tree.painter.vector.measure(scene, action.key),
          };
        let bytes: Promise<Uint8Array>;
        try {
          bytes = Promise.resolve(
            tree.painter.vector.rasterize(scene, action.scale, action.region, (error) => {
              tree.painter.vectorTextFailed(command.id, error);
            }),
          );
        } catch (error) {
          // Preserve the renderer callback's original thrown value across this async boundary.
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors
          bytes = Promise.reject(error);
        }
        return { type: "vector-canvas-png", bytes };
      }
      case "window-frame":
        return { type: "window-frame", result: this.#frame(tree, command.command) };
      case "write-clipboard": {
        // Widget.writeClipboard (Console's Copy Output, a copyable value):
        // the same host clipboard editing copies go through.
        const host = tree.editingHost;
        if (!host)
          throw new Error("Skia write-clipboard requires the host's editingHost clipboard");
        if (!host.writeClipboard(command.text))
          console.warn("[skia-renderer] the host clipboard refused the write");
        return { type: "none" };
      }
      case "print": {
        const printWidget = tree.target.printWidget;
        if (printWidget) {
          printWidget(command.id, command.options);
          return { type: "none" };
        }
        const printDocument = tree.target.printDocument;
        if (!printDocument) throw new Error("Skia print requires a presentation host");
        return {
          type: "print-task",
          value: printDocument(
            (page) => this.#printedPages(tree, command.id, page, command.options.title),
            command.options,
          ),
        };
      }
      case "web-view-post-message":
        // A WebView with no web content from its renderer (Skia) shows its
        // page in the desktop's web-content session and posts there itself
        // (web-view.ts engine mode); the command reaching Skia is a bug.
        throw new Error("A Skia WebView posts through its web-content session, not the renderer");
      default: {
        const unhandled: never = command;
        throw new Error(`Skia command ${(unhandled as RenderCommand).type} is not supported yet`);
      }
    }
  }

  /** What `id` prints, on the pages of `page`: the document it is, or the one
   *  document inside it; else the widget with everything under it
   *  (`skia-widget-print.ts`). */
  async #printedPages(
    tree: SkiaTree,
    id: WidgetId,
    page: PdfPageSetup,
    title: string | undefined,
  ): Promise<DocumentPages> {
    if (tree.stopped || !tree.scene.has(id)) throw new Error("What was to be printed is gone");
    const documents: WidgetId[] = [];
    const visit = (at: WidgetId) => {
      if (tree.isRichText(at)) documents.push(at);
      else for (const child of tree.scene.get(at).children) visit(child);
    };
    visit(id);
    if (documents.length > 1)
      throw new Error("Printing more than one document at once is not available here");
    const [only] = documents;
    if (only === undefined) return this.#printedWidget(tree, id, page, title);
    tree.flush();
    return tree.richText(only).printedPages(page, title);
  }

  /** The widget as it is now: everything read from the live tree is read
   *  before the first wait, so it may change or go while its pages are made. */
  async #printedWidget(
    tree: SkiaTree,
    id: WidgetId,
    page: PdfPageSetup,
    title: string | undefined,
  ): Promise<DocumentPages> {
    const { target, inputs } = tree;
    const { kit, text } = target;
    const width = pdfPrintableWidth(page);
    const height = pdfPrintableHeight(page);
    // What was only just put there (`Window.printContent`) hears its size, so
    // a canvas that keeps a picture shows it.
    tree.flush();
    tree.reportSizes();
    tree.flush();
    const { parent } = tree.scene.get(id);
    const around = tree.layout.get(parent ?? id).paint.typography;
    const root = printedSnapshot(tree.scene, id, {
      // Beside every widget's own id: those count up from one.
      id: (0 - id) as WidgetId,
      width,
      typography: around && inheritedTypography(around),
    });
    const canvases = new Map<WidgetId, Image>();
    // A renderer of its own: the copy is no root of the desktop.
    const renderer = new SkiaWidgetRenderer(this.layoutProvider);
    let copy: SkiaTree | null = null;
    try {
      const collect = (node: RenderSnapshot) => {
        const image = node.kind === "canvas" ? tree.printedCanvas(node.id) : null;
        if (image) canvases.set(node.id, image);
        node.children.forEach(collect);
      };
      collect(root);
      const paper: SkiaTree = renderer.mount(
        root,
        {
          kit,
          text,
          get surface(): never {
            throw new Error("A printed widget has no surface of its own");
          },
          palette: PRINT_PALETTE,
          colorScheme: "light",
          reducedMotion: true,
          scale: PRINT_DENSITY,
          environment: {
            ...target.environment,
            metrics: {
              ...target.environment.metrics,
              viewportWidth: width,
              containingWidth: width,
              viewportHeight: height,
              containingHeight: height,
              safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
            },
          },
          ...(target.assets ? { assets: target.assets } : {}),
        },
        () => ({ type: "ignored" }),
        // A field's text is read from the field on screen, never written.
        inputs,
      );
      copy = paper;
      paper.printedCanvases = canvases;
      await paper.loadedForPaper(PRINT_LOAD_MS);
      const pages = printedPages(
        {
          scene: paper.scene,
          layout: (at) => paper.layout.get(at),
          shape: (value, style, across, styled, read) => {
            const shaped = text.editingLayout(
              value,
              style,
              across,
              undefined,
              styled ? { state: styled } : null,
            );
            try {
              return read(shaped.getLineMetrics(), (from, to) => shaped.ranges(from, to));
            } finally {
              shaped.dispose();
            }
          },
        },
        id,
        width,
      );
      const extents = paper.printedExtents();
      return await pagesOfPicture(
        kit,
        {
          ...pages,
          draw: (canvas, { top, bottom }) => {
            text.beginFrame();
            paper.paintPrinted(canvas, {
              rect: {
                left: 0,
                top,
                right: pages.width,
                bottom,
                width: pages.width,
                height: bottom - top,
              },
              extent: (at) => (pages.endsBefore(at, top) ? undefined : extents.map.get(at)),
            });
          },
        },
        { page, title },
      );
    } finally {
      if (copy) renderer.unmount(copy);
      for (const image of canvases.values()) image.delete();
    }
  }

  requestFocus(tree: SkiaTree, request: HostFocusRequest): HostFocusRequestResult {
    if (tree.stopped) return "rejected";
    if (request.id === null && request.releaseId !== undefined && tree.focus !== request.releaseId)
      return "confirmed";
    return this.#focus(tree, request.id, request.focusVisible);
  }

  readInputAvailability(tree: SkiaTree, id: WidgetId): { attached: boolean; displayed: boolean } {
    if (tree.stopped || !tree.scene.has(id)) return { attached: false, displayed: false };
    tree.flush();
    const ancestry: WidgetId[] = [];
    for (let current: WidgetId | null = id; current !== null; ) {
      ancestry.push(current);
      current = tree.scene.get(current).parent;
    }
    const attached = ancestry.at(-1) === tree.scene.rootId;
    if (attached && tree.pendingSliderProjections.has(id))
      return { attached: true, displayed: false };
    const displayed =
      attached &&
      tree.visible &&
      ancestry.every((ancestor) => {
        // Authored state for a node a layout worker has not laid out yet
        // (as `#admits`): resolution only ever adds a `hidden` (#1974).
        const realized = tree.layout.has(ancestor)
          ? tree.layout.get(ancestor)
          : tree.scene.get(ancestor).state;
        return !realized.layout.hidden && realized.paint.visibility !== "hidden";
      });
    return { attached, displayed };
  }

  observeHostBlur(tree: SkiaTree): void {
    if (tree.stopped || tree.focus === null) return;
    const { focus: id, focusVisible: visible } = tree;
    this.#focus(tree, null);
    tree.blurredFocus = { id, visible, revision: tree.focusRevision };
  }

  /** The host's keyboard is back at `tree`: what had it when it left has it
   *  again, as a page's field has when its browser window comes back. */
  observeHostFocus(tree: SkiaTree): void {
    const before = tree.blurredFocus;
    tree.blurredFocus = null;
    if (tree.stopped || !before || tree.focusRevision !== before.revision) return;
    if (tree.scene.has(before.id)) this.#focus(tree, before.id, before.visible);
  }

  #geometry(tree: SkiaTree, geometry: WindowFrameGeometry, settled = true): void {
    const normalized = normalizeWindowFrameGeometry(geometry);
    const metrics = tree.target.environment.metrics;
    const left = resolveWindowFrameLength(normalized.left, metrics.containingWidth);
    const top = resolveWindowFrameLength(normalized.top, metrics.containingHeight);
    resolveWindowFrameLength(normalized.width, metrics.containingWidth);
    resolveWindowFrameLength(normalized.height, metrics.containingHeight);
    // Validate the complete command before changing any geometry.
    const changes: Partial<Pick<LayoutState, "width" | "height">> = {
      ...(!("width" in normalized)
        ? {}
        : {
            width:
              normalized.width === null
                ? undefined
                : typeof normalized.width === "number"
                  ? { unit: "px" as const, value: normalized.width }
                  : normalized.width,
          }),
      ...(!("height" in normalized)
        ? {}
        : {
            height:
              normalized.height === null
                ? undefined
                : typeof normalized.height === "number"
                  ? { unit: "px" as const, value: normalized.height }
                  : normalized.height,
          }),
    };
    if ("width" in normalized || "height" in normalized)
      tree.scene.apply([{ type: "layout", id: tree.scene.rootId, changes }]);
    const revision = ++tree.geometryIssuedRevision;
    if ("left" in normalized) {
      tree.authoredLeft = normalized.left ?? null;
      tree.left = left ?? tree.defaultLeft;
    }
    if ("top" in normalized) {
      tree.authoredTop = normalized.top ?? null;
      tree.top = top ?? tree.defaultTop;
    }
    if ("zIndex" in normalized) tree.authoredZIndex = normalized.zIndex ?? null;
    try {
      if (settled)
        tree.events({
          type: "window-frame",
          id: tree.scene.rootId,
          event: {
            type: "geometry-settled",
            frame: tree.rect(tree.scene.rootId),
          },
        });
    } finally {
      if (
        !tree.stopped &&
        tree.geometryIssuedRevision === revision &&
        this.#trees.get(tree.scene.rootId) === tree
      )
        tree.target.invalidate?.();
    }
  }

  /** Roll a window up or down. The frame state changes at once (the body
   *  is inert, the grip goes, the control's mark flips); the presented
   *  height follows over `collapseMs` on the host's frame clock, like the
   *  DOM's height transition: the expanded window is drawn cut at
   *  `shadeHeight()` (`#paintShaded`) and a roll-up's collapsed layout lands
   *  at the end. A flip mid-motion starts from where the edge is. Keys
   *  still reach a focused body until a roll-up ends (the DOM's goes inert
   *  at once). */
  #setCollapsed(tree: SkiaTree, collapsed: boolean, shown: boolean): void {
    if (tree.collapsed === collapsed) return;
    const root = tree.scene.rootId;
    const from =
      tree.shadeHeight() ?? (tree.layout.has(root) ? tree.layout.get(root).rect.height : null);
    this.#cancelShade(tree);
    tree.collapsed = collapsed;
    const clock = tree.target.clock;
    if (
      from === null ||
      !shown ||
      !tree.visible ||
      tree.target.reducedMotion ||
      !clock?.frame ||
      !attachedWindowBody(tree, root)
    )
      return;
    const shade = { from, rollUp: collapsed, start: clock.now(), cancel: () => {} };
    tree.shade = shade;
    // Both ends are read from a complete layout, not a worker's pending one.
    tree.exactLayout(() => {
      tree.flush();
    });
    const step = (time: number) => {
      if (tree.shade !== shade || tree.stopped) return;
      if (time - shade.start >= WINDOW_FRAME_MOTION.collapseMs) {
        tree.shade = null;
        tree.flush();
      } else {
        if (!clock.frame) throw new Error("No frame clock capability");
        shade.cancel = clock.frame(step);
      }
      tree.target.invalidate?.();
    };
    shade.cancel = clock.frame(step);
  }

  #cancelShade(tree: SkiaTree): void {
    const shade = tree.shade;
    tree.shade = null;
    shade?.cancel();
  }

  #cancelFrameMotion(tree: SkiaTree): void {
    const motion = tree.frameMotion;
    tree.frameMotion = null;
    motion?.cancel();
    motion?.resolve();
  }

  #moveFrame(tree: SkiaTree, left: number, top: number, durationMs: number): Promise<void> {
    this.#cancelFrameMotion(tree);
    const clock = tree.target.clock;
    const duration = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0);
    if (duration === 0 || tree.target.reducedMotion || !clock?.frame) {
      this.#geometry(tree, { left, top });
      return Promise.resolve();
    }

    const start = clock.now();
    const fromLeft = tree.left;
    const fromTop = tree.top;
    return new Promise<void>((resolve) => {
      const motion = { cancel: () => {}, resolve };
      tree.frameMotion = motion;
      const step = (time: number) => {
        if (tree.frameMotion !== motion || tree.stopped) return;
        const progress = Math.min(1, Math.max(0, (time - start) / duration));
        const eased = windowMoveProgress(progress);
        if (progress === 1) {
          tree.frameMotion = null;
          this.#geometry(tree, { left, top });
          resolve();
          return;
        }
        this.#geometry(
          tree,
          {
            left: fromLeft + (left - fromLeft) * eased,
            top: fromTop + (top - fromTop) * eased,
          },
          false,
        );
        if (tree.frameMotion === motion) {
          if (!clock.frame) throw new Error("No frame clock capability");
          motion.cancel = clock.frame(step);
        }
      };
      if (!clock.frame) throw new Error("No frame clock capability");
      motion.cancel = clock.frame(step);
    });
  }

  #configure(tree: SkiaTree, identity: WindowFrameIdentity): void {
    const keys = new Set(["app", "instanceKey", "startClosed", "userClosed"]);
    for (const key of Object.keys(identity))
      if (!keys.has(key)) throw new Error(`Unsupported Skia window identity metadata: ${key}`);
    if (typeof identity.app !== "string" || identity.app.trim() === "")
      throw new Error("Skia window identity requires a non-empty app id");
    if (identity.startClosed !== undefined && typeof identity.startClosed !== "boolean")
      throw new Error("Invalid Skia window start-closed state");
    if (identity.userClosed !== undefined && typeof identity.userClosed !== "boolean")
      throw new Error("Invalid Skia window user-closed state");
    // The shared Window/mount policy applies these states before configuration.
    // They are validated metadata here, not a second renderer-owned visibility policy.
    if (
      identity.instanceKey !== undefined &&
      identity.instanceKey !== null &&
      typeof identity.instanceKey !== "string" &&
      (typeof identity.instanceKey !== "number" || !Number.isFinite(identity.instanceKey))
    )
      throw new Error("Invalid Skia window instance key");
    const normalized = Object.freeze({
      app: identity.app,
      instanceKey: identity.instanceKey ?? null,
    });
    if (tree.identity !== null) {
      if (
        tree.identity.app === normalized.app &&
        tree.identity.instanceKey === normalized.instanceKey
      )
        return;
      throw new Error("Skia window identity is already configured");
    }
    tree.identity = normalized;
  }

  #frame(tree: SkiaTree, command: WindowFrameCommand): WindowFrameCommandResult {
    const root = tree.scene.rootId;
    switch (command.type) {
      case "set-owner":
      case "detach":
        // Window.owner publishes ownership to the shared desktop policy.
        // Detachment is likewise shared window policy. Skia has no native
        // child-window handle to mirror for either command.
        return { type: "none" };
      case "set-appearance":
        // Grouping, detachment, close policy and task presentation are already
        // owned by Window and consumed by shared dock/taskbar widgets. Skia
        // has no DOM markers to mirror for these values.
        for (const key of Object.keys(command.appearance))
          if (!Object.prototype.hasOwnProperty.call(SKIA_FRAME_APPEARANCE, key))
            throw new Error(`Unknown window frame appearance ${key}`);
        if (command.appearance.contentSizeLimits !== undefined)
          tree.contentSizeLimits = command.appearance.contentSizeLimits;
        if (command.appearance.inputMargins !== undefined) {
          tree.inputMargins = boundedInputMargins(command.appearance.inputMargins);
          tree.target.invalidate?.();
        }
        if (
          command.appearance.mobileClusterSeparator !== undefined &&
          tree.mobileClusterSeparator !== command.appearance.mobileClusterSeparator
        ) {
          tree.mobileClusterSeparator = command.appearance.mobileClusterSeparator;
          tree.flush(true);
          tree.invalidate();
        }
        if (
          command.appearance.clientDecorated !== undefined &&
          tree.clientDecorated !== command.appearance.clientDecorated
        ) {
          tree.clientDecorated = command.appearance.clientDecorated;
          tree.flush(true);
          tree.invalidate();
        }
        return { type: "none" };
      case "set-carried":
        // A Skia frame has no geometry transitions to suppress or play: a
        // carried member's setGeometry lands at once, as the dragged frame's
        // own moves do.
        return { type: "none" };
      case "begin-drag": {
        const lifetime = tree.pointerLifetimes.get(command.pointerId);
        const busy = [...tree.pointerLifetimes.values()].some(
          (other) => other.frameDrag || other.frameResize,
        );
        if (lifetime && !lifetime.retiring && !busy)
          lifetime.frameDrag = {
            x: command.x,
            y: command.y,
            frame: tree.rect(tree.scene.rootId),
            started: false,
          };
        return { type: "none" };
      }
      case "set-pacer":
        tree.pacer = command.pacer;
        return { type: "none" };
      case "set-drag-clamp":
        tree.dragClamp = command.clamp;
        return { type: "none" };
      case "set-snap-to-grid":
        tree.snapSource = command.source;
        return { type: "none" };
      case "on-context-menu": {
        const listener = { handler: command.handler };
        tree.contextMenuListeners.add(listener);
        return {
          type: "dispose",
          dispose: () => {
            tree.contextMenuListeners.delete(listener);
          },
        };
      }
      case "configure":
        this.#configure(tree, command.identity);
        return { type: "none" };
      case "set-geometry":
        this.#cancelFrameMotion(tree);
        // A program's own geometry (a raise, a body size) is not the user
        // settling the frame; the DOM frame reports settles only at the end of
        // a drag or resize, and a guest that is told to adopt every settled
        // size would chase its own shadow margins (Wayland CSD windows grew
        // 52px a click).
        this.#geometry(tree, command.geometry, false);
        return { type: "none" };
      case "move-to":
        return {
          type: "completion",
          completion: this.#moveFrame(tree, command.left, command.top, command.durationMs),
        };
      case "set-title": {
        const patches: RenderPatch[] = [];
        const title = command.title ?? tree.scene.get(root).state.content.windowFrame?.name ?? "";
        tree.scene.walk((node) => {
          if (node.kind === "window-title-label")
            patches.push({ type: "content", id: node.id, changes: { windowTitleLabel: title } });
        });
        tree.scene.apply(patches);
        return { type: "none" };
      }
      case "read-frame":
        return { type: "frame", frame: tree.rect(root) };
      case "read-authored-geometry": {
        const layout = tree.scene.get(root).state.layout;
        const authored = (value: typeof layout.width): WindowFrameAuthoredGeometry["width"] => {
          if (value === undefined) return null;
          if (value.unit === "px") return value.value;
          if (value.unit === "percent") return { unit: "percent", value: value.value };
          throw new Error(`Unsupported authored window frame length: ${value.unit}`);
        };
        return {
          type: "authored-geometry",
          geometry: {
            left:
              tree.authoredLeft !== null && typeof tree.authoredLeft === "object"
                ? { unit: "percent", value: tree.authoredLeft.value }
                : tree.authoredLeft,
            top:
              tree.authoredTop !== null && typeof tree.authoredTop === "object"
                ? { unit: "percent", value: tree.authoredTop.value }
                : tree.authoredTop,
            width: authored(layout.width),
            height: authored(layout.height),
            zIndex: tree.authoredZIndex,
          },
        };
      }
      case "activate":
        tree.events({
          type: "window-frame",
          id: root,
          event: { type: "intent", intent: { type: "activate" } },
        });
        return { type: "none" };
      case "set-body-size":
        // It iterates layouts of its own patches: exact even in a threaded
        // window (#1974).
        return tree.exactLayout((): WindowFrameCommandResult => {
          validateWindowFrameBodySize(command.width, command.height);
          const body = requiredAttachedWindowBody(tree, root);
          const rootLayout = tree.scene.get(root).state.layout;
          const restore: RenderPatch[] = [
            {
              type: "layout",
              id: root,
              changes: { width: rootLayout.width, height: rootLayout.height },
            },
          ];
          try {
            tree.flush(true);
            const frame = tree.layout.get(root);
            const viewport = tree.layout.windowBodyViewport(body.id);
            const frameChromeWidth = frame.rect.width - frame.contentRect.width;
            const frameChromeHeight = frame.rect.height - frame.contentRect.height;
            const borderBoxWidth = frame.rect.width + command.width - viewport.width;
            const borderBoxHeight = frame.rect.height + command.height - viewport.height;
            const width =
              frame.layout.boxSizing === "content-box"
                ? borderBoxWidth - frameChromeWidth
                : borderBoxWidth;
            const height =
              frame.layout.boxSizing === "content-box"
                ? borderBoxHeight - frameChromeHeight
                : borderBoxHeight;
            if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0)
              throw new Error("Window body size cannot be realized");
            let finalWidth = width,
              finalHeight = height;
            for (let pass = 0; pass < 4; pass++) {
              tree.scene.apply([
                {
                  type: "layout",
                  id: root,
                  changes: {
                    width: { unit: "px", value: finalWidth },
                    height: { unit: "px", value: finalHeight },
                  },
                },
              ]);
              tree.flush(true);
              const viewport = tree.layout.windowBodyViewport(body.id);
              const dw = command.width - viewport.width;
              const dh = command.height - viewport.height;
              if (Math.abs(dw) <= 0.01 && Math.abs(dh) <= 0.01) break;
              finalWidth += dw;
              finalHeight += dh;
              if (
                !Number.isFinite(finalWidth) ||
                finalWidth <= 0 ||
                !Number.isFinite(finalHeight) ||
                finalHeight <= 0
              )
                throw new Error("Window body size cannot be realized");
            }
            const retainedBody = tree.layout.windowBodyViewport(body.id);
            const retainedFrame = tree.layout.get(root).contentRect;
            if (
              Math.abs(command.width - retainedBody.width) > 0.01 ||
              Math.abs(command.height - retainedBody.height) > 0.01 ||
              retainedBody.left < retainedFrame.left - 0.01 ||
              retainedBody.top < retainedFrame.top - 0.01 ||
              retainedBody.right > retainedFrame.right + 0.01 ||
              retainedBody.bottom > retainedFrame.bottom + 0.01
            ) {
              throw new Error("Window body size cannot be realized");
            }
            tree.flush();
          } catch (error) {
            try {
              tree.scene.apply(restore);
              tree.flush();
            } catch (cleanupError) {
              throw new AggregateError([error, cleanupError], "Window body sizing failed");
            }
            throw error;
          }
          return { type: "none" };
        });
      default: {
        const unhandled: never = command;
        throw new Error(
          `Skia frame command ${(unhandled as WindowFrameCommand).type} is not supported yet`,
        );
      }
    }
  }

  #hit(tree: SkiaTree, x: number, y: number): WidgetId | null {
    if (!tree.visible) return null;
    timeTurn("hit.flush", () => {
      tree.flush();
    });
    return timeTurn("hit", () => this.#pointHit(tree, x - tree.left, y - tree.top, false));
  }

  #presentationHit(tree: SkiaTree, x: number, y: number): WidgetId | null {
    if (!tree.visible) return null;
    return this.#pointHit(tree, x - tree.left, y - tree.top, true);
  }

  #preparePointerPresentation(
    tree: SkiaTree,
    sample = tree.pointerPresentation,
  ): readonly WidgetId[] {
    if (tree.stopped || this.#trees.get(tree.scene.rootId) !== tree) return [];
    tree.flush();
    const observation = tree.pointerPresentation;
    const previousPath = tree.presentationPath;
    const path = this.#targetWidgets(
      tree,
      observation ? this.#presentationHit(tree, observation.x, observation.y) : null,
    );
    const pathChanged =
      path.length !== tree.presentationPath.length ||
      path.some((id, index) => tree.presentationPath[index] !== id);
    const hover = this.#pointerTarget(tree, path);
    const owner = hover === null ? null : requireSkiaState(observation, "observation").pointerId;
    if (pathChanged) tree.presentationPath = path;
    if (pathChanged || tree.hover !== hover || tree.hoverPointerId !== owner) {
      tree.hover = hover;
      tree.hoverPointerId = owner;
      tree.flush();
      // The hover restyle and its damage reach the screen on the host's next
      // draw, and nothing else asks for one: without this a hover waited for
      // an unrelated redraw (the taskbar clock's once-a-second tick). The
      // picture cache bounds the repaint to the old and new hover's extents.
      tree.target.invalidate?.();
    }
    this.#updateScrollbarHover(tree, observation, path);
    const sceneRevision = tree.scene.revision;
    const layoutRevision = tree.hitRevision;
    const layoutObject = tree.layout;
    if (pathChanged && sample) this.#pointerBoundaries(tree, previousPath, sample);
    const prepared = this.#current(tree)
      ? tree.presentationPath.filter((id) => attachedSceneNode(tree, id))
      : [];
    if (
      this.#current(tree) &&
      tree.pointerPresentation === observation &&
      tree.scene.revision === sceneRevision &&
      tree.hitRevision === layoutRevision &&
      tree.layout === layoutObject
    )
      this.#preparedPath.set(tree, {
        left: tree.left,
        top: tree.top,
        observation: tree.pointerPresentation,
        scene: tree.scene.revision,
        layout: tree.hitRevision,
        layoutObject: tree.layout,
        path: prepared,
      });
    else this.#preparedPath.delete(tree);
    return prepared;
  }

  #updateScrollbarHover(
    tree: SkiaTree,
    pointer: SkiaTree["pointerPresentation"],
    path: readonly WidgetId[],
  ): void {
    let next: SkiaTree["scrollbarHover"] = null;
    if (pointer)
      for (const id of path) {
        const item = tree.layout.get(id);
        if (!item.scrollbarGutter) continue;
        const point = this.#sliderPoint(tree, id, pointer);
        if (!point) continue;
        const offset = tree.scrollPosition(id);
        const geometry = skiaScrollbarGeometry(
          {
            ...tree.scrollMetrics(id),
            scrollLeft: offset.left,
            scrollTop: offset.top,
          },
          item.scrollbarGutter,
        );
        const hit = skiaScrollbarHover(geometry, point);
        if (hit) {
          next = { id, ...hit };
          break;
        }
      }
    const previous = tree.scrollbarHover;
    if (previous?.id === next?.id && previous?.axis === next?.axis && previous?.part === next?.part)
      return;
    tree.scrollbarHover = next;
    tree.invalidate();
  }

  #pointerBoundaries(
    tree: SkiaTree,
    previousPath: readonly WidgetId[],
    sample: SkiaPointerSample,
    attempt: (operation: () => void) => void = (operation) => {
      operation();
    },
  ): void {
    const observation = tree.pointerPresentation;
    const path = tree.presentationPath;
    const pointerId = sample.pointerId ?? 1;
    const lifetime = tree.pointerLifetimes.get(pointerId);
    const current = () =>
      this.#current(tree) &&
      tree.pointerPresentation === observation &&
      tree.presentationPath === path &&
      tree.pointerLifetimes.get(pointerId) === lifetime;
    // DOM boundary events do not bubble. The shared kernel dispatches capture
    // along the ancestry, then invokes only this boundary's own target.
    const boundaries = [
      ...previousPath
        .filter((id) => !path.includes(id))
        .map((id) => ({ id, phase: "leave" as const })),
      ...[...path]
        .reverse()
        .filter((id) => !previousPath.includes(id))
        .map((id) => ({ id, phase: "enter" as const })),
    ].map((boundary) => ({ ...boundary, node: attachedSceneNode(tree, boundary.id) }));
    for (const { id, phase, node } of boundaries) {
      if (!current()) return;
      if (!node || attachedSceneNode(tree, id) !== node) continue;
      if (phase === "enter" && !this.#eligible(tree, id, { presentation: true })) continue;
      attempt(() => {
        // Cancellation must use already-realized geometry, without flushing
        // host metrics or allowing layout callbacks to replace its snapshot.
        const rect = tree.projectedRect(id, null);
        return tree.inputs.event({
          type: "pointer",
          id,
          phase,
          pointerId,
          pointerType: sample.pointerType ?? "mouse",
          primary: sample.primary ?? true,
          button: sample.button ?? 0,
          buttons: sample.buttons ?? 0,
          detail: 0,
          clientX: sample.x,
          clientY: sample.y,
          movementX: 0,
          movementY: 0,
          pressure: sample.pressure ?? 0,
          bounds: {
            ...rect,
            left: rect.left + tree.left,
            right: rect.right + tree.left,
            top: rect.top + tree.top,
            bottom: rect.bottom + tree.top,
          },
          modifiers: sample.modifiers ?? modifiers,
        });
      });
    }
  }

  /** The styled-text link at a point: the nearest widget on the hit path
   *  whose text carries links, asked where its paragraph puts the point. */
  #styledLink(
    tree: SkiaTree,
    x: number,
    y: number,
  ): { readonly id: WidgetId; readonly link: number; readonly href: string } | null {
    for (const id of this.#targetWidgets(tree, this.#hit(tree, x, y))) {
      const styled = tree.scene.get(id).state.content.styledText;
      if (!styled?.links.length) continue;
      const item = tree.layout.get(id);
      if (item.text === null || !item.paint.typography) return null;
      const point = this.#sliderPoint(tree, id, { x, y });
      if (!point) return null;
      const box = item.textRect ?? item.contentRect;
      const link = tree.painter.text.linkAt(
        item.text,
        item.paint.typography,
        box.width,
        { state: styled },
        point.x - box.left,
        point.y - box.top,
        item.textWrap ?? null,
      );
      if (link === null) return null;
      const target = styled.links[link];
      return target ? { id, link, href: target.href } : null;
    }
    return null;
  }

  /** A second release close in time and place is a double-click: report the
   *  word under it to the nearest widget on the path that asked for words. */
  #doubleClickWord(tree: SkiaTree, x: number, y: number): void {
    const now = performance.now();
    const last = tree.lastRelease;
    tree.lastRelease = { time: now, x, y };
    if (!continuesClickSequence(last, { x, y, time: now })) return;
    tree.lastRelease = null;
    const path = this.#targetWidgets(tree, this.#hit(tree, x, y));
    const owner = path.find((id) => tree.scene.get(id).state.interactions.word);
    if (owner === undefined) return;
    for (const id of path) {
      const item = tree.layout.get(id);
      if (item.text === null || !item.paint.typography) continue;
      const point = this.#sliderPoint(tree, id, { x, y });
      if (!point) return;
      const box = item.textRect ?? item.contentRect;
      const styled = tree.scene.get(id).state.content.styledText;
      const word = tree.painter.text.wordAt(
        item.text,
        item.paint.typography,
        box.width,
        styled ? { state: styled } : null,
        point.x - box.left,
        point.y - box.top,
        item.textWrap ?? null,
      );
      if (word) tree.events({ type: "word", id: owner, word, x, y });
      return;
    }
  }

  #updateHoverLink(tree: SkiaTree, x: number | null, y: number | null): void {
    const next = x === null || y === null ? null : this.#styledLink(tree, x, y);
    const current = tree.hoverLink;
    if (current?.id === next?.id && current?.link === next?.link) return;
    // The painter reads it on the host's next draw. A move from one link
    // straight onto another in the same text changes neither the hover path
    // nor the cursor, so nothing else asks for that draw.
    tree.hoverLink = next;
    tree.invalidate();
  }

  pointerCursor(tree: SkiaTree): PaintState["cursor"] | null {
    if (tree.stopped || this.#trees.get(tree.scene.rootId) !== tree) return null;
    if (tree.hoverLink) return "pointer";
    tree.flush();
    const prepared = this.#preparedPath.get(tree);
    const path =
      prepared &&
      prepared.left === tree.left &&
      prepared.top === tree.top &&
      prepared.observation === tree.pointerPresentation &&
      prepared.scene === tree.scene.revision &&
      prepared.layout === tree.hitRevision &&
      prepared.layoutObject === tree.layout
        ? prepared.path
        : this.#preparePointerPresentation(tree);
    const observation = tree.pointerPresentation;
    for (const id of path) {
      const node = tree.scene.get(id);
      if (node.kind === "slider" && observation) {
        const { thumb } = sliderGeometry(
          tree.layout.get(id).contentRect,
          {
            min: requireSkiaState(node.state.control.min, "node.state.control.min"),
            max: requireSkiaState(node.state.control.max, "node.state.control.max"),
            value: Number(node.state.control.value),
          },
          node.state.control.orientation,
          node.state.control.scale,
          node.state.control.marks,
        );
        const point = this.#sliderPoint(tree, id, observation);
        if (
          point &&
          point.x >= thumb.left &&
          point.x < thumb.right &&
          point.y >= thumb.top &&
          point.y < thumb.bottom
        )
          return tree.sliderActive.has(id)
            ? SLIDER_DEFAULTS.thumbActiveCursor
            : SLIDER_DEFAULTS.thumbCursor;
      }
      // A document's link shows the pointer, as the word processor's
      // `a { cursor: pointer }` does.
      const rich = tree.richTexts.get(id);
      if (rich && observation) {
        const point = this.#sliderPoint(tree, id, observation);
        if (point && rich.overLink(point.x, point.y)) return "pointer";
      }
      // Scroll bars show the arrow, as the DOM's do, whatever the scroller's
      // own cursor (a code editor's I-beam).
      const item = tree.layout.get(id);
      if (item.scrollbarGutter && observation) {
        const point = this.#sliderPoint(tree, id, observation);
        const client = clientBoxRect(item.rect, item.paint, item.scrollbarGutter);
        const padding = paddingBoxRect(item.rect, item.paint);
        if (
          point &&
          point.x >= padding.left &&
          point.x < padding.right &&
          point.y >= padding.top &&
          point.y < padding.bottom &&
          (point.x >= client.right || point.y >= client.bottom)
        )
          return "default";
      }
      const cursor = item.paint.cursor;
      if (cursor !== undefined) return cursor;
    }
    return null;
  }

  #targetWidgets(tree: SkiaTree, hit: WidgetId | null): WidgetId[] {
    const path: WidgetId[] = [];
    for (let id = hit; id !== null; id = tree.scene.get(id).parent) path.push(id);
    return path;
  }

  #pointerTarget(tree: SkiaTree, path: readonly WidgetId[]): WidgetId | null {
    return (
      path.find((id) => {
        const node = tree.scene.get(id);
        return isPressTarget(node.kind, node.state.interactions);
      }) ?? null
    );
  }

  /** Where a pointer sample is delivered: the nearest widget with a say in
   *  the pointer stream. Besides a hover/press target that includes a drag
   *  owner and a drag blocker, so the shared drag recognizer sees the same
   *  owner, and the same `noDrag()` between it and the press, that the DOM
   *  renderer's deepest-element target gives it. */
  #pointerStreamTarget(tree: SkiaTree, path: readonly WidgetId[]): WidgetId | null {
    return (
      path.find((id) => {
        const { drag, dragBlock } = tree.scene.get(id).state.interactions;
        return drag || dragBlock || this.#pointerTarget(tree, [id]) !== null;
      }) ?? null
    );
  }

  #press(
    tree: SkiaTree,
    id: WidgetId,
    x: number,
    y: number,
    keys: EventModifiers,
    pointerId?: number,
    pointerType: "mouse" | "touch" | "pen" | "unknown" = "mouse",
    hit: WidgetId = id,
  ): void {
    const node = tree.scene.get(id);
    if (node.kind === "button") throw new Error("Skia Button press requires shared behavior");
    if (node.kind === "checkbox" || node.kind === "radio")
      throw new Error("Skia check activation requires shared behavior");
    tree.flush();
    if (!this.#eligible(tree, id)) return;
    const clickCount = this.#countPress(tree, id, x, y, pointerId, pointerType);
    if (node.kind in frameIntents) {
      const type = frameIntents[node.kind as keyof typeof frameIntents];
      tree.events({
        type: "window-frame",
        id: tree.scene.rootId,
        event: { type: "intent", intent: { type } },
      });
    } else {
      tree.events({
        type: "press",
        // A surface hears which of its widgets was pressed, as in the DOM: a
        // press on an overlay's panel is not one on its backdrop.
        id: node.kind === "surface" ? hit : id,
        button: 0,
        clientX: x,
        clientY: y,
        clickCount,
        ...(pointerId === undefined ? {} : { pointerId }),
        pointerType,
        bounds: tree.visualRect(id),
        modifiers: keys,
      });
    }
  }

  #sendPointer(tree: SkiaTree, id: WidgetId, sample: SkiaPointerSample, bounds?: Rect) {
    const pointerId = sample.pointerId ?? 1;
    const previous = tree.pointerSamples.get(pointerId);
    const buttonMask = pointerButtonBit(sample.button);
    const buttons =
      sample.buttons ??
      (sample.type === "up" || sample.type === "cancel"
        ? 0
        : sample.type === "down"
          ? buttonMask
          : tree.activePointers.has(pointerId)
            ? (previous?.buttons ?? 1)
            : 0);
    const pointerType = sample.pointerType ?? previous?.pointerType ?? "mouse";
    const primary = sample.primary ?? previous?.primary ?? true;
    tree.pointerSamples.set(pointerId, { ...sample, buttons, pointerType, primary });
    return tree.events({
      type: "pointer",
      id,
      phase: sample.type,
      pointerId,
      pointerType,
      primary,
      button: sample.button ?? 0,
      buttons,
      detail: 1,
      clientX: sample.x,
      clientY: sample.y,
      movementX: sample.movementX ?? (previous ? sample.x - previous.x : 0),
      movementY: sample.movementY ?? (previous ? sample.y - previous.y : 0),
      pressure: sample.pressure ?? (buttons ? 0.5 : 0),
      bounds: bounds ?? tree.visualRect(id),
      modifiers: sample.modifiers ?? modifiers,
    });
  }

  /** A press's click count: one more than the last press's when it was on the
   * same widget, by the same pointer, within 500ms and 4px (a double-click).
   * Each finger on a touch screen is a pointer of its own, so two taps are
   * one sequence when both were touches, as a browser counts a double-tap. */
  #countPress(
    tree: SkiaTree,
    id: WidgetId,
    x: number,
    y: number,
    pointerId: number | undefined,
    pointerType: "mouse" | "touch" | "pen" | "unknown",
  ): number {
    const now = performance.now();
    const prior = tree.lastPress;
    const count =
      pointerId !== undefined &&
      prior &&
      prior.id === id &&
      (prior.pointerId === pointerId ||
        (pointerType === "touch" && prior.pointerType === "touch")) &&
      continuesClickSequence(prior, { x, y, time: now })
        ? prior.count + 1
        : 1;
    tree.lastPress =
      pointerId === undefined ? null : { id, pointerId, pointerType, x, y, time: now, count };
    return count;
  }

  #sendButtonPointer(tree: SkiaTree, id: WidgetId, sample: SkiaPointerSample, inside: boolean) {
    if (sample.type === "move") throw new Error("Button behavior does not accept pointer moves");
    const pointerId = sample.pointerId ?? 1;
    const previous = tree.pointerSamples.get(pointerId);
    const buttonMask = pointerButtonBit(sample.button);
    const buttons =
      sample.buttons ?? (sample.type === "up" || sample.type === "cancel" ? 0 : buttonMask);
    const pointerType = sample.pointerType ?? previous?.pointerType ?? "mouse";
    const primary = sample.primary ?? previous?.primary ?? true;
    tree.pointerSamples.set(pointerId, { ...sample, buttons, pointerType, primary });
    let tracked = tree.buttonPointerOperations.get(pointerId);
    if (sample.type === "down") {
      tracked = {
        id,
        operation: tree.inputs.beginButtonOperation(id, "pointer"),
        bounds: tree.visualRect(id),
        clicks: this.#countPress(tree, id, sample.x, sample.y, pointerId, pointerType),
      };
      tree.buttonPointerOperations.set(pointerId, tracked);
    }
    if (!tracked || tracked.id !== id) return undefined;
    const result = tree.inputs.button({
      type: "button-pointer",
      id,
      operation: tracked.operation,
      phase: sample.type,
      inside,
      sample: {
        pointerId,
        pointerType,
        primary,
        button: sample.button ?? 0,
        buttons,
        detail: tracked.clicks,
        clientX: sample.x,
        clientY: sample.y,
        movementX: sample.movementX ?? (previous ? sample.x - previous.x : 0),
        movementY: sample.movementY ?? (previous ? sample.y - previous.y : 0),
        pressure: sample.pressure ?? (buttons ? 0.5 : 0),
        bounds: tracked.bounds,
        modifiers: sample.modifiers ?? modifiers,
      },
    });
    if (sample.type !== "down" && tree.buttonPointerOperations.get(pointerId) === tracked)
      tree.buttonPointerOperations.delete(pointerId);
    return result.response;
  }

  #sendCheckPointer(tree: SkiaTree, id: WidgetId, sample: SkiaPointerSample, inside: boolean) {
    if (sample.type === "move") throw new Error("Check behavior does not accept pointer moves");
    const pointerId = sample.pointerId ?? 1;
    const previous = tree.pointerSamples.get(pointerId);
    const buttonMask = pointerButtonBit(sample.button);
    const buttons =
      sample.buttons ?? (sample.type === "up" || sample.type === "cancel" ? 0 : buttonMask);
    const pointerType = sample.pointerType ?? previous?.pointerType ?? "mouse";
    const primary = sample.primary ?? previous?.primary ?? true;
    tree.pointerSamples.set(pointerId, { ...sample, buttons, pointerType, primary });
    let tracked = tree.checkPointerOperations.get(pointerId);
    if (sample.type === "down") {
      tracked = {
        id,
        operation: tree.inputs.beginCheckOperation(id, "pointer"),
        bounds: tree.visualRect(id),
      };
      tree.checkPointerOperations.set(pointerId, tracked);
    }
    if (!tracked || tracked.id !== id) return undefined;
    const result = tree.inputs.check({
      type: "check-pointer",
      id,
      operation: tracked.operation,
      phase: sample.type,
      inside,
      sample: {
        pointerId,
        pointerType,
        primary,
        button: sample.button ?? 0,
        buttons,
        detail: 1,
        clientX: sample.x,
        clientY: sample.y,
        movementX: sample.movementX ?? (previous ? sample.x - previous.x : 0),
        movementY: sample.movementY ?? (previous ? sample.y - previous.y : 0),
        pressure: sample.pressure ?? (buttons ? 0.5 : 0),
        bounds: tracked.bounds,
        modifiers: sample.modifiers ?? modifiers,
      },
    });
    if (sample.type !== "down" && tree.checkPointerOperations.get(pointerId) === tracked)
      tree.checkPointerOperations.delete(pointerId);
    return result.response;
  }

  /** The part of a pixel each tree's pixel wheels have yet to scroll. */
  readonly #wheelCarry = new WeakMap<SkiaTree, { x: number; y: number }>();

  /** Returns whether widget handling or default scrolling consumed the sample.
   *  Rich-text and code-editor viewports scroll inside their capability;
   *  every other scroller is the shared scroll policy's. */
  wheel(tree: SkiaTree, sample: SkiaWheelSample): boolean {
    noteTurn(
      "wheel.deltaY",
      Math.abs(sample.deltaY) * (sample.unit === "line" ? (sample.lineStep ?? 16) : 1),
    );
    return timeTurn("wheel", () => this.#wheel(tree, sample));
  }

  #wheel(tree: SkiaTree, sample: SkiaWheelSample): boolean {
    if (tree.stopped) throw new Error("Skia tree is unmounted");
    if (![sample.x, sample.y, sample.deltaX, sample.deltaY].every(Number.isFinite))
      throw new Error("Wheel values must be finite");
    const unit = sample.unit ?? "pixel";
    const hit = this.#hit(tree, sample.x, sample.y);
    if (hit === null) return false;
    const path = this.#targetWidgets(tree, hit),
      keys = sample.modifiers ?? modifiers;
    const response = tree.events({
      type: "wheel",
      id: hit,
      deltaX: sample.deltaX,
      deltaY: sample.deltaY,
      unit,
      clientX: sample.x,
      clientY: sample.y,
      bounds: tree.visualRect(hit),
      modifiers: keys,
      ...(sample.pinch ? { pinch: true } : {}),
    });
    if (treeStopped(tree) || response.type === "consume" || response.type === "prevent-default")
      return true;
    // A pinch nobody handled scrolls nothing.
    if (sample.pinch) return false;
    const terminalHit = path.find((id) => tree.isTerminal(id));
    if (terminalHit !== undefined) {
      const terminal = tree.terminal(terminalHit);
      const point = this.#sliderPoint(tree, terminalHit, sample);
      const ticks = Math.max(
        1,
        Math.round(
          Math.abs(sample.deltaY) / (unit === "pixel" ? terminal.session.cellHeight * 3 : 3),
        ),
      );
      for (let i = 0; i < Math.min(ticks, 100); i++)
        terminal.pointer("wheel", point?.x ?? 0, point?.y ?? 0, sample.deltaY < 0 ? 64 : 65, keys);
      return true;
    }
    const richHit = path.find((id) => tree.isRichText(id));
    if (richHit !== undefined && !keys.ctrl && !path.some((id) => tree.isEditor(id))) {
      const factor =
        unit === "line"
          ? (sample.lineStep ?? 16)
          : unit === "page"
            ? tree.layout.get(richHit).contentRect.height
            : 1;
      tree.richText(richHit).scroll(sample.deltaX * factor, sample.deltaY * factor);
      return true;
    }
    const editingHit = path.find((id) => tree.isEditor(id));
    if (editingHit !== undefined && !keys.ctrl) {
      const factor =
        unit === "line"
          ? (sample.lineStep ?? 16)
          : unit === "page"
            ? tree.editor(editingHit).box.height
            : 1;
      tree.editor(editingHit).scroll(sample.deltaX * factor, sample.deltaY * factor);
      return true;
    }
    // Which scroller takes the rest, and how far, is the shared scroll
    // policy's (#1505); this tree only reports and realizes offsets.
    // A wheel that reports pixels, or parts of a line (a trackpad), scrolls
    // by whole backing pixels, as a browser's compositor does: a scroll by
    // part of a pixel cannot move the pixels already drawn
    // (`scroll-shift.ts`), so every frame of a fling drew the whole window
    // again. What is left over is carried to the next wheel, so slow
    // scrolling still adds up; turning round drops it.
    const step = unit === "pixel" ? 1 : unit === "line" ? sample.lineStep : undefined;
    // A zoom wheel (Ctrl) is the host's, and scrolls nothing here.
    if (step === undefined || keys.ctrl)
      return tree.inputs.wheel({
        id: hit,
        deltaX: sample.deltaX,
        deltaY: sample.deltaY,
        unit,
        ...(sample.lineStep === undefined ? {} : { lineStep: sample.lineStep }),
        modifiers: keys,
      });
    const scale = tree.target.scale,
      carry = this.#wheelCarry.get(tree) ?? { x: 0, y: 0 };
    const whole = (delta: number, axis: "x" | "y") => {
      if (delta === 0) return 0;
      const wanted = delta * step + (Math.sign(carry[axis]) === Math.sign(delta) ? carry[axis] : 0);
      const moved = Math.trunc(wanted * scale + Math.sign(wanted) * 1e-6) / scale;
      carry[axis] = wanted - moved;
      return moved;
    };
    const deltaX = whole(sample.deltaX, "x"),
      deltaY = whole(sample.deltaY, "y");
    this.#wheelCarry.set(tree, carry);
    // Still short of a pixel: taken, and owed.
    if (deltaX === 0 && deltaY === 0) return true;
    return tree.inputs.wheel({ id: hit, deltaX, deltaY, unit: "pixel", modifiers: keys });
  }

  #sliderPoint(tree: SkiaTree, id: WidgetId, sample: { readonly x: number; readonly y: number }) {
    const ancestry: WidgetId[] = [];
    for (
      let current: WidgetId | null = id;
      current !== null;
      current = tree.scene.get(current).parent
    )
      ancestry.push(current);
    let point: { x: number; y: number } | null = {
      x: sample.x - tree.left,
      y: sample.y - tree.top,
    };
    for (const ancestor of ancestry.reverse()) {
      point = inverseTransformPoint(tree.layout.get(ancestor).transform, point);
      if (!point) return null;
    }
    return point;
  }

  #scrollbarPointer(
    tree: SkiaTree,
    sample: SkiaPointerSample,
    pointerId: number,
    path: readonly WidgetId[],
  ): boolean {
    const held = tree.scrollbarPointers.get(pointerId);
    if (held) {
      if (
        sample.type === "move" &&
        sample.streamCapture !== "lost" &&
        held.drag &&
        tree.scene.has(held.id)
      ) {
        const point = this.#sliderPoint(tree, held.id, sample);
        if (point) {
          const metrics = tree.scrollMetrics(held.id);
          const item = tree.layout.get(held.id);
          const geometry = skiaScrollbarGeometry(
            { ...metrics, scrollLeft: 0, scrollTop: 0 },
            item.scrollbarGutter,
          );
          const bar = held.axis === "vertical" ? geometry.vertical : geometry.horizontal;
          if (bar) {
            const trackLength = held.axis === "vertical" ? bar.track.height : bar.track.width;
            const thumbLength = held.axis === "vertical" ? bar.thumb.height : bar.thumb.width;
            const buttonLength = held.axis === "vertical" ? bar.start.height : bar.start.width;
            const travel = trackLength - buttonLength * 2 - thumbLength;
            const extent = held.axis === "vertical" ? metrics.scrollHeight : metrics.scrollWidth;
            const viewport = held.axis === "vertical" ? metrics.height : metrics.width;
            const coordinate = held.axis === "vertical" ? point.y : point.x;
            const next =
              held.offset + ((coordinate - held.start) / Math.max(1, travel)) * (extent - viewport);
            const previous = tree.scrollPosition(held.id);
            tree.scrollTo(
              held.id,
              held.axis === "horizontal" ? next : previous.left,
              held.axis === "vertical" ? next : previous.top,
            );
          }
        }
      }
      if (sample.type === "up" || sample.type === "cancel" || sample.streamCapture === "lost") {
        tree.scrollbarPointers.delete(pointerId);
        tree.pointerStreamCaptures.delete(pointerId);
        tree.pointerLifetimes.delete(pointerId);
      }
      return true;
    }
    if (sample.type !== "down" || (sample.button ?? 0) !== 0) return false;
    const contains = (rect: Rect, x: number, y: number) =>
      x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
    for (const id of path) {
      const item = tree.layout.get(id);
      if (!item.scrollbarGutter) continue;
      const point = this.#sliderPoint(tree, id, sample);
      if (!point) continue;
      const metrics = tree.scrollMetrics(id);
      const offset = tree.scrollPosition(id);
      const geometry = skiaScrollbarGeometry(
        { ...metrics, scrollLeft: offset.left, scrollTop: offset.top },
        item.scrollbarGutter,
      );
      const hit = (bar: SkiaScrollbarAxis | null, axis: "horizontal" | "vertical") => {
        if (!bar || !contains(bar.track, point.x, point.y)) return false;
        const coordinate = axis === "vertical" ? point.y : point.x;
        const thumbStart = axis === "vertical" ? bar.thumb.top : bar.thumb.left;
        const thumbEnd = axis === "vertical" ? bar.thumb.bottom : bar.thumb.right;
        const startButtonEnd = axis === "vertical" ? bar.start.bottom : bar.start.right;
        const endButtonStart = axis === "vertical" ? bar.end.top : bar.end.left;
        const viewport = axis === "vertical" ? metrics.height : metrics.width;
        const current = axis === "vertical" ? offset.top : offset.left;
        const drag = coordinate >= thumbStart && coordinate < thumbEnd;
        tree.scrollbarPointers.set(pointerId, {
          id,
          axis,
          start: coordinate,
          offset: current,
          drag,
        });
        if (!drag) {
          const delta =
            coordinate < startButtonEnd
              ? -40
              : coordinate >= endButtonStart
                ? 40
                : coordinate < thumbStart
                  ? -viewport * 0.875
                  : viewport * 0.875;
          tree.scrollTo(
            id,
            axis === "horizontal" ? current + delta : offset.left,
            axis === "vertical" ? current + delta : offset.top,
          );
        }
        return true;
      };
      if (hit(geometry.vertical, "vertical") || hit(geometry.horizontal, "horizontal")) return true;
      if (geometry.corner && contains(geometry.corner, point.x, point.y)) {
        tree.scrollbarPointers.set(pointerId, {
          id,
          axis: "vertical",
          start: point.y,
          offset: offset.top,
          drag: false,
        });
        return true;
      }
    }
    return false;
  }

  /** A primary press on selectable text — a selectable paragraph or a PDF
   *  page's text layer — starts a selection there (two clicks a word, three
   *  the whole text, Shift extends), a drag extends it across every
   *  selectable text it passes in document order, and a press anywhere else
   *  clears it, as a browser's selection does. The press itself goes on to
   *  the widgets as usual. */
  #textSelectionPointer(
    tree: SkiaTree,
    sample: SkiaPointerSample,
    pointerId: number,
    targets: readonly WidgetId[],
  ): void {
    const selection = tree.textSelection;
    if (sample.type === "down") {
      if ((sample.button ?? 0) !== 0) return;
      const page = targets.find(
        (candidate) => tree.scene.has(candidate) && tree.scene.get(candidate).kind === "pdf-page",
      );
      // A page that declares itself focusable takes the focus when pressed,
      // as a browser focuses a tabindex element on mousedown; a copy chord
      // then reaches it (keyDefault).
      if (
        page !== undefined &&
        tree.scene.get(page).state.semantics.focusable &&
        this.#eligible(tree, page)
      )
        this.#focus(tree, page, false);
      const place = this.#selectionPlaceUnder(tree, targets, sample);
      if (place)
        selection.press(place.id, pointerId, place.offset, {
          x: sample.x,
          y: sample.y,
          time: performance.now(),
          extend: (sample.modifiers ?? modifiers).shift,
        });
      else selection.clear();
      return;
    }
    if (!selection.dragging(pointerId)) return;
    if (sample.type === "move") {
      const place =
        this.#selectionPlaceUnder(tree, targets, sample) ??
        this.#nearestSelectionPlace(tree, sample);
      if (place) selection.drag(pointerId, place.id, place.offset);
    } else selection.release(pointerId);
  }

  /** Where in selectable text a pointer is: the nearest widget on its hit
   *  path that has selectable text, and the offset there. */
  #selectionPlaceUnder(
    tree: SkiaTree,
    targets: readonly WidgetId[],
    sample: { readonly x: number; readonly y: number },
  ): { readonly id: WidgetId; readonly offset: number } | null {
    tree.flush();
    for (const id of targets) {
      if (!tree.hasSelectableText(id)) continue;
      const offset = this.#selectionOffset(tree, id, sample);
      return offset === null ? null : { id, offset };
    }
    return null;
  }

  /** A drag off every selectable text (between two paragraphs, past a
   *  document's end) selects to the nearest one: the text on the pointer's
   *  line, else the nearest above or below it. */
  #nearestSelectionPlace(
    tree: SkiaTree,
    sample: { readonly x: number; readonly y: number },
  ): { readonly id: WidgetId; readonly offset: number } | null {
    tree.flush();
    const nearest: { id: WidgetId | null } = { id: null };
    let bestScore = Infinity;
    tree.scene.walk((node) => {
      if (!tree.hasSelectableText(node.id)) return;
      const point = this.#sliderPoint(tree, node.id, sample);
      if (!point) return;
      const box = this.#selectionBox(tree, node.id);
      const dy =
        point.y < box.top ? box.top - point.y : point.y > box.bottom ? point.y - box.bottom : 0;
      const dx =
        point.x < box.left ? box.left - point.x : point.x > box.right ? point.x - box.right : 0;
      const score = dy * 1000 + dx;
      if (score < bestScore) {
        bestScore = score;
        nearest.id = node.id;
      }
    });
    const best = nearest.id;
    if (best === null) return null;
    const offset = this.#selectionOffset(tree, best, sample);
    return offset === null ? null : { id: best, offset };
  }

  /** The box a widget's selectable text is laid out in. */
  #selectionBox(tree: SkiaTree, id: WidgetId): Rect {
    return tree.selectableParagraph(id)?.box ?? tree.layout.get(id).contentRect;
  }

  /** The offset into a widget's selectable text nearest a pointer. */
  #selectionOffset(
    tree: SkiaTree,
    id: WidgetId,
    sample: { readonly x: number; readonly y: number },
  ): number | null {
    if (tree.scene.get(id).kind === "pdf-page") {
      const point = this.#pdfPagePoint(tree, id, sample);
      return point ? tree.pdfPages.offsetAt(id, point.x, point.y) : null;
    }
    const paragraph = tree.selectableParagraph(id);
    const point = paragraph && this.#sliderPoint(tree, id, sample);
    if (!paragraph || !point) return null;
    return tree.painter.text.offsetAt(
      paragraph.text,
      paragraph.typography,
      paragraph.box.width,
      paragraph.styled,
      point.x - paragraph.box.left,
      point.y - paragraph.box.top,
      paragraph.wrap,
    );
  }

  /** A pointer's place on a PDF page, from the page's top left. */
  #pdfPagePoint(tree: SkiaTree, id: WidgetId, sample: { readonly x: number; readonly y: number }) {
    tree.flush();
    const point = this.#sliderPoint(tree, id, sample);
    if (!point) return null;
    const rect = tree.layout.get(id).contentRect;
    return { x: point.x - rect.left, y: point.y - rect.top };
  }

  /**
   * A pointer over (or pressed on) a VectorCanvas, as the DOM overlay
   * reports it: scene units, the overlay handle under it, and a
   * double-click on the second primary release. Presses and hovers count
   * only over the drawn scene; a pressed pointer is followed anywhere until
   * it is released. False when the sample is not the canvas's.
   */
  #vectorPointer(
    tree: SkiaTree,
    id: WidgetId,
    sample: SkiaPointerSample,
    pointerId: number,
  ): boolean {
    const scene = tree.scene.get(id).state.content.vectorCanvas;
    const point = this.#sliderPoint(tree, id, sample);
    if (!scene || !point) return false;
    const content = tree.layout.get(id).contentRect;
    const x = point.x - content.left;
    const y = point.y - content.top;
    const dragging = tree.vectorDrags.get(pointerId) === id;
    const over = x >= 0 && y >= 0 && x < scene.width && y < scene.height;
    if (!dragging && !over) return false;
    if (sample.type === "down") {
      this.#focus(tree, id, false);
      tree.vectorDrags.set(pointerId, id);
    }
    const at = vectorScenePoint(scene, x, y);
    const hit = vectorHitAt(scene.overlay, at.x, at.y);
    const button = sample.button ?? 0;
    const previous = tree.pointerSamples.get(pointerId);
    const buttons =
      sample.buttons ??
      (sample.type === "up" || sample.type === "cancel"
        ? 0
        : sample.type === "down"
          ? pointerButtonBit(button)
          : dragging
            ? (previous?.buttons ?? 1)
            : 0);
    const pointerType = sample.pointerType ?? previous?.pointerType ?? "mouse";
    tree.pointerSamples.set(pointerId, { ...sample, buttons, pointerType });
    const keys = {
      shift: sample.modifiers?.shift ?? false,
      alt: sample.modifiers?.alt ?? false,
      ctrl: sample.modifiers?.ctrl ?? false,
      meta: sample.modifiers?.meta ?? false,
    };
    tree.events({
      type: "vector-canvas-pointer",
      id,
      sample: {
        phase: sample.type,
        ...at,
        pointerId,
        pointerType,
        button,
        buttons,
        pressure: sample.pressure ?? (buttons ? 0.5 : 0),
        modifiers: keys,
        hit,
      },
    });
    if (sample.type === "up" || sample.type === "cancel") {
      tree.vectorDrags.delete(pointerId);
    }
    if (sample.type === "up" && button === 0 && tree.scene.has(id)) {
      const now = performance.now();
      const prior = tree.vectorRelease;
      const count =
        prior &&
        prior.id === id &&
        now - prior.time <= 500 &&
        Math.hypot(sample.x - prior.x, sample.y - prior.y) <= 4
          ? prior.count + 1
          : 1;
      tree.vectorRelease = { id, x: sample.x, y: sample.y, time: now, count };
      if (count === 2)
        tree.events({
          type: "vector-canvas-double-click",
          id,
          click: { ...at, button, modifiers: keys, hit },
        });
    }
    return true;
  }

  #sliderFacts(tree: SkiaTree, id: WidgetId, sample: SkiaPointerSample) {
    tree.flush();
    const point = this.#sliderPoint(tree, id, sample);
    if (!point) return { fraction: null, onThumb: false };
    const rect = tree.layout.get(id).contentRect;
    const control = tree.scene.get(id).state.control;
    const fraction = sliderPointerFraction(rect, point, control.orientation);
    if (fraction === null) return { fraction: null, onThumb: false };
    const { thumb } = sliderGeometry(
      rect,
      {
        min: requireSkiaState(control.min, "control.min"),
        max: requireSkiaState(control.max, "control.max"),
        value: Number(control.value),
      },
      control.orientation,
      control.scale,
      control.marks,
    );
    return {
      fraction,
      onThumb:
        point.x >= thumb.left &&
        point.x <= thumb.right &&
        point.y >= thumb.top &&
        point.y <= thumb.bottom,
    };
  }

  #applySliderEffects(
    tree: SkiaTree,
    id: WidgetId,
    operation: number,
    effects: readonly SliderControlEffect[],
  ): KeyDeliveryResult {
    let delivered: KeyDeliveryResult = {
      handled: false,
      response: { type: "ignored" },
      nativeDefault: "allow",
    };
    const merge = (next: KeyDeliveryResult) => {
      delivered = {
        handled: delivered.handled || next.handled,
        response: strongerRoutingResponse(delivered.response, next.response),
        nativeDefault:
          delivered.nativeDefault === "suppress" || next.nativeDefault === "suppress"
            ? "suppress"
            : "allow",
      };
    };
    for (const effect of effects) {
      if (effect.type === "restore-native-value")
        throw new Error("Skia Slider cannot restore a native value");
      if (effect.operation !== operation) continue;
      if (effect.type === "request-logical-capture") {
        const tracked = tree.sliderPointerOperations.get(effect.pointerId);
        if (!tracked || tracked.id !== id || tracked.operation !== operation) continue;
        const confirmed = tree.pointerStreamCaptures.get(effect.pointerId) === "confirmed";
        if (confirmed)
          tree.captures.set(effect.pointerId, {
            id,
            bounds: tracked.bounds,
            sliderOperation: operation,
          });
        const result = tree.inputs.slider({
          type: "slider-capture-result",
          id,
          operation,
          pointerId: effect.pointerId,
          result: confirmed ? "confirmed" : "refused",
        });
        merge(result);
        merge(this.#applySliderEffects(tree, id, operation, result.effects));
      } else this.releaseSliderCapture(tree, id, operation, effect.pointerId);
    }
    return delivered;
  }

  #sendSliderPointer(
    tree: SkiaTree,
    id: WidgetId,
    sample: SkiaPointerSample,
  ): SliderControlResult | undefined {
    const pointerId = sample.pointerId ?? 1;
    let tracked = tree.sliderPointerOperations.get(pointerId);
    let measured: { fraction: number | null; onThumb: boolean } | null = null;
    if (sample.type !== "cancel" && tree.scene.has(id) && !tree.pendingSliderProjections.has(id))
      measured = this.#sliderFacts(tree, id, sample);
    if (!measured && !tracked) return undefined;
    const facts = measured ?? {
      fraction: null,
      onThumb: requireSkiaState(tracked, "tracked").onThumb,
    };
    if (sample.type === "down") {
      tracked = {
        id,
        operation: tree.inputs.beginSliderOperation(id, "pointer"),
        bounds: tree.visualRect(id),
        onThumb: facts.onThumb,
      };
      tree.sliderPointerOperations.set(pointerId, tracked);
    }
    if (!tracked || tracked.id !== id) return undefined;
    const previous = tree.pointerSamples.get(pointerId);
    tree.pointerSamples.set(pointerId, sample);
    const result = tree.inputs.slider({
      type: "slider-pointer",
      id,
      operation: tracked.operation,
      phase: sample.type,
      pointerId,
      fraction: facts.fraction,
      onThumb: tracked.onThumb,
      streamCapture:
        sample.streamCapture === "lost"
          ? "lost"
          : (tree.pointerStreamCaptures.get(pointerId) ?? "refused"),
      sample: {
        pointerId,
        pointerType: sample.pointerType ?? previous?.pointerType ?? "mouse",
        primary: sample.primary ?? previous?.primary ?? true,
        button: sample.button ?? 0,
        buttons: sample.buttons ?? (sample.type === "down" ? 1 : 0),
        detail: 1,
        clientX: sample.x,
        clientY: sample.y,
        movementX: sample.movementX ?? (previous ? sample.x - previous.x : 0),
        movementY: sample.movementY ?? (previous ? sample.y - previous.y : 0),
        pressure: sample.pressure ?? (sample.type === "up" || sample.type === "cancel" ? 0 : 0.5),
        bounds: tracked.bounds,
        modifiers: sample.modifiers ?? modifiers,
      },
    });
    const effectDelivery = this.#applySliderEffects(tree, id, tracked.operation, result.effects);
    if (
      sample.type === "down" &&
      tree.sliderPointerOperations.get(pointerId) === tracked &&
      tree.captures.get(pointerId)?.sliderOperation !== tracked.operation
    )
      tree.sliderPointerOperations.delete(pointerId);
    if (sample.type === "up" || sample.type === "cancel")
      if (tree.sliderPointerOperations.get(pointerId) === tracked)
        tree.sliderPointerOperations.delete(pointerId);
    return {
      handled: result.handled || effectDelivery.handled,
      response: strongerRoutingResponse(result.response, effectDelivery.response),
      nativeDefault:
        result.nativeDefault === "suppress" || effectDelivery.nativeDefault === "suppress"
          ? "suppress"
          : "allow",
      effects: [],
    };
  }

  #fileDragOwner(tree: SkiaTree, id: WidgetId): SkiaFileDragOwner {
    return { tree, id, path: this.#targetWidgets(tree, id).map((value) => tree.scene.get(value)) };
  }

  #fileDragOwnerCurrent(
    owner: SkiaFileDragOwner,
    capability: "fileDragSource" | "fileDropTarget",
  ): boolean {
    const { tree, id, path } = owner;
    return (
      this.#current(tree) &&
      path.every(
        (node, index) =>
          attachedSceneNode(tree, node.id) === node &&
          node.parent === (path[index + 1]?.id ?? null),
      ) &&
      tree.scene.get(id).state.interactions[capability] === true &&
      this.#eligible(tree, id)
    );
  }

  #fileDragCurrent(drag: SkiaFileDrag, revision = drag.revision): boolean {
    return (
      this.#fileDrag === drag &&
      drag.revision === revision &&
      drag.source.tree.pointerLifetimes.get(drag.pointerId) === drag.lifetime &&
      !drag.lifetime.retiring &&
      this.#fileDragOwnerCurrent(drag.source, "fileDragSource")
    );
  }

  #finishFileDrag(
    drag: SkiaFileDrag,
    drop?: { owner: SkiaFileDragOwner; x: number; y: number; alt: boolean },
    skipSource = false,
  ): void {
    if (this.#fileDrag !== drag) return;
    this.#fileDrag = null;
    drag.revision++;
    const target = drag.target;
    drag.target = null;
    const failures: unknown[] = [];
    const attempt = (run: () => void) => {
      try {
        run();
      } catch (error) {
        failures.push(error);
      }
    };
    if (drag.started && drag.source.tree.pointerLifetimes.get(drag.pointerId) === drag.lifetime) {
      // Retire the exact pointer acquisition before completion callbacks can
      // acquire its id again. Reuse ordinary cancellation identity checks,
      // keeping the hover observation independent from drag completion.
      const snapshot = this.#snapshotHostPointer(drag.source.tree, drag.pointerId, drag.lifetime);
      this.#cancelHostPointer(
        drag.source.tree,
        { ...snapshot, fileDrag: null, presentation: null },
        failures,
      );
    }
    if (drop && this.#fileDragOwnerCurrent(drop.owner, "fileDropTarget")) {
      attempt(() =>
        drop.owner.tree.events({
          type: "file-drop",
          id: drop.owner.id,
          point: { x: drop.x, y: drop.y, modifiers: { alt: drop.alt } },
          drop: { type: "internal", paths: drag.paths, itemId: drag.itemId },
        }),
      );
    } else if (target && this.#fileDragOwnerCurrent(target, "fileDropTarget")) {
      attempt(() => target.tree.events({ type: "file-drop-leave", id: target.id }));
    }
    if (
      drag.started &&
      !skipSource &&
      !this.#fileDragSourceReacquired(drag.source) &&
      this.#fileDragOwnerCurrent(drag.source, "fileDragSource")
    )
      attempt(() => drag.source.tree.events({ type: "file-drag-end", id: drag.source.id }));
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Skia file drag completion failed");
  }

  #fileDragSourceReacquired(source: SkiaFileDragOwner): boolean {
    const replacement = this.#fileDrag;
    return (
      replacement !== null &&
      replacement.started &&
      replacement.source.tree === source.tree &&
      replacement.source.id === source.id
    );
  }

  #reconcileFileDrag(tree: SkiaTree, patches: readonly RenderPatch[]): void {
    const external = this.#externalDrop;
    if (
      external &&
      (!this.#fileDragOwnerCurrent(external, "fileDropTarget") ||
        (external.tree === tree &&
          patches.some(
            (patch) =>
              patch.type === "interactions" &&
              patch.id === external.id &&
              "fileDropTarget" in patch.changes,
          )))
    ) {
      this.#externalDrop = null;
      ++this.#externalDropRevision;
    }
    const drag = this.#fileDrag;
    if (!drag) return;
    const replaces = (owner: SkiaFileDragOwner, capability: "fileDragSource" | "fileDropTarget") =>
      owner.tree === tree &&
      patches.some(
        (patch) =>
          patch.type === "interactions" && patch.id === owner.id && capability in patch.changes,
      );
    if (replaces(drag.source, "fileDragSource")) {
      // The kernel already holds the replacement callback. Never end the old
      // operation by calling that new source's onEnd.
      this.#finishFileDrag(drag, undefined, true);
      return;
    }
    if (drag.target && replaces(drag.target, "fileDropTarget")) drag.target = null;
    if (!this.#fileDragCurrent(drag)) this.#finishFileDrag(drag);
    else if (drag.target && !this.#fileDragOwnerCurrent(drag.target, "fileDropTarget"))
      drag.target = null;
  }

  /** The drop target under (x, y), and the point in its root's coordinates. */
  #fileDropTarget(
    drag: SkiaFileDrag,
    x: number,
    y: number,
  ): { readonly owner: SkiaFileDragOwner; readonly x: number; readonly y: number } | null {
    for (const tree of this.fileDragRoots?.() ?? [drag.source.tree]) {
      if (!this.#current(tree)) continue;
      const at = this.fileDragPoint?.(tree, x, y) ?? { x, y };
      const hit = this.#hit(tree, at.x, at.y);
      if (hit === null) continue;
      const id = this.#targetWidgets(tree, hit).find(
        (value) => tree.scene.get(value).state.interactions.fileDropTarget,
      );
      // An opaque root without a drop target still occludes lower roots.
      return id === undefined ? null : { owner: this.#fileDragOwner(tree, id), ...at };
    }
    return null;
  }

  #moveFileDrag(drag: SkiaFileDrag, sample: SkiaPointerSample): boolean {
    const revision = ++drag.revision;
    const owns = () => this.#fileDragCurrent(drag, revision);
    const { tree } = drag.source;
    if (!owns()) {
      this.#finishFileDrag(drag);
      return drag.started;
    }
    if (sample.type === "cancel" || sample.streamCapture === "lost") {
      this.#finishFileDrag(drag);
      return drag.started;
    }
    if (!drag.started) {
      if (sample.type === "up" || sample.buttons !== 1) {
        this.#finishFileDrag(drag);
        return false;
      }
      // Internal mouse dragging uses the toolkit's four logical pixel gesture
      // distance. This does not claim OS external-file drag negotiation.
      if (sample.type !== "move" || Math.hypot(sample.x - drag.x, sample.y - drag.y) < 4)
        return false;
      drag.started = true;
      const payload = tree.events({ type: "file-drag-start", id: drag.source.id });
      if (!owns()) return true;
      if (payload.type !== "file-drag-start") {
        this.#finishFileDrag(drag, undefined, true);
        return true;
      }
      if (!payload.paths.length && !payload.itemId) {
        this.#finishFileDrag(drag);
        return true;
      }
      drag.paths = Object.freeze([...payload.paths]);
      drag.exported = payload.export;
      drag.exportRefused = payload.exportRefused === true;
      drag.itemId = payload.itemId;
      // Native HTML dragging cancels the ordinary pointer gesture. Retire only
      // its captured handlers while keeping the physical stream for this drag.
      const generic = drag.lifetime.generic;
      drag.lifetime.generic = null;
      const capture = tree.captures.get(drag.pointerId);
      tree.pressed = null;
      tree.pressedPath = null;
      tree.linkPress = null;
      if (tree.pointerId === drag.pointerId) tree.pointerId = null;
      const cancel = { ...sample, type: "cancel" as const, buttons: 0, pressure: 0 };
      const button = tree.buttonPointerOperations.get(drag.pointerId);
      const check = tree.checkPointerOperations.get(drag.pointerId);
      const slider = tree.sliderPointerOperations.get(drag.pointerId);
      if (button) this.#sendButtonPointer(tree, button.id, cancel, false);
      else if (check) this.#sendCheckPointer(tree, check.id, cancel, false);
      else if (slider) this.#sendSliderPointer(tree, slider.id, cancel);
      else if (generic) this.#sendPointer(tree, generic.id, cancel, generic.bounds);
      if (!owns()) return true;
      if (capture && tree.captures.get(drag.pointerId) === capture)
        tree.captures.delete(drag.pointerId);
    }
    if (sample.type !== "move" && sample.type !== "up") return true;
    const viewport = tree.target.environment.metrics;
    const outside =
      sample.type === "move" &&
      (sample.x < 0 ||
        sample.y < 0 ||
        sample.x >= viewport.viewportWidth ||
        sample.y >= viewport.viewportHeight);
    if (
      sample.type === "move" &&
      drag.paths.length &&
      this.dragPaths?.(drag.paths, sample.x, sample.y)
    ) {
      if (owns()) this.#finishFileDrag(drag);
      return true;
    }
    if (outside && drag.exported && this.exportFile) {
      const exported = drag.exported;
      drag.exported = null;
      if (this.exportFile(exported)) {
        if (owns()) this.#finishFileDrag(drag);
        return true;
      }
    }
    if (outside && drag.exportRefused && this.exportFile) {
      // Tell the user why nothing left the desktop, once; the drag goes on
      // inside Yore.
      drag.exportRefused = false;
      if (this.#fileDragOwnerCurrent(drag.source, "fileDragSource"))
        drag.source.tree.events({ type: "file-drag-refused", id: drag.source.id });
      if (!owns()) return true;
    }
    tree.pointerSamples.set(drag.pointerId, sample);
    const found = this.#fileDropTarget(drag, sample.x, sample.y);
    const next = found?.owner ?? null;
    const point = found ? { x: found.x, y: found.y } : { x: sample.x, y: sample.y };
    if (!owns()) return true;
    const previous = drag.target;
    if (
      previous &&
      (previous.tree !== next?.tree || previous.id !== next.id || previous.path[0] !== next.path[0])
    ) {
      drag.target = null;
      if (this.#fileDragOwnerCurrent(previous, "fileDropTarget"))
        previous.tree.events({ type: "file-drop-leave", id: previous.id });
      if (!owns()) return true;
    }
    drag.target = next;
    let accepted = false;
    if (next && this.#fileDragOwnerCurrent(next, "fileDropTarget")) {
      const response = next.tree.events({
        type: "file-drop-over",
        id: next.id,
        paths: drag.paths,
        itemId: drag.itemId,
        external: false,
        point: { ...point, modifiers: { alt: sample.modifiers?.alt === true } },
      });
      if (!owns()) return true;
      // Kernel rejects a callback-replaced target synchronously, before its
      // queued interaction patch necessarily reaches this retained scene.
      if (response.type !== "file-drop-over") drag.target = null;
      accepted =
        drag.target === next &&
        this.#fileDragOwnerCurrent(next, "fileDropTarget") &&
        response.type === "file-drop-over" &&
        response.accepted &&
        response.effect !== "none";
    }
    if (sample.type === "up" && ((sample.button ?? 0) === 0 || sample.buttons === 0))
      this.#finishFileDrag(
        drag,
        accepted && next
          ? { owner: next, x: point.x, y: point.y, alt: sample.modifiers?.alt === true }
          : undefined,
      );
    return true;
  }

  pointer(tree: SkiaTree, sample: SkiaPointerSample): KeyDeliveryResult {
    if (sample.type === "down") this.#keyboardLastUsed = false;
    const pointerId = sample.pointerId ?? 1;
    const delivery: SkiaPointerDelivery = {};
    try {
      return this.#pointer(tree, sample, delivery);
    } catch (error) {
      if (
        delivery.lifetime !== undefined &&
        tree.pointerLifetimes.get(pointerId) === delivery.lifetime
      )
        try {
          this.#abortPointerStream(tree, pointerId);
        } catch (cleanup) {
          throw new AggregateError([error, cleanup], "Skia pointer and cleanup failed");
        }
      throw error;
    }
  }

  #normalizedPointerSample(tree: SkiaTree, sample: SkiaPointerSample): SkiaPointerSample {
    const pointerId = sample.pointerId ?? 1;
    const previous = tree.pointerSamples.get(pointerId);
    const buttonMask = pointerButtonBit(sample.button);
    const previousButtons = previous?.buttons ?? 0;
    const buttons =
      sample.buttons ??
      (sample.type === "cancel"
        ? 0
        : sample.type === "down"
          ? previousButtons | buttonMask
          : sample.type === "up"
            ? previousButtons & ~buttonMask
            : previousButtons);
    return {
      ...sample,
      pointerId,
      buttons,
      pointerType: sample.pointerType ?? previous?.pointerType ?? "mouse",
      primary: sample.primary ?? previous?.primary ?? true,
    };
  }

  pointerLeave(tree: SkiaTree, pointerId: number): boolean {
    if (
      tree.stopped ||
      this.#trees.get(tree.scene.rootId) !== tree ||
      tree.pointerPresentation?.pointerId !== pointerId
    )
      return false;
    const sample = tree.pointerPresentation;
    tree.pointerPresentation = null;
    for (const editor of tree.editors.values()) editor.hover(null);
    this.#updateHoverLink(tree, null, null);
    this.#preparePointerPresentation(tree, sample);
    return true;
  }

  cancelHostInput(tree: SkiaTree, cancellation: SkiaHostInputCancellation): void {
    if (!this.#current(tree)) return;
    const failures: unknown[] = [];
    const attempt = (operation: () => void): void => {
      try {
        operation();
      } catch (error) {
        failures.push(error);
      }
    };
    switch (cancellation.type) {
      case "pointer": {
        if (!Number.isSafeInteger(cancellation.pointerId))
          throw new Error("Host pointer cancellation requires a safe integer id");
        const lifetime = tree.pointerLifetimes.get(cancellation.pointerId);
        if (lifetime)
          this.#cancelHostPointer(
            tree,
            this.#snapshotHostPointer(tree, cancellation.pointerId, lifetime),
            failures,
          );
        else {
          const presentation = this.#snapshotPointerPresentation(tree, cancellation.pointerId);
          if (presentation) this.#clearPointerPresentation(tree, presentation, attempt);
        }
        break;
      }
      case "session": {
        const snapshot = this.#snapshotHostInputSession(tree);
        if (snapshot) this.#cancelHostInputSessionSnapshot(snapshot, failures);
        break;
      }
      default:
        throw new Error("Unknown Skia host input cancellation");
    }
    this.#throwHostInputCancellationFailures(failures);
  }

  /** Cancels only the exact input acquisitions owned when this call begins.
   * Every current, distinct tree is snapshotted before cancellation callbacks
   * run, so callbacks cannot enroll later roots or replacement acquisitions.
   * A distinct operation/capture added to an existing chord lifetime is a new
   * acquisition: the captured route is canceled, then the lifetime continues
   * as the carrier for that callback-owned state. */
  cancelHostInputSession(trees: readonly SkiaTree[]): () => void {
    const failures: unknown[] = [];
    const snapshots: SkiaHostInputSessionSnapshot[] = [];
    const seen = new Set<SkiaTree>();
    for (const tree of trees) {
      if (seen.has(tree)) continue;
      seen.add(tree);
      if (!this.#current(tree)) continue;
      try {
        const snapshot = this.#snapshotHostInputSession(tree);
        if (snapshot) snapshots.push(snapshot);
      } catch (error) {
        failures.push(error);
      }
    }
    for (const snapshot of snapshots)
      try {
        this.#cancelHostInputSessionSnapshot(snapshot, failures);
      } catch (error) {
        failures.push(error);
      }
    this.#throwHostInputCancellationFailures(failures);
    const lost = snapshots.flatMap(({ tree, focus }) =>
      focus && tree.focus === null
        ? [{ tree, id: focus.id, visible: focus.visible, revision: tree.focusRevision }]
        : [],
    );
    return () => {
      for (const { tree, id, visible, revision } of lost) {
        const isTaken = [...this.#trees.values()].some((each) => this.#ownsFocus(each));
        if (isTaken || !this.#current(tree) || tree.focusRevision !== revision) continue;
        if (tree.scene.has(id)) this.#focus(tree, id, visible);
      }
    };
  }

  /** Whether what `tree` has focused has the keyboard, and not a widget of
   *  another root (a window keeps its focused widget while it is not active). */
  #ownsFocus(tree: SkiaTree): boolean {
    return tree.focus !== null && tree.inputs.holdsFocus?.(tree.focus) !== false;
  }

  #snapshotHostInputSession(tree: SkiaTree): SkiaHostInputSessionSnapshot | null {
    if (!this.#current(tree)) return null;
    const pointers = [...tree.pointerLifetimes].map(([pointerId, lifetime]) =>
      this.#snapshotHostPointer(tree, pointerId, lifetime),
    );
    const presentationIds = new Set<number>();
    if (tree.pointerPresentation) presentationIds.add(tree.pointerPresentation.pointerId);
    if (tree.hoverPointerId !== null) presentationIds.add(tree.hoverPointerId);
    const presentations = [...presentationIds].flatMap((pointerId) => {
      const presentation = this.#snapshotPointerPresentation(tree, pointerId);
      return presentation ? [presentation] : [];
    });
    const focus =
      tree.focus === null || !this.#ownsFocus(tree)
        ? null
        : {
            id: tree.focus,
            visible: tree.focusVisible,
            revision: tree.focusRevision,
            heldKeyOperations: tree.inputs.heldKeyOperations(tree.focus),
          };
    if (!this.#current(tree)) return null;
    return {
      tree,
      pointers,
      presentations,
      focus,
      keyPressed: {
        id: tree.keyPressed,
        revision: tree.keyPressedRevision,
      },
    };
  }

  #cancelHostInputSessionSnapshot(
    snapshot: SkiaHostInputSessionSnapshot,
    failures: unknown[],
  ): void {
    const { tree, pointers, presentations, focus, keyPressed } = snapshot;
    const attempt = (operation: () => void): void => {
      try {
        operation();
      } catch (error) {
        failures.push(error);
      }
    };
    for (const pointer of pointers) this.#cancelHostPointer(tree, pointer, failures);
    if (
      this.#current(tree) &&
      focus &&
      tree.focus === focus.id &&
      tree.focusRevision === focus.revision &&
      !this.#hasNewHeldKeyOperation(tree, focus.id, focus.heldKeyOperations)
    )
      attempt(() => {
        this.#focus(tree, null, false, focus);
      });
    if (
      this.#current(tree) &&
      tree.keyPressed === keyPressed.id &&
      tree.keyPressedRevision === keyPressed.revision &&
      (!focus ||
        (tree.focus === focus.id &&
          tree.focusRevision === focus.revision &&
          !this.#hasNewHeldKeyOperation(tree, focus.id, focus.heldKeyOperations))) &&
      tree.keyPressed !== null
    )
      this.#setKeyPressed(tree, null);
    for (const presentation of presentations)
      this.#clearPointerPresentation(tree, presentation, attempt);
  }

  #throwHostInputCancellationFailures(failures: readonly unknown[]): void {
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, "Skia host input cancellation failed");
  }

  #snapshotPointerPresentation(
    tree: SkiaTree,
    pointerId: number,
  ): SkiaPointerPresentationSnapshot | null {
    const pointer =
      tree.pointerPresentation?.pointerId === pointerId ? tree.pointerPresentation : null;
    const hoverPointerId = tree.hoverPointerId === pointerId ? tree.hoverPointerId : null;
    if (!pointer && hoverPointerId === null) return null;
    return {
      pointer,
      path: tree.presentationPath,
      hover: hoverPointerId === null ? null : tree.hover,
      hoverPointerId,
    };
  }

  #snapshotHostPointer(
    tree: SkiaTree,
    pointerId: number,
    lifetime: SkiaPointerLifetime,
  ): SkiaHostPointerSnapshot {
    const ownsPressed = tree.pointerId === pointerId;
    return {
      pointerId,
      lifetime,
      fileDrag:
        this.#fileDrag?.source.tree === tree && this.#fileDrag.pointerId === pointerId
          ? this.#fileDrag
          : null,
      sample: tree.pointerSamples.get(pointerId),
      terminal: tree.terminalDrag?.pointerId === pointerId ? tree.terminalDrag : null,
      button: tree.buttonPointerOperations.get(pointerId),
      check: tree.checkPointerOperations.get(pointerId),
      slider: tree.sliderPointerOperations.get(pointerId),
      capture: tree.captures.get(pointerId),
      generic: lifetime.generic,
      ownsPressed,
      pressed: ownsPressed ? tree.pressed : null,
      pressedPath: ownsPressed ? tree.pressedPath : null,
      presentation: this.#snapshotPointerPresentation(tree, pointerId),
    };
  }

  #clearPointerPresentation(
    tree: SkiaTree,
    snapshot: SkiaPointerPresentationSnapshot,
    attempt: (operation: () => void) => void,
  ): void {
    if (!this.#current(tree)) return;
    let changed = false;
    if (
      snapshot.pointer !== null &&
      tree.pointerPresentation === snapshot.pointer &&
      tree.presentationPath === snapshot.path
    ) {
      tree.pointerPresentation = null;
      tree.presentationPath = [];
      tree.hover = null;
      tree.hoverPointerId = null;
      tree.hoverLink = null;
      changed = true;
      this.#pointerBoundaries(tree, snapshot.path, snapshot.pointer, attempt);
    } else if (
      snapshot.pointer === null &&
      snapshot.hoverPointerId !== null &&
      tree.hoverPointerId === snapshot.hoverPointerId &&
      tree.hover === snapshot.hover
    ) {
      tree.hover = null;
      tree.hoverPointerId = null;
      changed = true;
    }
    if (changed)
      attempt(() => {
        tree.invalidate();
      });
  }

  #cancelHostPointer(tree: SkiaTree, snapshot: SkiaHostPointerSnapshot, failures: unknown[]): void {
    const {
      pointerId,
      lifetime,
      fileDrag,
      terminal,
      sample,
      button,
      check,
      slider,
      capture,
      generic,
      ownsPressed,
      pressed,
      pressedPath,
      presentation,
    } = snapshot;
    if (!this.#current(tree) || tree.pointerLifetimes.get(pointerId) !== lifetime) return;
    if (lifetime.retiring) return;
    lifetime.retiring = true;
    const cancelledSample = sample
      ? ({ ...sample, type: "cancel", buttons: 0, pressure: 0 } as const)
      : null;
    const attempt = (operation: () => void): void => {
      if (!this.#current(tree)) return;
      try {
        operation();
      } catch (error) {
        failures.push(error);
      }
    };

    if (terminal && tree.terminalDrag === terminal) {
      tree.terminalDrag = null;
      attempt(() => tree.terminals.get(terminal.id)?.cancelPointer());
    }
    attempt(() => {
      this.#finishFrameResize(tree, lifetime);
    });
    attempt(() => {
      this.#finishFrameDrag(tree, lifetime, "cancel");
    });
    if (fileDrag && this.#fileDrag === fileDrag)
      attempt(() => {
        this.#finishFileDrag(fileDrag);
      });

    if (button && tree.buttonPointerOperations.get(pointerId) === button)
      tree.buttonPointerOperations.delete(pointerId);
    if (check && tree.checkPointerOperations.get(pointerId) === check)
      tree.checkPointerOperations.delete(pointerId);
    if (slider && tree.sliderPointerOperations.get(pointerId) === slider)
      tree.sliderPointerOperations.delete(pointerId);
    if (capture && tree.captures.get(pointerId) === capture) tree.captures.delete(pointerId);
    if (lifetime.generic === generic) lifetime.generic = null;
    if (tree.pointerSamples.get(pointerId) === sample) tree.pointerSamples.delete(pointerId);
    if (
      ownsPressed &&
      tree.pointerId === pointerId &&
      tree.pressed === pressed &&
      tree.pressedPath === pressedPath
    ) {
      tree.pointerId = null;
      tree.pressed = null;
      tree.pressedPath = null;
    }
    if (presentation) this.#clearPointerPresentation(tree, presentation, attempt);

    if (!cancelledSample && (button || check || slider || capture || generic))
      failures.push(
        new Error(`Skia pointer ${String(pointerId)} has no stored sample for cancellation`),
      );
    if (cancelledSample && button)
      attempt(() => {
        tree.inputs.button({
          type: "button-pointer",
          id: button.id,
          operation: button.operation,
          phase: "cancel",
          inside: false,
          sample: {
            pointerId,
            pointerType: cancelledSample.pointerType ?? "mouse",
            primary: cancelledSample.primary ?? true,
            button: cancelledSample.button ?? 0,
            buttons: 0,
            detail: 1,
            clientX: cancelledSample.x,
            clientY: cancelledSample.y,
            movementX: 0,
            movementY: 0,
            pressure: 0,
            bounds: button.bounds,
            modifiers: cancelledSample.modifiers ?? modifiers,
          },
        });
      });
    if (cancelledSample && check)
      attempt(() => {
        tree.inputs.check({
          type: "check-pointer",
          id: check.id,
          operation: check.operation,
          phase: "cancel",
          inside: false,
          sample: {
            pointerId,
            pointerType: cancelledSample.pointerType ?? "mouse",
            primary: cancelledSample.primary ?? true,
            button: cancelledSample.button ?? 0,
            buttons: 0,
            detail: 1,
            clientX: cancelledSample.x,
            clientY: cancelledSample.y,
            movementX: 0,
            movementY: 0,
            pressure: 0,
            bounds: check.bounds,
            modifiers: cancelledSample.modifiers ?? modifiers,
          },
        });
      });
    if (cancelledSample && slider)
      attempt(() => {
        const result = tree.inputs.slider({
          type: "slider-pointer",
          id: slider.id,
          operation: slider.operation,
          phase: "cancel",
          pointerId,
          fraction: null,
          onThumb: slider.onThumb,
          streamCapture: "lost",
          sample: {
            pointerId,
            pointerType: cancelledSample.pointerType ?? "mouse",
            primary: cancelledSample.primary ?? true,
            button: cancelledSample.button ?? 0,
            buttons: 0,
            detail: 1,
            clientX: cancelledSample.x,
            clientY: cancelledSample.y,
            movementX: 0,
            movementY: 0,
            pressure: 0,
            bounds: slider.bounds,
            modifiers: cancelledSample.modifiers ?? modifiers,
          },
        });
        if (this.#current(tree) && tree.pointerLifetimes.get(pointerId) === lifetime)
          this.#applySliderEffects(tree, slider.id, slider.operation, result.effects);
      });
    if (cancelledSample && !button && !check && !slider) {
      const owner = capture ?? generic;
      if (owner)
        attempt(() =>
          tree.scene.has(owner.id)
            ? tree.events({
                type: "pointer",
                id: owner.id,
                phase: "cancel",
                pointerId,
                pointerType: cancelledSample.pointerType ?? "mouse",
                primary: cancelledSample.primary ?? true,
                button: cancelledSample.button ?? 0,
                buttons: 0,
                detail: 1,
                clientX: cancelledSample.x,
                clientY: cancelledSample.y,
                movementX: 0,
                movementY: 0,
                pressure: 0,
                bounds: owner.bounds,
                modifiers: cancelledSample.modifiers ?? modifiers,
              })
            : undefined,
        );
    }

    if (!this.#current(tree) || tree.pointerLifetimes.get(pointerId) !== lifetime) return;
    const currentButton = tree.buttonPointerOperations.get(pointerId);
    const currentCheck = tree.checkPointerOperations.get(pointerId);
    const currentSlider = tree.sliderPointerOperations.get(pointerId);
    const currentCapture = tree.captures.get(pointerId);
    const currentSample = tree.pointerSamples.get(pointerId);
    const replacementAcquired =
      (currentButton !== undefined && currentButton !== button) ||
      (currentCheck !== undefined && currentCheck !== check) ||
      (currentSlider !== undefined && currentSlider !== slider) ||
      (currentCapture !== undefined && currentCapture !== capture) ||
      (currentSample !== undefined && currentSample !== sample) ||
      (lifetime.generic !== null && lifetime.generic !== generic) ||
      (tree.pointerId === pointerId &&
        (!ownsPressed || tree.pressed !== pressed || tree.pressedPath !== pressedPath));
    if (replacementAcquired) {
      // The entry route is retired, but a callback installed a distinct owner
      // before this root's turn. Re-open the chord lifetime for that owner.
      lifetime.retiring = false;
      return;
    }
    tree.activePointers.delete(pointerId);
    tree.pointerStreamCaptures.delete(pointerId);
    tree.pointerSamples.delete(pointerId);
    tree.pointerLifetimes.delete(pointerId);
  }

  #resizeMetrics(tree: SkiaTree): WindowResizeMetrics {
    const root = tree.scene.get(tree.scene.rootId);
    const options = requireSkiaState(
      root.state.content.windowFrame,
      "root.state.content.windowFrame",
    );
    const frame = tree.rect(root.id);
    const body = requiredAttachedWindowBody(tree, root.id);
    const viewport = tree.layout.windowBodyViewport(body.id);
    const chromeWidth = frame.width - viewport.width;
    const chromeHeight = frame.height - viewport.height;
    let intrinsic = { width: 220, height: 60 };
    if (options.minWidth === "content" || options.minHeight === "content") {
      const { width, height } = root.state.layout;
      try {
        tree.scene.apply([
          {
            type: "layout",
            id: root.id,
            changes: { width: { unit: "px", value: 0 }, height: undefined },
          },
        ]);
        tree.flush(true);
        const measured = tree.scrollMetrics(body.id);
        intrinsic = {
          width: measured.scrollWidth + chromeWidth,
          height: measured.scrollHeight + chromeHeight,
        };
      } finally {
        tree.scene.apply([{ type: "layout", id: root.id, changes: { width, height } }]);
        tree.flush();
      }
    }
    const numeric = (value: LayoutState["minWidth"], fallback: number): number =>
      value?.unit === "px" ? value.value : fallback;
    const minWidth = Math.max(
      numeric(body.state.layout.minWidth, 0) + chromeWidth,
      options.minWidth === "content" ? intrinsic.width : (options.minWidth ?? 220),
    );
    const minHeight = Math.max(
      numeric(body.state.layout.minHeight, 0) + chromeHeight,
      options.minHeight === "content" ? intrinsic.height : (options.minHeight ?? 60),
    );
    const [awText, ahText] = (options.aspectBody ?? "").split("/");
    const aw = Number(awText ?? "");
    const ah = Number(ahText ?? "");
    return withContentSizeLimits(
      {
        minWidth,
        minHeight,
        maxWidth: numeric(body.state.layout.maxWidth, Infinity) + chromeWidth,
        maxHeight: numeric(body.state.layout.maxHeight, Infinity) + chromeHeight,
        aspect:
          !options.resizeY && aw > 0 && ah > 0
            ? { ratio: ah / aw, chromeWidth, chromeHeight }
            : null,
      },
      tree.contentSizeLimits,
      chromeWidth,
      chromeHeight,
    );
  }

  #finishFrameResize(tree: SkiaTree, lifetime: SkiaPointerLifetime): void {
    const resize = lifetime.frameResize;
    delete lifetime.frameResize;
    if (!resize || !this.#current(tree)) return;
    tree.pacer?.end();
    const frame = tree.rect(tree.scene.rootId);
    tree.events({
      type: "window-frame",
      id: tree.scene.rootId,
      event: { type: "resize-end", gesture: { frame } },
    });
    if (this.#current(tree))
      tree.events({
        type: "window-frame",
        id: tree.scene.rootId,
        event: { type: "geometry-settled", frame },
      });
  }

  #finishFrameDrag(tree: SkiaTree, lifetime: SkiaPointerLifetime, end: WindowDragEnd): void {
    const drag = lifetime.frameDrag;
    delete lifetime.frameDrag;
    if (!drag?.started || !this.#current(tree)) return;
    {
      // The hard snap's cell, or whole CSS px: never the device-pixel
      // fraction a drag step sits at.
      const frame = tree.rect(tree.scene.rootId);
      const settled = windowDragEndPosition(frame, end, !!tree.snapSource?.(), tree.dragClamp);
      if (settled.left !== frame.left || settled.top !== frame.top)
        this.#geometry(tree, settled, false);
    }
    if (!this.#current(tree)) return;
    const frame = tree.rect(tree.scene.rootId);
    tree.events({
      type: "window-frame",
      id: tree.scene.rootId,
      event: { type: "drag-end", gesture: { frame } },
    });
    if (this.#current(tree))
      tree.events({
        type: "window-frame",
        id: tree.scene.rootId,
        event: { type: "geometry-settled", frame },
      });
  }

  #pointer(
    tree: SkiaTree,
    rawSample: SkiaPointerSample,
    deliveryReceipt: SkiaPointerDelivery,
  ): KeyDeliveryResult {
    const delivered = (response: WidgetEventResponse = { type: "ignored" }): KeyDeliveryResult => ({
      handled: response.type !== "ignored",
      response,
      nativeDefault:
        response.type === "prevent-default" || response.type === "consume" ? "suppress" : "allow",
    });
    if (tree.stopped) throw new Error("Skia tree is unmounted");
    const sample = this.#normalizedPointerSample(tree, rawSample);
    const lastPress = tree.lastPress;
    if (
      lastPress &&
      (sample.type === "cancel" ||
        sample.streamCapture === "lost" ||
        !withinClickSlop(lastPress, sample) ||
        (sample.type === "down" && (sample.button ?? 0) !== 0))
    )
      tree.lastPress = null;
    const id = sample.pointerId ?? 1;
    if (sample.streamCapture === "lost" && !tree.pointerStreamCaptures.has(id)) return delivered();
    const priorLifetime = tree.pointerLifetimes.get(id);
    const firstDown = sample.type === "down" && (!priorLifetime || priorLifetime.retiring);
    const lifetime: SkiaPointerLifetime | undefined = firstDown
      ? { generic: null, retiring: false }
      : priorLifetime;
    if (firstDown) {
      tree.pointerLifetimes.set(id, requireSkiaState(lifetime, "lifetime"));
      tree.pointerStreamCaptures.set(
        id,
        sample.streamCapture === "refused" ? "refused" : "confirmed",
      );
    } else if (lifetime?.retiring) return delivered();
    if (lifetime) deliveryReceipt.lifetime = lifetime;
    if (sample.type === "cancel") {
      if (tree.pointerPresentation?.pointerId === id) tree.pointerPresentation = null;
    } else tree.pointerPresentation = { ...sample, pointerId: id };
    const observation = tree.pointerPresentation;
    const presentationPath = this.#preparePointerPresentation(tree, { ...sample, pointerId: id });
    const presentationNodes = presentationPath.map((candidate) =>
      attachedSceneNode(tree, candidate),
    );
    if (
      !this.#current(tree) ||
      tree.pointerPresentation !== observation ||
      tree.pointerLifetimes.get(id) !== lifetime
    )
      return delivered();
    this.#updateHoverLink(
      tree,
      sample.type === "cancel" ? null : sample.x,
      sample.type === "cancel" ? null : sample.y,
    );
    if (sample.type === "down" && (sample.button ?? 0) === 0) tree.linkPress = tree.hoverLink;
    // A press a scrollbar, a text editor, rich text or a vector canvas takes
    // here never reaches the generic stream below, so its release must end
    // the pointer's lifetime itself (as the terminal's does). Otherwise the
    // next press of that pointer in this tree continues a stale lifetime and
    // is never registered as active: capturing it then fails.
    const settled = (response: WidgetEventResponse): KeyDeliveryResult => {
      if (
        (sample.type === "cancel" || (sample.type === "up" && (sample.buttons ?? 0) === 0)) &&
        lifetime !== undefined &&
        tree.pointerLifetimes.get(id) === lifetime &&
        !lifetime.frameDrag &&
        !lifetime.frameResize
      ) {
        tree.pointerLifetimes.delete(id);
        tree.pointerStreamCaptures.delete(id);
        tree.pointerSamples.delete(id);
        tree.activePointers.delete(id);
      }
      return delivered(response);
    };
    const targetWidgets = this.#targetWidgets(tree, this.#hit(tree, sample.x, sample.y));
    if (this.#scrollbarPointer(tree, sample, id, targetWidgets)) {
      tree.lastPress = null;
      tree.linkPress = null;
      return settled({ type: "consume" });
    }
    const hit = this.#pointerTarget(tree, targetWidgets);
    const streamHit = this.#pointerStreamTarget(tree, targetWidgets);
    if (sample.type === "down" && tree.lastPress && hit !== tree.lastPress.id)
      tree.lastPress = null;
    if (sample.type === "down" && (sample.button ?? 0) === 0 && ownerDebugEnabled())
      ownerDbg("press", {
        root: tree.scene.rootId,
        focus: tree.focus,
        targets: targetWidgets.slice(0, 6).map((t) => `${String(t)}:${tree.scene.get(t).kind}`),
      });
    if (sample.type === "down" && (sample.button ?? 0) === 0 && targetWidgets.length)
      tree.inputs.observePointerPress(requiredAt(targetWidgets, 0, "Pointer target widget"));
    if (sample.type === "down")
      tree.inputs.pointerDown({
        press: nextPointerPress(),
        clientX: sample.x,
        clientY: sample.y,
        targetWidgets,
      });
    if (
      !this.#current(tree) ||
      tree.pointerPresentation !== observation ||
      tree.pointerLifetimes.get(id) !== lifetime
    )
      return delivered();
    this.#textSelectionPointer(tree, sample, id, targetWidgets);
    const terminalHit = targetWidgets.find((candidate) => tree.isTerminal(candidate));
    const frameGesture =
      lifetime?.frameResize ||
      lifetime?.frameDrag ||
      presentationPath.some((candidate) => tree.scene.get(candidate).kind === "window-resize");
    // A gesture that began elsewhere keeps its move and release over a terminal.
    // Unpressed motion still reaches the terminal for mouse-motion reporting.
    const terminalId =
      tree.terminalDrag?.pointerId === id
        ? tree.terminalDrag.id
        : firstDown || (sample.type === "move" && !lifetime && !sample.buttons)
          ? terminalHit
          : undefined;
    if (!frameGesture && terminalId !== undefined) {
      if (this.#eligible(tree, terminalId)) {
        if (sample.type === "down") {
          this.#focus(tree, terminalId, false);
          tree.terminalDrag = { id: terminalId, pointerId: id };
        }
        const point = this.#sliderPoint(tree, terminalId, sample);
        if (point)
          tree
            .terminal(terminalId)
            .pointer(
              sample.type,
              point.x,
              point.y,
              sample.type === "move" ? heldMouseButton(sample.buttons ?? 0) : (sample.button ?? 0),
              sample.modifiers ?? modifiers,
            );
        if (sample.type === "cancel" || (sample.type === "up" && sample.buttons === 0)) {
          tree.terminalDrag = null;
          if (tree.pointerLifetimes.get(id) === lifetime) {
            tree.pointerLifetimes.delete(id);
            tree.pointerStreamCaptures.delete(id);
            tree.pointerSamples.delete(id);
            tree.activePointers.delete(id);
          }
        }
        return settled({ type: "consume" });
      }
    }
    const richHit = targetWidgets.find((candidate) => tree.isRichText(candidate));
    if (
      sample.type === "down" &&
      sample.button === 2 &&
      !sample.suppressContextMenu &&
      richHit !== undefined &&
      !targetWidgets.some((candidate) => tree.isEditor(candidate)) &&
      this.#eligible(tree, richHit)
    ) {
      this.#focus(tree, richHit, false);
      const point = this.#sliderPoint(tree, richHit, sample);
      if (
        point &&
        tree
          .richText(richHit)
          .contextMenu(point.x, point.y, sample.x, sample.y, sample.modifiers ?? modifiers)
      )
        return settled({ type: "consume" });
    }
    if (
      (sample.type === "down" &&
        (sample.button ?? 0) === 0 &&
        richHit !== undefined &&
        !targetWidgets.some((candidate) => tree.isEditor(candidate))) ||
      (tree.richDrag?.pointerId === id && tree.richTexts.has(tree.richDrag.id))
    ) {
      const richId = tree.richDrag?.id ?? requireSkiaState(richHit, "richHit");
      if (this.#eligible(tree, richId)) {
        if (sample.type === "down") {
          this.#focus(tree, richId, false);
          tree.richDrag = { id: richId, pointerId: id };
        }
        const point = this.#sliderPoint(tree, richId, sample);
        if (point)
          tree
            .richText(richId)
            .pointer(
              sample.type,
              point.x,
              point.y,
              sample.modifiers?.shift ?? false,
              performance.now(),
              richTextDropCopies(sample.modifiers ?? {}),
            );
        else if (sample.type === "up") tree.richText(richId).pointer("cancel", 0, 0, false, 0);
        if (sample.type === "up" || sample.type === "cancel") tree.richDrag = null;
        return settled({ type: "consume" });
      }
    }
    const editingHit = targetWidgets.find((candidate) => tree.isEditor(candidate));
    if (
      sample.type === "down" &&
      sample.button === 2 &&
      !sample.suppressContextMenu &&
      editingHit !== undefined &&
      this.#eligible(tree, editingHit)
    ) {
      this.#focus(tree, editingHit, false);
      const point = this.#sliderPoint(tree, editingHit, sample);
      if (point) tree.editor(editingHit).contextPress(point.x, point.y);
    }
    if (sample.type === "move" && !tree.editorDrag) {
      for (const [editorId, editor] of tree.editors)
        editor.hover(editorId === editingHit ? this.#sliderPoint(tree, editorId, sample) : null);
    }
    if (
      (sample.type === "down" && (sample.button ?? 0) === 0 && editingHit !== undefined) ||
      tree.editorDrag?.pointerId === id
    ) {
      const editorId = tree.editorDrag?.id ?? requireSkiaState(editingHit, "editingHit");
      if (this.#eligible(tree, editorId)) {
        if (sample.type === "down") {
          this.#focus(tree, editorId, false);
          tree.editorDrag = { id: editorId, pointerId: id };
        }
        const point = this.#sliderPoint(tree, editorId, sample);
        if (point)
          tree
            .editor(editorId)
            .pointer(
              sample.type,
              point.x,
              point.y,
              sample.modifiers?.shift ?? false,
              (sample.modifiers?.meta || sample.modifiers?.ctrl) ?? false,
              sample.modifiers?.alt ?? false,
            );
        if (sample.type === "up" || sample.type === "cancel") tree.editorDrag = null;
        return settled({ type: "consume" });
      }
    }
    const vectorHit = targetWidgets.find(
      (candidate) => tree.scene.get(candidate).kind === "vector-canvas",
    );
    if (tree.vectorDrags.has(id) || (vectorHit !== undefined && editingHit === undefined)) {
      const vectorId = tree.vectorDrags.get(id) ?? requireSkiaState(vectorHit, "vectorHit");
      if (this.#eligible(tree, vectorId) && this.#vectorPointer(tree, vectorId, sample, id))
        return settled({ type: "consume" });
    }
    if (lifetime) {
      const options = tree.scene.get(tree.scene.rootId).state.content.windowFrame;
      const resizable =
        firstDown &&
        (sample.button ?? 0) === 0 &&
        sample.streamCapture !== "refused" &&
        options &&
        !options.noResize &&
        !tree.collapsed &&
        !tree.frameProjectionState?.maximized &&
        !(options.mobile && !options.utility) &&
        ![...tree.pointerLifetimes.values()].some((other) => other.frameDrag || other.frameResize);
      const edge = !resizable
        ? null
        : presentationPath.some((candidate) => tree.scene.get(candidate).kind === "window-resize")
          ? WINDOW_RESIZE_GRIP
          : tree.edgeResize
            ? frameEdgeAt(tree.rect(tree.scene.rootId), sample.x, sample.y, !!options.resizeY)
            : null;
      if (
        options &&
        edge &&
        tree.inputs.userInteractionEligible(tree.scene.rootId, [tree.scene.rootId])
      ) {
        lifetime.frameResize = {
          x: sample.x,
          y: sample.y,
          frame: tree.rect(tree.scene.rootId),
          metrics: this.#resizeMetrics(tree),
          verticalOnly: !!options.resizeY,
          edge,
        };
        tree.events({
          type: "window-frame",
          id: tree.scene.rootId,
          event: { type: "resize-start", gesture: { frame: lifetime.frameResize.frame } },
        });
        return delivered({ type: "consume" });
      }
      const resize = lifetime.frameResize;
      if (resize) {
        const current = () =>
          this.#current(tree) &&
          tree.pointerLifetimes.get(id) === lifetime &&
          lifetime.frameResize === resize &&
          !lifetime.retiring;
        if (
          sample.type === "cancel" ||
          sample.streamCapture === "lost" ||
          (sample.type === "up" && (sample.button ?? 0) === 0) ||
          (sample.type === "move" && sample.pointerType === "mouse" && sample.buttons === 0)
        ) {
          this.#finishFrameResize(tree, lifetime);
          if (tree.pointerLifetimes.get(id) === lifetime) this.#abortPointerStream(tree, id);
        } else if (sample.type === "move") {
          const geometry = windowResizeGeometry(
            resize.frame,
            resize.metrics,
            sample.x - resize.x,
            sample.y - resize.y,
            resize.verticalOnly,
            !!tree.snapSource?.(),
            resize.edge,
          );
          const { frame } = resize;
          const paced = tree.pacer?.frame(
            { left: frame.left, top: frame.top, ...geometry },
            resize.edge,
          ).frame;
          if (current()) this.#geometry(tree, paced ?? geometry, false);
          if (current())
            tree.events({
              type: "window-frame",
              id: tree.scene.rootId,
              event: { type: "resize-move", gesture: { frame: tree.rect(tree.scene.rootId) } },
            });
        }
        return delivered({ type: "consume" });
      }
    }
    if (lifetime) {
      if (
        firstDown &&
        sample.streamCapture !== "refused" &&
        (sample.button ?? 0) === 0 &&
        ![...tree.pointerLifetimes.values()].some((other) => other.frameDrag || other.frameResize)
      ) {
        const options = tree.scene.get(tree.scene.rootId).state.content.windowFrame;
        const kinds = presentationPath.map((candidate) => tree.scene.get(candidate).kind);
        if (
          options &&
          presentationPath.includes(tree.scene.rootId) &&
          tree.inputs.userInteractionEligible(tree.scene.rootId, [tree.scene.rootId]) &&
          !options.sheet &&
          !(options.mobile && !options.utility) &&
          // Pointer-owning controls carry `dragBlock` from the kernel
          // (`sdk/gui/internal/pointer-ownership.ts`), like `noDrag()`.
          !presentationPath.some((candidate) => {
            const interactions = tree.scene.get(candidate).state.interactions;
            return interactions.fileDragSource || interactions.dragBlock;
          }) &&
          (options.dragAnywhere || options.noTitlebar || kinds.includes("window-titlebar"))
        )
          lifetime.frameDrag = {
            x: sample.x,
            y: sample.y,
            frame: tree.rect(tree.scene.rootId),
            started: false,
          };
      }
      const drag = lifetime.frameDrag;
      if (drag && sample.type !== "down") {
        const current = () =>
          this.#current(tree) &&
          tree.pointerLifetimes.get(id) === lifetime &&
          lifetime.frameDrag === drag &&
          !lifetime.retiring;
        const ending =
          sample.type === "cancel" ||
          sample.streamCapture === "lost" ||
          (sample.type === "up" && (sample.button ?? 0) === 0) ||
          (sample.type === "move" && sample.pointerType === "mouse" && sample.buttons === 0);
        if (ending) {
          const started = drag.started;
          this.#finishFrameDrag(tree, lifetime, sample.type === "cancel" ? "cancel" : "release");
          if (started) {
            if (tree.pointerLifetimes.get(id) === lifetime) this.#abortPointerStream(tree, id);
            return delivered({ type: "consume" });
          }
        } else if (sample.type === "move") {
          const dx = sample.x - drag.x,
            dy = sample.y - drag.y;
          if (!drag.started && windowDragStarted(dx, dy)) {
            drag.started = true;
            tree.pressed = null;
            tree.pressedPath = null;
            tree.events({
              type: "window-frame",
              id: tree.scene.rootId,
              event: {
                type: "drag-start",
                gesture: {
                  pointer: { x: drag.x, y: drag.y },
                  frame: drag.frame,
                },
              },
            });
          }
          if (drag.started && current()) {
            const scale = tree.target.scale;
            const next = windowDragPosition(
              drag.frame,
              dx,
              dy,
              !!tree.snapSource?.(),
              tree.dragClamp,
              scale,
            );
            if (current()) this.#geometry(tree, next, false);
            if (current())
              tree.events({
                type: "window-frame",
                id: tree.scene.rootId,
                event: {
                  type: "drag-move",
                  gesture: {
                    frame: tree.rect(tree.scene.rootId),
                    delta: {
                      x: next.left - drag.frame.left,
                      y: next.top - drag.frame.top,
                    },
                    scale,
                  },
                },
              });
            return delivered({ type: "consume" });
          }
          if (!current()) return delivered({ type: "consume" });
        }
      }
    }
    const dragging = this.#fileDrag;
    if (
      dragging?.source.tree === tree &&
      dragging.pointerId === id &&
      dragging.lifetime === lifetime
    ) {
      if (this.#moveFileDrag(dragging, sample)) {
        if ((sample.type === "up" && sample.buttons === 0) || sample.type === "cancel") {
          if (tree.pointerLifetimes.get(id) === lifetime) this.#abortPointerStream(tree, id);
        }
        return delivered({ type: "consume" });
      }
    }
    const currentHit = hit !== null && this.#eligible(tree, hit) ? hit : null;
    const currentStreamHit =
      streamHit !== null && this.#eligible(tree, streamHit) ? streamHit : null;
    const streamEnding = sample.type === "cancel" || (sample.type === "up" && sample.buttons === 0);
    const primaryTransition = (sample.button ?? 0) === 0;
    const controlEnding = sample.type === "cancel" || (sample.type === "up" && primaryTransition);
    if (firstDown) tree.activePointers.add(id);
    const capture = tree.captures.get(id);
    // Samples go to the stream target; press and click matching stay with the
    // press target, so a drag blocker never becomes something to click.
    const target = capture?.id ?? currentStreamHit;
    // Hover, press state and native controls belong to the nearest interactive
    // widget. Generic pointer samples still report the deepest retained widget
    // at the physical hit, as DOM events do. Form.formSurface uses that id to
    // distinguish an unwired Label from the form background.
    const eventTarget = capture?.id ?? (target === null ? null : (targetWidgets[0] ?? target));
    // Establish default press state before callbacks, so a callback that hides
    // or releases its owner can cancel it through the normal patch path.
    const primaryDown =
      sample.type === "down" && (sample.button ?? 0) === 0 && tree.pointerId === null;
    if (primaryDown) {
      const presentationTarget = presentationPath.every((candidate) => tree.scene.has(candidate))
        ? this.#pointerTarget(tree, presentationPath)
        : null;
      const genericTarget =
        presentationTarget !== null &&
        !["button", "checkbox", "radio", "slider"].includes(tree.scene.get(presentationTarget).kind)
          ? presentationTarget
          : null;
      tree.pointerId = id;
      tree.pressed =
        genericTarget !== null &&
        tree.inputs.userInteractionEligible(genericTarget, presentationPath)
          ? genericTarget
          : currentHit !== null &&
              ["button", "checkbox", "radio", "slider"].includes(tree.scene.get(currentHit).kind)
            ? null
            : genericTarget === null
              ? currentHit
              : null;
      tree.pressedPath = tree.pressed === null ? null : presentationPath;
    }
    if (firstDown && lifetime && target !== null && tree.scene.has(target))
      lifetime.generic = { id: target, bounds: tree.visualRect(target) };
    const armedButton = tree.buttonPointerOperations.get(id)?.id ?? null;
    const armedCheck = tree.checkPointerOperations.get(id)?.id ?? null;
    const armedSlider = tree.sliderPointerOperations.get(id)?.id ?? null;
    const buttonTarget =
      sample.type === "down" &&
      primaryTransition &&
      target !== null &&
      tree.scene.get(target).kind === "button"
        ? target
        : controlEnding
          ? armedButton
          : null;
    const checkTarget =
      sample.type === "down" &&
      primaryTransition &&
      target !== null &&
      ["checkbox", "radio"].includes(tree.scene.get(target).kind)
        ? target
        : controlEnding
          ? armedCheck
          : null;
    const sliderTarget =
      sample.type === "down" &&
      primaryTransition &&
      target !== null &&
      tree.scene.get(target).kind === "slider" &&
      !tree.pendingSliderProjections.has(target)
        ? target
        : sample.type === "move" || controlEnding
          ? armedSlider
          : null;
    let sliderDelivery: SliderControlResult | undefined;
    let response =
      buttonTarget !== null
        ? this.#sendButtonPointer(tree, buttonTarget, sample, currentHit === buttonTarget)
        : checkTarget !== null
          ? this.#sendCheckPointer(tree, checkTarget, sample, currentHit === checkTarget)
          : sliderTarget !== null
            ? ((sliderDelivery = this.#sendSliderPointer(tree, sliderTarget, sample)),
              sliderDelivery?.response)
            : eventTarget === null
              ? undefined
              : this.#sendPointer(tree, eventTarget, sample);
    if (
      primaryDown &&
      tree.pointerId === id &&
      tree.pressed !== null &&
      !tree.inputs.userInteractionEligible(tree.pressed, presentationPath)
    ) {
      tree.pressed = null;
      tree.pressedPath = null;
    }
    const delivery = () =>
      sliderDelivery
        ? {
            handled: sliderDelivery.handled,
            response: sliderDelivery.response,
            nativeDefault: sliderDelivery.nativeDefault,
          }
        : delivered(response);
    if (treeStopped(tree)) return delivery();
    if (lifetime && tree.pointerLifetimes.get(id) !== lifetime) return delivery();
    // Browser secondary contextmenu follows pointerdown (even when that
    // event prevented its default), and honors capture acquired by it. Keep
    // this separate from primary activation and dispatch through the same
    // context-press kernel route as the DOM renderer. A touch press is
    // secondary only when a touch host made it so (a long press,
    // touch-gestures.ts): a finger has no second button of its own.
    if (
      sample.type === "down" &&
      sample.button === 2 &&
      !sample.suppressContextMenu &&
      (sample.pointerType === "mouse" ||
        sample.pointerType === "pen" ||
        sample.pointerType === "touch") &&
      this.#current(tree) &&
      tree.pointerPresentation === observation &&
      tree.pointerLifetimes.get(id) === lifetime &&
      !lifetime?.retiring
    ) {
      const contextCapture = tree.captures.get(id);
      const physicalPathCurrent = presentationPath.every(
        (candidate, index) =>
          attachedSceneNode(tree, candidate) === presentationNodes[index] &&
          presentationNodes[index]?.parent === (presentationPath[index + 1] ?? null),
      );
      const contextPath = contextCapture
        ? this.#targetWidgets(tree, contextCapture.id)
        : physicalPathCurrent
          ? presentationPath
          : [];
      const contextTarget = contextPath.find(
        (candidate) => tree.scene.get(candidate).state.interactions.contextPress,
      );
      const contextNodes = contextPath.map((candidate) => attachedSceneNode(tree, candidate));
      const listeners = [...tree.contextMenuListeners];
      // Where on the frame the right-click landed, as the DOM frame reports
      // it: the titlebar itself (its title included, not a caption button),
      // a document's title icon on it, or the Maximize button.
      let titlebar = false;
      let onTitleIcon = false;
      let frameControl: WidgetId | null = null;
      for (const candidate of contextPath) {
        const node = tree.scene.get(candidate);
        if (node.kind in frameIntents) {
          frameControl = candidate;
          break;
        }
        if (node.state.content.windowTitleIcon) onTitleIcon = true;
        if (node.kind === "window-titlebar") {
          titlebar = true;
          break;
        }
      }
      const titleIcon = titlebar && onTitleIcon;
      const currentContext = () =>
        this.#current(tree) &&
        tree.pointerPresentation === observation &&
        tree.pointerLifetimes.get(id) === lifetime &&
        !lifetime?.retiring &&
        contextPath.length > 0 &&
        tree.inputs.userInteractionEligible(tree.scene.rootId, [tree.scene.rootId]) &&
        contextPath.every(
          (candidate, index) =>
            attachedSceneNode(tree, candidate) === contextNodes[index] &&
            contextNodes[index]?.parent === (contextPath[index + 1] ?? null),
        ) &&
        this.#eligible(tree, requiredAt(contextPath, 0, "Rich context path"), {
          presentation: true,
        });
      if (
        contextTarget !== undefined &&
        currentContext() &&
        this.#eligible(tree, contextTarget, { presentation: true })
      )
        response = strongerRoutingResponse(
          response ?? { type: "ignored" },
          tree.inputs.event({
            type: "context-press",
            id: contextTarget,
            clientX: sample.x,
            clientY: sample.y,
            modifiers: sample.modifiers ?? modifiers,
          }),
        );
      // Like the DOM's frame contextmenu listeners, these run on the same
      // root as the semantic listener. stopPropagation does not stop sibling
      // listeners; removal, replacement and a new pointer observation do.
      for (const listener of listeners) {
        if (!currentContext()) break;
        if (!tree.contextMenuListeners.has(listener)) continue;
        const answer = listener.handler({ x: sample.x, y: sample.y, titlebar, titleIcon });
        // A listener removed or a gesture superseded while it ran answers nothing.
        if (
          answer &&
          answer.type !== "ignored" &&
          currentContext() &&
          tree.contextMenuListeners.has(listener)
        )
          response = strongerRoutingResponse(response ?? { type: "ignored" }, answer);
      }
      // The Maximize button's right-click asks for the tile menu; what it
      // shows is window policy's.
      if (
        frameControl !== null &&
        tree.scene.get(frameControl).kind === "window-maximize" &&
        currentContext()
      ) {
        const button = tree.visualRect(frameControl);
        tree.events({
          type: "window-frame",
          id: tree.scene.rootId,
          event: {
            type: "intent",
            intent: {
              type: "snap-menu",
              anchor: {
                left: button.left,
                top: button.top,
                width: button.right - button.left,
                height: button.bottom - button.top,
              },
            },
          },
        });
        response = strongerRoutingResponse(response ?? { type: "ignored" }, {
          type: "prevent-default",
        });
      }
    }
    if (
      firstDown &&
      lifetime &&
      sample.button !== 2 &&
      sample.button !== 1 &&
      sample.pointerType === "mouse" &&
      sample.primary &&
      sample.buttons === 1 &&
      this.#current(tree) &&
      tree.pointerPresentation === observation &&
      tree.pointerLifetimes.get(id) === lifetime &&
      !this.#fileDrag &&
      response?.type !== "consume" &&
      response?.type !== "prevent-default"
    ) {
      const source = presentationPath.find(
        (candidate) =>
          tree.scene.has(candidate) && tree.scene.get(candidate).state.interactions.fileDragSource,
      );
      if (source !== undefined && this.#eligible(tree, source)) {
        const owner = this.#fileDragOwner(tree, source);
        const drag: SkiaFileDrag = {
          source: owner,
          pointerId: id,
          lifetime,
          x: sample.x,
          y: sample.y,
          revision: 0,
          started: false,
          paths: [],
          target: null,
        };
        this.#fileDrag = drag;
        // To prepare is to read all of what is pressed, folders to their depth:
        // only a host that is given the contents needs it.
        if (!this.dragPaths) tree.events({ type: "file-drag-prepare", id: source });
        if (!this.#fileDragCurrent(drag)) this.#finishFileDrag(drag);
      }
    }
    if (controlEnding || streamEnding) {
      const pressed = tree.pointerId === id ? tree.pressed : null;
      const pressedPath = tree.pointerId === id ? tree.pressedPath : null;
      if (tree.pointerId === id) {
        tree.pressed = null;
        tree.pressedPath = null;
        tree.pointerId = null;
      }
      if (streamEnding && tree.pointerLifetimes.get(id) === lifetime) {
        const endingCapture = capture;
        if (endingCapture && tree.captures.get(id) === endingCapture) tree.captures.delete(id);
        tree.activePointers.delete(id);
        tree.pointerSamples.delete(id);
        tree.pointerStreamCaptures.delete(id);
        tree.pointerLifetimes.delete(id);
      }
      if (treeStopped(tree)) return delivery();
      if (sample.type === "up" && (sample.button ?? 0) === 0)
        this.#doubleClickWord(tree, sample.x, sample.y);
      // A click that began and ended on the same styled-text link is that
      // link's event, not a press of the widget around it.
      const linkPress = tree.linkPress;
      tree.linkPress = null;
      if (
        sample.type === "up" &&
        linkPress !== null &&
        tree.hoverLink?.id === linkPress.id &&
        tree.hoverLink.link === linkPress.link
      ) {
        tree.events({ type: "link", id: linkPress.id, href: linkPress.href });
        return delivery();
      }
      if (
        sample.type === "up" &&
        primaryTransition &&
        pressed !== null &&
        pressedPath !== null &&
        pressed === currentHit &&
        tree.scene.has(pressed) &&
        tree.scene.get(pressed).kind !== "button" &&
        tree.inputs.userInteractionEligible(pressed, pressedPath) &&
        tree.inputs.userInteractionEligible(pressed, presentationPath)
      )
        this.#press(
          tree,
          pressed,
          sample.x,
          sample.y,
          sample.modifiers ?? modifiers,
          id,
          sample.pointerType,
          presentationPath[0],
        );
    }
    return delivery();
  }

  /** Exception-only mechanical teardown. Shared input coordinators retire
   * their own operation in the throwing sink call before control returns. */
  #abortPointerStream(tree: SkiaTree, pointerId: number): void {
    if (tree.stopped) return;
    tree.lastPress = null;
    if (tree.terminalDrag?.pointerId === pointerId) {
      const terminal = tree.terminalDrag;
      tree.terminalDrag = null;
      tree.terminals.get(terminal.id)?.cancelPointer();
    }
    const lifetime = tree.pointerLifetimes.get(pointerId);
    const drag =
      this.#fileDrag?.source.tree === tree && this.#fileDrag.pointerId === pointerId
        ? this.#fileDrag
        : null;
    tree.buttonPointerOperations.delete(pointerId);
    tree.checkPointerOperations.delete(pointerId);
    tree.sliderPointerOperations.delete(pointerId);
    tree.captures.delete(pointerId);
    tree.activePointers.delete(pointerId);
    tree.pointerSamples.delete(pointerId);
    tree.pointerStreamCaptures.delete(pointerId);
    tree.pointerLifetimes.delete(pointerId);
    tree.scrollbarPointers.delete(pointerId);
    if (tree.pointerId === pointerId) {
      tree.pointerId = null;
      tree.pressed = null;
      tree.pressedPath = null;
    }
    const failures: unknown[] = [];
    try {
      if (lifetime) this.#finishFrameResize(tree, lifetime);
    } catch (error) {
      failures.push(error);
    }
    try {
      if (lifetime) this.#finishFrameDrag(tree, lifetime, "cancel");
    } catch (error) {
      failures.push(error);
    }
    try {
      if (drag) this.#finishFileDrag(drag);
    } catch (error) {
      failures.push(error);
    }
    this.#throwHostInputCancellationFailures(failures);
  }

  #focusedEditor() {
    for (const tree of this.#trees.values()) {
      if (
        !tree.stopped &&
        tree.visible &&
        tree.focus !== null &&
        tree.scene.has(tree.focus) &&
        (tree.inputs.editingFocused?.(tree.focus) ??
          (this.inputConfig.keyboardDelivery === "direct" && tree.active)) &&
        tree.isEditor(tree.focus) &&
        this.#eligible(tree, tree.focus)
      ) {
        const editor = tree.editor(tree.focus);
        return { tree, id: tree.focus, editor };
      }
    }
    return null;
  }

  /** Let a browser clipboard event start its write while a focused editor's
   * selection is still queued behind asynchronous layout. */
  deferFocusedEditorClipboard(
    action: "copy" | "cut",
    publish: (text: Promise<string>) => Promise<void>,
  ): boolean {
    return (
      this.#focusedEditor()?.editor.deferClipboard(action, (text) =>
        publish(text.then(prepareCopiedText)),
      ) ?? false
    );
  }

  #focusedRichText() {
    for (const tree of this.#trees.values()) {
      if (
        !tree.stopped &&
        tree.visible &&
        tree.focus !== null &&
        (tree.inputs.editingFocused?.(tree.focus) ??
          (this.inputConfig.keyboardDelivery === "direct" && tree.active)) &&
        tree.isRichText(tree.focus) &&
        this.#eligible(tree, tree.focus)
      )
        return { tree, id: tree.focus, port: tree.richText(tree.focus) };
    }
    return null;
  }

  /** Whether a rich editor owns the clipboard chord currently being delivered. */
  hasFocusedRichText(): boolean {
    return this.#focusedRichText() !== null;
  }

  #focusedTerminal() {
    for (const tree of this.#trees.values())
      if (
        !tree.stopped &&
        tree.visible &&
        tree.focus !== null &&
        (tree.inputs.editingFocused?.(tree.focus) ??
          (this.inputConfig.keyboardDelivery === "direct" && tree.active)) &&
        tree.isTerminal(tree.focus) &&
        this.#eligible(tree, tree.focus)
      )
        return { tree, id: tree.focus, port: tree.terminal(tree.focus) };
    return null;
  }

  #focusedTextCanvas() {
    for (const tree of this.#trees.values())
      if (
        !tree.stopped &&
        tree.visible &&
        tree.focus !== null &&
        tree.scene.has(tree.focus) &&
        (tree.inputs.editingFocused?.(tree.focus) ??
          (this.inputConfig.keyboardDelivery === "direct" && tree.active)) &&
        tree.scene.get(tree.focus).kind === "canvas" &&
        tree.scene.get(tree.focus).state.interactions.textInput === true &&
        this.#eligible(tree, tree.focus)
      )
        return { tree, id: tree.focus };
    return null;
  }
  /** The focused editor, if any. `multiline` is whether a plain Enter types
   * a new line there (a text area, a code editor's document, rich text) —
   * what the DOM derives from a focused textarea or contenteditable.
   * `textEntry` is how the host's keyboard treats what is typed there: a
   * field's declared traits, verbatim in a code editor or a terminal, prose
   * in rich text. `sendsBoth` marks a canvas that takes keys and their text
   * (a browser engine, a remote screen): a key it took still types. */
  editingTarget(): {
    composing: boolean;
    caret: Rect | null;
    multiline: boolean;
    textEntry: TextEntryTraits;
    sendsBoth?: true;
  } | null {
    const target = this.#focusedEditor();
    if (target) {
      const node = target.tree.scene.get(target.id);
      return {
        composing: target.editor.composing,
        caret: target.tree.editorCaret(target.id),
        multiline: node.kind !== "text-field",
        textEntry: target.tree.textEntry(target.id),
      };
    }
    const terminal = this.#focusedTerminal();
    if (terminal)
      return {
        composing: terminal.port.composing,
        multiline: true,
        caret: terminal.tree.editorFrame(terminal.id, terminal.port.caret),
        textEntry: terminal.tree.textEntry(terminal.id),
      };
    const rich = this.#focusedRichText();
    if (rich)
      return {
        composing: rich.port.composing,
        caret: rich.tree.richCaret(rich.id),
        multiline: true,
        textEntry: PROSE_TEXT_ENTRY,
      };
    const canvas = this.#focusedTextCanvas();
    if (canvas) {
      const area = canvas.tree.canvasTextInputAreas.get(canvas.id);
      return {
        composing: area?.composing ?? false,
        caret: canvas.tree.canvasCaret(canvas.id),
        multiline: false,
        textEntry: PROSE_TEXT_ENTRY,
        sendsBoth: true,
      };
    }
    return null;
  }

  /** Focused text service only; this does not claim a complete accessibility tree. */
  /**
   * An assistive technology's action on an accessible element
   * (accessible-tree.ts, published by a native accessibility bridge): press
   * it, or move the focus to it. A press reaches the same shared behavior a
   * pointer or a key would (a Button's or a check's assistive activation, a
   * press event otherwise); nothing is decided here. A stale or ineligible
   * target is ignored, as a click on a gone widget is.
   */
  assistiveAction(rootId: WidgetId, id: WidgetId, action: "press" | "focus"): void {
    const tree = this.#trees.get(rootId);
    if (!tree || tree.stopped || !tree.scene.has(id)) return;
    tree.flush();
    if (!this.#eligible(tree, id)) return;
    const node = tree.scene.get(id);
    if (action === "focus") {
      const focusable =
        node.state.semantics.focusable === true ||
        ((node.state.semantics.tabIndex ?? 0) >= 0 && ASSISTIVE_FOCUSABLE_KINDS.has(node.kind));
      if (focusable) this.#focus(tree, id, true);
      return;
    }
    const bounds = tree.visualRect(id);
    const x = bounds.left + bounds.width / 2;
    const y = bounds.top + bounds.height / 2;
    if (node.kind === "button") {
      tree.inputs.button({
        type: "button-native-activation",
        id,
        operation: tree.inputs.beginButtonOperation(id, "native-observation"),
        cause: "assistive",
        sample: {
          button: 0,
          clientX: x,
          clientY: y,
          clickCount: 1,
          pointerType: "mouse",
          bounds,
          modifiers,
        },
      });
    } else if (node.kind === "checkbox" || node.kind === "radio") {
      tree.inputs.check({
        type: "check-programmatic-activation",
        id,
        operation: tree.inputs.beginCheckOperation(id, "assistive"),
      });
    } else this.#press(tree, id, x, y, modifiers);
  }

  /** The focused rich-text editor as the text bridge describes a field: its
   *  offset text (each block a line), the selection, read only or not. */
  #richAccessibility() {
    const rich = this.#focusedRichText();
    const state = rich?.port.accessibility();
    if (!rich || !state) return null;
    // The offset space ends with the last block's boundary, which no caret
    // follows: a screen reader is given the text without it.
    const text = state.text.endsWith("\n") ? state.text.slice(0, -1) : state.text;
    const clamp = (offset: number) => Math.min(offset, text.length);
    const selection = Object.freeze({ anchor: clamp(state.anchor), focus: clamp(state.focus) });
    const snapshot = Object.freeze({
      session: state.session,
      field: "document" as const,
      revision: state.revision,
      label: rich.tree.scene.get(rich.id).state.semantics.label ?? "",
      text,
      protected: false,
      readOnly: state.readOnly,
      composing: state.composing,
      selection,
      selections: Object.freeze([selection]),
      primarySelection: 0,
      selectedText: text.slice(
        Math.min(selection.anchor, selection.focus),
        Math.max(selection.anchor, selection.focus),
      ),
    });
    const lines: [number, number][] = [];
    let start = 0;
    for (let index = text.indexOf("\n"); index >= 0; index = text.indexOf("\n", start)) {
      lines.push([start, index + 1]);
      start = index + 1;
    }
    lines.push([start, text.length]);
    const caret = rich.tree.richCaret(rich.id);
    return { rich, snapshot, lines, caret };
  }

  editingAccessibility() {
    const target = this.#focusedEditor();
    if (!target) {
      const rich = this.#richAccessibility();
      if (!rich) return null;
      return Object.freeze({
        ...rich.snapshot,
        lines: rich.lines,
        multiline: true,
        bounds: Object.freeze({ ...rich.rich.tree.visualRect(rich.rich.id) }),
        caret: rich.caret ? Object.freeze({ ...rich.caret }) : null,
      });
    }
    const { tree, id, editor } = target;
    const snapshot = editingAccessibility(editor.apply({ type: "read" }), {
      label: tree.scene.get(id).state.semantics.label ?? "",
      password: editor.password,
      readOnly: editor.readOnly,
    });
    const lines = editor.accessibilityLines(snapshot.field, snapshot.text);
    const caret = tree.editorCaret(id);
    return Object.freeze({
      ...snapshot,
      lines,
      multiline: tree.scene.get(id).kind !== "text-field",
      bounds: Object.freeze({ ...tree.visualRect(id) }),
      caret: caret ? Object.freeze({ ...caret }) : null,
    });
  }

  editingAccessibilityAction(
    expected: EditingAccessibilitySnapshot,
    action: EditingAccessibilityAction,
  ): boolean {
    const current = this.editingAccessibility();
    if (!current) return false;
    const input = editingAccessibilityInput(expected, current, action);
    if (!input) return false;
    const target = this.#focusedEditor();
    if (!target) {
      // The rich-text editor: a selection through its own selection command,
      // text through the same input path typing takes.
      const rich = this.#focusedRichText();
      if (!rich) return false;
      if (input.type === "select" || input.type === "select-ranges") {
        const range =
          input.type === "select"
            ? input
            : requiredAt(input.ranges, input.primary, "Rich selection range");
        rich.port.command({
          type: "set-selection",
          selection: { from: range.anchor, to: range.focus },
        });
        return true;
      }
      if (input.type === "text") {
        rich.port.textInput(input);
        return true;
      }
      return false;
    }
    let handled = false;
    const pending = target.editor.dispatchInput(() => {
      const live = this.#focusedEditor();
      if (!live || live.editor !== target.editor) return;
      const snapshot = editingAccessibility(live.editor.apply({ type: "read" }), {
        label: live.tree.scene.get(live.id).state.semantics.label ?? "",
        password: live.editor.password,
        readOnly: live.editor.readOnly,
      });
      const validated = editingAccessibilityInput(expected, snapshot, action);
      if (validated) handled = live.editor.apply(validated).handled;
    });
    return pending || handled;
  }

  editingAccessibilityFrame(
    expected: EditingAccessibilitySnapshot,
    start: number,
    end: number,
  ): Rect | null {
    const target = this.#focusedEditor();
    if (!target) return null;
    const { tree, id, editor } = target;
    const current = editingAccessibility(editor.apply({ type: "read" }), {
      label: tree.scene.get(id).state.semantics.label ?? "",
      password: editor.password,
      readOnly: editor.readOnly,
    });
    if (expected.session !== current.session || expected.revision !== current.revision) return null;
    const frame = editor.accessibilityFrame(current.field, current.text, start, end);
    return frame ? tree.editorFrame(id, frame) : null;
  }

  textInput(input: EditingInput): boolean {
    if (input.type === "text" && input.source === "paste")
      input = { ...input, text: preparePastedText(input.text) };
    const target = this.#focusedEditor();
    // localStorage["yore.codeEditor.inputDebug"]="1": where each text input
    // goes (`[code-editor-input]`), and the focus it found.
    if (input.type === "text" || input.type === "focus")
      flagLog(
        "yore.codeEditor.inputDebug",
        "code-editor-input",
        "input",
        input.type === "text" ? JSON.stringify(input.text) : `focus=${String(input.focused)}`,
        "editor",
        target ? target.id : null,
        "focus",
        [...this.#trees.values()]
          .flatMap((t) =>
            !t.stopped && t.focus !== null && t.scene.has(t.focus)
              ? [`${String(t.focus)}:${t.scene.get(t.focus).kind}${t.active ? "*" : ""}`]
              : [],
          )
          .join(" "),
      );
    if (target) {
      target.editor.apply(input);
      return true;
    }
    const terminal = this.#focusedTerminal();
    if (
      terminal &&
      (input.type === "text" || input.type === "preedit" || input.type === "cancel-composition")
    ) {
      terminal.port.textInput(
        input.type === "cancel-composition" ? "" : input.text,
        input.type !== "text",
        input.type === "text" && input.source === "paste",
      );
      terminal.tree.invalidate();
      return true;
    }
    const rich = this.#focusedRichText();
    if (rich) {
      if (input.type === "text" || input.type === "preedit") rich.port.textInput(input);
      else if (input.type === "cancel-composition") rich.port.cancelComposition();
      else if (input.type === "focus") rich.port.focus(input.focused);
      else return false;
      return true;
    }
    const canvas = this.#focusedTextCanvas();
    if (!canvas) return false;
    if (input.type === "text" || input.type === "preedit" || input.type === "cancel-composition") {
      canvas.tree.events({ type: "text-input", id: canvas.id, input });
      return true;
    }
    if (input.type === "focus" && !input.focused) {
      canvas.tree.events({
        type: "text-input",
        id: canvas.id,
        input: { type: "cancel-composition" },
      });
      return true;
    }
    return false;
  }

  editingAccessibilityRangeAt(
    expected: EditingAccessibilitySnapshot,
    x: number,
    y: number,
  ): { start: number; end: number } | null {
    const target = this.#focusedEditor();
    if (!target) return null;
    const { tree, id, editor } = target;
    const current = editingAccessibility(editor.apply({ type: "read" }), {
      label: tree.scene.get(id).state.semantics.label ?? "",
      password: editor.password,
      readOnly: editor.readOnly,
    });
    if (expected.session !== current.session || expected.revision !== current.revision) return null;
    const point = this.#sliderPoint(tree, id, { x, y });
    return point
      ? editor.accessibilityRangeAt(current.field, current.text, point.x, point.y)
      : null;
  }

  key(tree: SkiaTree, key: string, keys: EventModifiers = modifiers): boolean {
    this.#requireDirectKeyboardDelivery();
    return this.keySample(tree, {
      kind: "down",
      key,
      code: key,
      repeat: false,
      composing: false,
      modifiers: keys,
    });
  }

  keySample(tree: SkiaTree, sample: SkiaKeySample): boolean {
    this.#requireDirectKeyboardDelivery();
    if (tree.stopped) throw new Error("Skia tree is unmounted");
    const result = tree.inputs.key({
      kind: sample.kind,
      key: sample.key,
      code: sample.code,
      keyCode: sample.keyCode ?? 0,
      location: sample.location ?? 0,
      repeat: sample.repeat,
      composing: sample.composing,
      shift: sample.modifiers.shift,
      alt: sample.modifiers.alt,
      ctrl: sample.modifiers.ctrl,
      meta: sample.modifiers.meta,
      inText: false,
      inLocalControl:
        tree.focus !== null && tree.scene.has(tree.focus)
          ? interactionKeyIsLocal(tree.scene.get(tree.focus).state.interactions, sample.key)
          : false,
      preventDefault: () => {},
      consume: () => {},
    });
    return result.handled || result.nativeDefault === "suppress";
  }

  #requireDirectKeyboardDelivery(): void {
    if (this.inputConfig.keyboardDelivery !== "direct")
      throw new Error("Broker Skia keyboard input must be delivered through UiKeyboard");
  }

  /** A key no focused widget took: a copy chord copies the window's text
   *  selection, which a press on text never focuses anything for. */
  unfocusedKeyDefault(tree: SkiaTree, sample: KeyValueSample): KeyDefaultResult {
    if (tree.stopped || !this.#copySelection(tree, null, sample))
      return { handled: false, nativeDefault: "allow" };
    return { handled: true, nativeDefault: "suppress" };
  }

  /** A copy chord copies the window's selected text, unless the focused
   *  widget is an editor (or terminal), whose own selection it copies. */
  #copySelection(tree: SkiaTree, focused: WidgetId | null, sample: KeyValueSample): boolean {
    if (
      sample.kind !== "down" ||
      sample.composing ||
      sample.key.toLowerCase() !== "c" ||
      !editorPrimaryModifier(sample, tree.editingHost?.keyboardPlatform)
    )
      return false;
    if (
      focused !== null &&
      (tree.isEditor(focused) || tree.isRichText(focused) || tree.isTerminal(focused))
    )
      return false;
    const text = tree.textSelection.selectedText();
    return !!text && !!tree.editingHost?.writeClipboard(text);
  }

  keyboardUsed(tree: SkiaTree): void {
    this.#keyboardLastUsed = true;
    if (tree.stopped || tree.focusVisible || tree.focus === null) return;
    tree.focusVisible = true;
    tree.invalidate();
  }

  keyDefault(tree: SkiaTree, id: WidgetId, sample: KeyValueSample): KeyDefaultResult {
    if (tree.focus !== id) return { handled: false, nativeDefault: "allow" };
    if (tree.isTerminal(id)) {
      const terminal = tree.terminal(id);
      if (sample.kind === "down" && (sample.meta || (sample.ctrl && sample.shift))) {
        if (sample.key.toLowerCase() === "c") {
          const text = terminal.session.grid?.selection?.text;
          if (text) tree.editingHost?.writeClipboard(text);
          return { handled: true, nativeDefault: "suppress" };
        }
        if (sample.key.toLowerCase() === "v") {
          const text = tree.editingHost?.readClipboard();
          if (text) terminal.session.send({ type: "text", text, paste: true });
          return { handled: true, nativeDefault: "suppress" };
        }
      }
      const handled = terminal.key({ ...sample, inText: true });
      return { handled, nativeDefault: handled ? "suppress" : "allow" };
    }
    if (this.#copySelection(tree, id, sample)) return { handled: true, nativeDefault: "suppress" };
    if (tree.isRichText(id) && sample.kind === "down") {
      // The menu key (or Shift+F10) opens the editor's menu at its caret.
      if (sample.key === "ContextMenu" || (sample.key === "F10" && sample.shift)) {
        const caret = tree.richCaret(id);
        const handled = tree
          .richText(id)
          .contextMenu(null, null, caret?.left ?? 0, caret?.bottom ?? 0, {
            shift: sample.shift,
            alt: sample.alt,
            ctrl: sample.ctrl,
            meta: sample.meta,
          });
        return { handled, nativeDefault: handled ? "suppress" : "allow" };
      }
      const handled = tree.richText(id).key({
        key: sample.key,
        modifiers: { shift: sample.shift, alt: sample.alt, ctrl: sample.ctrl, meta: sample.meta },
        composing: sample.composing,
      });
      return { handled, nativeDefault: handled ? "suppress" : "allow" };
    }
    if (tree.isEditor(id) && sample.kind === "down") {
      const editor = tree.editor(id);
      if (sample.composing || editor.composing) return { handled: false, nativeDefault: "allow" };
      // Clipboard chords are the editing session's like every other key; the
      // editor carries them out with the host clipboard.
      const handled = editor.key(sample.key, {
        shift: sample.shift,
        alt: sample.alt,
        ctrl: sample.ctrl,
        meta: sample.meta,
      }).handled;
      return { handled, nativeDefault: handled ? "suppress" : "allow" };
    }
    return { handled: false, nativeDefault: "allow" };
  }

  projectButtonPressed(tree: SkiaTree, id: WidgetId, pressed: boolean): void {
    if (tree.stopped || !tree.scene.has(id)) return;
    if (tree.scene.get(id).kind !== "button")
      throw new Error("Button pressed projection requires a Button");
    if (pressed) this.#setKeyPressed(tree, id);
    else if (tree.keyPressed === id) this.#setKeyPressed(tree, null);
    tree.invalidate();
  }

  prepareCheckProjection(
    tree: SkiaTree,
    revision: number,
    values: readonly CheckProjectionValue[],
  ): PreparedCheckProjection {
    if (tree.stopped) throw new Error("Skia tree is unmounted");
    if (!Number.isSafeInteger(revision) || revision <= tree.checkProjectionIssuedRevision)
      throw new Error("Check projection revision must advance");
    const ids = new Set<WidgetId>();
    const snapshots = values.map((value) => {
      if (ids.has(value.id)) throw new Error(`Duplicate check projection id ${String(value.id)}`);
      ids.add(value.id);
      const node = tree.scene.get(value.id);
      if (node.kind !== "checkbox" && node.kind !== "radio")
        throw new Error(`Check projection target ${String(value.id)} is not a check control`);
      return {
        node,
        value,
        checked: node.state.control.checked,
        group: node.state.control.group,
        ariaChecked: node.state.semantics.checked,
      };
    });
    const priorRevision = tree.checkProjectionRevision;
    const token = {};
    tree.checkProjectionIssuedRevision = revision;
    tree.checkProjectionToken = token;
    let phase: "prepared" | "committing" | "committed" | "published" | "rolled-back" = "prepared";
    const validate = () => {
      if (tree.stopped) throw new Error("Skia tree is unmounted");
      if (tree.checkProjectionToken !== token)
        throw new Error("Check projection was superseded by a newer revision");
      for (const snapshot of snapshots)
        if (
          !tree.scene.has(snapshot.value.id) ||
          tree.scene.get(snapshot.value.id) !== snapshot.node
        )
          throw new Error(`Check projection target ${String(snapshot.value.id)} changed lifetime`);
    };
    return {
      commit: () => {
        if (phase !== "prepared") throw new Error(`Check projection cannot commit from ${phase}`);
        validate();
        if (tree.checkProjectionRevision !== priorRevision)
          throw new Error("Check projection base revision changed");
        phase = "committing";
        tree.scene.apply(
          snapshots.flatMap(({ value }) => [
            {
              type: "control" as const,
              id: value.id,
              changes: { checked: value.checked, group: value.group ?? undefined },
            },
            {
              type: "semantics" as const,
              id: value.id,
              changes: { checked: value.checked },
            },
          ]),
        );
        tree.checkProjectionRevision = revision;
        phase = "committed";
      },
      rollback: () => {
        if (phase === "rolled-back") return;
        if (phase === "published") throw new Error("Published check projection cannot roll back");
        validate();
        if (phase === "committing" || phase === "committed") {
          tree.scene.apply(
            snapshots.flatMap((snapshot) => [
              {
                type: "control" as const,
                id: snapshot.value.id,
                changes: { checked: snapshot.checked, group: snapshot.group },
              },
              {
                type: "semantics" as const,
                id: snapshot.value.id,
                changes: { checked: snapshot.ariaChecked },
              },
            ]),
          );
          tree.checkProjectionRevision = priorRevision;
        }
        phase = "rolled-back";
      },
      publish: () => {
        if (phase !== "committed") throw new Error(`Check projection cannot publish from ${phase}`);
        validate();
        phase = "published";
        if (snapshots.length) tree.invalidate();
      },
    };
  }

  projectCheckPressed(tree: SkiaTree, id: WidgetId, pressed: boolean): void {
    if (tree.stopped || !tree.scene.has(id)) return;
    const kind = tree.scene.get(id).kind;
    if (kind !== "checkbox" && kind !== "radio")
      throw new Error("Check pressed projection requires a check control");
    if (pressed) tree.checkPressed.add(id);
    else tree.checkPressed.delete(id);
    tree.invalidate();
  }

  prepareSliderProjection(
    tree: SkiaTree,
    revision: number,
    value: SliderProjectionValue,
  ): PreparedSliderProjection {
    if (tree.stopped) throw new Error("Skia tree is unmounted");
    if (!Number.isSafeInteger(revision) || revision < 1)
      throw new Error("Slider projection revision must be a positive safe integer");
    const node = tree.scene.get(value.id);
    if (node.kind !== "slider" || attachedSceneNode(tree, value.id) !== node)
      throw new Error(`Slider projection target ${String(value.id)} is not a Slider`);
    const numericValue = Number(value.value);
    if (
      !Number.isFinite(value.min) ||
      !Number.isFinite(value.max) ||
      !Number.isFinite(value.step) ||
      value.step <= 0 ||
      !Number.isFinite(numericValue)
    )
      throw new Error("Slider projection requires finite normalized values and a positive step");
    const ledger = tree.sliderProjections.get(value.id) ?? {
      issued: 0,
      accepted: 0,
      token: null,
    };
    if (revision <= ledger.issued) throw new Error("Slider projection revision must advance");
    const priorAccepted = ledger.accepted;
    const token = {};
    ledger.issued = revision;
    ledger.token = token;
    tree.sliderProjections.set(value.id, ledger);
    const snapshot = {
      value: node.state.control.value,
      min: node.state.control.min,
      max: node.state.control.max,
      step: node.state.control.step,
      valueNow: node.state.semantics.valueNow,
      valueMin: node.state.semantics.valueMin,
      valueMax: node.state.semantics.valueMax,
      pending: tree.pendingSliderProjections.has(value.id),
    };
    let phase: "prepared" | "committing" | "committed" | "published" | "rolled-back" = "prepared";
    const validate = () => {
      if (tree.stopped) throw new Error("Skia tree is unmounted");
      if (tree.sliderProjections.get(value.id) !== ledger || ledger.token !== token)
        throw new Error("Slider projection was superseded by a newer revision or lifetime");
      if (!tree.scene.has(value.id) || tree.scene.get(value.id) !== node)
        throw new Error(`Slider projection target ${String(value.id)} changed lifetime`);
      if (attachedSceneNode(tree, value.id) !== node)
        throw new Error(`Slider projection target ${String(value.id)} is detached`);
    };
    return {
      commit: () => {
        if (phase !== "prepared") throw new Error(`Slider projection cannot commit from ${phase}`);
        validate();
        if (ledger.accepted !== priorAccepted)
          throw new Error("Slider projection base revision changed");
        phase = "committing";
        tree.scene.apply([
          {
            type: "control",
            id: value.id,
            changes: { value: value.value, min: value.min, max: value.max, step: value.step },
          },
          {
            type: "semantics",
            id: value.id,
            changes: { valueNow: numericValue, valueMin: value.min, valueMax: value.max },
          },
        ]);
        ledger.accepted = revision;
        tree.pendingSliderProjections.delete(value.id);
        phase = "committed";
      },
      rollback: () => {
        if (phase === "rolled-back") return;
        if (phase === "published") throw new Error("Published Slider projection cannot roll back");
        validate();
        if (phase === "committing" || phase === "committed") {
          tree.scene.apply([
            {
              type: "control",
              id: value.id,
              changes: {
                value: snapshot.value,
                min: snapshot.min,
                max: snapshot.max,
                step: snapshot.step,
              },
            },
            {
              type: "semantics",
              id: value.id,
              changes: {
                valueNow: snapshot.valueNow,
                valueMin: snapshot.valueMin,
                valueMax: snapshot.valueMax,
              },
            },
          ]);
          ledger.accepted = priorAccepted;
          if (snapshot.pending) tree.pendingSliderProjections.add(value.id);
          else tree.pendingSliderProjections.delete(value.id);
        }
        phase = "rolled-back";
      },
      publish: () => {
        if (phase !== "committed")
          throw new Error(`Slider projection cannot publish from ${phase}`);
        validate();
        phase = "published";
        tree.invalidate();
      },
    };
  }

  projectSliderActive(tree: SkiaTree, id: WidgetId, active: boolean): void {
    if (tree.stopped || !tree.scene.has(id)) return;
    if (tree.scene.get(id).kind !== "slider")
      throw new Error("Slider active projection requires a Slider");
    if (active) tree.sliderActive.add(id);
    else tree.sliderActive.delete(id);
    tree.invalidate();
  }

  releaseSliderCapture(tree: SkiaTree, id: WidgetId, operation: number, pointerId: number): void {
    const capture = tree.captures.get(pointerId);
    if (capture?.id === id && capture.sliderOperation === operation)
      tree.captures.delete(pointerId);
  }

  prepareWindowFrameProjection(
    tree: SkiaTree,
    input: WindowFrameProjectionInput,
  ): PreparedWindowFrameProjection {
    if (tree.stopped) throw new Error("Skia tree is unmounted");
    const node = attachedSceneNode(tree, input.id);
    if (node?.id !== tree.scene.rootId || node.kind !== "application-window")
      throw new Error("Window frame projection requires the attached application-window root");
    const body = attachedWindowBody(tree, input.id);
    if (!body) throw new Error("Window frame projection requires its direct attached window body");
    if (!Number.isSafeInteger(input.revision) || input.revision <= 0)
      throw new Error("Window frame projection revision must be a positive safe integer");
    if (
      !Number.isSafeInteger(input.expectedAcceptedRevision) ||
      input.expectedAcceptedRevision < 0 ||
      input.expectedAcceptedRevision !== tree.frameProjectionAcceptedRevision
    )
      throw new Error("Window frame projection accepted revision changed");
    if (input.revision <= tree.frameProjectionIssuedRevision)
      throw new Error("Window frame projection revision must advance");
    const fields = [
      "visible",
      "minimized",
      "active",
      "closed",
      "collapsed",
      "maximized",
      "attention",
      "notResponding",
      "offDesktop",
      "taskButtonHidden",
      "pinned",
      "unsaved",
    ] as const;
    if (fields.some((field) => typeof input.state[field] !== "boolean"))
      throw new Error("Window frame projection requires complete boolean state");

    const state = Object.freeze({ ...input.state });
    const projectedVisible =
      state.visible && !state.minimized && !state.closed && !state.offDesktop;
    const hasProgress = [...tree.progressIds].some(
      (id) => attachedSceneNode(tree, id)?.kind === "progress",
    );
    const visibilityStart =
      !tree.visible && projectedVisible && hasProgress
        ? sampleProgressClock(tree.target)
        : undefined;
    const token = {};
    const prior = {
      accepted: tree.frameProjectionAcceptedRevision,
      state: tree.frameProjectionState,
      visible: tree.visible,
      active: tree.active,
      collapsed: tree.collapsed,
      progressStarts: new Map(tree.progressStarts),
    };
    tree.frameProjectionIssuedRevision = input.revision;
    tree.frameProjectionToken = token;
    let phase: "prepared" | "committed" | "rolled-back" | "published" = "prepared";
    const owns = () =>
      !tree.stopped &&
      attachedSceneNode(tree, input.id) === node &&
      attachedWindowBody(tree, input.id) === body &&
      tree.frameProjectionToken === token;
    return {
      commit: () => {
        if (phase !== "prepared")
          throw new Error(`Window frame projection cannot commit from ${phase}`);
        if (!owns()) throw new Error("Window frame projection target changed lifetime");
        if (tree.frameProjectionAcceptedRevision !== input.expectedAcceptedRevision)
          throw new Error("Window frame projection accepted revision changed");
        phase = "committed";
        tree.frameProjectionState = state;
        tree.frameProjectionAcceptedRevision = input.revision;
        if (tree.visible && !projectedVisible) tree.progressStarts.clear();
        tree.visible = projectedVisible;
        if (projectedVisible !== prior.visible) tree.noteShown(projectedVisible);
        if (!projectedVisible) tree.releasePicture();
        else if (!prior.visible) tree.noteFirstFrame("shown");
        if (visibilityStart !== undefined) {
          const restoreProgress = (id: WidgetId, ancestorHidden: boolean): void => {
            const candidate = tree.scene.get(id);
            const hidden = ancestorHidden || candidate.state.layout.hidden === true;
            if (
              candidate.kind === "progress" &&
              candidate.state.control.progress == null &&
              !hidden
            )
              tree.progressStarts.set(id, visibilityStart);
            for (const child of candidate.children) restoreProgress(child, hidden);
          };
          restoreProgress(tree.scene.rootId, false);
        }
        tree.active = state.active;
        // A window restored already rolled up appears that way.
        this.#setCollapsed(tree, state.collapsed, prior.visible);
        tree.flush();
      },
      rollback: () => {
        if (phase === "rolled-back") return;
        if (phase !== "prepared" && phase !== "committed")
          throw new Error(`Window frame projection cannot roll back from ${phase}`);
        if (!owns()) {
          phase = "rolled-back";
          return;
        }
        tree.frameProjectionAcceptedRevision = prior.accepted;
        tree.frameProjectionState = prior.state;
        tree.frameProjectionToken = null;
        if (tree.visible !== prior.visible) tree.noteShown(prior.visible);
        tree.visible = prior.visible;
        tree.active = prior.active;
        this.#cancelShade(tree);
        tree.collapsed = prior.collapsed;
        tree.progressStarts.clear();
        for (const [id, start] of prior.progressStarts) tree.progressStarts.set(id, start);
        tree.flush();
        phase = "rolled-back";
      },
      publish: () => {
        if (phase !== "committed")
          throw new Error(`Window frame projection cannot publish from ${phase}`);
        phase = "published";
        if (!owns() || tree.frameProjectionAcceptedRevision !== input.revision) return;
        tree.target.invalidate?.();
      },
    };
  }

  releaseWindowLegacyInput(
    tree: SkiaTree,
    input: { readonly id: WidgetId; readonly bodyOnly: boolean; readonly acceptedRevision: number },
  ): void {
    if (tree.stopped) return;
    const root = attachedSceneNode(tree, input.id);
    if (root?.id !== tree.scene.rootId || root.kind !== "application-window") return;
    const body = attachedWindowBody(tree, input.id);
    const target = input.bodyOnly ? body?.id : root.id;
    if (target === undefined) return;
    const owns = (): boolean =>
      !tree.stopped &&
      tree.frameProjectionAcceptedRevision === input.acceptedRevision &&
      attachedSceneNode(tree, input.id) === root &&
      (!input.bodyOnly || attachedWindowBody(tree, input.id)?.id === target);
    if (!owns()) return;
    const contains = (id: WidgetId | null): boolean => {
      for (let current = id; current !== null && tree.scene.has(current); ) {
        if (current === target) return true;
        current = tree.scene.get(current).parent;
      }
      return false;
    };
    // Frame gestures are host-owned and no longer have a generic pressed
    // widget once the threshold is crossed. Retire their exact receipts too.
    if (!input.bodyOnly) {
      const failures: unknown[] = [];
      const gestures = [...tree.pointerLifetimes].filter(
        ([, lifetime]) => lifetime.frameDrag || lifetime.frameResize,
      );
      for (const [pointerId, lifetime] of gestures) {
        if (!owns()) break;
        this.#cancelHostPointer(
          tree,
          this.#snapshotHostPointer(tree, pointerId, lifetime),
          failures,
        );
      }
      this.#throwHostInputCancellationFailures(failures);
      if (!owns()) return;
    }
    for (const [pointerId, capture] of tree.captures) {
      if (capture.sliderOperation !== undefined || !contains(capture.id)) continue;
      if (tree.captures.get(pointerId) === capture) tree.captures.delete(pointerId);
    }
    const pressed = tree.pressed;
    const pointerId = tree.pointerId;
    const pressedSample = pointerId === null ? undefined : tree.pointerSamples.get(pointerId);
    const keyPressed = tree.keyPressed;
    if (tree.lastPress && contains(tree.lastPress.id)) tree.lastPress = null;
    const hover = tree.hover;
    if (
      pressed !== null &&
      pointerId !== null &&
      contains(pressed) &&
      !["button", "checkbox", "radio", "slider"].includes(tree.scene.get(pressed).kind)
    ) {
      const sample = tree.pointerSamples.get(pointerId);
      try {
        if (sample)
          this.#sendPointer(
            tree,
            pressed,
            { ...sample, type: "cancel", buttons: 0, pressure: 0 },
            tree.visualRect(pressed),
          );
      } finally {
        if (
          tree.pressed === pressed &&
          tree.pointerId === pointerId &&
          tree.pointerSamples.get(pointerId) === pressedSample
        ) {
          tree.pressed = null;
          tree.pressedPath = null;
          tree.pointerId = null;
        }
      }
      if (!owns()) return;
    }
    if (contains(keyPressed) && owns() && tree.keyPressed === keyPressed)
      this.#setKeyPressed(tree, null);
    if (contains(hover) && owns() && tree.hover === hover) {
      tree.hover = null;
      tree.hoverPointerId = null;
    }
  }

  whenReady(tree: SkiaTree, id: WidgetId): Promise<void> {
    tree.scene.get(id);
    tree.flush();
    return Promise.resolve();
  }
  unmount(tree: SkiaTree): void {
    if (tree.stopped) return;
    if (tree.pointerLockCanvas !== null) {
      tree.target.pointerLockHost?.exit(tree.pointerLockCanvas);
      tree.pointerLockCanvas = null;
    }
    // Drag leave callbacks can retire this root again or mount a replacement.
    // Publish retirement before invoking them, then clean up this exact tree.
    tree.stopped = true;
    tree.noteShown(false);
    setFramePatchDrainCapable(tree.scene.rootId, false);
    this.#framePatchCosts.delete(tree.scene.rootId);
    this.#presentationResumes.get(tree)?.();
    this.#presentationResumes.delete(tree);
    if (this.#observing !== null) frameDebugUnmount(tree.scene.rootId, this.#observing);
    this.#cancelFrameMotion(tree);
    if (this.#externalDrop?.tree === tree) {
      this.#externalDrop = null;
      ++this.#externalDropRevision;
    }
    tree.windowMirrors.clear();
    for (const other of this.#trees.values()) {
      for (const [id, source] of other.windowMirrors)
        if (source === tree) {
          other.windowMirrors.delete(id);
          other.invalidate();
        }
    }
    tree.contextMenuListeners.clear();
    if (this.#trees.get(tree.scene.rootId) === tree) this.#trees.delete(tree.scene.rootId);
    let dragFailure: unknown;
    const drag = this.#fileDrag;
    if (drag?.source.tree === tree) {
      try {
        this.#finishFileDrag(drag, undefined, true);
      } catch (error) {
        dragFailure = error;
      }
    } else if (drag?.target?.tree === tree) drag.target = null;
    tree.scrollOffsets.clear();
    tree.scrollbarPointers.clear();
    for (const canvas of tree.canvasSurfaces.values()) canvas.dispose();
    tree.canvasSurfaces.clear();
    // Worker and stream canvases wait a microtask for another root that takes
    // them in this turn (one moved out of this root before it flushed the
    // move); the rest close then.
    for (const [id, worker] of tree.workerCanvases)
      this.#parkCanvas(id, worker, tree.drawingCanvases.get(id));
    for (const [id, drawing] of tree.drawingCanvases)
      if (!tree.workerCanvases.has(id)) this.#parkCanvas(id, undefined, drawing);
    tree.drawingCanvases.clear();
    tree.workerCanvases.clear();
    for (const editor of tree.editors.values()) editor.dispose();
    tree.editors.clear();
    tree.editorDrag = null;
    tree.terminalDrag = null;
    for (const terminal of tree.terminals.values()) terminal.dispose();
    tree.terminals.clear();
    for (const port of tree.richTexts.values()) this.#retireRichText(tree, port);
    tree.richTexts.clear();
    tree.richDrag = null;
    tree.pdfPages.dispose();
    tree.media.dispose();
    tree.videos.release(tree, new Set());
    tree.images.dispose();
    tree.masks.dispose();
    forgetWindowPicture(tree.scene.rootId);
    tree.releasePicture();
    tree.painter.dispose();
    tree.imageSources.clear();
    tree.imageJobs.clear();
    tree.layout.dispose();
    tree.scene.dispose();
    tree.focus = tree.hover = tree.pressed = tree.keyPressed = null;
    tree.presentationPath = [];
    tree.pressedPath = null;
    tree.hoverPointerId = null;
    tree.pointerPresentation = null;
    tree.pointerId = null;
    tree.sliderPointerOperations.clear();
    tree.sliderActive.clear();
    tree.captures.clear();
    tree.activePointers.clear();
    tree.pointerSamples.clear();
    tree.pointerStreamCaptures.clear();
    tree.pointerLifetimes.clear();
    tree.buttonPointerOperations.clear();
    tree.checkPointerOperations.clear();
    tree.checkPressed.clear();
    tree.sliderProjections.clear();
    tree.pendingSliderProjections.clear();
    tree.progressStarts.clear();
    tree.frameProjectionState = null;
    tree.frameProjectionToken = null;
    tree.expandedFrame = null;
    tree.expandedSize = null;
    this.#cancelShade(tree);
    tree.bodyVisibility.clear();
    tree.stopped = true;
    // Cleanup must rethrow the original drag callback failure, including foreign values.
    // oxlint-disable-next-line typescript/only-throw-error
    if (dragFailure !== undefined) throw dragFailure;
  }
}

function acceptWorkerCanvasFrame(tree: SkiaTree, id: WidgetId): void {
  const worker = tree.workerCanvases.get(id);
  if (!worker) return;
  const image = worker.lease.take();
  if (image) {
    const previous = worker.image;
    worker.image = image;
    previous?.delete();
  }
  // The next frame that draws this tree (or a live mirror) repays the
  // callback. A browser snapshot can arrive after the worker's commit event;
  // this notification makes that final frame visible without polling.
  worker.due = true;
  tree.canvasDrew(id, (image && worker.lease.changed?.()) ?? null);
}

function closeWorkerCanvas(worker: { lease: SkiaWorkerSurfaceLease; image: Image | null }): void {
  const image = worker.image;
  worker.image = null;
  try {
    image?.delete();
  } finally {
    worker.lease.close();
  }
}
