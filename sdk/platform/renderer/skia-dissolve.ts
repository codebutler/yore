import { requiredValue as checkedInvariant } from "../required-value.ts";
import type { SkiaApi, SkiaCanvas, SkiaImage, SkiaShader } from "./skia-api.ts";
import type { EffectMeshResource, SkiaEffectMeshBackend } from "./skia-effect-mesh.ts";
import { dissolveMeshPrograms, effectParticleVertices } from "./skia-effect-programs.ts";
import {
  dissolveOrigin,
  gridCells,
  gridSeeds,
  noiseField,
  NOISE_SIZE,
  randomSeeds,
  type DissolveStyle,
  type RectLike,
} from "./window-effects-dissolve-model.ts";

/** Owns GPU programs and immutable seed buffers for one captured window.
 * The caller owns the image and supplies its logical placement each frame. */
export class SkiaDissolve {
  readonly #resources: Array<{ delete(): void }> = [];
  readonly #parameters = new Float32Array(32);
  readonly #image: SkiaShader;
  #noise: SkiaShader | null = null;
  #quad: { program: EffectMeshResource; buffer: EffectMeshResource } | null = null;
  #particles: { program: EffectMeshResource; buffer: EffectMeshResource } | null = null;
  #disposed = false;

  constructor(
    readonly backend: SkiaEffectMeshBackend,
    readonly style: DissolveStyle,
    kit: SkiaApi,
    canvas: SkiaCanvas,
    image: SkiaImage,
    rect: RectLike,
    origin?: RectLike | null,
  ) {
    const own = <T extends { delete(): void }>(resource: T): T => {
      this.#resources.push(resource);
      return resource;
    };
    try {
      this.#image = own(
        image.makeShaderOptions(
          kit.TileMode.Clamp,
          kit.TileMode.Clamp,
          kit.FilterMode.Linear,
          kit.MipmapMode.None,
        ),
      );
      const programs = dissolveMeshPrograms(style);
      if (programs.quad)
        this.#quad = {
          program: own(backend.program(programs.quad.vertex, programs.quad.fragment)),
          buffer: own(backend.buffer(canvas, effectParticleVertices(new Float32Array(4)))),
        };
      let cellPx = [0, 0];
      if (programs.particles) {
        let seeds: Float32Array;
        if (style.grid) {
          const { cols, rows } = gridCells(rect, style.grid);
          seeds = gridSeeds(rect, cols, rows);
          cellPx = [rect.width / cols, rect.height / rows];
        } else seeds = randomSeeds(style.particles);
        this.#particles = {
          program: own(backend.program(programs.particles.vertex, programs.particles.fragment)),
          buffer: own(backend.buffer(canvas, effectParticleVertices(seeds))),
        };
      }
      if (style.quadFrag?.includes("u_noise")) {
        const field = noiseField();
        const bytes = new Uint8Array(NOISE_SIZE * NOISE_SIZE * 4);
        for (let y = 0; y < NOISE_SIZE; y++)
          for (let x = 0; x < NOISE_SIZE; x++) {
            const i = (y * NOISE_SIZE + x) * 4;
            bytes[i] = bytes[i + 1] = bytes[i + 2] = Math.round(field(x, y) * 255);
            bytes[i + 3] = 255;
          }
        const tile = kit.MakeImage(
          {
            width: NOISE_SIZE,
            height: NOISE_SIZE,
            alphaType: kit.AlphaType.Unpremul,
            colorType: kit.ColorType.RGBA_8888,
            colorSpace: kit.ColorSpace.SRGB,
          },
          bytes,
          NOISE_SIZE * 4,
        );
        if (!tile) throw new Error("Effect noise allocation failed");
        try {
          this.#noise = own(
            tile.makeShaderOptions(
              kit.TileMode.Repeat,
              kit.TileMode.Repeat,
              kit.FilterMode.Linear,
              kit.MipmapMode.None,
            ),
          );
        } finally {
          tile.delete();
        }
      }
      const front = dissolveOrigin(rect, origin);
      this.#parameters.set([front ? 1 : 0, front?.u ?? 0, front?.v ?? 0, front?.near ?? 0], 8);
      this.#parameters.set(
        [front?.far ?? 1, ...style.sweep, checkedInvariant(cellPx[0], "required cellPx[0]")],
        12,
      );
      this.#parameters.set(
        [checkedInvariant(cellPx[1], "required cellPx[1]"), rect.width / 190, rect.height / 190, 1],
        16,
      );
      this.#parameters.set(
        [image.width(), image.height(), style.tilt?.degrees ?? 0, style.tilt?.perspective ?? 1200],
        20,
      );
    } catch (error) {
      try {
        this.dispose();
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], "Effect allocation and rollback failed");
      }
      throw error;
    }
  }

  draw(
    canvas: SkiaCanvas,
    rect: RectLike,
    progress: number,
    width: number,
    height: number,
    scale: number,
  ): void {
    if (this.#disposed) throw new Error("Effect is disposed");
    this.#parameters.set([progress, scale, width, height], 0);
    this.#parameters.set([rect.left, rect.top, rect.width, rect.height], 4);
    for (const [pass, additive] of [
      [this.#quad, false],
      [this.#particles, this.style.particleBlend === "additive"],
    ] as const) {
      if (pass)
        this.backend.draw(
          canvas,
          pass.program,
          pass.buffer,
          this.#parameters,
          this.#image,
          this.#noise,
          additive,
        );
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const errors: unknown[] = [];
    for (const resource of this.#resources.splice(0).reverse()) {
      try {
        resource.delete();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "Effect resource teardown failed");
  }
}
