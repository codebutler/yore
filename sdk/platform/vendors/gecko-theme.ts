import { requiredValue as checkedInvariant } from "../required-value.ts";
import { CORE_FONT_FACES } from "../font-assets.ts";
import {
  themePalette,
  themeSurfaces,
  type AccentId,
  type PaletteToken,
  type ThemeMode,
} from "../theme-palette.ts";
import { SCROLLBAR_CHEVRONS, scrollbarArrowSvg } from "../renderer/scrollbar-art.ts";
import { inlineThemeImage, webControlCss, type ThemeImage } from "./gecko-web-theme.ts";
import { preferences } from "../preferences.ts";

export interface GeckoTheme {
  readonly contentCss: string;
  readonly popupCss: string;
  readonly dark: boolean;
  readonly selection: { readonly background: string; readonly text: string };
  /** The SVG images `contentCss` names, by file name (see `geckoTheme`). */
  readonly assets?: Readonly<Record<string, string>>;
}

/** UA defaults for page controls and YoreUI chrome for native scrollbars.
 *
 *  `assetBase` is the engine's `themeAssetBase`, or null on an engine
 *  that predates it. With a base, every image is a theme asset served from
 *  it; a page's Content-Security-Policy does not apply there. Without one,
 *  images are inline `data:` URLs, which a page whose img-src omits `data:`
 *  blocks (Hacker News: the scrollbar arrows, select arrow and checkbox
 *  marks went missing). Asset names carry a hash of their SVG, because the
 *  engine's image cache keys on the URL. */
export function geckoTheme(
  mode: ThemeMode,
  accent: AccentId,
  fontData: string,
  assetBase: string | null = null,
): GeckoTheme {
  const assets: Record<string, string> = {};
  const image: ThemeImage =
    assetBase === null
      ? inlineThemeImage
      : (stem, svg) => {
          const name = `${stem}-${fnv1a(svg)}.svg`;
          assets[name] = svg;
          return `url("${assetBase}${name}")`;
        };
  const palette = themePalette(mode, accent);
  const color = (name: PaletteToken, opacity = 1) =>
    `rgba(${palette[name].rgb.join(",")},${String(opacity)})`;
  const fg = color("foreground");
  const font = `"${CORE_FONT_FACES.vt323.family}", sans-serif`;
  const hex = (channels: readonly number[]) =>
    `#${channels.map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("")}`;
  const contentCss =
    '@namespace xul url("http://www.mozilla.org/keymaster/gatekeeper/there.is.only.xul");\n' +
    webControlCss(mode, accent, fontData, image) +
    geckoScrollbarCss(mode, accent, image);
  return {
    dark: mode === "dark",
    selection: {
      background: hex(
        palette.accent.rgb.map(
          (channel, i) =>
            channel * 0.18 +
            checkedInvariant(palette.window.rgb[i], "required palette.window.rgb[i]") * 0.82,
        ),
      ),
      text: hex(palette.foreground.rgb),
    },
    contentCss,
    // Mozilla's select actor still supplies page-authored option fonts/colors.
    // These chrome defaults (and selection colors) also update an open popup.
    popupCss: `
@font-face { font-family: "${CORE_FONT_FACES.vt323.family}"; src: url("data:font/woff2;base64,${fontData}") format("woff2"); }
:root { color-scheme: ${mode}; }
/* Outrank Mozilla's #ContentSelectDropdown > menupopup system-font reset.
   The actor's inline page-authored font declarations still take precedence. */
#ContentSelectDropdown > #ContentSelectDropdownPopup { --panel-background-color: ${color("window")}; --panel-text-color: ${fg}; --panel-border-color: ${color("accent", 0.55)}; --panel-border-radius: 0px; --panel-padding: 2px 0; --panel-box-shadow: 2px 2px ${color("accent", 0.2)}; --panel-box-shadow-margin: 2px; appearance: none; font-family: ${font}; font-size: 14px; line-height: 18px; color: var(--panel-text-color); }
menuitem, menucaption { appearance: none; border-radius: 0; padding: 3px 8px; min-height: 24px; }
menuitem[_moz-menuactive="true"] { background-color: ${color("accent", 0.18)}; color: ${fg}; }
menuitem[disabled="true"] { color: ${fg}; opacity: .4; }
`,
    ...(assetBase === null ? {} : { assets }),
  };
}

/** 32-bit FNV-1a of `text`, as eight hex digits. */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** Native anonymous parts keep Gecko scrolling and layout; colors match SCROLLBAR_CSS. */
function geckoScrollbarCss(mode: ThemeMode, accent: AccentId, image: ThemeImage): string {
  const palette = themePalette(mode, accent);
  const rgba = (opacity: number) => `rgba(${palette.accent.rgb.join(",")},${String(opacity)})`;
  const track = `rgb(${themeSurfaces(mode, accent).scrollTrack.join(",")})`;
  const arrow = (direction: keyof typeof SCROLLBAR_CHEVRONS) =>
    image(
      `scrollbar-${direction}`,
      scrollbarArrowSvg(palette.foreground.rgb, SCROLLBAR_CHEVRONS[direction]),
    );
  return `
:root { scrollbar-color: ${rgba(0.25)} ${track}; }
/* Keep the outer scrollbar's native appearance: removing it collapses the gutter. */
xul|scrollbar { background-color: ${track}; }
xul|scrollbar > xul|slider { border-top: 1px solid ${rgba(0.3)}; }
xul|scrollbar[vertical] > xul|slider { border-top: 0; border-left: 1px solid ${rgba(0.3)}; }
xul|scrollbar xul|thumb { appearance: none; background: ${rgba(0.25)}; min-width: 16px; }
xul|scrollbar[vertical] xul|thumb { min-width: 0; min-height: 16px; }
xul|scrollbar xul|thumb:hover { background: ${rgba(0.35)}; }
xul|scrollcorner { appearance: none; background: ${track}; border-top: 1px solid ${rgba(0.3)}; border-left: 1px solid ${rgba(0.3)}; }
xul|scrollbar > xul|scrollbarbutton { appearance: none; width: 16px; height: 16px; min-width: 16px; min-height: 16px; background: ${rgba(0.08)} ${arrow("right")} center / 16px 16px no-repeat; border-top: 1px solid ${rgba(0.4)}; border-left: 1px solid ${rgba(0.4)}; }
xul|scrollbar > xul|scrollbarbutton:hover { background-color: ${rgba(0.18)}; }
xul|scrollbar > xul|scrollbarbutton[type="decrement"] { background-image: ${arrow("left")}; border-left: 0; border-right: 1px solid ${rgba(0.4)}; }
xul|scrollbar[vertical] > xul|scrollbarbutton { background-image: ${arrow("down")}; border-right: 0; border-left: 1px solid ${rgba(0.4)}; }
xul|scrollbar[vertical] > xul|scrollbarbutton[type="decrement"] { background-image: ${arrow("up")}; border-top: 0; border-bottom: 1px solid ${rgba(0.4)}; }
`;
}

/** Owns the font request and theme subscriptions for one engine's lifetime.
 *  `assetBase` is the engine's `themeAssetBase` (see `geckoTheme`). */
export function connectGeckoTheme(
  setTheme: (theme: GeckoTheme) => Promise<void>,
  assetBase: string | null = null,
): {
  ready: Promise<void>;
  dispose(): void;
} {
  let disposed = false;
  let dirty = false;
  let updating: Promise<void> | null = null;
  const appearance = preferences();
  const abort = new AbortController();
  const font = fetch(new URL(`../../../${CORE_FONT_FACES.vt323.path}`, import.meta.url), {
    signal: abort.signal,
  }).then(async (response) => {
    if (!response.ok) throw new Error(`Could not load Gecko UI font: ${String(response.status)}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
  });
  function update(): Promise<void> {
    dirty = true;
    return (updating ??= (async () => {
      const fontData = await font;
      while (dirty && !disposed) {
        dirty = false;
        await setTheme(
          geckoTheme(appearance.read().colorScheme, appearance.read().accent, fontData, assetBase),
        );
      }
    })()
      .catch((error: unknown) => {
        dirty = false;
        throw error;
      })
      .finally(() => {
        updating = null;
        // A MutationObserver can fire after the loop exits but before this
        // continuation. Do not lose that last change against a settled promise.
        if (dirty && !disposed) changed();
      }));
  }
  const changed = () => {
    if (!disposed)
      void update().catch((error: unknown) => {
        console.error("[gecko] Theme update failed", error);
      });
  };
  const stopAccent = appearance.subscribe(changed);
  return {
    ready: update(),
    dispose() {
      disposed = true;
      abort.abort();
      stopAccent();
    },
  };
}
