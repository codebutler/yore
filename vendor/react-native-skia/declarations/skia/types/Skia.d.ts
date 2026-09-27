import type { ImageFilterFactory } from "./ImageFilter/index.js";
import type { PathFactory, PathBuilderFactory } from "./Path/index.js";
import type { ColorFilterFactory } from "./ColorFilter/index.js";
import type { SkFont, FontMgrFactory } from "./Font/index.js";
import type { SkTypeface, TypefaceFactory } from "./Typeface/index.js";
import type { ImageFactory } from "./Image/index.js";
import type { MaskFilterFactory } from "./MaskFilter.js";
import type { SkPaint } from "./Paint/index.js";
import type { SkHostRect, SkRect } from "./Rect.js";
import type { SkRRect } from "./RRect.js";
import type { RuntimeEffectFactory, SkRuntimeEffect, SkRuntimeShaderBuilder } from "./RuntimeEffect/index.js";
import type { ShaderFactory } from "./Shader/index.js";
import type { SkMatrix } from "./Matrix.js";
import type { PathEffectFactory } from "./PathEffect.js";
import type { SkPoint } from "./Point.js";
import type { SkVertices, VertexMode } from "./Vertices/Vertices.js";
import type { DataFactory } from "./Data/index.js";
import type { SVGFactory } from "./SVG/index.js";
import type { TextBlobFactory } from "./TextBlob.js";
import type { SurfaceFactory } from "./Surface/index.js";
import type { SkRSXform } from "./RSXform.js";
import type { SkPath } from "./Path/Path.js";
import type { SkContourMeasureIter } from "./ContourMeasure.js";
import type { PictureFactory, SkPictureRecorder } from "./Picture/index.js";
import type { Color, SkColor } from "./Color.js";
import type { TypefaceFontProviderFactory } from "./Paragraph/TypefaceFontProviderFactory.js";
import type { AnimatedImageFactory } from "./AnimatedImage/index.js";
import type { ParagraphBuilderFactory } from "./Paragraph/ParagraphBuilder.js";
import type { Video } from "./Video/index.js";
import type { NativeBufferFactory } from "./NativeBuffer/index.js";
import type { JsiRecorder } from "./Recorder.js";
import type { SkottieFactory } from "./Skottie.js";
/**
 * Declares the interface for the native Skia API
 */
export interface Skia {
    Point: (x: number, y: number) => SkPoint;
    XYWHRect: (x: number, y: number, width: number, height: number) => SkHostRect;
    RuntimeShaderBuilder: (rt: SkRuntimeEffect) => SkRuntimeShaderBuilder;
    RRectXY: (rect: SkRect, rx: number, ry: number) => SkRRect;
    RSXform: (scos: number, ssin: number, tx: number, ty: number) => SkRSXform;
    RSXformFromRadians: (scale: number, radians: number, tx: number, ty: number, px: number, py: number) => SkRSXform;
    Color: (color: Color) => SkColor;
    ContourMeasureIter: (path: SkPath, forceClosed: boolean, resScale: number) => SkContourMeasureIter;
    Paint: () => SkPaint;
    PictureRecorder: () => SkPictureRecorder;
    Picture: PictureFactory;
    Path: PathFactory;
    PathBuilder: PathBuilderFactory;
    Matrix: (matrix?: readonly number[]) => SkMatrix;
    ColorFilter: ColorFilterFactory;
    Font: (typeface?: SkTypeface, size?: number) => SkFont;
    Typeface: TypefaceFactory;
    TypefaceFontProvider: TypefaceFontProviderFactory;
    FontMgr: FontMgrFactory;
    MaskFilter: MaskFilterFactory;
    RuntimeEffect: RuntimeEffectFactory;
    ImageFilter: ImageFilterFactory;
    Shader: ShaderFactory;
    PathEffect: PathEffectFactory;
    /**
     * Returns an Vertices based on the given positions and optional parameters.
     * See SkVertices.h (especially the Builder) for more details.
     * @param mode
     * @param positions
     * @param textureCoordinates
     * @param colors - either a list of int colors or a flattened color array.
     * @param indices
     * @param isVolatile
     */
    MakeVertices(mode: VertexMode, positions: SkPoint[], textureCoordinates?: SkPoint[] | null, colors?: SkColor[], indices?: number[] | null, isVolatile?: boolean): SkVertices;
    Data: DataFactory;
    Image: ImageFactory;
    AnimatedImage: AnimatedImageFactory;
    SVG: SVGFactory;
    TextBlob: TextBlobFactory;
    Surface: SurfaceFactory;
    ParagraphBuilder: ParagraphBuilderFactory;
    Skottie: SkottieFactory;
    Video: (url: string) => Promise<Video> | Video;
    NativeBuffer: NativeBufferFactory;
    Recorder(): JsiRecorder;
    /**
     * Raw WGPUDevice pointer of Skia's Graphite device, as a BigInt. Pass it to
     * react-native-webgpu's importDevice() to get a GPUDevice sharing Skia's
     * device (zero-copy interop). Only available on Graphite builds; throws
     * otherwise.
     */
    getNativeDevice(): bigint;
}
