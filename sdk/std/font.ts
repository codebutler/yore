// A font as one immutable value: one of the desktop's faces, a pixel size and
// three styles. The font dialog answers one (sdk/system/dialog.ts fontDialog),
// Wrench's controls and printer lines carry one; Wren's Font is generated
// from this class (sdk/wren/generated/std/font/).

/**
 * A font as one immutable value: face, size in pixels, and three styles.
 *
 * Immutable, so `x.font.withBold(true)` can never be mistaken for changing
 * x's font in place: assign the copy back. `name` is one of the desktop's
 * faces: "" (the default), "display", "code", "classic-mono", "serif",
 * "workbench", "technical", "chat" or "handwriting"; any other face is an
 * error. The size is kept between 6 and 96 pixels.
 *
 * @example
 * ```wren
 * import "std/font" for Font
 * var f = Font.new("serif", 18)
 * f = f.withBold(true).withSize(24)
 * System.print(f) //> serif 24px bold
 * ```
 *
 * @wren-service
 * @wren-thread vm
 */

import { FONT_FAMILIES } from "./font/families.ts";

/** The size a font gets when it is given none it can use. */
const DEFAULT_FONT_SIZE = 14;

// Constructor inputs may originate in a foreign value; retain the existing
// numeric coercion and accept only the literal true for style flags.
function fontPixelSize(value: unknown): number {
  return Math.round(Number(value));
}

function fontFlag(value: unknown): boolean {
  return value === true;
}

/**
 * A font as one immutable value: face, size in pixels, and three styles.
 *
 * @wren-value
 */
export class Font {
  /** The face: "" for the default, or one of the desktop's faces. */
  readonly name: string;
  /** The size in pixels, 6 to 96. */
  readonly size: number;
  /** true when the text is bold. */
  readonly bold: boolean;
  /** true when the text is italic. */
  readonly italic: boolean;
  /** true when the text is underlined. */
  readonly underline: boolean;

  /**
   * A Font in face name at size pixels, with the styles given (none by default).
   *
   * @example
   * ```wren
   * import "std/font" for Font
   * System.print(Font.new("code", 12, true, false, false)) //> code 12px bold
   * System.print(Font.new("serif", 400).size) //> 96
   * ```
   */
  constructor(name: string, size: number, bold = false, italic = false, underline = false) {
    const px = fontPixelSize(size);
    if (!FONT_FAMILIES.some((f) => f.value === name))
      throw new Error(
        `Font: "${name}" is not a face; the faces are ${FONT_FAMILIES.map((f) => JSON.stringify(f.value)).join(", ")}.`,
      );
    this.name = name;
    this.size = Number.isFinite(px) ? Math.max(6, Math.min(96, px)) : DEFAULT_FONT_SIZE;
    this.bold = fontFlag(bold);
    this.italic = fontFlag(italic);
    this.underline = fontFlag(underline);
  }

  /** A copy in face name. */
  withName(name: string): Font {
    return new Font(name, this.size, this.bold, this.italic, this.underline);
  }
  /** A copy at size pixels. */
  withSize(size: number): Font {
    return new Font(this.name, size, this.bold, this.italic, this.underline);
  }
  /** A copy, bold or not. */
  withBold(bold: boolean): Font {
    return new Font(this.name, this.size, bold, this.italic, this.underline);
  }
  /** A copy, italic or not. */
  withItalic(italic: boolean): Font {
    return new Font(this.name, this.size, this.bold, italic, this.underline);
  }
  /** A copy, underlined or not. */
  withUnderline(underline: boolean): Font {
    return new Font(this.name, this.size, this.bold, this.italic, underline);
  }
  /**
   * The desktop's default font: the window's face at 14 pixels.
   *
   * @example
   * ```wren
   * import "std/font" for Font
   * System.print(Font.default()) //> default 14px
   * ```
   */
  static default(): Font {
    return new Font("", DEFAULT_FONT_SIZE);
  }

  /** Whether other has the same face, size and styles (what `==` asks). */
  equals(other: Font): boolean {
    return (
      other.name === this.name &&
      other.size === this.size &&
      other.bold === this.bold &&
      other.italic === this.italic &&
      other.underline === this.underline
    );
  }

  /**
   * The font a `toString()` text names ("serif 18px bold"; "default" is
   * the default face), or null when the text is not one.
   *
   * @example
   * ```wren
   * import "std/font" for Font
   * System.print(Font.parse("code 12px italic").italic) //> true
   * System.print(Font.parse("nope 3")) //> null
   * ```
   */
  static parse(text: string): Font | null {
    const m = /^\s*(\S+)\s+(\d+)px((?:\s+(?:bold|italic|underline))*)\s*$/.exec(text);
    if (!m) return null;
    const rawName = m[1];
    const rawSize = m[2];
    const rawStyles = m[3];
    if (rawName === undefined || rawSize === undefined || rawStyles === undefined) return null;
    const name = rawName === "default" ? "" : rawName;
    if (!FONT_FAMILIES.some((f) => f.value === name)) return null;
    const styles = new Set(rawStyles.trim().split(/\s+/));
    return new Font(
      name,
      Number(rawSize),
      styles.has("bold"),
      styles.has("italic"),
      styles.has("underline"),
    );
  }

  /** The face, the size and the styles that are on ("serif 18px bold"). */
  toString(): string {
    const styles = `${this.bold ? " bold" : ""}${this.italic ? " italic" : ""}${this.underline ? " underline" : ""}`;
    return `${this.name || "default"} ${String(this.size)}px${styles}`;
  }
}
