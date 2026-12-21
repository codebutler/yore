import type { RgbColor, ThemeColor } from "./renderer/color-contract.ts";

export type PaletteToken = Exclude<Extract<ThemeColor, { token: string }>["token"], "inherit">;
export type ThemePalette = Readonly<Record<PaletteToken, RgbColor>> & {
  readonly desktop: RgbColor;
  readonly iconSet?: "lagoon";
};
export type ThemeMode = "light" | "dark";
type Rgb = readonly [number, number, number];

/** Semantic palette source for browser stylesheets and non-browser hosts. */
export const THEME_PALETTES = {
  light: {
    accents: {
      blue: {
        accent: [40, 70, 140],
        foreground: [40, 60, 120],
      },
      purple: {
        accent: [90, 45, 140],
        foreground: [75, 40, 120],
      },
      pink: {
        accent: [150, 40, 95],
        foreground: [125, 35, 80],
      },
      red: {
        accent: [150, 40, 45],
        foreground: [125, 35, 40],
      },
      orange: {
        accent: [160, 85, 30],
        foreground: [130, 70, 25],
      },
      yellow: {
        accent: [130, 105, 20],
        foreground: [105, 85, 18],
      },
      green: {
        accent: [25, 105, 55],
        foreground: [20, 85, 45],
      },
      gray: {
        accent: [70, 78, 88],
        foreground: [55, 60, 68],
      },
      lagoon: { accent: [61, 84, 167], foreground: [44, 48, 69] },
    },
    colors: {
      warning: [184, 78, 20],
      share: [16, 138, 96],
      success: [24, 130, 70],
      danger: [200, 45, 45],
      window: [242, 246, 250],
      background: [242, 246, 250],
      button: [228, 236, 245],
      input: [255, 255, 255],
    },
    scrollTrack: [234, 239, 246],
  },
  dark: {
    accents: {
      blue: {
        accent: [120, 180, 255],
        foreground: [180, 215, 255],
      },
      purple: {
        accent: [185, 145, 255],
        foreground: [210, 185, 255],
      },
      pink: {
        accent: [255, 145, 195],
        foreground: [255, 190, 220],
      },
      red: {
        accent: [255, 130, 130],
        foreground: [255, 185, 185],
      },
      orange: {
        accent: [255, 175, 105],
        foreground: [255, 205, 155],
      },
      yellow: {
        accent: [255, 220, 110],
        foreground: [255, 235, 170],
      },
      green: {
        accent: [115, 215, 155],
        foreground: [165, 230, 195],
      },
      gray: {
        accent: [175, 185, 200],
        foreground: [205, 212, 222],
      },
      lagoon: { accent: [157, 183, 255], foreground: [231, 233, 244] },
    },
    colors: {
      warning: [255, 176, 84],
      share: [80, 214, 162],
      success: [100, 210, 130],
      danger: [255, 110, 110],
      window: [21, 30, 44],
      background: [21, 30, 44],
      button: [7, 14, 26],
      input: [12, 20, 34],
    },
    scrollTrack: [23, 34, 50],
  },
} as const;
export type AccentId = keyof typeof THEME_PALETTES.light.accents;
export const ACCENT_IDS = Object.keys(THEME_PALETTES.light.accents) as AccentId[];

/** Shared interpretation of persisted/host-provided appearance values. */
export function themeAccent(value: string | null): AccentId {
  return ACCENT_IDS.find((id) => id === value) ?? "blue";
}

export function themePreferences(dark: boolean, reducedMotion: boolean, accent: AccentId) {
  const colorScheme: ThemeMode = dark ? "dark" : "light";
  return Object.freeze({ palette: themePalette(colorScheme, accent), colorScheme, reducedMotion });
}

export type ThemeSurfaces = {
  readonly window: Rgb;
  readonly background: Rgb;
  readonly button: Rgb;
  readonly input: Rgb;
  readonly scrollTrack: Rgb;
  readonly desktop: Rgb;
  readonly start: Rgb;
};

// Runtime persisted settings can name a mode or accent not present in this table.
function sourceTheme(mode: ThemeMode): (typeof THEME_PALETTES)[ThemeMode] | undefined {
  return THEME_PALETTES[mode];
}
function sourceAccent(
  theme: (typeof THEME_PALETTES)[ThemeMode],
  accent: AccentId,
): (typeof theme.accents)[AccentId] | undefined {
  return theme.accents[accent];
}

const START_WASH = { light: 0.16, dark: 0.22 } as const;

/** Designed blue surfaces, hue-shifted (and chroma-scaled) to the selected accent. */
export function themeSurfaces(mode: ThemeMode, accent: AccentId = "blue"): ThemeSurfaces {
  const theme = sourceTheme(mode);
  const selected = theme && sourceAccent(theme, accent);
  if (!theme || !selected) throw new Error("Unknown theme or accent");
  // Neutral window chrome leaves the strongest colours to the sprites.
  if (accent === "lagoon") {
    return mode === "light"
      ? {
          window: [247, 247, 250],
          background: [247, 247, 250],
          button: [230, 232, 240],
          desktop: [188, 203, 233],
          input: [255, 255, 255],
          scrollTrack: [238, 239, 246],
          start: [209, 219, 248],
        }
      : {
          window: [39, 41, 51],
          background: [39, 41, 51],
          button: [48, 51, 64],
          desktop: [21, 23, 35],
          input: [28, 30, 39],
          scrollTrack: [34, 36, 46],
          start: [56, 65, 95],
        };
  }
  const { colors, scrollTrack } = theme;
  const from = theme.accents.blue.accent;
  const to = selected.accent;
  const surface = (value: Rgb): Rgb => (accent === "blue" ? value : retint(value, from, to));
  const window = surface(colors.window);
  const button = surface(colors.button);
  return {
    window,
    background: surface(colors.background),
    button,
    input: surface(colors.input),
    scrollTrack: surface(scrollTrack),
    desktop: button,
    start: mixRgb(to, window, START_WASH[mode]),
  };
}

const CLEAR: RgbColor = Object.freeze({ rgb: [0, 0, 0] as const, opacity: 0 });

export function themePalette(mode: ThemeMode, accent: AccentId = "blue"): ThemePalette {
  const theme = sourceTheme(mode);
  const selected = theme && sourceAccent(theme, accent);
  if (!theme || !selected) throw new Error("Unknown theme or accent");
  const colors = { ...selected, ...themeSurfaces(mode, accent) };
  const rgb = (channels: Rgb): RgbColor => ({
    rgb: [...channels],
    opacity: 1,
  });
  return {
    ...(accent === "lagoon" ? { iconSet: accent } : {}),
    accent: rgb(colors.accent),
    foreground: rgb(colors.foreground),
    background: rgb(colors.background),
    window: rgb(colors.window),
    button: rgb(colors.button),
    desktop: rgb(colors.desktop),
    input: rgb(colors.input),
    scrollTrack: rgb(colors.scrollTrack),
    start: rgb(colors.start),
    // Outside a paper window there is no paper: clear sheet and lines, and
    // the ink is the text colour. A paper window's palette replaces them.
    paper: CLEAR,
    ink: rgb(colors.foreground),
    paperLine: CLEAR,
    warning: rgb(theme.colors.warning),
    share: rgb(theme.colors.share),
    success: rgb(theme.colors.success),
    danger: rgb(theme.colors.danger),
  };
}

/** The palette a print uses, whatever the desktop's theme and accent: ink
 *  and paper. Foreground and accent (text, borders, rules, washes) are
 *  black, the surfaces white, and the status colours keep their light-theme
 *  inks. The DOM's print sheet re-points its theme tokens at the same values
 *  (`dom/print-styles.ts`); a raster print resolves through this. */
export function printPalette(): ThemePalette {
  const ink = { rgb: [0, 0, 0] as const, opacity: 1 };
  const paper = { rgb: [255, 255, 255] as const, opacity: 1 };
  const status = THEME_PALETTES.light.colors;
  const rgb = (channels: Rgb): RgbColor => ({ rgb: [...channels], opacity: 1 });
  return {
    accent: ink,
    foreground: ink,
    background: paper,
    window: paper,
    button: paper,
    desktop: paper,
    input: paper,
    scrollTrack: paper,
    start: paper,
    paper: CLEAR,
    ink,
    paperLine: CLEAR,
    warning: rgb(status.warning),
    share: rgb(status.share),
    success: rgb(status.success),
    danger: rgb(status.danger),
  };
}

function mixRgb(top: Rgb, bottom: Rgb, amount: number): Rgb {
  return [
    Math.round(top[0] * amount + bottom[0] * (1 - amount)),
    Math.round(top[1] * amount + bottom[1] * (1 - amount)),
    Math.round(top[2] * amount + bottom[2] * (1 - amount)),
  ];
}

function retint(source: Rgb, fromAccent: Rgb, toAccent: Rgb): Rgb {
  const src = rgbToOklch(source);
  const from = rgbToOklch(fromAccent);
  const to = rgbToOklch(toAccent);
  const chromaScale = from.C > 1e-6 ? to.C / from.C : 1;
  return oklchToRgb({ L: src.L, C: src.C * chromaScale, H: to.H });
}

type Oklch = { L: number; C: number; H: number };

function srgbToLinear(channel: number): number {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(channel: number): number {
  const value = channel <= 0.0031308 ? 12.92 * channel : 1.055 * channel ** (1 / 2.4) - 0.055;
  return Math.round(Math.min(255, Math.max(0, value * 255)));
}

function rgbToOklch([red, green, blue]: Rgb): Oklch {
  const lr = srgbToLinear(red);
  const lg = srgbToLinear(green);
  const lb = srgbToLinear(blue);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const b = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { L, C: Math.hypot(a, b), H: Math.atan2(b, a) };
}

function oklchToRgb({ L, C, H }: Oklch): Rgb {
  const a = C * Math.cos(H);
  const b = C * Math.sin(H);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

/** The pixels a retained paint resolves to in `palette`, in `scheme`, under
 *  `inherited` (the foreground it sits in). */
export function resolveThemeColor(
  value: ThemeColor,
  palette: ThemePalette,
  inherited: RgbColor,
  scheme: "light" | "dark" = "light",
): RgbColor {
  if ("rgb" in value) return value;
  if ("light" in value)
    return resolveThemeColor(
      scheme === "dark" ? value.dark : value.light,
      palette,
      inherited,
      scheme,
    );
  if ("mix" in value) {
    const a = resolveThemeColor(value.mix[0], palette, inherited, scheme),
      b = resolveThemeColor(value.mix[1], palette, inherited, scheme);
    const weight = Math.max(0, Math.min(1, value.ratio));
    const alpha = a.opacity * weight + b.opacity * (1 - weight);
    const component = (i: number) => {
      const aComponent = a.rgb[i];
      const bComponent = b.rgb[i];
      if (aComponent === undefined || bComponent === undefined)
        throw new RangeError("Theme color component is out of range");
      return alpha
        ? (aComponent * a.opacity * weight + bComponent * b.opacity * (1 - weight)) / alpha
        : 0;
    };
    return { rgb: [component(0), component(1), component(2)], opacity: alpha };
  }
  if (value.token === "inherit") return inherited;
  const base = palette[value.token];
  return {
    rgb: base.rgb,
    opacity: base.opacity * ("opacity" in value ? value.opacity : 1),
  };
}
