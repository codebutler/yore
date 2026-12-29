/** The Skia operations used by the shared renderer and Brush.
 * Browser CanvasKit satisfies this contract directly. Native bindings expose
 * these same Skia calls; this file provides no drawing implementation.
 * Resources belong to their creating backend. Arrays are ordinary JS views,
 * never Wasm heap handles. Raster document surfaces retain straight RGBA bytes.
 */

export interface SkiaEnum {
  readonly value: number;
}
/** Backend-owned color space identity. */
export type SkiaColorSpace = object;
export interface SkiaColorFilter {
  delete(): void;
}
export interface SkiaImageFilter {
  delete(): void;
}
export interface SkiaMaskFilter {
  delete(): void;
}
export interface SkiaPathEffect {
  delete(): void;
}
export interface SkiaShader {
  delete(): void;
}
export interface SkiaImageInfo {
  width: number;
  height: number;
  colorType: SkiaEnum;
  alphaType: SkiaEnum;
  colorSpace: SkiaColorSpace;
}
export interface SkiaTextStyle {
  color?: InputColor;
  backgroundColor?: InputColor;
  decoration?: number;
  decorationColor?: InputColor;
  decorationThickness?: number;
  decorationStyle?: SkiaEnum;
  fontFamilies?: string[];
  fontSize?: number;
  fontStyle?: { weight?: SkiaEnum; width?: SkiaEnum; slant?: SkiaEnum };
  fontVariations?: { axis: string; value: number }[];
  heightMultiplier?: number;
  halfLeading?: boolean;
  letterSpacing?: number;
  /** Moves the run's glyphs and line metrics down (negative: up), as CSS
   *  `vertical-align: sub|super` does. The native binding draws it; CanvasKit's
   *  JavaScript TextStyle has no such field, so `textBaselineShift` says
   *  whether the host realizes it. */
  baselineShift?: number;
  /** Text shadows (a 1px offset copy is the faux bold of a face with no bold
   *  cut). CanvasKit and the native binding both draw them. */
  shadows?: { color?: InputColor; offset?: number[]; blurRadius?: number }[];
}
export interface SkiaStrutStyle {
  strutEnabled?: boolean;
  forceStrutHeight?: boolean;
  fontFamilies?: string[];
  fontSize?: number;
  fontStyle?: SkiaTextStyle["fontStyle"];
  heightMultiplier?: number;
  /** Absolute CSS line box height, including zero. Requires the pinned Skia CSS patch. */
  cssLineHeight?: number;
  /** CSS font metrics for natural and explicit struts. Requires the CSS-metrics source patch. */
  cssMetrics?: boolean;
}
export interface SkiaParagraphStyle {
  disableHinting?: boolean;
  applyRoundingHack?: boolean;
  allowEmergencyWrap?: boolean;
  maxLines?: number;
  ellipsis?: string;
  textAlign?: SkiaEnum;
  textDirection?: SkiaEnum;
  textStyle?: SkiaTextStyle;
  strutStyle?: SkiaStrutStyle;
}

export type Color = Float32Array;
export type Rect = Float32Array;
export type InputRect = Float32Array | number[];
export type RRect = Float32Array;
export type InputColor = Float32Array | number[];
export type ClipOp = SkiaEnum;
export type InputRRect = Float32Array | number[];
export type InputMatrix = Float32Array | number[];
export type FilterMode = SkiaEnum;
export type MipmapMode = SkiaEnum;
export type AlphaType = SkiaEnum;
export type ColorType = SkiaEnum;
export type AngleInDegrees = number;
export type SaveLayerFlag = number;
export type TileMode = SkiaEnum;
export type InputIRect = Int32Array | number[];
export type StrokeCap = SkiaEnum;
export type StrokeJoin = SkiaEnum;
export type PaintStyle = SkiaEnum;
export type FillType = SkiaEnum;
export type EncodedImageFormat = SkiaEnum;
export interface PositionWithAffinity {
  pos: number;
  affinity: SkiaEnum;
}
export interface RectWithDirection {
  rect: Rect;
  dir: SkiaEnum;
}
export type RectHeightStyle = SkiaEnum;
export type RectWidthStyle = SkiaEnum;
export type PlaceholderAlignment = SkiaEnum;
export type TextBaseline = SkiaEnum;
export type BlendMode = SkiaEnum;
export type InputColorMatrix = Float32Array | number[];
export type BlurStyle = SkiaEnum;
export type InputPoint = Float32Array | number[];
export type InputFlexibleColorArray = Float32Array | Uint32Array | Float32Array[];

export interface SkiaApi {
  PaintStyle: { Stroke: SkiaEnum; Fill: SkiaEnum };
  TileMode: { Mirror: SkiaEnum; Repeat: SkiaEnum; Clamp: SkiaEnum; Decal: SkiaEnum };
  FilterMode: { Linear: SkiaEnum; Nearest: SkiaEnum };
  MipmapMode: { None: SkiaEnum };
  BlendMode: {
    Clear: SkiaEnum;
    Src: SkiaEnum;
    Dst: SkiaEnum;
    SrcOver: SkiaEnum;
    DstOver: SkiaEnum;
    SrcIn: SkiaEnum;
    DstIn: SkiaEnum;
    SrcOut: SkiaEnum;
    DstOut: SkiaEnum;
    SrcATop: SkiaEnum;
    DstATop: SkiaEnum;
    Xor: SkiaEnum;
    Plus: SkiaEnum;
    Modulate: SkiaEnum;
    Screen: SkiaEnum;
    Overlay: SkiaEnum;
    Darken: SkiaEnum;
    Lighten: SkiaEnum;
    ColorDodge: SkiaEnum;
    ColorBurn: SkiaEnum;
    HardLight: SkiaEnum;
    SoftLight: SkiaEnum;
    Difference: SkiaEnum;
    Exclusion: SkiaEnum;
    Multiply: SkiaEnum;
    Hue: SkiaEnum;
    Saturation: SkiaEnum;
    Color: SkiaEnum;
    Luminosity: SkiaEnum;
  };
  PointMode: { Points: SkiaEnum; Lines: SkiaEnum; Polygon: SkiaEnum };
  PathOp: { Difference: SkiaEnum; Intersect: SkiaEnum; Union: SkiaEnum; XOR: SkiaEnum };
  ClipOp: { Intersect: SkiaEnum; Difference: SkiaEnum };
  BlurStyle: { Normal: SkiaEnum };
  ColorType: { RGBA_8888: SkiaEnum };
  AlphaType: { Unpremul: SkiaEnum; Premul: SkiaEnum };
  ColorSpace: { SRGB: SkiaColorSpace };
  ImageFormat: { PNG: SkiaEnum; JPEG: SkiaEnum };
  StrokeCap: { Square: SkiaEnum; Round: SkiaEnum; Butt: SkiaEnum };
  StrokeJoin: { Miter: SkiaEnum; Round: SkiaEnum; Bevel: SkiaEnum };
  FillType: { EvenOdd: SkiaEnum; Winding: SkiaEnum };
  FontSlant: { Italic: SkiaEnum; Upright: SkiaEnum; Oblique: SkiaEnum };
  FontWeight: { Bold: SkiaEnum; Normal: SkiaEnum };
  TextAlign: { Right: SkiaEnum; Center: SkiaEnum; Justify: SkiaEnum; Left: SkiaEnum };
  TextDirection: { LTR: SkiaEnum; RTL: SkiaEnum };
  RectHeightStyle: { Max: SkiaEnum; Tight: SkiaEnum };
  RectWidthStyle: { Tight: SkiaEnum };
  DecorationStyle: { Dotted: SkiaEnum };
  PlaceholderAlignment: { Baseline: SkiaEnum };
  TextBaseline: { Alphabetic: SkiaEnum };
  Paint: { new (): SkiaPaint };
  PathBuilder: { new (): SkiaPathBuilder };
  /** Path verb codes for `SkiaPathBuilder.addVerbsPointsWeights`. */
  readonly MOVE_VERB: number;
  readonly LINE_VERB: number;
  readonly QUAD_VERB: number;
  readonly CONIC_VERB: number;
  readonly CUBIC_VERB: number;
  readonly CLOSE_VERB: number;
  /** Constructor-normalized style values are passed through without inspection. */
  ParagraphStyle: { new (style: SkiaParagraphStyle): object };
  TextStyle: { new (style: SkiaTextStyle): object };
  Path: SkiaPathConstructorAndFactory;
  ColorFilter: SkiaColorFilterFactory;
  ImageFilter: SkiaImageFilterFactory;
  MaskFilter: SkiaMaskFilterFactory;
  PathEffect: SkiaPathEffectFactory;
  Shader: SkiaShaderFactory;
  ParagraphBuilder: SkiaParagraphBuilderFactory;
  TypefaceFontProvider: SkiaTypefaceFontProviderFactory;
  FontCollection: SkiaFontCollectionFactory;
  UnderlineDecoration: number;
  /** Whether TextStyle `baselineShift` is realized (the native binding). */
  readonly textBaselineShift?: boolean;
  LineThroughDecoration: number;
  TRANSPARENT: Float32Array;
  BLACK: Float32Array;
  WHITE: Float32Array;
  Color(r: number, g: number, b: number, a?: number): Color;
  Color4f(r: number, g: number, b: number, a?: number): Color;
  parseColorString(color: string, colorMap?: Record<string, Color>): Color;
  LTRBRect(left: number, top: number, right: number, bottom: number): Rect;
  XYWHRect(x: number, y: number, width: number, height: number): Rect;
  RRectXY(rect: InputRect, rx: number, ry: number): RRect;
  /** Raster document surface: RGBA_8888, Unpremul, sRGB. GPU frame surfaces
   * are acquired separately by the host and never change document storage. */
  MakeSurface(width: number, height: number): SkiaSurface | null;
  /** Records draw commands into a `SkiaPicture` a canvas replays natively.
   *  A host without one paints every root directly. */
  readonly PictureRecorder?: new () => SkiaPictureRecorder;
  MakeImage(
    info: SkiaImageInfo,
    bytes: number[] | Uint8Array | Uint8ClampedArray,
    bytesPerRow: number,
  ): SkiaImage | null;
  MakeImageFromEncoded(bytes: Uint8Array | ArrayBuffer): SkiaImage | null;
  /** An SVG document through Skia's SVG module, its text set in `fonts`
   *  (null: not a valid document). The native binding and CanvasKit built
   *  with `svg.patch` have it. */
  MakeSVG?(fonts: SkiaTypefaceFontProvider, bytes: Uint8Array): SkiaSvgDocument | null;
  /** Starts a PDF: text drawn on its pages stays text, in subset fonts, and
   *  shapes stay shapes. CanvasKit is built without it. */
  MakePdf?(title: string): SkiaPdfFile;
  /** A family's primary face's ascent, descent and x-height at a size. */
  fontMetrics?(
    fonts: SkiaTypefaceFontProvider,
    family: string,
    size: number,
    weight: number,
    slant: SkiaEnum,
  ): { readonly ascent: number; readonly descent: number; readonly xHeight: number } | null;
}

export interface SkiaCanvas {
  /** Browser CanvasKit clip queries for worker-backed visible text tiles. */
  getDeviceClipBounds?(): Int32Array;
  getTotalMatrix?(): number[];
  quickReject(rect: InputRect): boolean;
  drawPaint(paint: SkiaPaint): void;
  drawArc(oval: InputRect, start: number, sweep: number, center: boolean, paint: SkiaPaint): void;
  drawPoints(mode: SkiaEnum, xy: Float32Array, paint: SkiaPaint): void;
  restoreToCount(count: number): void;
  skew(sx: number, sy: number): void;
  /** Compatible scene backing: GPU frames create GPU surfaces, never raster fallbacks. */
  makeSurface(info: SkiaImageInfo): SkiaSurface | null;
  clear(color: InputColor): void;
  clipPath(path: SkiaPath, op: ClipOp, doAntiAlias: boolean): void;
  clipRect(rect: InputRect, op: ClipOp, doAntiAlias: boolean): void;
  clipRRect(rrect: InputRRect, op: ClipOp, doAntiAlias: boolean): void;
  concat(m: InputMatrix): void;
  drawCircle(cx: number, cy: number, radius: number, paint: SkiaPaint): void;
  drawDRRect(outer: InputRRect, inner: InputRRect, paint: SkiaPaint): void;
  drawImage(img: SkiaImage, left: number, top: number, paint?: SkiaPaint | null): void;
  drawPicture?(picture: SkiaPicture): void;
  /** Sprite draws from a shared mask atlas. Native hosts without this method
   *  draw each sprite as an image. */
  drawAtlas?(
    atlas: SkiaImage,
    srcRects: number[],
    dstXforms: number[],
    paint: SkiaPaint,
    blendMode?: SkiaEnum | null,
    colors?: number[] | null,
    sampling?: { filter: FilterMode; mipmap: MipmapMode },
  ): void;
  drawImageRectOptions(
    img: SkiaImage,
    src: InputRect,
    dest: InputRect,
    fm: FilterMode,
    mm: MipmapMode,
    paint?: SkiaPaint | null,
  ): void;
  drawLine(x0: number, y0: number, x1: number, y1: number, paint: SkiaPaint): void;
  drawOval(oval: InputRect, paint: SkiaPaint): void;
  drawParagraph(p: SkiaParagraph, x: number, y: number): void;
  drawPath(path: SkiaPath, paint: SkiaPaint): void;
  drawRect(rect: InputRect, paint: SkiaPaint): void;
  drawRRect(rrect: InputRRect, paint: SkiaPaint): void;
  readPixels(
    srcX: number,
    srcY: number,
    imageInfo: SkiaImageInfo,
  ): Float32Array | Uint8Array | null;
  /** Copy the exact input view span as straight RGBA by default, including
   * hidden RGB under zero alpha. Document/undo storage is not premultiplied. */
  writePixels(
    pixels: Uint8Array | number[],
    srcWidth: number,
    srcHeight: number,
    destX: number,
    destY: number,
    alphaType?: AlphaType,
    colorType?: ColorType,
    colorSpace?: SkiaColorSpace,
  ): boolean;
  restore(): void;
  rotate(rot: AngleInDegrees, rx: number, ry: number): void;
  save(): number;
  saveLayer(
    paint?: SkiaPaint,
    bounds?: InputRect | null,
    backdrop?: SkiaImageFilter | null,
    flags?: SaveLayerFlag,
    backdropFilterTileMode?: TileMode,
  ): number;
  scale(sx: number, sy: number): void;
  translate(dx: number, dy: number): void;
}

/** A recorded series of draw commands (an SkPicture), not a bitmap. */
export interface SkiaPicture {
  /** The command storage, in bytes; large referenced objects (images) are
   *  not included. */
  approximateBytesUsed?(): number;
  delete(): void;
}

export interface SkiaPictureRecorder {
  /** The canvas to draw on; `bounds` is the cull rect (what may be drawn). */
  beginRecording(bounds: InputRect, computeBounds?: boolean): SkiaCanvas;
  /** The recording is for a PDF: its paragraphs carry their characters, so
   *  the file says what a ligature or a joined letter reads as. Where
   *  `MakePdf` is. */
  keepText?(): void;
  finishRecordingAsPicture(): SkiaPicture;
  delete(): void;
}

export interface SkiaPdfFile {
  /** Starts a page, points; the canvas is good until `endPage`. */
  beginPage(width: number, height: number): SkiaCanvas;
  /** Makes a box of the open page (in its canvas's coordinates) a link. */
  link(bounds: InputRect, url: string): void;
  endPage(): void;
  /** The whole file, once every page has ended. */
  finish(): Uint8Array;
  delete(): void;
}

export interface SkiaSurface {
  dispose(): void;
  /** Submit the surface's drawing. `dirtyRect` ([left, top, right, bottom],
   *  device px) is what changed since the last flush: CanvasKit's software
   *  surface copies only it to its canvas; GPU surfaces ignore it. */
  flush(dirtyRect?: readonly [number, number, number, number]): void;
  getCanvas(): SkiaCanvas;
  height(): number;
  width(): number;
  makeImageSnapshot(bounds?: InputIRect): SkiaImage;
  /** Whether a GPU draws into the surface; false for a software raster. */
  reportBackendTypeIsGPU(): boolean;
  /** The surface's pixel format (CanvasKit; a host without it is asked for
   *  premultiplied sRGB RGBA). */
  imageInfo?(): SkiaImageInfo;
}

export interface SkiaPaint {
  setBlendMode(mode: SkiaEnum): void;
  getColor(): Color;
  setAlphaf(alpha: number): void;
  setAntiAlias(aa: boolean): void;
  setColor(color: InputColor, colorSpace?: SkiaColorSpace): void;
  setColorFilter(filter: SkiaColorFilter | null): void;
  setImageFilter(filter: SkiaImageFilter | null): void;
  setMaskFilter(filter: SkiaMaskFilter | null): void;
  setPathEffect(effect: SkiaPathEffect | null): void;
  setShader(shader: SkiaShader | null): void;
  setStrokeCap(cap: StrokeCap): void;
  setStrokeJoin(join: StrokeJoin): void;
  setStrokeMiter(limit: number): void;
  setStrokeWidth(width: number): void;
  setStyle(style: PaintStyle): void;
  delete(): void;
}

export interface SkiaPath {
  setFillType(fill: FillType): void;
  delete(): void;
}

export interface SkiaPathBuilder {
  /** Many verbs in one call (the kit's `*_VERB` codes): two numbers a
   *  point, one weight a conic. The verbs should start with a move. */
  addVerbsPointsWeights(
    verbs: Uint8Array,
    points: Float32Array,
    weights?: Float32Array,
  ): SkiaPathBuilder;
  conicTo(x1: number, y1: number, x: number, y: number, weight: number): SkiaPathBuilder;
  arcToTangent(x1: number, y1: number, x: number, y: number, radius: number): SkiaPathBuilder;
  addRect(rect: InputRect): SkiaPathBuilder;
  addOval(rect: InputRect): SkiaPathBuilder;
  addCircle(x: number, y: number, radius: number): SkiaPathBuilder;
  addRRect(rect: InputRRect): SkiaPathBuilder;
  addArc(rect: InputRect, start: number, sweep: number): SkiaPathBuilder;
  detach(): SkiaPath;
  quadTo(x1: number, y1: number, x2: number, y2: number): SkiaPathBuilder;
  cubicTo(
    cx1: number,
    cy1: number,
    cx2: number,
    cy2: number,
    x: number,
    y: number,
  ): SkiaPathBuilder;
  arcToOval(
    oval: InputRect,
    startAngle: number,
    sweepAngle: number,
    forceMoveTo: boolean,
  ): SkiaPathBuilder;
  close(): void;
  detachAndDelete(): SkiaPath;
  lineTo(x: number, y: number): SkiaPathBuilder;
  moveTo(x: number, y: number): SkiaPathBuilder;
  delete(): void;
}

export interface SkiaImage {
  encodeToBytes(fmt?: EncodedImageFormat, quality?: number): Uint8Array | null;
  /** CanvasKit image readback; native hosts currently expose canvas readback. */
  readPixels?(
    srcX: number,
    srcY: number,
    imageInfo: SkiaImageInfo,
  ): Float32Array | Uint8Array | null;
  height(): number;
  width(): number;
  makeShaderOptions(
    tx: TileMode,
    ty: TileMode,
    fm: FilterMode,
    mm: MipmapMode,
    localMatrix?: InputMatrix,
  ): SkiaShader;
  delete(): void;
}

export interface SkiaLineMetrics {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly endExcludingWhitespaces: number;
  readonly endIncludingNewline: number;
  readonly isHardBreak: boolean;
  readonly ascent: number;
  readonly descent: number;
  readonly height: number;
  readonly width: number;
  readonly left: number;
  readonly baseline: number;
  readonly lineNumber: number;
}

export interface SkiaGlyphInfo {
  readonly graphemeClusterTextRange: { readonly start: number; readonly end: number };
  readonly graphemeLayoutBounds: ArrayLike<number>;
  readonly dir: SkiaEnum;
  readonly isEllipsis: boolean;
}
export interface SkiaSvgDocument {
  /** The root's authored width and height in pixels, or null. */
  readonly width: number | null;
  readonly height: number | null;
  /** Draw it scaled into a box. */
  render(canvas: SkiaCanvas, x: number, y: number, width: number, height: number): void;
  delete(): void;
}
export interface SkiaParagraph {
  getClosestGlyphInfoAtCoordinate(x: number, y: number): SkiaGlyphInfo | null;
  getLineMetrics(): SkiaLineMetrics[];
  getAlphabeticBaseline(): number;
  getGlyphPositionAtCoordinate(dx: number, dy: number): PositionWithAffinity;
  getHeight(): number;
  getLongestLine(): number;
  getMaxIntrinsicWidth(): number;
  getMinIntrinsicWidth(): number;
  getNumberOfLines(): number;
  getRectsForPlaceholders(): RectWithDirection[];
  getRectsForRange(
    start: number,
    end: number,
    hStyle: RectHeightStyle,
    wStyle: RectWidthStyle,
  ): RectWithDirection[];
  layout(width: number): void;
  unresolvedCodepoints(): number[];
  delete(): void;
}

export interface SkiaParagraphBuilder {
  /** Optional host capability. Isolate before commands; buildAsync consumes
   * this builder and resolves only after the native job has retired. */
  prepareAsync?(): void;
  buildAsync?(layout: {
    width: number;
    mode: "fixed" | "intrinsic" | "at-least";
  }): Promise<SkiaParagraph>;
  addPlaceholder(
    width?: number,
    height?: number,
    alignment?: PlaceholderAlignment,
    baseline?: TextBaseline,
    offset?: number,
  ): void;
  addText(str: string): void;
  build(): SkiaParagraph;
  pop(): void;
  pushStyle(text: object): void;
  /** Push a text style whose glyphs are drawn with `foreground` (a shader,
   *  a stroke, a filter) and whose runs are backed by `background`. */
  pushPaintStyle(text: object, foreground: SkiaPaint, background: SkiaPaint): void;
  delete(): void;
}

export interface SkiaTypefaceFontProvider {
  registerFont(bytes: ArrayBuffer | Uint8Array, family: string): void;
  /** Native opt-in OS family lookup. Missing families return false without mutation. */
  registerSystemFamily?(family: string, alias: string): boolean;
  delete(): void;
  countFamilies(): number;
}

export interface SkiaPathConstructorAndFactory {
  MakeFromOp(a: SkiaPath, b: SkiaPath, op: SkiaEnum): SkiaPath | null;
  MakeFromSVGString(str: string): SkiaPath | null;
}

/** SkParagraph's font collection: the provider a paragraph's families are
 *  found in, plus the typeface and shaping caches Skia keeps for it. One held
 *  across builds keeps those caches; a fresh one per build reshapes from
 *  scratch (~1 ms a paragraph, #1557). */
export interface SkiaFontCollection {
  setDefaultFontManager(fontManager: SkiaTypefaceFontProvider | null): void;
  /** Fall back past a style's families, as `MakeFromFontProvider` does. The
   *  native binding's provider carries its host's fallback policy (bundled
   *  faces only, or CoreText after them), which this leaves unchanged. */
  enableFontFallback(): void;
  delete(): void;
}

export interface SkiaFontCollectionFactory {
  Make(): SkiaFontCollection;
}

export interface SkiaColorFilterFactory {
  MakeBlend(color: InputColor, mode: BlendMode, colorSpace?: SkiaColorSpace): SkiaColorFilter;
  MakeCompose(outer: SkiaColorFilter, inner: SkiaColorFilter): SkiaColorFilter;
  MakeLuma(): SkiaColorFilter;
  MakeMatrix(cMatrix: InputColorMatrix): SkiaColorFilter;
}

export interface SkiaImageFilterFactory {
  MakeDropShadowOnly(
    dx: number,
    dy: number,
    sigmaX: number,
    sigmaY: number,
    color: Color,
    input: SkiaImageFilter | null,
  ): SkiaImageFilter;
  MakeBlur(
    sigmaX: number,
    sigmaY: number,
    mode: TileMode,
    input: SkiaImageFilter | null,
  ): SkiaImageFilter;
  MakeDropShadow(
    dx: number,
    dy: number,
    sigmaX: number,
    sigmaY: number,
    color: Color,
    input: SkiaImageFilter | null,
  ): SkiaImageFilter;
}

export interface SkiaMaskFilterFactory {
  MakeBlur(style: BlurStyle, sigma: number, respectCTM: boolean): SkiaMaskFilter;
}

export interface SkiaPathEffectFactory {
  MakeCorner(radius: number): SkiaPathEffect | null;
  MakeDash(intervals: number[], phase?: number): SkiaPathEffect;
}

export interface SkiaShaderFactory {
  MakeTwoPointConicalGradient(
    start: InputPoint,
    startRadius: number,
    end: InputPoint,
    endRadius: number,
    colors: InputFlexibleColorArray,
    pos: number[] | null,
    mode: TileMode,
  ): SkiaShader;
  MakeSweepGradient(
    cx: number,
    cy: number,
    colors: InputFlexibleColorArray,
    pos: number[] | null,
    mode: TileMode,
    localMatrix?: InputMatrix | null,
    flags?: number,
    startAngle?: number,
    endAngle?: number,
    colorSpace?: SkiaColorSpace,
  ): SkiaShader;
  MakeLinearGradient(
    start: InputPoint,
    end: InputPoint,
    colors: InputFlexibleColorArray,
    pos: number[] | null,
    mode: TileMode,
    localMatrix?: InputMatrix,
    flags?: number,
    colorSpace?: SkiaColorSpace,
  ): SkiaShader;
  MakeRadialGradient(
    center: InputPoint,
    radius: number,
    colors: InputFlexibleColorArray,
    pos: number[] | null,
    mode: TileMode,
    localMatrix?: InputMatrix,
    flags?: number,
    colorSpace?: SkiaColorSpace,
  ): SkiaShader;
}

export interface SkiaParagraphBuilderFactory {
  /** Admission before builder allocation; active operations must await retirement. */
  runAsync?<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T>;
  MakeFromFontProvider(style: object, fontSrc: SkiaTypefaceFontProvider): SkiaParagraphBuilder;
  /** A builder over a held collection, so its caches outlive the build. */
  MakeFromFontCollection(style: object, fonts: SkiaFontCollection): SkiaParagraphBuilder;
}

export interface SkiaTypefaceFontProviderFactory {
  Make(): SkiaTypefaceFontProvider;
}
