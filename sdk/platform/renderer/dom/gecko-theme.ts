import { CORE_FONT_FACES } from "../../font-assets.ts";
import { themeAccent, themePalette, type AccentId, type ThemeMode } from "../../theme-palette.ts";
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
  const a = color("accent");
  const fg = color("foreground");
  const input = color("input");
  const button = color("button");
  const border = color("accent", 0.4);
  const icon = (path: string) =>
    `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="${path}" fill="none" stroke="${a}" stroke-width="2"/></svg>`)}")`;
  const controls = "input, textarea, select, button, progress, meter";
  const fields =
    'input:not([type]), input:is([type="text"], [type="search"], [type="email"], [type="url"], [type="tel"], [type="password"], [type="number"], [type="date"], [type="time"], [type="datetime-local"], [type="month"], [type="week"]), textarea, select';
  const buttons =
    'button, input:is([type="button"], [type="reset"], [type="submit"]), input::file-selector-button';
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
    contentCss: `
@namespace url("http://www.w3.org/1999/xhtml");
@font-face { font-family: "${CORE_FONT_FACES.vt323.family}"; src: url("data:font/woff2;base64,${fontData}") format("woff2"); }
${controls} { accent-color: ${a}; color-scheme: ${mode}; font: 16px/1.15 ${font}; letter-spacing: .03em; }
${fields} { appearance: none; border: 1px solid ${border}; border-radius: 0; padding: 4px 8px; background-color: ${input}; color: ${fg}; }
${fields} { min-height: 26px; box-sizing: border-box; }
textarea { padding: 4px 6px; font-size: 14px; }
${buttons} { appearance: none; border: 1px solid ${border}; border-radius: 0; padding: 3px 12px; min-height: 26px; box-sizing: border-box; background-color: ${button}; color: ${fg}; font: 14px/18px ${font}; letter-spacing: .05em; }
:is(button, input:is([type="button"], [type="reset"], [type="submit"])):enabled:hover, input:enabled::file-selector-button:hover { background-color: ${color("accent", 0.1)}; }
:is(button, input:is([type="button"], [type="reset"], [type="submit"])):enabled:active, input:enabled::file-selector-button:active { background-color: ${color("accent", 0.18)}; }
:is(input, textarea, select, button):focus-visible { outline: 2px solid ${a}; outline-offset: -2px; }
:is(input, textarea, select, button):disabled { color: ${fg}; background-color: ${input}; opacity: .4; cursor: not-allowed; }
:is(input, textarea)[readonly] { background-color: ${color("window")}; }
input::placeholder, textarea::placeholder { color: ${color("foreground", 0.5)}; opacity: 1; }
select { font-size: 14px; line-height: 18px; padding: 3px 24px 3px 6px; }
/* A select background image disables Mozilla's author option styling. Keep
   the arrow on its native picker icon, independently of the select background. */
select::picker-icon { appearance: none; content: ""; width: 16px; height: 16px; background: ${icon("M4 6l4 4 4-4")} center / 16px 16px no-repeat; }
select:is([multiple], [size]:not([size="1"])) { padding: 2px; }
select:-moz-select-list-box { appearance: none; background-color: ${input}; color: ${fg}; }
option:checked { background-color: ${color("accent", 0.18)}; color: ${fg}; }
input:is([type="checkbox"], [type="radio"]) { appearance: none; width: 14px; height: 14px; padding: 0; border: 1px solid ${color("accent", 0.6)}; border-radius: 0; background-color: ${input}; background-position: center; background-repeat: no-repeat; background-size: 14px 14px; vertical-align: -2px; }
input[type="checkbox"]:checked { background-image: ${icon("M3 8l3 3 7-7")}; }
input[type="checkbox"]:indeterminate { background-image: ${icon("M3 8h10")}; }
input[type="radio"] { border-radius: 50%; }
input[type="radio"]:checked { background-image: radial-gradient(circle, ${a} 0 3px, transparent 3px); }
input[type="range"] { appearance: none; background: transparent; padding: 0; }
input[type="range"]::-moz-range-track { height: 4px; border: 1px solid ${border}; background: ${input}; }
input[type="range"]::-moz-range-progress { height: 4px; background: ${a}; }
input[type="range"]::-moz-range-thumb { width: 10px; height: 18px; border: 1px solid ${a}; border-radius: 0; background: ${button}; }
progress, meter { appearance: none; height: 14px; border: 1px solid ${border}; border-radius: 0; background: ${input}; }
progress::-moz-progress-bar, meter::-moz-meter-bar { background: ${a}; }
meter:-moz-meter-optimum::-moz-meter-bar { background: ${a}; }
meter:-moz-meter-sub-optimum::-moz-meter-bar { background: ${color("warning")}; }
meter:-moz-meter-sub-sub-optimum::-moz-meter-bar { background: ${color("danger")}; }
input[type="color"] { appearance: none; border: 1px solid ${border}; border-radius: 0; padding: 3px; background: ${button}; }
`,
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
