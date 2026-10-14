import type { SkiaCanvas, SkiaShader } from "./skia-api.ts";

export interface EffectMeshResource {
  delete(): void;
}
/** Private GPU mesh capability, separate from the CanvasKit-shaped drawing API.
 * Six floats per vertex: seed.xyzw, corner.xy. Programs share eight float4
 * parameter slots and named image/noise shader children. No pixel readback. */
export interface SkiaEffectMeshBackend {
  /** False while the frame target cannot draw meshes (a CPU surface): effects
   * then report themselves unavailable instead of drawing nothing. Absent means
   * always available. */
  available?(): boolean;
  program(vertex: string, fragment: string): EffectMeshResource;
  buffer(canvas: SkiaCanvas, vertices: Float32Array): EffectMeshResource;
  draw(
    canvas: SkiaCanvas,
    program: EffectMeshResource,
    buffer: EffectMeshResource,
    parameters: Float32Array,
    image: SkiaShader | null,
    noise: SkiaShader | null,
    additive: boolean,
  ): void;
}
