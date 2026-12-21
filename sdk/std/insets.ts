// Space on four sides as one immutable value: a widget's padding or margin.
// Wrench's Padding and Margin rows carry one, written the way CSS writes
// them ("12 14" is 12 above and below, 14 left and right); Wren's Insets is
// generated from this class (sdk/wren/generated/std/insets/).

/**
 * Space on four sides, in pixels: top, right, bottom and left.
 *
 * Immutable: `withTop` and the others return a copy. Its text is the CSS
 * shorthand, one to four numbers ("8", "12 14", "12 14 10", "12 14 10 6"),
 * so a designer row can show and take it as one field.
 *
 * @example
 * ```wren
 * import "std/insets" for Insets
 * var pad = Insets.parse("12 14")
 * System.print(pad.left) //> 14
 * System.print(pad.withBottom(20)) //> 12 14 20
 * ```
 *
 * @wren-service
 * @wren-thread vm
 */

/** A side's pixels: a finite number, rounded, never below zero. */
function side(value: unknown): number {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Space on four sides, in pixels.
 *
 * @wren-value
 */
export class Insets {
  /** The space above, in pixels. */
  readonly top: number;
  /** The space on the right, in pixels. */
  readonly right: number;
  /** The space below, in pixels. */
  readonly bottom: number;
  /** The space on the left, in pixels. */
  readonly left: number;

  /**
   * Insets of top, right, bottom and left pixels (each rounded, at least 0).
   *
   * @example
   * ```wren
   * import "std/insets" for Insets
   * System.print(Insets.new(1, 2, 3, 4)) //> 1 2 3 4
   * ```
   */
  constructor(top: number, right: number, bottom: number, left: number) {
    this.top = side(top);
    this.right = side(right);
    this.bottom = side(bottom);
    this.left = side(left);
  }

  /**
   * The same space on every side.
   *
   * @example
   * ```wren
   * import "std/insets" for Insets
   * System.print(Insets.all(6)) //> 6
   * ```
   */
  static all(value: number): Insets {
    return new Insets(value, value, value, value);
  }

  /**
   * Vertical space above and below, horizontal space left and right.
   *
   * @example
   * ```wren
   * import "std/insets" for Insets
   * System.print(Insets.symmetric(2, 8)) //> 2 8
   * ```
   */
  static symmetric(vertical: number, horizontal: number): Insets {
    return new Insets(vertical, horizontal, vertical, horizontal);
  }

  /** A copy with top pixels above. */
  withTop(top: number): Insets {
    return new Insets(top, this.right, this.bottom, this.left);
  }
  /** A copy with right pixels on the right. */
  withRight(right: number): Insets {
    return new Insets(this.top, right, this.bottom, this.left);
  }
  /** A copy with bottom pixels below. */
  withBottom(bottom: number): Insets {
    return new Insets(this.top, this.right, bottom, this.left);
  }
  /** A copy with left pixels on the left. */
  withLeft(left: number): Insets {
    return new Insets(this.top, this.right, this.bottom, left);
  }

  /** Whether other has the same four sides (what `==` asks). */
  equals(other: Insets): boolean {
    return (
      other.top === this.top &&
      other.right === this.right &&
      other.bottom === this.bottom &&
      other.left === this.left
    );
  }

  /**
   * The insets a CSS-style text names (one to four numbers, top first and
   * clockwise), or null when the text is not one.
   *
   * @example
   * ```wren
   * import "std/insets" for Insets
   * System.print(Insets.parse("12 14 10").bottom) //> 10
   * System.print(Insets.parse("wide")) //> null
   * ```
   */
  static parse(text: string): Insets | null {
    const parts = text.trim().split(/\s+/).filter(Boolean);
    if (parts.length < 1 || parts.length > 4) return null;
    if (!parts.every((p) => /^\d+(?:\.\d+)?(?:px)?$/.test(p))) return null;
    const [t = 0, r = t, b = t, l = r] = parts.map((p) => Number.parseFloat(p));
    return new Insets(t, r, b, l);
  }

  /** The shortest CSS-style text for these sides ("12 14", "6"). */
  toString(): string {
    const { top: t, right: r, bottom: b, left: l } = this;
    if (r !== l) return `${String(t)} ${String(r)} ${String(b)} ${String(l)}`;
    if (t !== b) return `${String(t)} ${String(r)} ${String(b)}`;
    if (t !== r) return `${String(t)} ${String(r)}`;
    return String(t);
  }
}
