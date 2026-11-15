import { requiredValue as checkedInvariant } from "../required-value.ts";
import type { SkiaApi, SkiaCanvas, SkiaImage } from "./skia-api.ts";
import type { SkiaEffectMeshBackend, EffectMeshResource } from "./skia-effect-mesh.ts";

const vertex = `uniform float4 params[8];
Varyings main(const Attributes a) {
  Varyings v;
  v.position = a.seed.xy; v.uv = a.seed.zw * a.corner.x;
  v.invW = a.corner.x; v.span = float2(0); v.life = 0; v.point = float2(0);
  return v;
}`;
const fragment = `uniform float4 params[8]; uniform shader u_tex;
float2 main(const Varyings v, out half4 color) {
  color = u_tex.eval(v.uv / v.invW * params[1].xy) * half(params[1].z);
  color.rgb *= half(params[1].w);
  return v.position;
}`;

/** One compiled program per effect owner; each draw owns its buffer and image shader. */
export class SkiaTexturedMesh {
  #program: EffectMeshResource | null = null;
  constructor(
    readonly backend: SkiaEffectMeshBackend,
    readonly kit: SkiaApi,
  ) {}
  dispose(): void {
    const program = this.#program;
    this.#program = null;
    program?.delete();
  }
  /** Vertices are x,y,u,v,1/w,unused. */
  draw(
    canvas: SkiaCanvas,
    image: SkiaImage,
    vertices: Float32Array,
    width: number,
    height: number,
    alpha = 1,
    shade = 1,
  ): void {
    const { backend, kit } = this;
    const resources: Array<{ delete(): void }> = [];
    let failed = false;
    let failure: unknown;
    try {
      const program = (this.#program ??= backend.program(vertex, fragment));
      const buffer = backend.buffer(canvas, vertices);
      resources.push(buffer);
      const shader = image.makeShaderOptions(
        kit.TileMode.Clamp,
        kit.TileMode.Clamp,
        kit.FilterMode.Linear,
        kit.MipmapMode.None,
      );
      resources.push(shader);
      const params = new Float32Array(32);
      params.set([0, 1, width, height, image.width(), image.height(), alpha, shade]);
      backend.draw(canvas, program, buffer, params, shader, null, false);
    } catch (error) {
      failed = true;
      failure = error;
    }
    const errors: unknown[] = [];
    for (const resource of resources.reverse()) {
      try {
        resource.delete();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length)
      throw new AggregateError(
        failed ? [failure, ...errors] : errors,
        "Mesh draw and cleanup failed",
      );
    if (failed) throw failure;
  }
}

/** Expand a regular grid of screen positions into textured triangles. */
export function texturedGrid(positions: Float32Array, cols: number, rows: number): Float32Array {
  const vertices = new Float32Array(cols * rows * 36);
  let i = 0;
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      for (const [dx, dy] of [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 0],
        [1, 1],
        [0, 1],
      ]) {
        const col = x + checkedInvariant(dx, "required dx"),
          row = y + checkedInvariant(dy, "required dy");
        const j = (row * (cols + 1) + col) * 2;
        vertices.set(
          [
            checkedInvariant(positions[j], "required positions[j]"),
            checkedInvariant(positions[j + 1], "required positions[j + 1]"),
            col / cols,
            row / rows,
            1,
            0,
          ],
          i,
        );
        i += 6;
      }
    }
  return vertices;
}
