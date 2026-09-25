// A colour as one immutable value: a theme token, a fixed hex, or an adaptive
// light/dark pair. The toolkit's ColorPicker answers one, document apps and
// Wrench persist one, and the renderer paints one (`colorPaint` in
// sdk/gui/internal/widgets/widget.ts).
//
// A theme colour is never frozen to the hex it paints today. `Color.accent`
// is the accent the user has chosen in Settings, in whichever of light and
// dark mode the desktop is in when it is painted. An adaptive pair likewise
// picks its half at paint time. Only a format that cannot carry a token
// (a PNG, an exported HTML file) resolves one to a hex.
//
// Headless and dependency-free: it imports cleanly under `bun test`.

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

/** Every theme token, in the order pickers offer them. */
export const COLOR_TOKENS: readonly ColorToken[] = [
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

/** The light or dark half of the desktop's appearance. */
export type ColorMode = "light" | "dark";

/** Accepts `#rgb`, `#rrggbb`, and either without the hash; returns the
 *  canonical lowercase `#rrggbb`, or null when the text is not a colour. The
 *  one place that decides what counts as a hex colour. */
export function normalizeHex(input: string): string | null {
  const text = input.trim().toLowerCase();
  const body = text.startsWith("#") ? text.slice(1) : text;
  if (!/^(?:[0-9a-f]{3}|[0-9a-f]{6})$/.test(body)) return null;
  const full = body.length === 3 ? [...body].map((digit) => digit + digit).join("") : body;
  return `#${full}`;
}

function isToken(value: string): value is ColorToken {
  return (COLOR_TOKENS as readonly string[]).includes(value);
}

function requireHex(value: string, what: string): string {
  const hex = normalizeHex(String(value));
  if (!hex) throw new Error(`Color: ${what} "${value}" is not a #rrggbb colour.`);
  return hex;
}

let make: (token: string, light: string, dark: string) => Color;

/**
 * A colour: a theme token, a fixed hex, or a pair that differs in dark mode.
 *
 * Immutable. A theme colour follows the desktop: `Color.accent` paints the
 * accent the user chose, in light or dark mode, whenever it is painted. A
 * fixed colour is the same in both modes; an adaptive one has a light and a
 * dark hex and paints the one for the current mode.
 *
 * @example
 * ```wren
 * import "std/color" for Color
 * System.print(Color.accent) //> accent
 * System.print(Color.hex("#369")) //> #336699
 * System.print(Color.adaptive("#336699", "#88aadd")) //> #336699/#88aadd
 * ```
 *
 * @wren-value
 */
export class Color {
  /** The theme token this colour follows, or "" for a fixed or adaptive colour. */
  readonly token: string;
  /** The hex painted in light mode ("" for a theme colour). */
  readonly light: string;
  /** The hex painted in dark mode ("" for a theme colour; equal to light for a fixed colour). */
  readonly dark: string;

  static {
    make = (token, light, dark) => new Color(token, light, dark);
  }

  private constructor(token: string, light: string, dark: string) {
    this.token = token;
    this.light = light;
    this.dark = dark;
  }

  /** The theme's accent colour. */
  static get accent(): Color {
    return Color.theme("accent");
  }
  /** The theme's text colour. */
  static get foreground(): Color {
    return Color.theme("foreground");
  }
  /** The theme's desktop background colour. */
  static get background(): Color {
    return Color.theme("background");
  }
  /** The theme's window colour. */
  static get window(): Color {
    return Color.theme("window");
  }
  /** The theme's button face colour. */
  static get button(): Color {
    return Color.theme("button");
  }
  /** The theme's text field colour. */
  static get input(): Color {
    return Color.theme("input");
  }
  /** The theme's colour for success. */
  static get success(): Color {
    return Color.theme("success");
  }
  /** The theme's colour for warnings. */
  static get warning(): Color {
    return Color.theme("warning");
  }
  /** The theme's colour for errors and destructive actions. */
  static get danger(): Color {
    return Color.theme("danger");
  }
  /** The theme's colour for shared things. */
  static get share(): Color {
    return Color.theme("share");
  }

  /** The theme colour named token ("accent", "foreground", …); any other name is an error. */
  static theme(token: string): Color {
    if (!isToken(token))
      throw new Error(
        `Color: "${token}" is not a theme colour; the theme colours are ${COLOR_TOKENS.join(", ")}.`,
      );
    return make(token, "", "");
  }

  /** A fixed colour, the same in light and dark mode, from "#rrggbb" or "#rgb". */
  static hex(value: string): Color {
    const hex = requireHex(value, "hex");
    return make("", hex, hex);
  }

  /** A colour that is light in light mode and dark in dark mode (each "#rrggbb"). */
  static adaptive(light: string, dark: string): Color {
    return make("", requireHex(light, "light"), requireHex(dark, "dark"));
  }

  /**
   * The colour a text names, or null: a theme colour ("accent"), a hex
   * ("#336699") or an adaptive pair ("#336699/#88aadd") — what toString writes.
   */
  static parse(text: string): Color | null {
    const value = String(text).trim();
    if (isToken(value)) return Color.theme(value);
    const halves = value.split("/");
    if (halves.length === 2) {
      const light = normalizeHex(halves[0]);
      const dark = normalizeHex(halves[1]);
      return light && dark ? make("", light, dark) : null;
    }
    const hex = normalizeHex(value);
    return hex ? make("", hex, hex) : null;
  }

  /** true when this colour follows a theme token. */
  get isTheme(): boolean {
    return this.token !== "";
  }

  /** true when this colour has a different hex in dark mode. */
  get isAdaptive(): boolean {
    return this.token === "" && this.light !== this.dark;
  }

  /** The hex this colour paints in mode ("light" or "dark"), or null for a theme colour, which only the desktop can resolve. */
  hexIn(mode: ColorMode): string | null {
    if (this.token) return null;
    return mode === "dark" ? this.dark : this.light;
  }

  /** Whether other is the same token, or has the same light and dark hex (what `==` asks). */
  equals(other: Color): boolean {
    return other.token === this.token && other.light === this.light && other.dark === this.dark;
  }

  /** The token name, the hex, or "light/dark" for an adaptive colour. */
  toString(): string {
    if (this.token) return this.token;
    return this.light === this.dark ? this.light : `${this.light}/${this.dark}`;
  }
}
