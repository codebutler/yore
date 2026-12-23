import { requiredValue as checkedInvariant } from "../required-value.ts";
import type { TextMeasureScope } from "./skia-deferred-measure.ts";
import type { TextCaretStyle } from "./text-caret.ts";
import { animationSample, pulseBackground } from "./animation-frames.ts";
import { frameControlMark } from "./frame-chrome-style.ts";
import { edgeStrokeRects } from "./edge-strokes.ts";
import { bordersOnGrid, deviceGrid, type DeviceGrid } from "./device-grid.ts";
import { titledFrameEdges } from "./titled-frame.ts";
import type { SkiaTerminal } from "./skia-terminal.ts";
import type { SkiaEditorSurface } from "./skia-editor.ts";
import type { SkiaRichText } from "./skia-rich-text.ts";
import {
  CHECK_CONTROL_DEFAULTS,
  checkControlMetrics,
  checkControlPaint,
} from "./check-control-defaults.ts";
import { SLIDER_DEFAULTS, sliderGeometry, type SliderOrientation } from "./slider-defaults.ts";
import {
  placeSliderLabels,
  sliderHatchLine,
  sliderMarkBox,
  sliderMarkGeometry,
  sliderMarksLabelled,
  sliderTrackBand,
  sliderTrackPieces,
} from "./slider-scale.ts";
import { PROGRESS_DEFAULTS, PROGRESS_INDETERMINATE_RECIPE } from "./progress-defaults.ts";
import { motionEase } from "./motion-easing.ts";
import { backgroundTiles, linearGeometry } from "./linear-gradient.ts";
import { radialGeometry, radialRamp, withHardStopBias } from "./radial-gradient.ts";
import { BLUEPRINT_FILTERS } from "./blueprint-filters.ts";
import {
  GLYPH_DEFAULTS,
  glyphIconLayers,
  lagoonFolder,
  lagoonFolderInset,
  LAGOON_SHARED_BADGE,
  glyphMetrics,
  glyphRaster,
  glyphBadge,
  GLYPH_BADGE_CHROME,
  GLYPH_SYNC_PERIOD_MS,
} from "./glyph-layout.ts";
import { SkiaIcons } from "./skia-icons.ts";
import { CHECKERBOARD_SURFACE } from "./checkerboard-surface.ts";
import { codeEditorInsets, codeEditorType } from "./code-editor-presentation.ts";
import {
  drawsMenuCaret,
  MENU_CARET,
  MENU_CARET_TRAILING,
  WINDOW_FOREGROUND,
} from "./widget-defaults.ts";
import {
  clientBoxRect,
  outlineRect,
  roundedBox,
  paddingBoxRect,
  spreadRoundedBox,
  type RoundedBox,
  type ScrollbarGutter,
} from "./box-geometry.ts";
import type {
  SkiaCanvas as Canvas,
  SkiaApi as CanvasKit,
  SkiaImage as Image,
  SkiaPaint as Paint,
} from "./skia-api.ts";
import { skiaAt, skiaColor, skiaRect } from "./skia-values.ts";
import {
  FRAME_CONTROL_PATHS,
  FRAME_CONTROL_RULE,
  FRAME_EDGE,
  FRAME_RESIZE_GRIP_MARKS,
} from "./frame-defaults.ts";
import type {
  BorderState,
  Rect,
  RgbColor,
  ShadowState,
  SliderMark,
  SliderSegment,
  ThemeColor,
  TypographyState,
  WidgetId,
  PaintState,
} from "./types.ts";
import { RetainedScene } from "./retained-scene.ts";
import type { LaidOutScene } from "./scene-layout.ts";
import { countImageDraw, imageDrawsCounted, type SkiaImages } from "./skia-images.ts";
import type { PdfOverlayBox } from "./skia-pdf-pages.ts";
import { SkiaTextShadowError, type ParagraphSelection } from "./skia-paragraph.ts";
import type { TextRange } from "./text-selection.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaVectorCanvasPainter } from "./skia-vector-canvas.ts";
import {
  skiaScrollbarGeometry,
  type SkiaScrollbarHover,
  type SkiaScrollbarMetrics,
} from "./skia-scrollbar.ts";
import { SCROLLBAR_CHEVRONS, SCROLLBAR_DEFAULTS } from "./scrollbar-defaults.ts";
import { rectsMeet, type PaintCull, type PaintExtent } from "./paint-extent.ts";
import { fillAntiAliased, solidBorderSides } from "./own-paint.ts";

import { resolveThemeColor, type ThemePalette } from "../theme-palette.ts";
export type { ThemePalette } from "../theme-palette.ts";

/** SkGradientShader's kInterpolateColorsInPremul flag: CSS blends a
 *  gradient's stops in premultiplied space, so a stop with transparency
 *  does not tint its neighbours (a translucent accent fading into an opaque
 *  window colour stays light midway, as in the browser). */
const INTERPOLATE_PREMUL = 1;
/** How far past a texel boundary nearest sampling looks, in texels: far above
 * float rounding at any surface position (about 1e-4 texel), far below anything
 * visible. */
const NEAREST_SAMPLE_BIAS = 1 / 128;

type ControlScalar = { target: number; from: number; start: number };

function controlScalarValue(
  state: ControlScalar,
  now: number,
  duration: number,
  easing: "linear" | "ease-out",
): number {
  const progress = Math.max(0, Math.min(1, (now - state.start) / duration));
  return state.from + (state.target - state.from) * motionEase(progress, easing);
}

type Matrix3 = [number, number, number, number, number, number, number, number, number];

/** A flat turn of `rect` about its centre, as the DOM's `rotate()`. */
export function spinMatrix(rect: Rect, turn: number): Matrix3 {
  const cx = (rect.left + rect.right) / 2,
    cy = (rect.top + rect.bottom) / 2;
  const cos = Math.cos(turn * 2 * Math.PI),
    sin = Math.sin(turn * 2 * Math.PI);
  return [cos, -sin, cx - cos * cx + sin * cy, sin, cos, cy - sin * cx - cos * cy, 0, 0, 1];
}

/** Bounded glyph filters are only proved for positive scale plus translation.
 * A rotated/downscaled filter can resample beyond its local source bound. */
export function glyphFilterBoundsSupported(canvas: Canvas): boolean {
  const m = canvas.getTotalMatrix?.();
  return (
    m !== undefined &&
    checkedInvariant(m[0], "required m[0]") > 0 &&
    checkedInvariant(m[4], "required m[4]") > 0 &&
    m[1] === 0 &&
    m[3] === 0 &&
    m[6] === 0 &&
    m[7] === 0 &&
    m[8] === 1
  );
}

/** Paint a committed retained layout; fonts and target lifetime belong to the host. */
export type PaintViewportExtent =
  | { readonly kind: "map"; readonly get: () => ReadonlyMap<WidgetId, PaintExtent> }
  | { readonly kind: "node"; readonly get: (id: WidgetId) => PaintExtent | undefined };

export class SkiaPainter {
  readonly #icons: SkiaIcons;
  #progressTile: Image | null = null;
  #progressTilePixels = 0;
  #checkerTile: Image | null = null;
  readonly #spins = new Map<WidgetId, number>();
  #vectorPainter: SkiaVectorCanvasPainter | null = null;
  #progressAnimating = false;
  /** Indeterminate Progress nodes the last paint animated. */
  readonly #progressIds = new Set<WidgetId>();
  readonly #controlScalars = new Map<WidgetId, ControlScalar>();
  #controlAnimating = false;
  /** Controls whose scalar transition the last paint left running. */
  readonly #animatingControls = new Set<WidgetId>();
  /** The styled-text link the pointer is over in a widget, if any; the
   *  renderer's hit testing keeps it current. */
  paintMirror?: (canvas: Canvas, id: WidgetId, rect: Rect) => void;
  /** Inside a paper window: its scroll bar thumb, and whether the window is
   *  active (`SCROLLBAR_DEFAULTS.paper`). */
  paperScrollbar: () => { readonly thumb: RgbColor; readonly active: boolean } | null = () => null;
  /** Guest-owned window chrome suppresses the host body's bottom rule. */
  clientDecorated: () => boolean = () => false;
  /** The boxes drawn over a PDF page: Find's highlights and the selection. */
  pdfOverlay: (id: WidgetId) => readonly PdfOverlayBox[] = () => [];
  /** The part of a widget's text the window's selection holds (offsets in
   *  its paragraph's index space), drawn behind its glyphs. */
  textSelection: (id: WidgetId) => TextRange | null = () => null;
  hoveredLink: (id: WidgetId) => number | null = () => null;
  /** A VectorCanvas text the shaper refused; the renderer routes it to its
   *  degradation sink. */
  vectorTextFailed: (id: WidgetId, error: unknown) => void = (id, error) => {
    console.warn(`[skia] VectorCanvas ${String(id)} left out a text it could not lay out`, error);
  };
  textShadowFailed: (id: WidgetId, error: SkiaTextShadowError) => void = (id, error) => {
    console.error(`[skia-text-shadow] Widget ${String(id)} refused textShadow`, error);
  };

  #paintTextShadow(id: WidgetId, draw: () => void): void {
    try {
      draw();
    } catch (error) {
      if (!(error instanceof SkiaTextShadowError)) throw error;
      this.textShadowFailed(id, error);
    }
  }
  editor: (id: WidgetId) => SkiaEditorSurface | null = () => null;
  terminal: (id: WidgetId) => SkiaTerminal | null = () => null;
  richText: (id: WidgetId) => SkiaRichText | null = () => null;
  richTextFocused: (id: WidgetId) => boolean = () => false;
  editorFocused: (id: WidgetId) => boolean = () => false;
  textCaretStyle: () => TextCaretStyle = () => "block";
  scrollMetrics: (id: WidgetId) => SkiaScrollbarMetrics | null = () => null;
  scrollbarHover: (id: WidgetId) => SkiaScrollbarHover | null = () => null;
  /** Paint a source-shared mask after the widget's own box/background. */
  drawMask: (id: WidgetId, canvas: Canvas, rect: Rect, color: RgbColor) => void = () => {};
  get animating(): boolean {
    return this.#spins.size > 0 || this.#progressAnimating || this.#controlAnimating;
  }

  /** What makes `animating` true, by node: an authored looping animation
   *  or a syncing badge (`animation`), an indeterminate Progress
   *  (`progress`) or a control's value transition (`control`). For the
   *  paint trace. */
  animatingNodes(): {
    readonly id: WidgetId;
    readonly why: "animation" | "progress" | "control";
  }[] {
    const nodes: { id: WidgetId; why: "animation" | "progress" | "control" }[] = [];
    for (const id of this.#spins.keys()) nodes.push({ id, why: "animation" });
    if (this.#progressAnimating)
      for (const id of this.#progressIds) nodes.push({ id, why: "progress" });
    if (this.#controlAnimating)
      for (const id of this.#animatingControls) nodes.push({ id, why: "control" });
    return nodes;
  }

  #controlScalar(
    id: WidgetId,
    target: number,
    readTime: () => number,
    duration: number,
    easing: "linear" | "ease-out",
    seen: Set<WidgetId>,
  ): number {
    seen.add(id);
    // Native hosts supply an explicit preference. An absent preference keeps
    // headless render targets deterministic, as for indeterminate Progress.
    if (this.reducedMotion() !== false) {
      this.#controlScalars.delete(id);
      return target;
    }
    const now = readTime();
    let state = this.#controlScalars.get(id);
    if (!state) {
      state = { target, from: target, start: now };
      this.#controlScalars.set(id, state);
    } else if (state.target !== target) {
      state = {
        target,
        from: controlScalarValue(state, now, duration, easing),
        start: now,
      };
      this.#controlScalars.set(id, state);
    }
    if (now < state.start + duration && state.from !== state.target) {
      this.#controlAnimating = true;
      this.#animatingControls.add(id);
    }
    return controlScalarValue(state, now, duration, easing);
  }
  textPaintScope: (id: WidgetId) => TextMeasureScope | undefined = () => undefined;
  constructor(
    readonly kit: CanvasKit,
    readonly text: SkiaText,
    readonly palette: ThemePalette | (() => ThemePalette),
    readonly images?: SkiaImages,
    readonly colorScheme: () => "light" | "dark" = () => "light",
    readonly now?: () => number,
    readonly reducedMotion: () => boolean | undefined = () => undefined,
    readonly rasterScale: () => number = () => 1,
    readonly canvasImage?: (id: WidgetId) => Image | null,
    readonly readIcon: (source: string, signal: AbortSignal) => Promise<Uint8Array> = () =>
      Promise.reject(new Error("Skia target has no asset service")),
    readonly invalidateIcons: () => void = () => {},
    readonly iconHost: ConstructorParameters<typeof SkiaIcons>[3] = {},
  ) {
    this.#icons = new SkiaIcons(
      kit,
      readIcon,
      invalidateIcons,
      iconHost,
      rasterScale,
      () => this.#themePalette().iconSet === "lagoon",
    );
  }

  /** The grip marks every realized `window-resize` part carries — the DOM
   *  renderer paints the same `FRAME_RESIZE_GRIP_MARKS` as a centred,
   *  contain-fitted background image. */
  #resizeGrip(canvas: Canvas, rect: Rect, paint: Paint): void {
    const marks = FRAME_RESIZE_GRIP_MARKS;
    const extent = Math.min(rect.width, rect.height);
    if (extent <= 0) return;
    const path = this.kit.Path.MakeFromSVGString(marks.path);
    if (!path) throw new Error("Invalid resize grip path");
    const { rgb, opacity } = marks[this.colorScheme()];
    canvas.save();
    try {
      canvas.translate(
        rect.left + (rect.width - extent) / 2,
        rect.top + (rect.height - extent) / 2,
      );
      canvas.scale(extent / marks.size, extent / marks.size);
      paint.setColor(this.kit.Color(rgb[0], rgb[1], rgb[2], opacity));
      paint.setStyle(this.kit.PaintStyle.Stroke);
      paint.setStrokeWidth(marks.strokeWidth);
      paint.setAntiAlias(true);
      canvas.drawPath(path, paint);
    } finally {
      paint.setAntiAlias(false);
      paint.setStyle(this.kit.PaintStyle.Fill);
      canvas.restore();
      path.delete();
    }
  }

  #themePalette(): ThemePalette {
    return typeof this.palette === "function" ? this.palette() : this.palette;
  }

  /** The opacity `value` paints at, taking `inherited` for a colour that
   *  follows the ink it inherits (unknown here). */
  colorOpacity(value: ThemeColor, inherited: number): number {
    return resolveThemeColor(
      value,
      this.#themePalette(),
      { rgb: [0, 0, 0], opacity: inherited },
      this.colorScheme(),
    ).opacity;
  }

  #scrollbars(
    canvas: Canvas,
    paint: Paint,
    metrics: SkiaScrollbarMetrics,
    gutter: ScrollbarGutter,
    hover: SkiaScrollbarHover | null,
    mobile = false,
  ): void {
    const geometry = skiaScrollbarGeometry(metrics, gutter, mobile);
    if (!geometry.vertical && !geometry.horizontal) return;
    paint.setStyle(this.kit.PaintStyle.Fill);
    const S = SCROLLBAR_DEFAULTS;
    const paper = this.paperScrollbar();
    // An inactive paper window keeps the gutter and paints nothing in it.
    if (paper && !paper.active) return;
    const draw = (rect: Rect, value: ThemeColor) => {
      if (rect.width <= 0 || rect.height <= 0) return;
      paint.setColor(this.themeColor(value));
      canvas.drawRect(this.#rect(rect), paint);
    };
    const arrow = (rect: Rect, direction: keyof typeof SCROLLBAR_CHEVRONS) => {
      if (rect.width <= 0 || rect.height <= 0) return;
      const path = this.kit.Path.MakeFromSVGString(SCROLLBAR_CHEVRONS[direction]);
      if (!path) return;
      // The bar's thickness: a short button still draws a whole chevron.
      const size = direction === "up" || direction === "down" ? rect.width : rect.height;
      canvas.save();
      try {
        canvas.translate(rect.left + (rect.width - size) / 2, rect.top + (rect.height - size) / 2);
        canvas.scale(size / 16, size / 16);
        paint.setColor(this.themeColor(S.arrow));
        paint.setStyle(this.kit.PaintStyle.Stroke);
        paint.setStrokeWidth(S.arrowStroke);
        paint.setAntiAlias(true);
        canvas.drawPath(path, paint);
      } finally {
        paint.setStyle(this.kit.PaintStyle.Fill);
        paint.setAntiAlias(false);
        canvas.restore();
        path.delete();
      }
    };
    const axis = (bar: NonNullable<typeof geometry.vertical>, upright: boolean) => {
      const hovered = hover?.axis === (upright ? "vertical" : "horizontal") ? hover.part : null;
      const thumb = paper
        ? hovered === "thumb"
          ? {
              rgb: [
                paper.thumb.rgb[0] * S.paper.thumbHoverBrightness,
                paper.thumb.rgb[1] * S.paper.thumbHoverBrightness,
                paper.thumb.rgb[2] * S.paper.thumbHoverBrightness,
              ] as const,
              opacity: paper.thumb.opacity,
            }
          : paper.thumb
        : hovered === "thumb"
          ? S.thumbHover
          : S.thumb;
      if (mobile) {
        if (bar.thumb.width > 0 && bar.thumb.height > 0) {
          paint.setColor(this.themeColor(thumb));
          paint.setAntiAlias(true);
          canvas.drawRRect(
            this.kit.RRectXY(this.#rect(bar.thumb), S.mobileThumbRadius, S.mobileThumbRadius),
            paint,
          );
          paint.setAntiAlias(false);
        }
        return;
      }
      // The track spans the whole axis; the buttons tint it.
      draw(bar.track, S.track);
      draw(bar.start, hovered === "start" ? S.buttonHover : S.button);
      draw(bar.end, hovered === "end" ? S.buttonHover : S.button);
      if (upright) {
        draw({ ...bar.track, right: bar.track.left + 1, width: 1 }, S.trackRule);
        draw({ ...bar.start, right: bar.start.left + 1, width: 1 }, S.buttonRule);
        draw({ ...bar.start, top: bar.start.bottom - 1, height: 1 }, S.buttonRule);
        draw({ ...bar.end, right: bar.end.left + 1, width: 1 }, S.buttonRule);
        draw({ ...bar.end, bottom: bar.end.top + 1, height: 1 }, S.buttonRule);
      } else {
        draw({ ...bar.track, bottom: bar.track.top + 1, height: 1 }, S.trackRule);
        draw({ ...bar.start, bottom: bar.start.top + 1, height: 1 }, S.buttonRule);
        draw({ ...bar.start, left: bar.start.right - 1, width: 1 }, S.buttonRule);
        draw({ ...bar.end, bottom: bar.end.top + 1, height: 1 }, S.buttonRule);
        draw({ ...bar.end, right: bar.end.left + 1, width: 1 }, S.buttonRule);
      }
      draw(bar.thumb, thumb);
      arrow(bar.start, upright ? "up" : "left");
      arrow(bar.end, upright ? "down" : "right");
    };
    if (geometry.vertical) axis(geometry.vertical, true);
    if (geometry.horizontal) axis(geometry.horizontal, false);
    if (geometry.corner) {
      draw(geometry.corner, S.track);
      draw({ ...geometry.corner, right: geometry.corner.left + 1, width: 1 }, S.trackRule);
      draw({ ...geometry.corner, bottom: geometry.corner.top + 1, height: 1 }, S.trackRule);
    }
  }

  /** Starts collecting the named icons this painter draws in view before
   *  they load, until `takeBlankIcons` (`SkiaIcons.collectBlankDraws`). */
  collectBlankIcons(): void {
    this.#icons.collectBlankDraws();
  }
  takeBlankIcons(): ReadonlySet<string> {
    return this.#icons.takeBlankDraws();
  }
  /** Removes from `assets` the named icons that draw now (or never will). */
  settleIcons(assets: Set<string>): void {
    this.#icons.settle(assets);
  }

  dispose(): void {
    this.#vectorPainter?.dispose();
    this.#vectorPainter = null;
    this.#icons.dispose();
    this.#progressTile?.delete();
    this.#progressTile = null;
    this.#progressTilePixels = 0;
    this.#checkerTile?.delete();
    this.#checkerTile = null;
    this.#spins.clear();
    this.#progressAnimating = false;
  }

  /** `checkerboardSurface()`: a 2×2-pixel tile (one pixel per square),
   *  scaled up with nearest sampling and repeated from the padding box. */
  #checkerboard(
    canvas: Canvas,
    fill: Rect,
    origin: Rect,
    style: PaintState,
    foreground: RgbColor,
  ): void {
    if (fill.width <= 0 || fill.height <= 0) return;
    let tile = this.#checkerTile;
    if (!tile) {
      const transparent = [0, 0, 0, 0],
        white = [255, 255, 255, 255];
      tile = this.kit.MakeImage(
        {
          width: 2,
          height: 2,
          alphaType: this.kit.AlphaType.Unpremul,
          colorType: this.kit.ColorType.RGBA_8888,
          colorSpace: this.kit.ColorSpace.SRGB,
        },
        new Uint8Array([...transparent, ...white, ...white, ...transparent]),
        8,
      );
      if (!tile) throw new Error("Could not allocate Skia checkerboard tile");
      this.#checkerTile = tile;
    }
    const square = CHECKERBOARD_SURFACE.square;
    const paint = new this.kit.Paint();
    let shader: ReturnType<Image["makeShaderOptions"]> | null = null;
    let tint: ReturnType<CanvasKit["ColorFilter"]["MakeBlend"]> | null = null;
    try {
      shader = tile.makeShaderOptions(
        this.kit.TileMode.Repeat,
        this.kit.TileMode.Repeat,
        this.kit.FilterMode.Nearest,
        this.kit.MipmapMode.None,
        [square, 0, origin.left, 0, square, origin.top, 0, 0, 1],
      );
      tint = this.kit.ColorFilter.MakeBlend(
        this.#color({ token: "accent", opacity: 1 }, foreground),
        this.kit.BlendMode.SrcIn,
      );
      paint.setAntiAlias(fillAntiAliased(style));
      paint.setColor(this.kit.WHITE);
      paint.setAlphaf(CHECKERBOARD_SURFACE.opacity);
      paint.setColorFilter(tint);
      paint.setShader(shader);
      this.#fillBox(canvas, fill, style, paint);
    } finally {
      tint?.delete();
      shader?.delete();
      paint.delete();
    }
  }

  #progressHatch(
    canvas: Canvas,
    clip: Rect,
    origin: Rect,
    phase: number,
    foreground: RgbColor,
  ): void {
    if (clip.width <= 0 || clip.height <= 0) return;
    const recipe = PROGRESS_INDETERMINATE_RECIPE;
    const scale = this.rasterScale();
    if (!Number.isFinite(scale) || scale <= 0) throw new Error("Surface scale must be positive");
    const tilePixels = Math.max(1, Math.round(recipe.tileSize * scale));
    if (this.#progressTile && this.#progressTilePixels !== tilePixels) {
      this.#progressTile.delete();
      this.#progressTile = null;
    }
    const tile = this.#progressTile ?? this.#makeProgressTile(tilePixels);
    const logicalPerPixel = recipe.tileSize / tilePixels;
    const paint = new this.kit.Paint();
    let shader: ReturnType<Image["makeShaderOptions"]> | null = null;
    let tint: ReturnType<CanvasKit["ColorFilter"]["MakeBlend"]> | null = null;
    try {
      shader = tile.makeShaderOptions(
        this.kit.TileMode.Repeat,
        this.kit.TileMode.Repeat,
        this.kit.FilterMode.Linear,
        this.kit.MipmapMode.None,
        [logicalPerPixel, 0, origin.left + phase, 0, logicalPerPixel, origin.top, 0, 0, 1],
      );
      tint = this.kit.ColorFilter.MakeBlend(
        this.#color({ token: "accent", opacity: 1 }, foreground),
        this.kit.BlendMode.SrcIn,
      );
      paint.setAntiAlias(false);
      paint.setColor(this.kit.WHITE);
      paint.setAlphaf(recipe.hatchOpacity);
      paint.setColorFilter(tint);
      paint.setShader(shader);
      canvas.save();
      try {
        canvas.clipRect(this.#rect(clip), this.kit.ClipOp.Intersect, false);
        canvas.drawRect(this.#rect(clip), paint);
      } finally {
        canvas.restore();
      }
    } finally {
      tint?.delete();
      shader?.delete();
      paint.delete();
    }
  }

  #makeProgressTile(size: number): Image {
    const surface = this.kit.MakeSurface(size, size);
    if (!surface) throw new Error("Could not allocate Skia Progress hatch tile");
    let paint: Paint | null = null;
    let builder: InstanceType<CanvasKit["PathBuilder"]> | null = null;
    let path: ReturnType<InstanceType<CanvasKit["PathBuilder"]>["detachAndDelete"]> | null = null;
    try {
      paint = new this.kit.Paint();
      builder = new this.kit.PathBuilder();
      const stripeStart = size * 2 * PROGRESS_INDETERMINATE_RECIPE.stops[0];
      const stripeEnd = size * 2 * PROGRESS_INDETERMINATE_RECIPE.stops[1];
      const secondStripeStart = size * 2 * PROGRESS_INDETERMINATE_RECIPE.stops[2];
      const secondStripeEnd = size * 2;
      const slope = Math.tan((-PROGRESS_INDETERMINATE_RECIPE.angleDegrees * Math.PI) / 180);
      const bandBuilder = builder;
      const appendBand = (start: number, end: number) => {
        bandBuilder
          .moveTo(-size, start + slope * size)
          .lineTo((start + size) / slope, -size)
          .lineTo((end + size) / slope, -size)
          .lineTo(-size, end + slope * size)
          .close();
      };
      appendBand(stripeStart, stripeEnd);
      appendBand(secondStripeStart, secondStripeEnd);
      path = builder.detachAndDelete();
      builder = null;
      const canvas = surface.getCanvas();
      canvas.clear(this.kit.TRANSPARENT);
      paint.setAntiAlias(false);
      paint.setColor(this.kit.WHITE);
      canvas.drawPath(path, paint);
      this.#progressTile = surface.makeImageSnapshot();
      this.#progressTilePixels = size;
      return this.#progressTile;
    } finally {
      path?.delete();
      builder?.delete();
      paint?.delete();
      surface.dispose();
    }
  }

  #glyphColor(opacity: number): RgbColor {
    const palette = this.#themePalette();
    return resolveThemeColor(
      { token: "accent", opacity },
      palette,
      palette.foreground,
      this.colorScheme(),
    );
  }

  /** A theme colour as it paints now, over the window's foreground. */
  /** VectorCanvas scenes (sdk/gui VectorCanvas): drawn, measured and
   *  rasterized by one painter that keeps their decoded images. */
  get vector(): SkiaVectorCanvasPainter {
    return (this.#vectorPainter ??= new SkiaVectorCanvasPainter(this.kit, this.text, (value) =>
      this.themeColor(value),
    ));
  }

  themeColor(value: ThemeColor): Float32Array {
    return this.#color(value, this.#themePalette().foreground);
  }

  /** Find's highlights and the text selection over a PDF page, in the
   *  accent (as the DOM's text layer marks them: 0.35, 0.65 current, 0.3). */
  #pdfOverlay(canvas: Canvas, id: WidgetId, content: Rect, foreground: RgbColor): void {
    const boxes = this.pdfOverlay(id);
    if (!boxes.length) return;
    const paint = new this.kit.Paint();
    paint.setAntiAlias(true);
    canvas.save();
    try {
      canvas.clipRect(this.#rect(content), this.kit.ClipOp.Intersect, true);
      for (const { box, kind } of boxes) {
        const opacity = kind === "current" ? 0.65 : kind === "highlight" ? 0.35 : 0.3;
        paint.setColor(this.#color({ token: "accent", opacity }, foreground));
        const left = content.left + box.left,
          top = content.top + box.top;
        const rect = this.kit.LTRBRect(left, top, left + box.width, top + box.height);
        // Text set at an angle (a turned page, a rotated line) marks at it.
        if (box.angle) {
          canvas.save();
          canvas.rotate((box.angle * 180) / Math.PI, left, top);
        }
        if (kind === "selection") canvas.drawRect(rect, paint);
        else canvas.drawRRect(this.kit.RRectXY(rect, 2, 2), paint);
        if (box.angle) canvas.restore();
      }
    } finally {
      canvas.restore();
      paint.delete();
    }
  }

  /** The window selection's part of a widget's text, filled in the accent
   *  as the DOM's `::selection` and a PDF page's selection are. */
  #selectionFill(id: WidgetId, foreground: RgbColor): ParagraphSelection | null {
    const range = this.textSelection(id);
    return range
      ? {
          from: range.start,
          to: range.end,
          color: this.#color({ token: "accent", opacity: 0.3 }, foreground),
        }
      : null;
  }

  /** A slider's marks (solid bar, 1px outline, or a gap's 1px diagonal) and,
   *  on a horizontal track, its labels centred under it in the UI face; a
   *  label crowding the one drawn before it is skipped. Geometry is
   *  `slider-scale.ts`'s, shared with the DOM renderer. */
  #paintSliderMarks(
    canvas: Canvas,
    rect: Rect,
    range: { readonly min: number; readonly max: number },
    scale: readonly SliderSegment[],
    marks: readonly SliderMark[],
    orientation: SliderOrientation,
    foreground: RgbColor,
  ): void {
    const placed = sliderMarkGeometry(rect, range, scale, marks, orientation);
    const labelled = orientation === "horizontal" && sliderMarksLabelled(marks);
    const band = sliderTrackBand(rect, labelled);
    const paint = new this.kit.Paint();
    try {
      paint.setAntiAlias(false);
      for (const mark of placed) {
        const box = sliderMarkBox(band, mark, orientation);
        if (!box) continue;
        if (mark.tone === "solid") {
          paint.setStyle(this.kit.PaintStyle.Fill);
          paint.setColor(
            this.#color({ token: "foreground", opacity: SLIDER_DEFAULTS.markOpacity }, foreground),
          );
          canvas.drawRect(this.#rect(box), paint);
        } else if (mark.tone === "hollow") {
          this.#border(
            canvas,
            box,
            {
              width: 1,
              pattern: "solid",
              color: { token: "foreground", opacity: SLIDER_DEFAULTS.hollowOpacity },
            },
            foreground,
          );
        } else {
          paint.setStyle(this.kit.PaintStyle.Stroke);
          paint.setStrokeWidth(1);
          paint.setColor(
            this.#color({ token: "foreground", opacity: SLIDER_DEFAULTS.hatchOpacity }, foreground),
          );
          // One diagonal across the gap the mark breaks in the track.
          const line = sliderHatchLine(box);
          canvas.drawLine(line.x1, line.y1, line.x2, line.y2, paint);
        }
      }
      if (!labelled) return;
      const style: TypographyState = { family: "ui", size: SLIDER_DEFAULTS.labelSize };
      const labels = placeSliderLabels(
        rect,
        placed,
        orientation,
        (text) => this.text.measure(text, style).width,
      );
      paint.setStyle(this.kit.PaintStyle.Fill);
      paint.setAntiAlias(true);
      paint.setColor(
        this.#color({ token: "foreground", opacity: SLIDER_DEFAULTS.markOpacity }, foreground),
      );
      for (const label of labels)
        this.text.draw(
          canvas,
          label.text,
          style,
          label.left,
          label.top,
          Math.ceil(label.width) + 1,
          paint,
        );
    } finally {
      paint.delete();
    }
  }

  #color(value: ThemeColor, inherited: RgbColor): Float32Array {
    const result = resolveThemeColor(value, this.#themePalette(), inherited, this.colorScheme());
    return this.kit.Color(...result.rgb, result.opacity);
  }

  readonly #scratchRect = new Float32Array(4);

  #rect(rect: Rect): Float32Array {
    return this.kit.LTRBRect(rect.left, rect.top, rect.right, rect.bottom);
  }

  #rrect(box: RoundedBox): number[] {
    return [box.rect.left, box.rect.top, box.rect.right, box.rect.bottom, ...box.radii];
  }

  /** The screen's pixels under `canvas`, or null where every pixel is a whole
   *  number of them, or the canvas is turned or drawn at a size of its own. */
  #grid(canvas: Canvas): DeviceGrid | null {
    const scale = this.rasterScale();
    if (Number.isInteger(scale)) return null;
    const [across = 1, skewX = 0, x = 0, skewY = 0, down = 1, y = 0] =
      canvas.getTotalMatrix?.() ?? [];
    if (skewX !== 0 || skewY !== 0 || across !== down) return null;
    if (Math.abs(across - scale) < 1e-4) return deviceGrid(scale, x, y);
    // A display list is recorded before it is scaled.
    return across === 1 ? deviceGrid(scale, x * scale, y * scale) : null;
  }

  #fillBox(canvas: Canvas, asked: Rect, style: PaintState, paint: Paint): void {
    const rect = this.#grid(canvas)?.rect(asked) ?? asked;
    // Most widget backgrounds are square. Avoid allocating/normalizing eight
    // corner radii just to discover that drawRect was sufficient.
    if (style.radius === undefined || style.radius === 0) {
      canvas.drawRect(this.#rect(rect), paint);
      return;
    }
    const box = roundedBox(rect, style, "border");
    if (box.radii.some((radius) => radius > 0)) canvas.drawRRect(this.#rrect(box), paint);
    else canvas.drawRect(this.#rect(rect), paint);
  }

  #border(
    canvas: Canvas,
    asked: Rect,
    line: BorderState,
    inherited: RgbColor,
    radius?: PaintState["radius"],
  ): void {
    // Skia interprets stroke width zero as a device hairline; CSS omits it.
    if (line.width <= 0) return;
    const box = roundedBox(asked, { radius }, "border");
    const grid = this.#grid(canvas);
    const rect = grid?.rect(asked) ?? asked;
    const border = grid ? { ...line, width: grid.line(line.width) } : line;
    if (border.pattern !== "solid" && !box.radii.some((value) => value > 0)) {
      this.#dashedRect(canvas, rect, border, inherited);
      return;
    }
    const paint = new this.kit.Paint();
    let effect: ReturnType<CanvasKit["PathEffect"]["MakeDash"]> | null = null;
    try {
      effect =
        border.pattern === "solid"
          ? null
          : this.kit.PathEffect.MakeDash(
              border.pattern === "dotted"
                ? [border.width, border.width]
                : [border.width * 3, border.width * 2],
            );
      paint.setColor(this.#color(border.color, inherited));
      paint.setAntiAlias(box.radii.some((value) => value > 0));
      paint.setStyle(this.kit.PaintStyle.Stroke);
      paint.setStrokeWidth(border.width);
      if (effect) paint.setPathEffect(effect);
      const inset = border.width / 2;
      const bounds = this.kit.LTRBRect(
        rect.left + inset,
        rect.top + inset,
        rect.right - inset,
        rect.bottom - inset,
      );
      if (box.radii.some((value) => value > 0)) canvas.drawRRect([...bounds, ...box.radii], paint);
      else canvas.drawRect(bounds, paint);
    } finally {
      paint.delete();
      effect?.delete();
    }
  }

  /** A square-cornered dashed or dotted border as filled dashes, each side
   *  from its own corners: a stroke's dash effect is trimmed to the clip,
   *  which moves its dashes by a pixel when only part of a node repaints. */
  #dashedRect(canvas: Canvas, rect: Rect, border: BorderState, inherited: RgbColor): void {
    const w = border.width;
    const on = border.pattern === "dotted" ? w : w * 3;
    const period = on + (border.pattern === "dotted" ? w : w * 2);
    const paint = new this.kit.Paint();
    try {
      paint.setColor(this.#color(border.color, inherited));
      paint.setAntiAlias(false);
      const run = (x: number, y: number, length: number, horizontal: boolean) => {
        for (let at = 0; at < length; at += period) {
          const size = Math.min(on, length - at);
          canvas.drawRect(
            horizontal
              ? this.kit.XYWHRect(x + at, y, size, w)
              : this.kit.XYWHRect(x, y + at, w, size),
            paint,
          );
        }
      };
      const width = rect.right - rect.left,
        height = rect.bottom - rect.top;
      run(rect.left, rect.top, width, true);
      run(rect.left, rect.bottom - w, width, true);
      run(rect.left, rect.top + w, height - 2 * w, false);
      run(rect.right - w, rect.top + w, height - 2 * w, false);
    } finally {
      paint.delete();
    }
  }

  /** The faint cell grid (`gridLines`): a 1px line along the left and top
   *  edge of every cell, from the padding box's corner, over the border box. */
  #gridLines(canvas: Canvas, rect: Rect, style: PaintState, foreground: RgbColor): void {
    const lines = style.gridLines;
    if (!lines) throw new Error("Grid line style is missing");
    const grid = this.#grid(canvas);
    const line = (left: number, top: number, right: number, bottom: number) => {
      const box = { left, top, right, bottom, width: right - left, height: bottom - top };
      canvas.drawRect(this.#rect(grid?.stroke(box) ?? box), paint);
    };
    if (!(lines.spacing > 0)) throw new Error("grid lines need a positive spacing");
    const origin = paddingBoxRect(rect, style);
    const paint = new this.kit.Paint();
    try {
      paint.setAntiAlias(false);
      paint.setColor(this.#color(lines.color, foreground));
      const first = (start: number, from: number) =>
        from - Math.floor((from - start) / lines.spacing) * lines.spacing;
      for (let x = first(rect.left, origin.left); x < rect.right; x += lines.spacing)
        line(x, rect.top, Math.min(x + 1, rect.right), rect.bottom);
      for (let y = first(rect.top, origin.top); y < rect.bottom; y += lines.spacing)
        line(rect.left, y, rect.right, Math.min(y + 1, rect.bottom));
    } finally {
      paint.delete();
    }
  }

  /** A note pad's lines (`ruledLines`): the last pixel row of every line
   *  box, one line height apart, from `offset` below the padding box's top,
   *  moved up by how far the content is scrolled. */
  #ruledLines(
    canvas: Canvas,
    rect: Rect,
    style: PaintState,
    scrollTop: number,
    foreground: RgbColor,
  ): void {
    const lines = style.ruledLines;
    if (!lines) throw new Error("Ruled line style is missing");
    const type = style.typography;
    const pitch =
      typeof type?.lineHeight === "number" && typeof type.size === "number"
        ? type.lineHeight * type.size
        : typeof type?.lineHeight === "object" && type.lineHeight.unit === "px"
          ? type.lineHeight.value
          : undefined;
    if (pitch === undefined || !(pitch > 1))
      throw new Error(
        "ruled lines need a numeric line height and font size, or a pixel line height",
      );
    const box = paddingBoxRect(rect, style);
    const origin = box.top + lines.offset - scrollTop;
    const paint = new this.kit.Paint();
    const grid = this.#grid(canvas);
    canvas.save();
    try {
      canvas.clipRect(this.#rect(rect), this.kit.ClipOp.Intersect, false);
      paint.setAntiAlias(false);
      paint.setColor(this.#color(lines.color, foreground));
      let y = origin + pitch - 1 - Math.ceil((origin + pitch - 1 - rect.top) / pitch) * pitch;
      for (; y < rect.bottom; y += pitch)
        if (y + 1 > rect.top) {
          const line = { ...rect, top: y, bottom: y + 1, height: 1 };
          canvas.drawRect(this.#rect(grid?.stroke(line) ?? line), paint);
        }
    } finally {
      canvas.restore();
      paint.delete();
    }
  }

  #borders(canvas: Canvas, asked: Rect, given: PaintState, inherited: RgbColor): void {
    if (
      !given.border &&
      !given.borderTop &&
      !given.borderRight &&
      !given.borderBottom &&
      !given.borderLeft
    )
      return;
    const grid = this.#grid(canvas);
    const rect = grid?.rect(asked) ?? asked;
    const style = grid ? bordersOnGrid(given, grid) : given;
    const overrides = [style.borderTop, style.borderRight, style.borderBottom, style.borderLeft];
    const visible = (border: BorderState | undefined): border is BorderState =>
      border !== undefined &&
      border.width > 0 &&
      resolveThemeColor(border.color, this.#themePalette(), inherited, this.colorScheme())
        .opacity !== 0;
    if (!overrides.some((border) => border !== undefined)) {
      // Transparent borders still reserve layout space and shape the padding
      // clip. They need no native paint or rounded-ring geometry, however.
      if (!visible(style.border)) return;
      if (style.border.pattern !== "solid") {
        this.#border(canvas, rect, style.border, inherited, style.radius);
        return;
      }
    } else if (!overrides.some((border) => visible(border ?? style.border))) {
      return;
    }
    const borders = overrides.map((border) => border ?? style.border);
    const outer = roundedBox(rect, style, "border");
    const inner = roundedBox(rect, style, "padding");
    if (solidBorderSides(style) && !outer.radii.some((radius) => radius > 0)) {
      if (style.border) this.#border(canvas, rect, style.border, inherited, style.radius);
      const paint = new this.kit.Paint();
      try {
        paint.setAntiAlias(false);
        const edgeRects = [
          (width: number) => ({
            ...rect,
            bottom: Math.min(rect.bottom, rect.top + width),
            height: Math.min(rect.height, width),
          }),
          (width: number) => ({
            ...rect,
            left: Math.max(rect.left, rect.right - width),
            width: Math.min(rect.width, width),
          }),
          (width: number) => ({
            ...rect,
            top: Math.max(rect.top, rect.bottom - width),
            height: Math.min(rect.height, width),
          }),
          (width: number) => ({
            ...rect,
            right: Math.min(rect.right, rect.left + width),
            width: Math.min(rect.width, width),
          }),
        ] as const;
        for (let side = 0; side < overrides.length; side++) {
          const border = overrides[side];
          if (!border || border.width <= 0) continue;
          paint.setColor(this.#color(border.color, inherited));
          const edgeRect = edgeRects[side];
          if (!edgeRect) throw new RangeError(`Missing border edge geometry ${String(side)}`);
          canvas.drawRect(this.#rect(edgeRect(border.width)), paint);
        }
      } finally {
        paint.delete();
      }
      return;
    }
    const { left, top, right, bottom } = outer.rect;
    const points = [
      [left, top, right, top, inner.rect.right, inner.rect.top, inner.rect.left, inner.rect.top],
      [
        right,
        top,
        right,
        bottom,
        inner.rect.right,
        inner.rect.bottom,
        inner.rect.right,
        inner.rect.top,
      ],
      [
        right,
        bottom,
        left,
        bottom,
        inner.rect.left,
        inner.rect.bottom,
        inner.rect.right,
        inner.rect.bottom,
      ],
      [
        left,
        bottom,
        left,
        top,
        inner.rect.left,
        inner.rect.top,
        inner.rect.left,
        inner.rect.bottom,
      ],
    ] as const;
    const paint = new this.kit.Paint();
    try {
      paint.setAntiAlias(outer.radii.some((radius) => radius > 0));
      const sameBorder = (a: BorderState | undefined, b: BorderState | undefined) => {
        if (!a || !b) return a === b;
        const palette = this.#themePalette();
        const colorA = resolveThemeColor(a.color, palette, inherited, this.colorScheme());
        const colorB = resolveThemeColor(b.color, palette, inherited, this.colorScheme());
        return (
          a.width === b.width &&
          a.pattern === b.pattern &&
          colorA.opacity === colorB.opacity &&
          colorA.rgb.every((channel, index) => channel === colorB.rgb[index])
        );
      };
      if (borders.every((border) => sameBorder(border, borders[0]))) {
        const border = borders[0];
        if (!border || border.width <= 0) return;
        if (border.pattern !== "solid" || !outer.radii.some((radius) => radius > 0)) {
          this.#border(canvas, rect, border, inherited, style.radius);
          return;
        }
        paint.setColor(this.#color(border.color, inherited));
        if (inner.rect.width > 0 && inner.rect.height > 0)
          canvas.drawDRRect(this.#rrect(outer), this.#rrect(inner), paint);
        else canvas.drawRRect(this.#rrect(outer), paint);
        return;
      }
      for (let side = 0; side < borders.length; side++) {
        const border = borders[side];
        if (!border || border.width <= 0) continue;
        const polygon = points[side];
        if (!polygon) throw new RangeError(`Missing border polygon ${String(side)}`);
        let builder: InstanceType<CanvasKit["PathBuilder"]> | null = new this.kit.PathBuilder();
        let path: ReturnType<InstanceType<CanvasKit["PathBuilder"]>["detachAndDelete"]> | null =
          null;
        try {
          builder
            .moveTo(polygon[0], polygon[1])
            .lineTo(polygon[2], polygon[3])
            .lineTo(polygon[4], polygon[5])
            .lineTo(polygon[6], polygon[7])
            .close();
          path = builder.detachAndDelete();
          builder = null;
          paint.setColor(this.#color(border.color, inherited));
          canvas.save();
          try {
            canvas.clipPath(path, this.kit.ClipOp.Intersect, false);
            if (border.pattern !== "solid")
              this.#border(canvas, rect, border, inherited, style.radius);
            else if (inner.rect.width > 0 && inner.rect.height > 0)
              canvas.drawDRRect(this.#rrect(outer), this.#rrect(inner), paint);
            else canvas.drawRRect(this.#rrect(outer), paint);
          } finally {
            canvas.restore();
          }
        } finally {
          builder?.delete();
          path?.delete();
        }
      }
    } finally {
      paint.delete();
    }
  }

  #shadow(
    canvas: Canvas,
    rect: Rect,
    shadow: ShadowState,
    inherited: RgbColor,
    radius?: PaintState["radius"],
  ): void {
    const paint = new this.kit.Paint();
    let filter: ReturnType<CanvasKit["MaskFilter"]["MakeBlur"]> | null = null;
    let saved = false;
    try {
      filter =
        shadow.blur > 0
          ? this.kit.MaskFilter.MakeBlur(this.kit.BlurStyle.Normal, shadow.blur / 2, true)
          : null;
      canvas.save();
      saved = true;
      // Outer shadows never tint the box interior, even with a transparent fill.
      const shape = roundedBox(rect, { radius }, "border");
      canvas.clipRRect(this.#rrect(shape), this.kit.ClipOp.Difference, true);
      paint.setAntiAlias(true);
      paint.setColor(this.#color(shadow.color, inherited));
      if (filter) paint.setMaskFilter(filter);
      const bounds = skiaRect(
        this.kit.LTRBRect(
          rect.left + shadow.offsetX - shadow.spread,
          rect.top + shadow.offsetY - shadow.spread,
          rect.right + shadow.offsetX + shadow.spread,
          rect.bottom + shadow.offsetY + shadow.spread,
        ),
      );
      if (bounds[2] > bounds[0] && bounds[3] > bounds[1]) {
        const [left, top, right, bottom] = bounds;
        const shadowRect = {
          left,
          top,
          right,
          bottom,
          width: right - left,
          height: bottom - top,
        };
        const shadowBox = spreadRoundedBox(shape, shadowRect, shadow.spread);
        canvas.drawRRect(this.#rrect(shadowBox), paint);
      }
    } finally {
      if (saved) canvas.restore();
      paint.delete();
      filter?.delete();
    }
  }

  #insetShadow(
    canvas: Canvas,
    rect: Rect,
    style: PaintState,
    shadow: ShadowState,
    inherited: RgbColor,
  ): void {
    const box = roundedBox(rect, style, "padding");
    const hole = skiaRect(
      this.kit.LTRBRect(
        box.rect.left + shadow.offsetX + shadow.spread,
        box.rect.top + shadow.offsetY + shadow.spread,
        box.rect.right + shadow.offsetX - shadow.spread,
        box.rect.bottom + shadow.offsetY - shadow.spread,
      ),
    );
    const margin =
      Math.max(Math.abs(shadow.offsetX), Math.abs(shadow.offsetY)) +
      Math.abs(shadow.spread) +
      Math.max(0, shadow.blur) * 3 +
      1;
    const outer = this.kit.RRectXY(
      this.kit.LTRBRect(
        box.rect.left - margin,
        box.rect.top - margin,
        box.rect.right + margin,
        box.rect.bottom + margin,
      ),
      0,
      0,
    );
    const paint = new this.kit.Paint();
    let filter: ReturnType<CanvasKit["MaskFilter"]["MakeBlur"]> | null = null;
    let saved = false;
    try {
      filter =
        shadow.blur > 0
          ? this.kit.MaskFilter.MakeBlur(this.kit.BlurStyle.Normal, shadow.blur / 2, true)
          : null;
      canvas.save();
      saved = true;
      canvas.clipRRect(
        [box.rect.left, box.rect.top, box.rect.right, box.rect.bottom, ...box.radii],
        this.kit.ClipOp.Intersect,
        true,
      );
      paint.setAntiAlias(true);
      paint.setColor(this.#color(shadow.color, inherited));
      if (filter) paint.setMaskFilter(filter);
      if (hole[2] > hole[0] && hole[3] > hole[1]) {
        canvas.drawDRRect(
          outer,
          [...hole, ...box.radii.map((radius) => Math.max(0, radius - shadow.spread))],
          paint,
        );
      } else canvas.drawRRect(outer, paint);
    } finally {
      if (saved) canvas.restore();
      paint.delete();
      filter?.delete();
    }
  }

  paint(
    canvas: Canvas,
    scene: RetainedScene,
    layout: LaidOutScene,
    pendingSliders?: ReadonlySet<WidgetId>,
    progressStarts?: Map<WidgetId, number>,
    /** Paint only what reaches `cull.rect`: a node whose extent (with its
     *  descendants, `paint-extent.ts`) misses it is skipped whole. A caller
     *  repainting part of a cached raster clips to the same rect (#2026). */
    cull?: PaintCull,
    /** A cached window raster keeps root opacity at one; composition applies
     *  the current window opacity without repainting its body on activation. */
    cacheRootOpacity = false,
    /** False when the canvas clip is damage, rather than actual visibility.
     *  May supply either a per-node placed extent getter or a lazy getter for
     *  the scroll-free extent map (shifted by carried scroll offsets). */
    viewportExtent?: false | PaintViewportExtent,
  ): void {
    void progressStarts;
    let sampledControlTime: number | undefined;
    const controlTime = () => (sampledControlTime ??= this.now?.() ?? performance.now());
    // During large, otherwise static full paints, reject whole subtrees
    // against the *current* canvas clip (including nested scroll viewports).
    // Previously sampled active animations keep their full walk. Unseen
    // offscreen controls begin in their settled state when first painted.
    // Extents under authored transforms/animations are unbounded and never
    // rejected. Existing sparse damage paints already have their own index.
    const wantsVisibleCull =
      !cull && Boolean(viewportExtent) && scene.size > 128 && !this.animating;
    const scrollOffsets = layout.scrollOffsets;
    let visibleExtentFn: ((id: WidgetId) => PaintExtent | undefined) | null = null;
    let visibleExtentMap: ReadonlyMap<WidgetId, PaintExtent> | null = null;
    if (wantsVisibleCull && viewportExtent) {
      if (viewportExtent.kind === "map") visibleExtentMap = viewportExtent.get();
      else visibleExtentFn = viewportExtent.get;
    }
    const cullFreeExtents = cull?.scrollFreeExtents ?? null;
    const cullRect = cull?.rect ?? null;
    const framePaints: { plainImage: Paint | null; fill: Paint | null } = {
      plainImage: null,
      fill: null,
    };
    const getPlainImagePaint = () => (framePaints.plainImage ??= new this.kit.Paint());
    const getFillPaint = () => (framePaints.fill ??= new this.kit.Paint());
    const seenControls = new Set<WidgetId>();
    // A partial paint sees only some nodes: what it did not visit keeps its
    // animation state, and the flags only gain. One that holds every
    // animating node (`settlesAnimation`) settles control transitions, the
    // one animation that ends on the clock alone; loops and indeterminate
    // Progress end through a scene change, which repaints in full.
    if (!cull || cull.settlesAnimation) {
      this.#controlAnimating = false;
      this.#animatingControls.clear();
    }
    if (!cull) this.#progressIds.clear();
    const activeSpins = new Set<WidgetId>();
    let progressAnimating = false;
    // An application window's one body is clipped to its viewport.
    const isFrameBody = (parent: WidgetId, child: WidgetId) => {
      const owner = scene.get(parent);
      if (owner.kind !== "application-window") return false;
      let bodies = 0;
      for (const id of owner.children)
        if (scene.get(id).kind === "window-body" && scene.get(id).parent === parent) bodies++;
      return bodies === 1 && scene.get(child).parent === parent;
    };
    const visit = (
      id: typeof scene.rootId,
      inherited: RgbColor,
      shiftX: number,
      shiftY: number,
    ) => {
      // A threaded window's node with no layout yet is drawn when its
      // layout lands (#1974); a synchronous layout has every attached node.
      if (!layout.has(id)) return;
      if (cull && cullRect) {
        if (cullFreeExtents) {
          const extent = cullFreeExtents.get(id);
          if (
            extent === undefined ||
            (extent !== null &&
              !(
                extent.left + shiftX < cullRect.right &&
                cullRect.left < extent.right + shiftX &&
                extent.top + shiftY < cullRect.bottom &&
                cullRect.top < extent.bottom + shiftY
              ))
          )
            return;
        } else {
          const extent = cull.extent(id);
          if (extent === undefined || (extent !== null && !rectsMeet(extent, cullRect))) return;
        }
      }
      if (visibleExtentMap) {
        const extent = visibleExtentMap.get(id);
        if (extent !== undefined && extent !== null) {
          this.#scratchRect[0] = extent.left + shiftX;
          this.#scratchRect[1] = extent.top + shiftY;
          this.#scratchRect[2] = extent.right + shiftX;
          this.#scratchRect[3] = extent.bottom + shiftY;
          if (canvas.quickReject(this.#scratchRect)) return;
        }
      } else if (visibleExtentFn) {
        const extent = visibleExtentFn(id);
        if (extent !== undefined && extent !== null && canvas.quickReject(this.#rect(extent)))
          return;
      }
      const node = scene.get(id),
        item = layout.get(id);
      let style = item.paint;
      if (cacheRootOpacity && id === scene.rootId && node.kind === "application-window")
        style = { ...style, opacity: 1 };
      if (item.layout.hidden || style.visibility === "hidden") return;
      const rect = item.rect,
        content = item.contentRect;
      const foreground = style.foreground
        ? resolveThemeColor(style.foreground, this.#themePalette(), inherited, this.colorScheme())
        : inherited;
      const [a, b, c, d, e, f] = item.transform;
      const hasTransform = a !== 1 || b !== 0 || c !== 0 || d !== 1 || e !== 0 || f !== 0;
      const hasAnimation = Boolean(style.animation && this.reducedMotion() !== true);
      const savedOuter = hasTransform || hasAnimation;
      if (savedOuter) canvas.save();
      let layer: Paint | null = null;
      let ownOverflowClip = false;
      try {
        // Identity is overwhelmingly common. In CanvasKit concat crosses the
        // JS/Wasm boundary and copies a matrix even when it changes nothing.
        if (hasTransform) canvas.concat([a, c, e, b, d, f, 0, 0, 1]);
        if (hasAnimation && style.animation) {
          if (!this.now) throw new Error("Skia animation requires a host clock");
          const time = this.now();
          if (!Number.isFinite(time)) throw new Error("Invalid Skia animation time");
          const start = this.#spins.get(id) ?? time;
          this.#spins.set(id, start);
          activeSpins.add(id);
          const animation = style.animation;
          if (animation.kind === "spin") {
            const turn = ((time - start) % animation.durationMs) / animation.durationMs;
            canvas.concat(spinMatrix(rect, turn));
          } else {
            // The loops the DOM runs as Web Animations (animation-frames.ts).
            const sample = animationSample(animation, time - start);
            if (sample.translateX) canvas.translate(sample.translateX * rect.width, 0);
            if (sample.scale !== undefined && sample.scale !== 1) {
              const cx = (rect.left + rect.right) / 2,
                cy = (rect.top + rect.bottom) / 2;
              canvas.translate(cx, cy);
              canvas.scale(sample.scale, sample.scale);
              canvas.translate(-cx, -cy);
            }
            // A running animation's opacity replaces the widget's own, as CSS does.
            if (sample.opacity !== undefined) style = { ...style, opacity: sample.opacity };
            if (animation.kind === "background-pulse" && sample.mix !== undefined)
              style = { ...style, background: pulseBackground(animation, sample.mix) };
          }
        }
        if (
          (style.opacity !== undefined && style.opacity !== 1) ||
          (style.saturation !== undefined && style.saturation !== 1) ||
          (style.brightness !== undefined && style.brightness !== 1)
        ) {
          layer = new this.kit.Paint();
          layer.setAlphaf(style.opacity ?? 1);
          if (style.saturation !== undefined || style.brightness !== undefined) {
            const s = style.saturation ?? 1,
              brightness = style.brightness ?? 1,
              r = 0.213 * (1 - s),
              g = 0.715 * (1 - s),
              b = 0.072 * (1 - s);
            const filter = this.kit.ColorFilter.MakeMatrix([
              (r + s) * brightness,
              g * brightness,
              b * brightness,
              0,
              0,
              r * brightness,
              (g + s) * brightness,
              b * brightness,
              0,
              0,
              r * brightness,
              g * brightness,
              (b + s) * brightness,
              0,
              0,
              0,
              0,
              0,
              1,
              0,
            ]);
            layer.setColorFilter(filter);
            filter.delete();
          }
          const extent = cull
            ? cull.extent(id)
            : visibleExtentMap
              ? (() => {
                  const raw = visibleExtentMap.get(id);
                  return raw
                    ? {
                        left: raw.left + shiftX,
                        top: raw.top + shiftY,
                        right: raw.right + shiftX,
                        bottom: raw.bottom + shiftY,
                        width: raw.width,
                        height: raw.height,
                      }
                    : raw;
                })()
              : visibleExtentFn
                ? visibleExtentFn(id)
                : null;
          // Group opacity needs only this subtree's conservative paint bounds.
          // Transforms/animations have a null extent and keep Skia's fallback.
          // Borrow only an index already needed for culling; building one just
          // for a small opacity group can cost more than its layer saves.
          canvas.saveLayer(layer, extent ? this.#rect(extent) : undefined);
        }
        const shadows = style.shadows ?? (style.shadow ? [style.shadow] : []);
        for (let i = shadows.length - 1; i >= 0; i--) {
          const shadow = skiaAt(shadows, i, "Box shadow");
          if (!shadow.inset) this.#shadow(canvas, rect, shadow, foreground, style.radius);
        }
        const ownPaint: { current: Paint | null } = { current: null };
        const getPaint = () => (ownPaint.current ??= new this.kit.Paint());
        try {
          const inset = style.backgroundInset;
          const fillRect = inset
            ? {
                left: rect.left + inset.left,
                top: rect.top + inset.top,
                right: Math.max(rect.left + inset.left, rect.right - inset.right),
                bottom: Math.max(rect.top + inset.top, rect.bottom - inset.bottom),
                width: Math.max(0, rect.width - inset.left - inset.right),
                height: Math.max(0, rect.height - inset.top - inset.bottom),
              }
            : rect;
          if (style.background) {
            const paint = getFillPaint();
            paint.setAntiAlias(fillAntiAliased(style));
            paint.setColor(this.#color(style.background, foreground));
            this.#fillBox(canvas, fillRect, style, paint);
          }
          if (style.texture === "checkerboard")
            this.#checkerboard(
              canvas,
              fillRect,
              inset ? fillRect : paddingBoxRect(rect, style),
              style,
              foreground,
            );
          const gradient = style.repeatingLinearGradient ?? style.linearGradient;
          if (gradient && gradient.stops.length >= 2) {
            // CSS sizes a background gradient to the padding box and repeats
            // that image under the borders (an inset fill is its own
            // borderless box, the DOM's peer element), so the gradient's
            // phase starts at the padding edge.
            const paint = getPaint();
            paint.setAntiAlias(fillAntiAliased(style));
            const area = inset ? fillRect : paddingBoxRect(rect, style);
            const line = linearGeometry(gradient, area);
            const colors = gradient.stops.map((stop) => this.#color(stop.color, foreground));
            const mode = style.repeatingLinearGradient
              ? this.kit.TileMode.Repeat
              : this.kit.TileMode.Clamp;
            paint.setColor(this.kit.WHITE);
            for (const tile of backgroundTiles(area, fillRect)) {
              const shader = this.kit.Shader.MakeLinearGradient(
                [line.start[0] + tile.dx, line.start[1] + tile.dy],
                [line.end[0] + tile.dx, line.end[1] + tile.dy],
                colors,
                line.offsets,
                mode,
                undefined,
                INTERPOLATE_PREMUL,
              );
              canvas.save();
              try {
                canvas.clipRect(this.#rect(tile.clip), this.kit.ClipOp.Intersect, false);
                paint.setShader(shader);
                this.#fillBox(canvas, fillRect, style, paint);
              } finally {
                paint.setShader(null);
                canvas.restore();
                shader.delete();
              }
            }
          }
          if (
            style.radialGradient &&
            style.radialGradient.stops.length >= 2 &&
            fillRect.width > 0 &&
            fillRect.height > 0
          ) {
            const paint = getPaint();
            paint.setAntiAlias(fillAntiAliased(style));
            const geometry = radialGeometry(style.radialGradient, paddingBoxRect(fillRect, style));
            const ramp = withHardStopBias(
              radialRamp(style.radialGradient.stops, (value) =>
                resolveThemeColor(value, this.#themePalette(), foreground, this.colorScheme()),
              ),
              geometry,
            );
            const shader = this.kit.Shader.MakeRadialGradient(
              [0, 0],
              ramp.extent,
              ramp.stops.map((stop) => this.kit.Color(...stop.color.rgb, stop.color.opacity)),
              ramp.stops.map((stop) => stop.position),
              this.kit.TileMode.Clamp,
              [geometry.rx, 0, geometry.x, 0, geometry.ry, geometry.y, 0, 0, 1],
              INTERPOLATE_PREMUL,
            );
            try {
              paint.setColor(this.kit.WHITE);
              paint.setShader(shader);
              this.#fillBox(canvas, fillRect, style, paint);
            } finally {
              paint.setShader(null);
              shader.delete();
            }
          }
          if (style.overlay && !style.ruledLines) {
            // A wash over the whole fill, gradients included, in the fill's box.
            // Not over a ruled-lines fill: the DOM's `background` shorthand for
            // ruled paper has no layer for it (style-declarations.ts), so both
            // renderers leave the overlay off there.
            const paint = getFillPaint();
            paint.setAntiAlias(fillAntiAliased(style));
            paint.setColor(this.#color(style.overlay, foreground));
            this.#fillBox(canvas, fillRect, style, paint);
          }
          if (style.gridLines) this.#gridLines(canvas, rect, style, foreground);
          if (style.ruledLines)
            this.#ruledLines(canvas, rect, style, this.editor(id)?.scrollTop ?? 0, foreground);
          const indeterminateProgress =
            node.kind === "progress" && node.state.control.progress == null;
          let progressPhase = 0;
          if (indeterminateProgress) {
            const reduced = this.reducedMotion();
            if (typeof reduced !== "boolean")
              throw new Error("Skia Progress requires a host reduced-motion preference");
            if (!reduced) {
              if (!this.now) throw new Error("Skia Progress requires a host clock");
              const time = this.now();
              if (!Number.isFinite(time)) throw new Error("Invalid Skia animation time");
              const start = progressStarts?.get(id);
              if (start === undefined)
                throw new Error("Animated Skia Progress is missing its lifecycle start");
              progressPhase =
                PROGRESS_INDETERMINATE_RECIPE.travelX *
                (((time - start) % PROGRESS_INDETERMINATE_RECIPE.periodMs) /
                  PROGRESS_INDETERMINATE_RECIPE.periodMs);
              progressAnimating = true;
              this.#progressIds.add(id);
            }
            if (!style.linearGradient && !style.repeatingLinearGradient && !style.radialGradient)
              this.#progressHatch(
                canvas,
                rect,
                paddingBoxRect(rect, style),
                progressPhase,
                foreground,
              );
          }
          for (let i = shadows.length - 1; i >= 0; i--) {
            const shadow = skiaAt(shadows, i, "Inset box shadow");
            if (shadow.inset) this.#insetShadow(canvas, rect, style, shadow, foreground);
          }
          this.#borders(canvas, rect, style, foreground);
          if (style.titledFrame) {
            const paint = getPaint();
            const frame = style.titledFrame;
            const title = layout.get(frame.title).rect;
            const grid = this.#grid(canvas);
            paint.setAntiAlias(false);
            paint.setColor(this.#color(frame.border.color, foreground));
            for (const edge of titledFrameEdges(
              grid?.rect(rect) ?? rect,
              title.width && title.height ? title : null,
              grid?.line(frame.border.width) ?? frame.border.width,
            ))
              canvas.drawRect(this.#rect(grid?.stroke(edge) ?? edge), paint);
          }
          if (indeterminateProgress) {
            const paint = getPaint();
            paint.setAntiAlias(false);
            paint.setColor(
              this.#color(
                {
                  token: "accent",
                  opacity: PROGRESS_INDETERMINATE_RECIPE.trackOpacity,
                },
                foreground,
              ),
            );
            canvas.drawRect(this.#rect(content), paint);
            this.#progressHatch(canvas, content, content, progressPhase, foreground);
          }
          if (node.kind === "icon" && node.state.content.icon)
            this.#icons.draw(canvas, node.state.content.icon, content, foreground);
          if (node.kind === "icon" && node.state.content.glyph) {
            const glyph = node.state.content.glyph;
            const metrics = glyphMetrics(glyph);
            const folder =
              this.#themePalette().iconSet === "lagoon" ? lagoonFolder(glyph) : undefined;
            const boundFilters = glyphFilterBoundsSupported(canvas);
            for (const layer of glyphIconLayers(glyph, content)) {
              if (layer.role === "overlay" || (layer.role === "inside" && folder?.integrated))
                continue;
              const color =
                layer.role === "base" && glyph.inheritForeground
                  ? foreground
                  : this.#glyphColor(layer.role === "base" ? metrics.accent : 1);
              const filters = [];
              const layerPaint = new this.kit.Paint();
              try {
                if (layer.role === "base" && glyph.shadow) {
                  const shadow = this.kit.ImageFilter.MakeDropShadow(
                    GLYPH_DEFAULTS.shadowOffset,
                    GLYPH_DEFAULTS.shadowOffset,
                    GLYPH_DEFAULTS.shadowBlur,
                    GLYPH_DEFAULTS.shadowBlur,
                    this.#color(glyph.shadow, foreground),
                    null,
                  );
                  filters.push(shadow);
                  layerPaint.setImageFilter(shadow);
                }
                const margin = 1;
                canvas.saveLayer(
                  layerPaint,
                  boundFilters
                    ? this.kit.LTRBRect(
                        layer.rect.left - margin,
                        layer.rect.top - margin,
                        layer.rect.right + margin,
                        layer.rect.bottom + margin,
                      )
                    : undefined,
                );
                try {
                  if (folder && layer.role === "base")
                    this.#icons.drawAsset(canvas, folder.asset, layer.rect, color, false, true);
                  else
                    this.#icons.draw(
                      canvas,
                      layer.icon,
                      folder ? lagoonFolderInset(metrics.icon, layer.rect) : layer.rect,
                      color,
                    );
                } finally {
                  canvas.restore();
                }
              } finally {
                layerPaint.delete();
                for (const filter of filters.reverse()) filter.delete();
              }
            }
          }
          if (node.kind === "canvas" && node.state.content.canvasSurface?.profile === "mirror")
            this.paintMirror?.(canvas, id, content);
          const rasterGlyph = node.kind === "icon" ? glyphRaster(node.state.content.glyph) : null;
          const raster =
            node.kind === "canvas" || node.kind === "media-player"
              ? content.width > 0 && content.height > 0 && !canvas.quickReject(this.#rect(content))
                ? (this.canvasImage?.(id) ?? null)
                : null
              : node.kind === "image" || node.kind === "pdf-page" || rasterGlyph
                ? this.images?.get(id)
                : null;
          if (
            node.kind === "image" &&
            ((!raster && this.images?.collectingBlankDraws) || imageDrawsCounted()) &&
            content.width > 0 &&
            content.height > 0 &&
            !canvas.quickReject(this.#rect(content))
          ) {
            if (!raster) this.images?.noteBlankDraw(id);
            if (imageDrawsCounted()) countImageDraw(raster !== null && raster !== undefined);
          }
          if (raster && content.width > 0 && content.height > 0) {
            const width = raster.width(),
              height = raster.height();
            const fit = rasterGlyph
              ? "contain"
              : (node.state.content.mediaFit ??
                node.state.content.imageFit ??
                style.objectFit ??
                "fill");
            let scaleX = content.width / width,
              scaleY = content.height / height;
            if (fit !== "fill") {
              const scale =
                fit === "cover"
                  ? Math.max(scaleX, scaleY)
                  : fit === "none"
                    ? 1
                    : Math.min(scaleX, scaleY, fit === "scale-down" ? 1 : Infinity);
              scaleX = scaleY = scale;
            }
            // A canvas drawn at the size of its box on the screen is shown pixel
            // for pixel, beginning at the nearest one. Rounded apart, the two may
            // differ by a pixel: its last line is shown, up to where the boxes
            // around it end.
            const grid = node.kind === "canvas" && fit === "fill" ? this.#grid(canvas) : null;
            const pixel = 1 / this.rasterScale();
            const exact =
              grid &&
              Math.abs(content.width - width * pixel) < pixel &&
              Math.abs(content.height - height * pixel) < pixel
                ? grid.rect(content)
                : null;
            if (exact) scaleX = scaleY = pixel;
            const left = exact?.left ?? content.left + (content.width - width * scaleX) / 2;
            const top = exact?.top ?? content.top + (content.height - height * scaleY) / 2;
            const destRight = left + width * scaleX;
            const destBottom = top + height * scaleY;
            const filter = rasterGlyph?.blueprint
              ? this.kit.ColorFilter.MakeMatrix([...BLUEPRINT_FILTERS[this.colorScheme()]])
              : null;
            const rasterShadow = rasterGlyph && node.state.content.glyph?.shadow;
            const shadow = rasterShadow
              ? this.kit.ImageFilter.MakeDropShadow(
                  GLYPH_DEFAULTS.shadowOffset,
                  GLYPH_DEFAULTS.shadowOffset,
                  GLYPH_DEFAULTS.shadowBlur,
                  GLYPH_DEFAULTS.shadowBlur,
                  this.#color(rasterShadow, foreground),
                  null,
                )
              : null;
            const customPaint = filter !== null || shadow !== null;
            const imagePaint = customPaint ? new this.kit.Paint() : getPlainImagePaint();
            if (filter) imagePaint.setColorFilter(filter);
            if (shadow) imagePaint.setImageFilter(shadow);
            const nearest =
              (node.kind === "canvas" && node.state.content.canvasSurface?.profile === "drawing") ||
              rasterGlyph ||
              node.state.content.mediaPixelated ||
              style.imageRendering === "pixelated" ||
              style.imageRendering === "crisp-edges";
            // Nearest sampling picks the texel under each device pixel's centre. When
            // a scale such as 32 texels into 44 device pixels puts a centre exactly on
            // a texel boundary, float rounding decides the texel, and that rounding
            // depends on where on the surface the image is drawn: the same image a
            // scroll moved by whole device pixels came out different. A scroll that
            // copies the already-drawn pixels then disagrees with a full repaint.
            // Sampling a small fraction of a texel past the boundary decides every
            // such centre the same way wherever the image is.
            const bias = nearest ? NEAREST_SAMPLE_BIAS : 0;
            const needsClip =
              shadow !== null ||
              (exact === null &&
                (left < content.left ||
                  top < content.top ||
                  destRight > content.right ||
                  destBottom > content.bottom));
            if (needsClip) canvas.save();
            try {
              if (needsClip) canvas.clipRect(this.#rect(content), this.kit.ClipOp.Intersect, false);
              canvas.drawImageRectOptions(
                raster,
                this.kit.LTRBRect(bias, bias, width + bias, height + bias),
                this.kit.LTRBRect(left, top, destRight, destBottom),
                nearest ? this.kit.FilterMode.Nearest : this.kit.FilterMode.Linear,
                this.kit.MipmapMode.None,
                imagePaint,
              );
            } finally {
              if (needsClip) canvas.restore();
              if (customPaint) imagePaint.delete();
              filter?.delete();
              shadow?.delete();
            }
          }
          // A mask paints the widget in its foreground wherever the image is
          // opaque: the image contained and centred in the border box, as
          // the DOM's `mask: url() center/contain` over `currentColor`.
          if (style.maskImage) {
            this.drawMask(id, canvas, rect, foreground);
          }
          if (node.kind === "pdf-page") this.#pdfOverlay(canvas, id, content, foreground);
          const vectorScene = node.state.content.vectorCanvas;
          if (node.kind === "vector-canvas" && vectorScene)
            // The scene sits at the box's top-left, at its own size, cut at
            // the box's edge.
            this.#paintTextShadow(id, () => {
              this.vector.paint(
                canvas,
                vectorScene,
                content.left,
                content.top,
                content,
                (error) => {
                  this.vectorTextFailed(id, error);
                },
              );
            });
          if (node.kind === "icon" && node.state.content.glyph) {
            const glyph = node.state.content.glyph;
            const boundFilters = glyphFilterBoundsSupported(canvas);
            for (const layer of glyphIconLayers(glyph, content)) {
              if (layer.role !== "overlay") continue;
              const color = this.#glyphColor(1);
              const filters = [];
              const layerPaint = new this.kit.Paint();
              try {
                const h = GLYPH_DEFAULTS.overlayHalo;
                const offsets: readonly (readonly [number, number])[] = [
                  [h, 0],
                  [-h, 0],
                  [0, h],
                  [0, -h],
                ];
                for (const [dx, dy] of offsets) {
                  const filter = this.kit.ImageFilter.MakeDropShadow(
                    dx,
                    dy,
                    0,
                    0,
                    this.#color({ token: "window" }, foreground),
                    filters.at(-1) ?? null,
                  );
                  filters.push(filter);
                }
                const activeFilter = filters.at(-1);
                if (!activeFilter) throw new Error("Text shadow filter is missing");
                layerPaint.setImageFilter(activeFilter);
                const margin = 1;
                canvas.saveLayer(
                  layerPaint,
                  boundFilters
                    ? this.kit.LTRBRect(
                        layer.rect.left - margin,
                        layer.rect.top - margin,
                        layer.rect.right + margin,
                        layer.rect.bottom + margin,
                      )
                    : undefined,
                );
                try {
                  this.#icons.draw(canvas, layer.icon, layer.rect, color);
                } finally {
                  canvas.restore();
                }
              } finally {
                layerPaint.delete();
                for (const filter of filters.reverse()) filter.delete();
              }
            }
            const badge = glyphBadge(glyph, content);
            if (badge?.kind === "shared" && this.#themePalette().iconSet === "lagoon") {
              this.#icons.drawAsset(
                canvas,
                LAGOON_SHARED_BADGE,
                badge.box,
                foreground,
                false,
                true,
              );
            } else if (badge) {
              const paint = getPaint();
              paint.setAntiAlias(fillAntiAliased(style));
              paint.setColor(this.#color(GLYPH_BADGE_CHROME.background, foreground));
              canvas.drawRect(this.#rect(badge.box), paint);
              this.#border(canvas, badge.box, GLYPH_BADGE_CHROME.border, foreground);
              canvas.save();
              try {
                if (badge.kind === "syncing") {
                  if (!this.now) throw new Error("Skia syncing glyph requires a host clock");
                  const time = this.now();
                  if (!Number.isFinite(time)) throw new Error("Invalid Skia animation time");
                  const start = this.#spins.get(id) ?? time;
                  this.#spins.set(id, start);
                  activeSpins.add(id);
                  canvas.rotate(
                    (((time - start) % GLYPH_SYNC_PERIOD_MS) / GLYPH_SYNC_PERIOD_MS) * 360,
                    badge.symbol.left + badge.symbol.width / 2,
                    badge.symbol.top + badge.symbol.height / 2,
                  );
                }
                this.#icons.drawAsset(
                  canvas,
                  badge.asset,
                  badge.symbol,
                  resolveThemeColor(
                    GLYPH_BADGE_CHROME.symbol,
                    this.#themePalette(),
                    foreground,
                    this.colorScheme(),
                  ),
                );
              } finally {
                canvas.restore();
              }
            }
          }
          if (node.kind === "progress") {
            const progress = node.state.control.progress;
            const max = node.state.control.max;
            const fraction =
              progress !== null &&
              progress !== undefined &&
              Number.isFinite(progress) &&
              max !== undefined &&
              Number.isFinite(max) &&
              max > 0
                ? Math.max(0, Math.min(1, progress / max))
                : 0;
            const animatedFraction =
              progress === null || progress === undefined
                ? 0
                : this.#controlScalar(
                    id,
                    fraction,
                    controlTime,
                    PROGRESS_DEFAULTS.transitionMs,
                    "linear",
                    seenControls,
                  );
            if (progress !== null && progress !== undefined && animatedFraction > 0) {
              const box = item.contentRect;
              // The GUI snapshot is authoritative. Bound only the realized
              // drawing fraction so malformed backend input cannot escape its box.
              const width = box.width * animatedFraction;
              const chunky = node.state.paint.recipe === "progress-chunky";
              const paint = getPaint();
              paint.setAntiAlias(false);
              paint.setColor(
                this.#color(
                  {
                    token: "accent",
                    opacity: chunky
                      ? PROGRESS_DEFAULTS.chunkyOpacity
                      : PROGRESS_DEFAULTS.fillOpacity,
                  },
                  foreground,
                ),
              );
              const period = chunky ? PROGRESS_DEFAULTS.chunkPeriod : width;
              for (let x = 0; x < width; x += period) {
                const span = Math.min(width - x, chunky ? PROGRESS_DEFAULTS.chunkWidth : width);
                canvas.drawRect(this.kit.XYWHRect(box.left + x, box.top, span, box.height), paint);
              }
            }
          }
          if (node.kind === "slider" && !pendingSliders?.has(node.id)) {
            const min = node.state.control.min,
              max = node.state.control.max;
            if (min === undefined || max === undefined)
              throw new Error("Slider paint requires its numeric range");
            const orientation = node.state.control.orientation ?? "horizontal";
            const marks = node.state.control.marks ?? [];
            const scale = node.state.control.scale ?? [];
            const mobileFrame =
              scene.has(scene.rootId) &&
              scene.get(scene.rootId).state.content.windowFrame?.mobile === true;
            const { track, thumb } = sliderGeometry(
              item.contentRect,
              {
                min,
                max,
                value: Number(node.state.control.value),
              },
              orientation,
              scale,
              marks,
              mobileFrame,
            );
            const paint = getPaint();
            paint.setAntiAlias(false);
            paint.setColor(this.#color({ token: "input" }, foreground));
            // The track, broken under each hatched mark (one piece without).
            const pieces =
              marks.length > 0
                ? sliderTrackPieces(
                    track,
                    sliderTrackBand(
                      item.contentRect,
                      orientation === "horizontal" && sliderMarksLabelled(marks),
                    ),
                    sliderMarkGeometry(item.contentRect, { min, max }, scale, marks, orientation),
                    orientation,
                  )
                : [track];
            for (const piece of pieces) {
              canvas.drawRect(this.#rect(piece), paint);
              this.#border(
                canvas,
                piece,
                {
                  width: 1,
                  pattern: "solid",
                  color: {
                    token: "accent",
                    opacity: SLIDER_DEFAULTS.trackBorderOpacity,
                  },
                },
                foreground,
              );
            }
            // Marks sit under the thumb.
            if (marks.length > 0)
              this.#paintSliderMarks(
                canvas,
                item.contentRect,
                { min, max },
                scale,
                marks,
                orientation,
                foreground,
              );
            paint.setColor(
              this.#color(
                {
                  token: "accent",
                  opacity: item.hovered
                    ? SLIDER_DEFAULTS.thumbHoverOpacity
                    : SLIDER_DEFAULTS.thumbOpacity,
                },
                foreground,
              ),
            );
            canvas.drawRect(this.#rect(thumb), paint);
            this.#border(
              canvas,
              thumb,
              {
                width: 1,
                pattern: "solid",
                color: {
                  token: "foreground",
                  opacity: SLIDER_DEFAULTS.thumbBorderOpacity,
                },
              },
              foreground,
            );
          }
          if ((node.kind === "checkbox" || node.kind === "radio") && item.checkRect) {
            const checked = node.state.control.checked ?? false;
            const markScale = this.#controlScalar(
              id,
              checked ? 1 : 0,
              controlTime,
              CHECK_CONTROL_DEFAULTS.markTransitionMs,
              "ease-out",
              seenControls,
            );
            const controlStyle = checkControlPaint(checked, node.state.control.enabled !== false);
            const checkRect = item.checkRect;
            const paint = getPaint();
            const layerPaint = new this.kit.Paint();
            canvas.save();
            let dimmed = false;
            try {
              if (item.text !== null) {
                if (controlStyle.opacity !== undefined) {
                  layerPaint.setAlphaf(controlStyle.opacity);
                  canvas.saveLayer(layerPaint);
                  dimmed = true;
                }
                paint.setColor(this.#color(controlStyle.background, foreground));
                const radius = node.kind === "radio" ? checkRect.width / 2 : 0;
                paint.setAntiAlias(radius > 0);
                canvas.drawRRect(this.kit.RRectXY(this.#rect(checkRect), radius, radius), paint);
                this.#border(canvas, checkRect, controlStyle.border, foreground, radius);
              }
              const checkMetrics = checkControlMetrics(
                scene.has(scene.rootId) &&
                  scene.get(scene.rootId).state.content.windowFrame?.mobile === true,
              );
              if (markScale > 0 && node.kind === "radio") {
                paint.setColor(this.#color({ token: "accent", opacity: 1 }, foreground));
                paint.setAntiAlias(true);
                canvas.drawCircle(
                  (checkRect.left + checkRect.right) / 2,
                  (checkRect.top + checkRect.bottom) / 2,
                  (checkMetrics.radioDot / 2) * markScale,
                  paint,
                );
                paint.setAntiAlias(false);
              } else if (markScale > 0) {
                const size = checkMetrics.mark * markScale;
                const left = checkRect.left + (checkRect.width - size) / 2;
                const top = checkRect.top + (checkRect.height - size) / 2;
                this.#icons.draw(
                  canvas,
                  CHECK_CONTROL_DEFAULTS.checkIcon,
                  {
                    left,
                    top,
                    right: left + size,
                    bottom: top + size,
                    width: size,
                    height: size,
                  },
                  this.#glyphColor(1),
                );
              }
            } finally {
              if (dimmed) canvas.restore();
              canvas.restore();
              layerPaint.delete();
            }
          }
          const editor = this.editor(id);
          if (editor) {
            // A text field sets its text in its recipe's type; a one-line
            // field centres its line in the box, as a native input does.
            const field = node.kind === "text-field" || node.kind === "text-area";
            const transparent = node.state.content.codeEditor?.transparentBackground === true;
            // A code editor uses the selected code face and its type size.
            const code = codeEditorType(transparent);
            const size =
              field && typeof style.typography?.size === "number"
                ? style.typography.size
                : field
                  ? 14
                  : code.size;
            // A field also sets its face and leading in its recipe's type (a
            // note pad's handwriting, whose ruled lines follow the leading).
            // A face the host does not bundle (Buzz's chat face) keeps the
            // UI face fields always drew in, as a VectorCanvas text does.
            const leading = style.typography?.lineHeight;
            const face = field ? style.typography?.family : undefined;
            editor.placeholder = field ? (node.state.control.placeholder ?? null) : null;
            editor.style = {
              // Inputs and textareas inherit their authored text formatting.
              // Keeping only face/size/leading silently dropped bold, italic
              // and underline from live form controls (Buzz's away note and
              // formatted IM composer).
              ...(field && style.typography ? style.typography : {}),
              resolvedTextShadow:
                field && style.typography?.textShadow
                  ? this.#color(style.typography.textShadow.color, foreground)
                  : undefined,
              family:
                node.kind === "code-editor"
                  ? "code"
                  : face && this.text.hasFontFamily(face)
                    ? face
                    : "ui",
              size,
              lineHeight:
                field &&
                (typeof leading === "number" ||
                  (typeof leading === "object" && leading.unit === "px"))
                  ? leading
                  : node.kind === "code-editor" || transparent
                    ? code.lineHeight
                    : 1.4,
              align: style.typography?.align,
              ...(field && typeof style.typography?.letterSpacing === "number"
                ? { letterSpacing: style.typography.letterSpacing }
                : {}),
            };
            editor.inset = field
              ? { x: 0, y: 0 }
              : codeEditorInsets(transparent, node.state.content.codeEditor?.commandLine === true);
            editor.lineNumbers = node.state.content.codeEditor?.lineNumbers === true;
            editor.transparentBackground =
              node.state.content.codeEditor?.transparentBackground === true;
            editor.folding = node.state.content.codeEditor?.foldRanges != null;
            editor.breakpoints = node.state.content.codeEditor?.breakpoints != null;
            editor.codeActions = node.state.content.codeEditor?.codeActions != null;
            editor.testMarks = node.state.content.codeEditor?.testMarks ?? null;
            editor.password = node.state.control.inputType === "password";
            editor.readOnly =
              node.state.content.codeEditor?.readOnly ?? node.state.control.readOnly ?? false;
            // An absent motion preference keeps the caret steady.
            editor.reducedMotion = this.reducedMotion() !== false;
            editor.caretStyle = this.textCaretStyle();
            editor.caretBackground = this.#color(
              style.background ?? { token: transparent ? "window" : "input" },
              foreground,
            );
            editor.colorFor = (value) => this.#color(value, foreground);
            editor.isCodeEditor = node.kind === "code-editor";
            editor.drawFoldIcon = editor.isCodeEditor
              ? (surface, name, rect) => {
                  this.#icons.draw(surface, name, rect, foreground);
                }
              : undefined;
            editor.wrap = node.kind === "text-area" || node.state.content.codeEditor?.wrap === true;
            const fieldLeading = editor.style.lineHeight;
            const line =
              typeof fieldLeading === "number"
                ? size * fieldLeading
                : typeof fieldLeading === "object" && fieldLeading.unit === "px"
                  ? fieldLeading.value
                  : size * 1.4;
            const lineTop = content.top + (content.height - line) / 2;
            this.#paintTextShadow(id, () => {
              editor.draw(
                canvas,
                node.kind === "text-field"
                  ? { ...content, top: lineTop, bottom: lineTop + line, height: line }
                  : content,
                this.kit.Color(...foreground.rgb, foreground.opacity),
                this.#color({ token: "accent", opacity: 0.3 }, foreground),
                this.editorFocused(id),
              );
            });
          }
          this.terminal(id)?.draw(canvas, content);
          const richText = this.richText(id);
          if (richText) {
            richText.caretStyle = this.textCaretStyle();
            richText.sync(content);
            this.#paintTextShadow(id, () => {
              richText.draw(
                canvas,
                this.kit.Color(...foreground.rgb, foreground.opacity),
                this.richTextFocused(id),
              );
            });
          }
          const inlineParagraph = item.inlineParagraph;
          if (inlineParagraph) {
            const paint = getPaint();
            canvas.save();
            try {
              canvas.clipRect(this.#rect(content), this.kit.ClipOp.Intersect, false);
              paint.setColor(this.kit.Color(...foreground.rgb, foreground.opacity));
              this.#paintTextShadow(id, () =>
                this.text.draw(
                  canvas,
                  inlineParagraph.text,
                  {
                    ...checkedInvariant(style.typography, "required style.typography"),
                    resolvedTextShadow: style.typography?.textShadow
                      ? this.#color(style.typography.textShadow.color, foreground)
                      : undefined,
                  },
                  content.left,
                  content.top,
                  content.width,
                  paint,
                  inlineParagraph.styled,
                  {
                    color: (value) => this.#color(value, foreground),
                    icon: (name, rect, color) => {
                      const [r, g, b, a] = skiaColor(color);
                      this.#icons.draw(
                        canvas,
                        name,
                        { ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height },
                        { rgb: [r * 255, g * 255, b * 255], opacity: a },
                      );
                    },
                  },
                  null,
                  this.#selectionFill(id, foreground),
                  this.textPaintScope(id),
                ),
              );
            } finally {
              canvas.restore();
            }
          }
          const textValue = item.text;
          if (textValue !== null && !editor && !item.inlineTextPainted) {
            const paint = getPaint();
            const textRect = item.textRect ?? content;
            const textClipRect = item.textClipRect ?? textRect;
            canvas.save();
            try {
              canvas.clipRect(this.#rect(textClipRect), this.kit.ClipOp.Intersect, false);
              paint.setColor(this.kit.Color(...foreground.rgb, foreground.opacity));
              this.#paintTextShadow(id, () =>
                this.text.draw(
                  canvas,
                  textValue,
                  {
                    ...checkedInvariant(style.typography, "required style.typography"),
                    resolvedTextShadow: style.typography?.textShadow
                      ? this.#color(style.typography.textShadow.color, foreground)
                      : undefined,
                  },
                  textRect.left,
                  textRect.top,
                  textRect.width,
                  paint,
                  item.styledText
                    ? { state: item.styledText, hoverLink: this.hoveredLink(item.id) }
                    : null,
                  item.styledText
                    ? {
                        color: (value) => this.#color(value, foreground),
                        icon: (name, rect, color) => {
                          const [r, g, b, a] = skiaColor(color);
                          this.#icons.draw(
                            canvas,
                            name,
                            {
                              ...rect,
                              right: rect.left + rect.width,
                              bottom: rect.top + rect.height,
                            },
                            { rgb: [r * 255, g * 255, b * 255], opacity: a },
                          );
                        },
                      }
                    : null,
                  item.textWrap ?? null,
                  this.#selectionFill(id, foreground),
                  this.textPaintScope(id),
                ),
              );
            } finally {
              canvas.restore();
            }
          }
          if (
            item.layout.overflowX === "hidden" ||
            item.layout.overflowY === "hidden" ||
            item.layout.overflowX === "auto" ||
            item.layout.overflowX === "scroll" ||
            item.layout.overflowY === "scroll" ||
            item.layout.overflowY === "auto"
          ) {
            canvas.save();
            ownOverflowClip = true;
            const clip = roundedBox(rect, style, "padding");
            canvas.clipRRect(
              [clip.rect.left, clip.rect.top, clip.rect.right, clip.rect.bottom, ...clip.radii],
              this.kit.ClipOp.Intersect,
              !!style.radius,
            );
          }
          // Content scrolls beside the bars, which then paint in the gutter.
          const gutterClip = item.scrollbarGutter !== undefined && ownOverflowClip;
          if (gutterClip) {
            canvas.save();
            canvas.clipRect(
              this.#rect(clientBoxRect(rect, style, item.scrollbarGutter)),
              this.kit.ClipOp.Intersect,
              false,
            );
          }
          const ownScroll = scrollOffsets?.get(id);
          const childShiftX = ownScroll ? shiftX - ownScroll.left : shiftX;
          const childShiftY = ownScroll ? shiftY - ownScroll.top : shiftY;
          for (const child of cull?.children?.(id) ?? scene.paintChildren(id)) {
            const childNode = scene.get(child);
            if (childNode.kind === "window-body" && isFrameBody(id, child)) {
              const viewport = layout.windowBodyViewport(child);
              canvas.save();
              try {
                canvas.clipRect(this.#rect(viewport), this.kit.ClipOp.Intersect, false);
                visit(child, foreground, childShiftX, childShiftY);
              } finally {
                canvas.restore();
              }
            } else visit(child, foreground, childShiftX, childShiftY);
          }
          if (gutterClip) canvas.restore();
          if (item.scrollbarGutter) {
            const metrics = this.scrollMetrics(id);
            if (metrics)
              this.#scrollbars(
                canvas,
                getPaint(),
                metrics,
                item.scrollbarGutter,
                this.scrollbarHover(id),
                scene.has(scene.rootId) &&
                  scene.get(scene.rootId).state.content.windowFrame?.mobile === true,
              );
          }
          if (style.edgeStrokes) {
            const paint = getPaint();
            const grid = this.#grid(canvas);
            paint.setAntiAlias(false);
            for (const edge of edgeStrokeRects(rect, style.edgeStrokes)) {
              paint.setColor(this.#color(edge.stroke.color, foreground));
              canvas.drawRect(this.#rect(grid?.rect(edge.rect) ?? edge.rect), paint);
            }
          }
          if (
            drawsMenuCaret(
              node.state.paint.recipe,
              node.state.semantics.hasPopup,
              node.children.some((child) => {
                const candidate = scene.get(child);
                return candidate.kind === "icon" && Boolean(candidate.state.content.icon);
              }),
              node.state.paint.menuCaret,
            )
          ) {
            // Inside the border, as the DOM's absolutely placed caret is.
            const inset = style.border?.width ?? 0;
            const right = rect.right - inset - MENU_CARET.right;
            const bottom = rect.bottom - inset - MENU_CARET.bottom;
            this.#icons.draw(
              canvas,
              MENU_CARET.icon,
              {
                left: right - MENU_CARET.width,
                top: bottom - MENU_CARET.height,
                right,
                bottom,
                width: MENU_CARET.width,
                height: MENU_CARET.height,
              },
              foreground,
            );
          }
          if (node.state.paint.menuCaret === "trailing") {
            // In the right padding the widget reserves, as the DOM's is.
            const inset = style.border?.width ?? 0;
            const right = rect.right - inset - MENU_CARET_TRAILING.right;
            const top = (rect.top + rect.bottom) / 2 - MENU_CARET_TRAILING.height / 2;
            this.#icons.draw(
              canvas,
              MENU_CARET_TRAILING.icon,
              {
                left: right - MENU_CARET_TRAILING.width,
                top,
                right,
                bottom: top + MENU_CARET_TRAILING.height,
                width: MENU_CARET_TRAILING.width,
                height: MENU_CARET_TRAILING.height,
              },
              foreground,
            );
          }
          const mark = frameControlMark(node.kind, {
            unsaved: item.frameUnsaved,
            paper: item.framePaper,
            collapsed: item.frameCollapsed,
            touchDialog: item.frameTouchDialog,
          });
          if (mark && (item.hovered || mark.alwaysShown)) {
            const paint = getPaint();
            const rule = FRAME_CONTROL_RULE;
            paint.setColor(this.#color(mark.color, foreground));
            if (mark.shape === "close" || mark.shape === "maximize") {
              const path = this.kit.Path.MakeFromSVGString(FRAME_CONTROL_PATHS[mark.shape]);
              if (!path) throw new Error("Invalid frame glyph path");
              canvas.save();
              try {
                const extent = Math.min(rect.width, rect.height) - mark.inset * 2;
                canvas.translate(
                  rect.left + (rect.width - extent) / 2,
                  rect.top + (rect.height - extent) / 2,
                );
                canvas.scale(extent / 24, extent / 24);
                paint.setAntiAlias(true);
                canvas.drawPath(path, paint);
                paint.setAntiAlias(false);
              } finally {
                canvas.restore();
                path.delete();
              }
            } else {
              const center = (rect.top + rect.bottom) / 2;
              const lines =
                mark.shape === "rule-bottom"
                  ? [rect.bottom - 3]
                  : mark.shape === "rule-double"
                    ? [
                        center - rule.thickness / 2 - rule.collapsedOffset,
                        center - rule.thickness / 2 + rule.collapsedOffset,
                      ]
                    : [center - rule.thickness / 2];
              for (const y of lines)
                canvas.drawRect(
                  this.kit.LTRBRect(
                    rect.left + 1 + rule.inset,
                    y,
                    rect.right - 1 - rule.inset,
                    y + rule.thickness,
                  ),
                  paint,
                );
            }
          }
          if (node.kind === "window-resize") this.#resizeGrip(canvas, rect, getPaint());
          if (
            node.kind === "application-window" &&
            !this.clientDecorated() &&
            !item.frameCollapsed &&
            !node.state.content.windowFrame?.mobile
          ) {
            const directBodies = node.children
              .map((child) => scene.get(child))
              .filter((child) => child.kind === "window-body" && child.parent === node.id);
            const viewport =
              directBodies.length === 1
                ? layout.windowBodyViewport(skiaAt(directBodies, 0, "Direct window body").id)
                : null;
            if (viewport) {
              const paint = getPaint();
              paint.setColor(this.#color(FRAME_EDGE.color, foreground));
              canvas.drawRect(
                this.kit.LTRBRect(
                  viewport.left,
                  Math.max(viewport.top, viewport.bottom - FRAME_EDGE.width),
                  viewport.right,
                  viewport.bottom,
                ),
                paint,
              );
            }
          }
          if (style.outline && style.outline !== "none") {
            // An outline lies outside this node's overflow box. Keep ancestor
            // clips, but pop this node's own clip after painting its content.
            if (ownOverflowClip) {
              canvas.restore();
              ownOverflowClip = false;
            }
            const out = style.outline;
            // Inset outlines frame the client area, beside the scrollbars.
            this.#border(
              canvas,
              outlineRect(
                rect,
                out,
                item.scrollbarGutter,
                node.kind === "code-editor" ? (editor?.gutterWidth ?? 0) : 0,
              ),
              { ...out, pattern: out.pattern ?? "solid" },
              foreground,
            );
          }
        } finally {
          ownPaint.current?.delete();
        }
      } finally {
        if (ownOverflowClip) canvas.restore();
        if (layer) {
          canvas.restore();
          layer.delete();
        }
        if (savedOuter) canvas.restore();
      }
    };
    try {
      if (scene.has(scene.rootId)) {
        const palette = this.#themePalette();
        visit(
          scene.rootId,
          resolveThemeColor(WINDOW_FOREGROUND, palette, palette.foreground, this.colorScheme()),
          0,
          0,
        );
      }
    } finally {
      framePaints.plainImage?.delete();
      framePaints.fill?.delete();
    }
    if (cull) {
      this.#progressAnimating ||= progressAnimating;
      return;
    }
    for (const id of this.#spins.keys()) if (!activeSpins.has(id)) this.#spins.delete(id);
    for (const id of this.#controlScalars.keys())
      if (!seenControls.has(id)) this.#controlScalars.delete(id);
    this.#progressAnimating = progressAnimating;
  }
}
