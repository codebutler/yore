import {
  editingProxy,
  hasLongEditorLine,
  EDITOR_LINE_LIMIT,
  EditingUnavailable,
  EditingCapacity,
} from "./skia-editing-proxy.ts";
import { textMeasureTrace } from "./skia-text-measure-debug.ts";
import type { RasterParagraphInput } from "./skia-text-raster.ts";
import { SkiaTextTiles } from "./skia-text-tiles.ts";
import { SkiaTextRasterThread } from "./skia-text-raster-thread.ts";
import { textRasterWorkerService } from "./renderer-workers.ts";
import { wordAround } from "./word-boundary.ts";
import { SkiaDeferredMeasure, type TextMeasureScope } from "./skia-deferred-measure.ts";
import type {
  SkiaApi as CanvasKit,
  SkiaCanvas as Canvas,
  SkiaPaint as Paint,
  SkiaSvgDocument,
  InputColor,
} from "./skia-api.ts";
import {
  SkiaParagraphText,
  DRAW_CACHE_CODE_UNITS,
  assertSkiaTextShadow,
  type MissingGlyphSink,
  type EditingLayoutRequest,
  type ParagraphTypography,
  type ParagraphRangeFormat,
  type ParagraphSelection,
  type ParagraphSelectionText,
  type StyledParagraph,
  type StyledParagraphPaint,
} from "./skia-paragraph.ts";
import { singleFaceFontAssets, type NativeFontAssets } from "../font-assets.ts";
import { NativeFontCollection } from "./native-font-collection.ts";
import type { TypographyState } from "./types.ts";
import type { WrapBand } from "./float-wrap.ts";

export interface TextMetrics {
  readonly width: number;
  readonly height: number;
  readonly baseline: number;
}

/** Owned native shaping and line layout shared by measurement and paint. */
export class SkiaText {
  readonly #paragraph: SkiaParagraphText;
  readonly #fonts: NativeFontCollection;
  #disposed = false;
  #fontRevision = 0;
  #measurementRevision = 0;
  readonly #fallbackIds = new Set<string>();
  #fallbackPainted = false;
  #rasterThread: SkiaTextRasterThread | null = null;
  #tiles: SkiaTextTiles | null = null;
  #isDisposed(): boolean {
    return this.#disposed;
  }
  #deferred: SkiaDeferredMeasure | null = null;
  readonly #measurementListeners = new Set<() => void>();
  #assets: NativeFontAssets<NonNullable<TypographyState["family"]>>;

  get measurementRevision(): number {
    return this.#measurementRevision;
  }
  /** The faces and stacks this renderer shapes with, at `fontRevision`: what
   *  a thread that must shape identically (a layout worker, #1974) builds
   *  its own collection from. */
  get fontAssets(): NativeFontAssets<NonNullable<TypographyState["family"]>> {
    return this.#assets;
  }
  onMeasurementsChanged(listener: () => void): () => void {
    this.#measurementListeners.add(listener);
    return () => this.#measurementListeners.delete(listener);
  }
  #resetDeferred(): void {
    this.#deferred?.dispose();
    this.#rasterThread?.dispose();
    const tiles = this.#tiles;
    this.#deferred = null;
    this.#tiles = null;
    this.#rasterThread = null;
    tiles?.dispose();
    // Browser CanvasKit owns its own worker; native's paragraph backend has
    // a separate asynchronous shaping contract and never starts a web worker.
    if (!textRasterWorkerService.bound()) return;
    const raster = (this.#rasterThread = new SkiaTextRasterThread(this.#assets));
    this.#tiles = new SkiaTextTiles(
      this.kit,
      (input, tile, selection) => raster.raster(input, tile, selection),
      () => {
        for (const listener of this.#measurementListeners) listener();
      },
      (input) => {
        raster.drop(input);
      },
      (input, metrics) => this.#deferred?.complete(input, metrics) ?? false,
    );
    this.#deferred = new SkiaDeferredMeasure(
      ({ text, style, width, styled, wrap }) =>
        this.#paragraph.measure(text, style, width, styled, wrap),
      (request) => raster.measure(request, this.#tiles?.inputForMeasurement(request)),
      () => {
        this.#measurementRevision++;
        for (const listener of this.#measurementListeners) listener();
      },
    );
  }
  #measure(
    text: string,
    style: ParagraphTypography,
    width?: number,
    styled: StyledParagraph | null = null,
    wrap: readonly WrapBand[] | null = null,
    scope?: TextMeasureScope,
  ) {
    return this.#deferred
      ? this.#deferred.measure({ text, style, width, styled, wrap }, scope)
      : this.#paragraph.measure(text, style, width, styled, wrap);
  }

  readonly #pendingLayouts = new Set<Promise<unknown>>();
  readonly #workerBuilds = new Set<AbortController>();

  constructor(
    readonly kit: CanvasKit,
    faces:
      | NativeFontAssets<NonNullable<TypographyState["family"]>>
      | Readonly<Partial<Record<NonNullable<TypographyState["family"]>, ArrayBuffer>>>,
    /** Where a character no bundled face draws is reported (once each). */
    options: { readonly missingGlyphs?: MissingGlyphSink } = {},
  ) {
    this.#assets = "stacks" in faces ? faces : singleFaceFontAssets(faces);
    this.#fonts = new NativeFontCollection(
      kit,
      "stacks" in faces ? faces : singleFaceFontAssets(faces),
    );
    try {
      this.#paragraph = new SkiaParagraphText(kit, this.#fonts, options);
      this.#resetDeferred();
    } catch (error) {
      this.#fonts.dispose();
      throw error;
    }
  }

  /** A frame starts drawing (see `SkiaParagraphText.beginFrame`). */
  beginFrame(): void {
    this.#richStarted = performance.now();
    if (!this.#disposed) {
      this.#paragraph.beginFrame();
      this.#tiles?.beginFrame();
      this.#fallbackPainted = false;
    }
  }

  get resourceCount(): number {
    return this.#disposed
      ? 0
      : 1 + this.#paragraph.resourceCount + (this.#tiles?.resourceCount ?? 0);
  }

  /** Document fonts must be registered in the same provider that shapes them. */
  resolveFontFamily(name: string): readonly string[] | null {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    return this.#fonts.resolveSystemFamily(name);
  }

  /** An SVG document whose text is set in this renderer's fonts (families
   *  named by their resolved aliases). Refused where the host has no SVG
   *  module. */
  makeSvg(bytes: Uint8Array): SkiaSvgDocument {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    if (!this.kit.MakeSVG) throw new Error("This Skia host does not draw SVG documents");
    const document = this.kit.MakeSVG(this.#fonts.provider, bytes);
    if (!document) throw new Error("Invalid SVG document");
    return document;
  }

  /** A resolved family alias's ascent, descent and x-height at a size. */
  fontMetrics(
    family: string,
    size: number,
    weight: number,
    italic: boolean,
  ): { readonly ascent: number; readonly descent: number; readonly xHeight: number } {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    if (!this.kit.fontMetrics) throw new Error("This Skia host does not report font metrics");
    const metrics = this.kit.fontMetrics(
      this.#fonts.provider,
      family,
      size,
      weight,
      italic ? this.kit.FontSlant.Italic : this.kit.FontSlant.Upright,
    );
    if (!metrics) throw new Error(`Unknown font family: ${family}`);
    return metrics;
  }

  /** Whether this host has a face for a typeface role. */
  hasFontFamily(role: NonNullable<TypographyState["family"]>): boolean {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    return this.#fonts.has(role);
  }

  /** Explicit bundled fallback policy for a document's host font resolver. */
  fontFamilies(role: NonNullable<TypographyState["family"]>): readonly string[] {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    return this.#fonts.familiesFor(role);
  }

  /** Register a fallback fetched after startup, once in-flight editing
   * layouts have released the shared provider, then reshape cached text. */
  async registerFallbackFont(id: string, bytes: ArrayBuffer): Promise<void> {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    await this.layoutsSettled();
    if (this.#isDisposed()) throw new Error("Text renderer is disposed");
    this.#fonts.registerFallbackFont(id, bytes);
    this.#fallbackIds.add(id);
    this.#assets = {
      ...this.#assets,
      faces: { ...this.#assets.faces, [id]: bytes },
      stacks: Object.fromEntries(
        Object.entries(this.#assets.stacks).map(([role, stack]) => [
          role,
          [...new Set([...stack, id])],
        ]),
      ),
    };
    this.#resetDeferred();
    this.#paragraph.invalidateFontCaches();
    this.#fontRevision++;
  }

  /** Counts changes to what the faces measure. Layout that measured text
   *  under an older revision measures it again. */
  get fontRevision(): number {
    return this.#fontRevision;
  }

  /** Point roles at other bundled faces (the system monospace choice), once
   * in-flight editing layouts have released the shared provider, then
   * reshape cached text. */
  async replaceFontStacks(
    stacks: Readonly<Partial<Record<NonNullable<TypographyState["family"]>, readonly string[]>>>,
  ): Promise<void> {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    await this.layoutsSettled();
    if (this.#isDisposed()) throw new Error("Text renderer is disposed");
    for (const [role, stack] of Object.entries(stacks) as [
      NonNullable<TypographyState["family"]>,
      readonly string[],
    ][])
      if (this.#fonts.has(role)) this.#fonts.replaceStack(role, stack);
    this.#assets = {
      ...this.#assets,
      stacks: {
        ...this.#assets.stacks,
        ...Object.fromEntries(
          Object.entries(stacks).map(([role, stack]) => [
            role,
            [...new Set([...stack, ...this.#fallbackIds])],
          ]),
        ),
      },
    };
    this.#resetDeferred();
    this.#paragraph.invalidateFontCaches();
    this.#fontRevision++;
  }

  /** Intrinsic text contributions for layout engines, measured with native shaping. */
  intrinsic(
    value: string,
    style: ParagraphTypography,
    styled: StyledParagraph | null = null,
    scope?: TextMeasureScope,
  ): { minWidth: number; maxWidth: number } {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    const metrics = this.#measure(value, style, undefined, styled, null, scope);
    return { minWidth: metrics.minContentWidth, maxWidth: metrics.maxContentWidth };
  }

  measure(
    text: string,
    style: ParagraphTypography,
    availableWidth?: number,
    styled: StyledParagraph | null = null,
    wrap: readonly WrapBand[] | null = null,
    scope?: TextMeasureScope,
  ): TextMetrics {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    const { width, height, baseline } = this.#measure(
      text,
      style,
      availableWidth,
      styled,
      wrap,
      scope,
    );
    return { width, height, baseline };
  }

  draw(
    canvas: Canvas,
    text: string,
    style: ParagraphTypography,
    x: number,
    top: number,
    width: number,
    paint: Paint,
    styled: StyledParagraph | null = null,
    styledPaint: StyledParagraphPaint | null = null,
    wrap: readonly WrapBand[] | null = null,
    selection: ParagraphSelection | null = null,
    scope?: TextMeasureScope,
  ): TextMetrics {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    assertSkiaTextShadow(style);
    if (
      this.#tiles &&
      text.length > DRAW_CACHE_CODE_UNITS &&
      canvas.getDeviceClipBounds &&
      canvas.getTotalMatrix
    ) {
      const metrics = this.#measure(text, style, width, styled, wrap, scope);
      const colors: Record<string, readonly number[]> = {};
      if (styled && styledPaint) {
        const formats: readonly ParagraphRangeFormat[] = [
          ...styled.state.ranges.map((r) => r.format),
          ...styled.state.links.map((l) => l.hover ?? {}),
        ];
        for (const range of formats) {
          for (const value of [range.foreground, range.background, range.decorationColor])
            if (value !== undefined)
              colors[JSON.stringify(value)] = Array.from(styledPaint.color(value));
        }
        for (const range of styled.state.ranges)
          if (range.badge?.labelColor)
            colors[JSON.stringify(range.badge.labelColor)] = Array.from(
              styledPaint.color(range.badge.labelColor),
            );
      }
      this.#tiles.draw(
        canvas,
        { text, style, width, color: Array.from(paint.getColor()), colors, styled, wrap },
        x,
        top,
        metrics,
        selection,
        styledPaint,
        scope,
        (tile) => {
          if (this.#fallbackPainted) return;
          this.#fallbackPainted = true;
          // A failed worker must not erase the document or force a full
          // synchronous layout. Show a bounded excerpt at the viewport until
          // the transport recovers. Its offset is provisional, like sizing.
          const size = typeof style.size === "number" ? style.size : 14;
          const line = Math.floor(tile.top / (size * 1.5));
          const start = Math.min(text.length, line * Math.max(1, Math.floor(width / (size * 0.5))));
          this.#paragraph.draw(
            canvas,
            text.slice(start, start + 256),
            style,
            x,
            top + tile.top,
            width,
            paint.getColor(),
          );
        },
      );
      return { width: metrics.width, height: metrics.height, baseline: metrics.baseline };
    }
    const metrics = this.#paragraph.draw(
      canvas,
      text,
      style,
      x,
      top,
      width,
      paint.getColor(),
      styled,
      styledPaint,
      wrap,
      false,
      selection,
    );
    return { width: metrics.width, height: metrics.height, baseline: metrics.baseline };
  }

  /** Draw text's glyphs with a paint (a gradient, an outline, a blur):
   *  `SkiaParagraphText.drawPainted`. */
  drawPainted(
    canvas: Canvas,
    text: string,
    style: ParagraphTypography,
    x: number,
    top: number,
    width: number,
    foreground: { readonly paint: Paint; readonly everyRun: boolean },
    styled: StyledParagraph | null = null,
    styledPaint: StyledParagraphPaint | null = null,
  ): TextMetrics {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    const metrics = this.#paragraph.drawPainted(
      canvas,
      text,
      style,
      x,
      top,
      width,
      foreground,
      styled,
      styledPaint,
    );
    return { width: metrics.width, height: metrics.height, baseline: metrics.baseline };
  }

  /** Canvas2D replaces ASCII whitespace with spaces without collapsing advances. */
  measureCanvas(value: string, style: ParagraphTypography): TextMetrics {
    return this.#paragraph.measure(value, style, undefined, null, null, true);
  }

  drawCanvas(
    canvas: Canvas,
    value: string,
    style: ParagraphTypography,
    x: number,
    top: number,
    width: number,
    paint: Paint,
  ): TextMetrics {
    return this.#paragraph.draw(
      canvas,
      value,
      style,
      x,
      top,
      width,
      paint.getColor(),
      null,
      null,
      null,
      true,
    );
  }

  editingLayout(
    value: string,
    style: ParagraphTypography,
    width: number,
    color?: InputColor,
    styled?: StyledParagraph | null,
    paint?: StyledParagraphPaint | null,
  ): ReturnType<SkiaParagraphText["editingLayout"]> {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    return this.#paragraph.editingLayout(value, style, width, color, styled, paint);
  }

  get asyncEditingLayout(): boolean {
    return !!this.#rasterThread || this.kit.ParagraphBuilder.runAsync !== undefined;
  }

  canDeferEditing(value: string): boolean {
    return (
      this.kit.ParagraphBuilder.runAsync !== undefined ||
      (!!this.#rasterThread && hasLongEditorLine(value))
    );
  }

  editingLayoutAsync({
    value,
    style,
    width,
    color,
    styled,
    paint,
    signal,
  }: EditingLayoutRequest): ReturnType<SkiaParagraphText["editingLayoutAsync"]> {
    if (this.#disposed) return Promise.reject(new Error("Text renderer is disposed"));
    return this.#trackEditingLayout(
      this.#paragraph.editingLayoutAsync({ value, style, width, color, styled, paint, signal }),
    );
  }

  /** Editor surfaces replay pending geometry through their input queue. */
  deferredEditingLayout(
    changed: () => void,
    { value, style, width, color, styled, paint, signal }: EditingLayoutRequest,
  ): ReturnType<SkiaParagraphText["editingLayoutAsync"]> {
    return this.#deferredEditingLayout(hasLongEditorLine(value), changed, {
      value,
      style,
      width,
      color,
      styled,
      paint,
      signal,
    });
  }

  /** Rich paragraphs wrap as one shaping unit, including authored hard breaks. */
  #richStarted = performance.now();
  #richYield: Promise<void> | null = null;
  async richEditingLayout(
    changed: () => void,
    { value, style, width, color, styled, paint, signal }: EditingLayoutRequest,
  ): ReturnType<SkiaParagraphText["editingLayoutAsync"]> {
    if (!this.kit.ParagraphBuilder.runAsync && value.length < EDITOR_LINE_LIMIT) {
      if (performance.now() - this.#richStarted >= 8) {
        const elapsed = performance.now() - this.#richStarted;
        this.#richYield ??= new Promise<void>((resolve) =>
          setTimeout(() => {
            this.#richStarted = performance.now();
            this.#richYield = null;
            textMeasureTrace("rich-yield", { ms: elapsed });
            resolve();
          }, 0),
        );
        await this.#richYield;
      }
      if (signal?.aborted) throw signal.reason;
    }
    return this.#deferredEditingLayout(
      value.length >= EDITOR_LINE_LIMIT,
      changed,
      {
        value,
        style,
        width,
        color,
        styled,
        paint,
        signal,
      },
      true,
    );
  }

  #deferredEditingLayout(
    large: boolean,
    changed: () => void,
    { value, style, width, color, styled, paint, signal }: EditingLayoutRequest,
    refuseFailure = false,
  ): ReturnType<SkiaParagraphText["editingLayoutAsync"]> {
    if (this.#disposed) return Promise.reject(new Error("Text renderer is disposed"));
    if (!this.#rasterThread || !large)
      return this.#trackEditingLayout(
        this.#paragraph.editingLayoutAsync({ value, style, width, color, styled, paint, signal }),
      );
    // Worker builds own a separate font provider. A failed worker must not
    // hold the main-thread font-change barrier while its editor stays open.
    const owner = signal,
      controller = new AbortController();
    const abort = () => {
      controller.abort(owner?.reason);
    };
    if (owner?.aborted) abort();
    else owner?.addEventListener("abort", abort, { once: true });
    this.#workerBuilds.add(controller);
    return this.#workerEditingLayout(
      changed,
      value,
      style,
      width,
      color,
      styled,
      paint,
      controller.signal,
      refuseFailure,
    ).finally(() => {
      owner?.removeEventListener("abort", abort);
      this.#workerBuilds.delete(controller);
    });
  }

  #trackEditingLayout(operation: ReturnType<SkiaParagraphText["editingLayoutAsync"]>) {
    this.#pendingLayouts.add(operation);
    // The requesting surface owns success/failure and result disposal. This
    // service tracks only the lifetime barrier protecting its shared fonts.
    void operation.then(
      () => this.#pendingLayouts.delete(operation),
      () => this.#pendingLayouts.delete(operation),
    );
    return operation;
  }

  async #workerEditingLayout(
    changed: () => void,
    value: string,
    style: ParagraphTypography,
    width: number,
    color: InputColor = this.kit.BLACK,
    styled: StyledParagraph | null = null,
    paint: StyledParagraphPaint | null = null,
    signal?: AbortSignal,
    refuseFailure = false,
  ): Promise<ReturnType<SkiaParagraphText["editingLayout"]>> {
    if (signal?.aborted) throw signal.reason;
    const raster = this.#rasterThread,
      tiles = this.#tiles;
    if (!raster || !tiles) throw new Error("Text raster worker is not initialized");
    const colors: Record<string, readonly number[]> = {};
    for (const { format, badge } of styled?.state.ranges ?? [])
      for (const value of [
        format.foreground,
        format.background,
        format.decorationColor,
        badge?.labelColor,
      ])
        if (value !== undefined && paint)
          colors[JSON.stringify(value)] = Array.from(paint.color(value));
    const input: RasterParagraphInput = {
      text: value,
      style,
      width,
      color: Array.from(color),
      colors,
      styled,
      wrap: null,
      editing: refuseFailure ? "rich" : true,
    };
    const started = performance.now();
    let metrics;
    let failures = 0;
    for (;;) {
      try {
        metrics = await raster.measure(
          { text: value, style, width, styled, wrap: null },
          input,
          signal,
        );
        break;
      } catch (error) {
        if (signal?.aborted || this.#disposed) {
          raster.drop(input);
          throw signal?.reason ?? error;
        }
        textMeasureTrace("editor-retry", {
          length: value.length,
          error: String(error),
          attempt: ++failures,
        });
        if (error instanceof EditingCapacity) {
          raster.drop(input);
          throw error;
        }
        if (failures >= 3) {
          if (refuseFailure) {
            raster.drop(input);
            throw new EditingUnavailable("Paragraph shaping is temporarily unavailable", {
              cause: error,
            });
          }
          // Keep stale/loading paint without hammering a deterministic failure.
          // A new document/font generation retries with a fresh owner; both
          // owner cancellation and renderer disposal release this parked build.
          await new Promise<never>((_resolve, reject) => {
            if (!signal) throw new Error("Parked text layout has no cancellation owner");
            // Preserve the owner's native cancellation reason identity.
            // oxlint-disable-next-line typescript/prefer-promise-reject-errors
            if (signal.aborted) reject(signal.reason);
            else
              signal.addEventListener(
                "abort",
                () => {
                  // Preserve the owner's native cancellation reason identity.
                  // oxlint-disable-next-line typescript/prefer-promise-reject-errors
                  reject(signal.reason);
                },
                { once: true },
              );
          });
        }
        await new Promise<void>((resolve, reject) => {
          const abort = () => {
            clearTimeout(timer);
            // Preserve the owner's native cancellation reason identity.
            // oxlint-disable-next-line typescript/prefer-promise-reject-errors
            reject(signal?.reason);
          };
          const timer = setTimeout(
            () => {
              signal?.removeEventListener("abort", abort);
              resolve();
            },
            50 * 2 ** (failures - 1),
          );
          signal?.addEventListener("abort", abort, { once: true });
        });
      }
    }
    if (signal?.aborted || this.#disposed) {
      raster.drop(input);
      throw signal?.reason ?? new Error("Text renderer is disposed");
    }
    textMeasureTrace("editor-ready", { length: value.length, ms: performance.now() - started });
    // A retained shape may survive later paragraph generations. Only its
    // owner disposal cancels geometry queries; the build signal ends at adoption.
    const queries = new AbortController();
    let active = true;
    const scope: TextMeasureScope = {
      version: () => 0,
      active: () => active && !this.#disposed,
      changed,
    };
    let painted = false;
    return editingProxy(
      metrics,
      (calls) => {
        textMeasureTrace("editor-query", { count: calls.length, length: value.length });
        return raster.queries(input, calls, queries.signal);
      },
      (canvas, x, y) => {
        tiles.draw(
          canvas,
          input,
          x,
          y,
          metrics,
          null,
          paint,
          scope,
          (tile) => {
            const size = typeof style.size === "number" ? style.size : 14;
            const start = Math.min(value.length, Math.floor(tile.left / Math.max(1, size * 0.6)));
            this.#paragraph.draw(
              canvas,
              value.slice(start, start + 256),
              style,
              x + tile.left,
              y + tile.top,
              tile.width,
              color,
            );
          },
          (ready) => {
            painted = ready;
          },
          true,
        );
      },
      () => {
        active = false;
        queries.abort(new Error("Editing layout is disposed"));
        raster.drop(input);
      },
      () => painted,
      refuseFailure ? 3 : Infinity,
    );
  }

  /** Lifetime barrier only: each requesting surface owns operation failures. */
  async layoutsSettled(): Promise<void> {
    while (this.#pendingLayouts.size) await Promise.allSettled(this.#pendingLayouts);
  }

  /** The index of the styled-text link under (x, y), relative to the text
   *  box's top-left, or null. */
  linkAt(
    text: string,
    style: ParagraphTypography,
    width: number,
    styled: StyledParagraph,
    x: number,
    y: number,
    wrap: readonly WrapBand[] | null = null,
  ): number | null {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    if (this.#tiles && text.length > DRAW_CACHE_CODE_UNITS)
      return this.#tiles.hit({ text, style, width, styled, wrap }, x, y)?.link ?? null;
    return this.#paragraph.linkAt(text, style, width, styled, x, y, wrap);
  }

  /** The word under (x, y), relative to the text box's top-left, or "". */
  wordAt(
    text: string,
    style: ParagraphTypography,
    width: number,
    styled: StyledParagraph | null,
    x: number,
    y: number,
    wrap: readonly WrapBand[] | null = null,
  ): string {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    if (this.#tiles && text.length > DRAW_CACHE_CODE_UNITS) {
      const index = this.#tiles.hit({ text, style, width, styled, wrap }, x, y)?.index;
      return index == null
        ? ""
        : wordAround(this.#paragraph.selectionText(text, style, styled).words, index);
    }
    return this.#paragraph.wordAt(text, style, width, styled, x, y, wrap);
  }

  /** The caret offset nearest (x, y), relative to the text box's top-left:
   *  `SkiaParagraphText.offsetAt`. */
  offsetAt(
    text: string,
    style: ParagraphTypography,
    width: number,
    styled: StyledParagraph | null,
    x: number,
    y: number,
    wrap: readonly WrapBand[] | null = null,
  ): number {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    if (style.vertical) return 0;
    if (this.#tiles && text.length > DRAW_CACHE_CODE_UNITS)
      return this.#tiles.hit({ text, style, width, styled, wrap }, x, y)?.offset ?? 0;
    return this.#paragraph.offsetAt(text, style, width, styled, x, y, wrap);
  }

  /** The text in its index space: `SkiaParagraphText.selectionText`. */
  selectionText(
    text: string,
    style: TypographyState,
    styled: StyledParagraph | null,
  ): ParagraphSelectionText {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    return this.#paragraph.selectionText(text, style, styled);
  }

  dispose(): void {
    if (this.#disposed) return;
    if (this.#pendingLayouts.size)
      throw new Error("Text layouts must be awaited before renderer disposal");
    this.#disposed = true;
    for (const build of this.#workerBuilds) build.abort(new Error("Text renderer is disposed"));
    this.#deferred?.dispose();
    this.#rasterThread?.dispose();
    this.#measurementListeners.clear();
    const errors: unknown[] = [];
    try {
      this.#tiles?.dispose();
    } catch (error) {
      errors.push(error);
    }
    try {
      this.#paragraph.dispose();
    } catch (error) {
      errors.push(error);
    }
    try {
      this.#fonts.dispose();
    } catch (error) {
      errors.push(error);
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "Text renderer disposal failed");
  }
}
