// Concrete color values shared by renderer protocols and native drawing.

export interface RgbColor {
  /** Red, green and blue, each from 0 to 255. */
  readonly rgb: readonly [number, number, number];
  /** How opaque, from 0 to 1. */
  readonly opacity: number;
}
