import { CORE_FONT_FACES } from "../../font-assets.ts";
import { themeAccent, themePalette, type AccentId, type ThemeMode } from "../../theme-palette.ts";
import { webControlCss } from "./web-theme.ts";
import { onAccentChange } from "./theme-observations.ts";

export interface GeckoTheme {
  readonly contentCss: string;
  readonly popupCss: string;
  readonly dark: boolean;
  readonly selection: { readonly background: string; readonly text: string };
}

/** UA defaults: the author cascade can override every declaration. */
export function geckoTheme(mode: ThemeMode, accent: AccentId, fontData: string): GeckoTheme {
  const palette = themePalette(mode, accent);
  const color = (name: keyof typeof palette, opacity = 1) =>
    `rgba(${palette[name].rgb.join(",")},${opacity})`;
  const fg = color("foreground");
  const font = `"${CORE_FONT_FACES.vt323.family}", sans-serif`;
  const hex = (channels: readonly number[]) =>
    `#${channels.map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("")}`;
  return {
    dark: mode === "dark",
    selection: {
      background: hex(
        palette.accent.rgb.map((channel, i) => channel * 0.18 + palette.window.rgb[i]! * 0.82),
      ),
      text: hex(palette.foreground.rgb),
    },
    contentCss: webControlCss(mode, accent, fontData),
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
  };
}

/** Owns the font request and theme subscriptions for one engine's lifetime. */
export function connectGeckoTheme(setTheme: (theme: GeckoTheme) => Promise<void>): {
  ready: Promise<void>;
  dispose(): void;
} {
  let disposed = false;
  let dirty = false;
  let updating: Promise<void> | null = null;
  const media = matchMedia("(prefers-color-scheme: dark)");
  const abort = new AbortController();
  const font = fetch(new URL(`../../../../${CORE_FONT_FACES.vt323.path}`, import.meta.url), {
    signal: abort.signal,
  }).then(async (response) => {
    if (!response.ok) throw new Error(`Could not load Gecko UI font: ${response.status}`);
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
          geckoTheme(
            media.matches ? "dark" : "light",
            themeAccent(document.documentElement.getAttribute("data-accent")),
            fontData,
          ),
        );
      }
    })()
      .catch((error) => {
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
      void update().catch((error) => console.error("[gecko] Theme update failed", error));
  };
  const stopAccent = onAccentChange(changed);
  media.addEventListener("change", changed);
  return {
    ready: update(),
    dispose() {
      disposed = true;
      abort.abort();
      stopAccent();
      media.removeEventListener("change", changed);
    },
  };
}
