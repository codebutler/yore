// A colour as one immutable value: a theme token, a fixed hex, or an adaptive
// light/dark pair. The toolkit's ColorPicker answers one, document apps and
// Wrench persist one, and the renderer paints one (`colorPaint` in
// sdk/gui/internal/widgets/widget.ts). Wren's Color is generated from this
// class (sdk/wren/generated/std/color/), so TypeScript and Wren share one API.
//
// A theme colour is never frozen to the hex it paints today. `Color.accent`
// is the accent the user has chosen in Settings, in whichever of light and
// dark mode the desktop is in when it is painted. An adaptive pair likewise
// picks its half at paint time. Only a format that cannot carry a token
// (a PNG, an exported HTML file) resolves one to a hex.
//
// Headless and dependency-free: it imports cleanly under `bun test`.

/**
 * A colour: a theme colour that follows the desktop, a fixed "#rrggbb", or a
 * pair that differs in light and dark mode.
 *
 * A theme colour (`Color.accent`, `Color.foreground`, …) is painted in the
 * accent the user chose and the current light or dark mode, every time it is
 * painted, so it never goes stale. `Color.hex` is the same in both modes;
 * `Color.adaptive` has one hex for each; `withOpacity` makes any of them
 * translucent. `Color.parse` reads the text form `toString` writes:
 * `accent`, `#336699`, `#336699/#88aadd`, `accent@0.12`.
 *
 * @example
 * ```wren
 * import "std/color" for Color
 * System.print(Color.accent) //> accent
 * System.print(Color.hex("#369")) //> #336699
 * System.print(Color.adaptive("#336699", "#88aadd")) //> #336699/#88aadd
 * System.print(Color.parse("danger").isTheme) //> true
 * ```
 *
 * @example
 * ```ts
 * import { Color } from "../../sdk/std/color.ts";
 * const border = Color.accent; // follows the user's accent and dark mode
 * const brand = Color.adaptive("#336699", "#88aadd");
 * const saved = brand.toString(); // "#336699/#88aadd": store the text
 * const restored = Color.parse(saved) ?? border;
 * ```
 *
 * @wren-service Color
 * @wren-thread vm
 */

/** A theme palette token a colour can follow. */
export type ColorToken =
  | "accent"
  | "foreground"
  | "background"
  | "window"
  | "button"
  | "input"
  | "success"
  | "warning"
  | "danger"
  | "share";

/** The light or dark half of the desktop's appearance. */
export type ColorMode = "light" | "dark";

const TOKENS: readonly ColorToken[] = [
  "accent",
  "foreground",
  "background",
  "window",
  "button",
  "input",
  "success",
  "warning",
  "danger",
  "share",
];

/**
 * The canonical lowercase "#rrggbb" for "#rgb", "#rrggbb" or either without
 * the hash, or null when the text is not a hex colour.
 *
 * @example
 * ```wren
 * import "std/color" for Color
 * System.print(Color.normalizeHex("F00")) //> #ff0000
 * System.print(Color.normalizeHex("red")) //> null
 * ```
 *
 * @example
 * ```ts
 * import { normalizeHex } from "../../sdk/std/color.ts";
 * normalizeHex("F00"); // "#ff0000"
 * normalizeHex("red"); // null
 * ```
 */
export function normalizeHex(input: string): string | null {
  const text = input.trim().toLowerCase();
  const body = text.startsWith("#") ? text.slice(1) : text;
  if (!/^(?:[0-9a-f]{3}|[0-9a-f]{6})$/.test(body)) return null;
  const full =
    body.length === 3
      ? body
          .split("")
          .map((digit) => digit + digit)
          .join("")
      : body;
  return `#${full}`;
}

function isToken(value: string): value is ColorToken {
  return (TOKENS as readonly string[]).includes(value);
}

// Preserve text coercion at the foreign-value boundary before colour validation.
function colorInputText(value: unknown): string {
  return String(value);
}

function requireHex(value: string, what: string): string {
  const hex = normalizeHex(colorInputText(value));
  if (!hex) throw new Error(`Color: ${what} "${value}" is not a #rrggbb colour.`);
  return hex;
}

function byte(value: unknown, what: string): string {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) throw new Error(`Color.rgb: ${what} must be a number.`);
  return Math.max(0, Math.min(255, n)).toString(16).padStart(2, "0");
}

let make: (token: string, light: string, dark: string, opacity?: number) => Color;

function unit(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error("Color: opacity must be a number from 0 to 1.");
  return Math.max(0, Math.min(1, n));
}

/**
 * A colour: a theme colour, a fixed hex, or a light/dark pair.
 *
 * @wren-value
 */
export class Color {
  /** The theme colour this colour follows ("accent", …), or "" for a fixed or adaptive colour. */
  readonly token: string;
  /** The hex painted in light mode ("" for a theme colour). */
  readonly light: string;
  /** The hex painted in dark mode ("" for a theme colour; the same as light for a fixed colour). */
  readonly dark: string;
  /** true when this colour follows a theme colour. */
  readonly isTheme: boolean;
  /** true when this colour has a different hex in dark mode. */
  readonly isAdaptive: boolean;
  /** How opaque the colour is, from 0 (invisible) to 1 (solid, the default). */
  readonly opacity: number;

  static {
    make = (token, light, dark, opacity = 1) => new Color(token, light, dark, opacity);
  }

  private constructor(token: string, light: string, dark: string, opacity: number) {
    this.token = token;
    this.light = light;
    this.dark = dark;
    this.isTheme = token !== "";
    this.isAdaptive = token === "" && light !== dark;
    this.opacity = opacity;
  }

  /** The names of the theme colours, in the order pickers offer them. */
  static get tokens(): string[] {
    return [...TOKENS];
  }

  /** The desktop's accent colour. */
  static get accent(): Color {
    return Color.theme("accent");
  }
  /** The desktop's text colour. */
  static get foreground(): Color {
    return Color.theme("foreground");
  }
  /** The desktop's background colour. */
  static get background(): Color {
    return Color.theme("background");
  }
  /** The desktop's window colour. */
  static get window(): Color {
    return Color.theme("window");
  }
  /** The desktop's button face colour. */
  static get button(): Color {
    return Color.theme("button");
  }
  /** The desktop's text-field colour. */
  static get input(): Color {
    return Color.theme("input");
  }
  /** The desktop's colour for success. */
  static get success(): Color {
    return Color.theme("success");
  }
  /** The desktop's colour for warnings. */
  static get warning(): Color {
    return Color.theme("warning");
  }
  /** The desktop's colour for errors and destructive actions. */
  static get danger(): Color {
    return Color.theme("danger");
  }
  /** The desktop's colour for shared things. */
  static get share(): Color {
    return Color.theme("share");
  }

  /** No colour at all: black at opacity 0. */
  static get transparent(): Color {
    return make("", "#000000", "#000000", 0);
  }

  /** Black, #000000. */
  static get black(): Color {
    return Color.hex("#000000");
  }
  /** White, #ffffff. */
  static get white(): Color {
    return Color.hex("#ffffff");
  }
  /** Gray, #808080. */
  static get gray(): Color {
    return Color.hex("#808080");
  }
  /** Silver, #c0c0c0. */
  static get silver(): Color {
    return Color.hex("#c0c0c0");
  }
  /** Red, #ff0000. */
  static get red(): Color {
    return Color.hex("#ff0000");
  }
  /** Maroon, #800000. */
  static get maroon(): Color {
    return Color.hex("#800000");
  }
  /** Yellow, #ffff00. */
  static get yellow(): Color {
    return Color.hex("#ffff00");
  }
  /** Olive, #808000. */
  static get olive(): Color {
    return Color.hex("#808000");
  }
  /** Green, #00ff00. */
  static get green(): Color {
    return Color.hex("#00ff00");
  }
  /** Teal, #008080. */
  static get teal(): Color {
    return Color.hex("#008080");
  }
  /** Cyan, #00ffff. */
  static get cyan(): Color {
    return Color.hex("#00ffff");
  }
  /** Blue, #0000ff. */
  static get blue(): Color {
    return Color.hex("#0000ff");
  }
  /** Navy, #000080. */
  static get navy(): Color {
    return Color.hex("#000080");
  }
  /** Magenta, #ff00ff. */
  static get magenta(): Color {
    return Color.hex("#ff00ff");
  }
  /** Purple, #800080. */
  static get purple(): Color {
    return Color.hex("#800080");
  }
  /** Orange, #ffa500. */
  static get orange(): Color {
    return Color.hex("#ffa500");
  }

  /**
   * The theme colour named token ("accent", "foreground", …); any other name is an error.
   *
   * @example
   * ```wren
   * import "std/color" for Color
   * System.print(Color.theme("warning")) //> warning
   * ```
   */
  static theme(token: string): Color {
    if (!isToken(token))
      throw new Error(
        `Color: "${token}" is not a theme colour; the theme colours are ${TOKENS.join(", ")}.`,
      );
    return make(token, "", "");
  }

  /**
   * A fixed colour, the same in light and dark mode, from "#rrggbb" or "#rgb".
   *
   * @example
   * ```ts
   * import { Color } from "../../sdk/std/color.ts";
   * Color.hex("#369").toString(); // "#336699"
   * ```
   */
  static hex(value: string): Color {
    const hex = requireHex(value, "hex");
    return make("", hex, hex);
  }

  /**
   * A fixed colour from red, green and blue, each 0 to 255.
   *
   * @example
   * ```wren
   * import "std/color" for Color
   * System.print(Color.rgb(255, 128.4, -3)) //> #ff8000
   * ```
   */
  static rgb(red: number, green: number, blue: number): Color {
    const hex = `#${byte(red, "red")}${byte(green, "green")}${byte(blue, "blue")}`;
    return make("", hex, hex);
  }

  /**
   * A colour that is light in light mode and dark in dark mode (each "#rrggbb").
   *
   * @example
   * ```ts
   * import { Color } from "../../sdk/std/color.ts";
   * const link = Color.adaptive("#336699", "#88aadd");
   * link.hexIn("dark"); // "#88aadd"
   * ```
   */
  static adaptive(light: string, dark: string): Color {
    return make("", requireHex(light, "light"), requireHex(dark, "dark"));
  }

  /**
   * The colour a text names, or null: a theme colour ("accent"), a hex
   * ("#336699") or an adaptive pair ("#336699/#88aadd"), optionally followed
   * by "@" and an opacity ("accent@0.12") — what toString writes.
   *
   * @example
   * ```wren
   * import "std/color" for Color
   * System.print(Color.parse("#fff/#000").dark) //> #000000
   * System.print(Color.parse("nope")) //> null
   * ```
   *
   * @example
   * ```ts
   * import { Color } from "../../sdk/std/color.ts";
   * const pair = Color.parse("#fff/#000");
   * if (pair) console.log(pair.dark); // "#000000"
   * ```
   */
  static parse(text: string): Color | null {
    const whole = colorInputText(text).trim();
    const at = whole.lastIndexOf("@");
    let value = whole;
    let opacity = 1;
    if (at >= 0) {
      const amount = whole.slice(at + 1).trim();
      opacity = Number(amount);
      if (amount === "" || !Number.isFinite(opacity) || opacity < 0 || opacity > 1) return null;
      value = whole.slice(0, at).trim();
    }
    if (isToken(value)) return make(value, "", "", opacity);
    const halves = value.split("/");
    if (halves.length === 2) {
      const [lightHalf, darkHalf] = halves;
      if (lightHalf === undefined || darkHalf === undefined) return null;
      const light = normalizeHex(lightHalf);
      const dark = normalizeHex(darkHalf);
      return light && dark ? make("", light, dark, opacity) : null;
    }
    const hex = normalizeHex(colorInputText(value));
    return hex ? make("", hex, hex, opacity) : null;
  }

  /**
   * This colour at another opacity, from 0 (invisible) to 1 (solid). A theme
   * colour stays a theme colour: it still follows the accent and dark mode.
   *
   * @example
   * ```wren
   * import "std/color" for Color
   * System.print(Color.accent.withOpacity(0.12)) //> accent@0.12
   * System.print(Color.parse("accent@0.12").opacity) //> 0.12
   * ```
   *
   * @example
   * ```ts
   * import { Color } from "../../sdk/std/color.ts";
   * const wash = Color.accent.withOpacity(0.12); // a light accent tint
   * ```
   */
  withOpacity(opacity: number): Color {
    return make(this.token, this.light, this.dark, unit(opacity));
  }

  /** The hex this colour paints in mode ("light" or "dark"), or null for a theme colour, which only the desktop can resolve. */
  hexIn(mode: ColorMode): string | null {
    if (this.token) return null;
    return mode === "dark" ? this.dark : this.light;
  }

  /** Whether other is the same theme colour, or has the same light and dark hex, at the same opacity. */
  equals(other: Color): boolean {
    return (
      other.token === this.token &&
      other.light === this.light &&
      other.dark === this.dark &&
      other.opacity === this.opacity
    );
  }

  /** The theme colour's name, the hex, or "light/dark" for an adaptive colour; "@0.5" follows when it is not solid. */
  toString(): string {
    const base =
      this.token || (this.light === this.dark ? this.light : `${this.light}/${this.dark}`);
    return this.opacity === 1 ? base : `${base}@${String(this.opacity)}`;
  }
}
