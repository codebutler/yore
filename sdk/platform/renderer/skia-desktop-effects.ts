import { requiredValue as checkedInvariant } from "../required-value.ts";
import { animationDuration } from "./animation-duration.ts";
import type { DesktopEffectsHost } from "./desktop-effects.ts";
import { FULL_DAMAGE, NO_DAMAGE, type OutputDamage } from "./output-damage.ts";
import type { SkiaApi, SkiaCanvas, SkiaImage } from "./skia-api.ts";
import type { SkiaEffectMeshBackend } from "./skia-effect-mesh.ts";
import { SkiaTexturedMesh } from "./skia-textured-mesh.ts";
import { BASE_DURATION, easeInOut, faceClip } from "./window-effects-cube-model.ts";
interface Cube {
  steps: number;
  duration: number;
  advance: () => void;
  faces: Array<{ image: SkiaImage; phi: number }>;
  start: number | null;
  width: number;
  height: number;
  resolve: (played: boolean) => void;
}
export class SkiaDesktopEffects implements DesktopEffectsHost {
  #cube: Cube | null = null;
  #disposed = false;
  /** The cube ended after the last frame drew it. Cleared by `paint`. */
  #settled = false;
  readonly #mesh: SkiaTexturedMesh;
  constructor(
    readonly kit: SkiaApi,
    readonly backend: SkiaEffectMeshBackend,
    readonly invalidate: () => void,
    readonly now: () => number,
    readonly reducedMotion: () => boolean,
  ) {
    this.#mesh = new SkiaTexturedMesh(backend, kit);
  }
  enabled = (): boolean => !this.#disposed && (this.backend.available?.() ?? true);
  warm = (): void => {};
  get animating(): boolean {
    return this.#cube !== null;
  }
  /** What the cube changes on the output in the coming frame: all of it
   *  while it is queued or turning (it draws over the whole desktop) and on
   *  the frame after it ends; otherwise nothing. Reading it does not
   *  consume it. */
  outputDamage(): OutputDamage {
    return this.#cube !== null || this.#settled ? FULL_DAMAGE : NO_DAMAGE;
  }
  cube = (steps: number, advance: () => void): Promise<boolean> => {
    if (this.#disposed || this.#cube || !this.enabled()) return Promise.resolve(false);
    if (!Number.isInteger(steps) || !steps || Math.abs(steps) > 2)
      throw new Error("Invalid cube turn");
    return new Promise((resolve) => {
      this.#cube = {
        steps,
        duration: this.reducedMotion() ? 0 : animationDuration(BASE_DURATION) * Math.abs(steps),
        advance,
        resolve,
        faces: [],
        start: null,
        width: 0,
        height: 0,
      };
      this.invalidate();
    });
  };
  paint(
    canvas: SkiaCanvas,
    capture: () => SkiaImage,
    width: number,
    height: number,
    scale: number,
  ): void {
    this.#settled = false;
    const cube = this.#cube;
    if (!cube) return;
    // The surface lost its meshes mid-turn (#2250): the turn ends unplayed,
    // so policy goes straight to the target desktop, and this frame shows
    // the roots the renderer just composed.
    if (!this.enabled()) {
      this.#finish(false);
      return;
    }
    if (!cube.width) {
      cube.width = width;
      cube.height = height;
    }
    if (cube.start === null) {
      cube.faces.push({
        image: capture(),
        phi: (cube.faces.length * Math.sign(cube.steps) * Math.PI) / 2,
      });
      if (cube.faces.length <= Math.abs(cube.steps)) cube.advance();
      else cube.start = this.now();
      if (this.#cube !== cube) return;
    }
    const duration = cube.duration;
    const progress =
      cube.start === null
        ? 0
        : duration === 0
          ? 1
          : Math.min(1, (this.now() - cube.start) / duration);
    const angle = (-Math.PI / 2) * cube.steps * easeInOut(progress);
    canvas.clear(this.kit.Color(13, 15, 23));
    canvas.save();
    canvas.scale(scale, scale);
    try {
      const visible = cube.faces
        .map((face) => ({ ...face, front: Math.cos(angle + face.phi) }))
        .filter((face) => face.front > 0.001)
        .sort((a, b) => a.front - b.front);
      for (const face of visible) {
        const clip = faceClip(face.phi, angle, width, height);
        const uv = [0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1];
        const vertices = new Float32Array(36);
        for (let i = 0; i < 6; i++) {
          const w = checkedInvariant(clip[i * 3 + 2], "required clip[i * 3 + 2]");
          vertices.set(
            [
              ((checkedInvariant(clip[i * 3], "required clip[i * 3]") / w + 1) * width) / 2,
              ((1 - checkedInvariant(clip[i * 3 + 1], "required clip[i * 3 + 1]") / w) * height) /
                2,
              checkedInvariant(uv[i * 2], "required uv[i * 2]"),
              checkedInvariant(uv[i * 2 + 1], "required uv[i * 2 + 1]"),
              1 / w,
              0,
            ],
            i * 6,
          );
        }
        this.#mesh.draw(canvas, face.image, vertices, width, height, 1, 0.55 + 0.45 * face.front);
      }
    } finally {
      canvas.restore();
    }
    if (progress === 1) this.#finish(true);
  }
  #finish(played: boolean): void {
    const cube = this.#cube;
    this.#cube = null;
    if (!cube) return;
    this.#settled = true;
    const errors: unknown[] = [];
    for (const face of cube.faces)
      try {
        face.image.delete();
      } catch (error) {
        errors.push(error);
      }
    cube.resolve(played);
    this.invalidate();
    if (errors.length) throw new AggregateError(errors, "Cube teardown failed");
  }
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    try {
      this.#finish(false);
    } finally {
      this.#mesh.dispose();
    }
  }
}
