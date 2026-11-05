// Geometry values shared by renderer protocols and native frame hosts.

/** A rectangle in pixels: its left and top, its width and height. */
export interface Rect {
  /** The left edge, in pixels. */
  readonly left: number;
  /** The top edge, in pixels. */
  readonly top: number;
  /** The right edge, in pixels. */
  readonly right: number;
  /** The bottom edge, in pixels. */
  readonly bottom: number;
  /** The width, in pixels. */
  readonly width: number;
  /** The height, in pixels. */
  readonly height: number;
}
