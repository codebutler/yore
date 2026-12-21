import {
  themePalette,
  themeSurfaces,
  type AccentId,
  type PaletteToken,
  type ThemeMode,
} from "../theme-palette.ts";
import { SCROLLBAR_CHEVRONS, scrollbarArrowSvg } from "../renderer/scrollbar-art.ts";
import { MONO_FONT_STACK, CORE_FONT_FACES } from "../font-assets.ts";

/** Names an SVG image for a UA sheet: returns the CSS `url()` that shows it.
 *  `stem` is a lowercase name for the image, without an extension. */
export type ThemeImage = (stem: string, svg: string) => string;

/** The image inline, as a data URL. A page's Content-Security-Policy blocks
 *  these when its img-src omits `data:`, even from a UA sheet. */
export const inlineThemeImage: ThemeImage = (_stem, svg) =>
  `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;

/** Reader defaults; authored properties retain precedence. Also used by Gecko's UA sheet. */
export function webThemeCss(
  mode: ThemeMode,
  accent: AccentId,
  image: ThemeImage = inlineThemeImage,
): string {
  const p = themePalette(mode, accent);
  const surfaces = themeSurfaces(mode, accent);
  const surfaceVars = Object.entries(surfaces)
    .map(
      ([name, rgb]) =>
        `--bg-${name === "scrollTrack" ? "scroll-track" : name}: rgb(${rgb.join(" ")});`,
    )
    .join(" ");
  const arrows = Object.entries(SCROLLBAR_CHEVRONS)
    .map(
      ([name, path]) =>
        `--scrollbar-arrow-${name}: ${image(`scrollbar-${name}`, scrollbarArrowSvg(p.foreground.rgb, path))};`,
    )
    .join(" ");
  return `:root { --c-accent: ${p.accent.rgb.join(" ")}; --c-fg: ${p.foreground.rgb.join(" ")}; --c-bg: ${p.background.rgb.join(" ")}; ${surfaceVars} ${arrows} --font-mono: ${MONO_FONT_STACK}; color-scheme: ${mode}; }`;
}

/** Gecko's UA defaults for web-page controls; authored styles keep precedence. */
export function webControlCss(
  mode: ThemeMode,
  accent: AccentId,
  fontData = "",
  image: ThemeImage = inlineThemeImage,
): string {
  const palette = themePalette(mode, accent);
  const color = (name: PaletteToken, opacity = 1) =>
    `rgba(${palette[name].rgb.join(",")},${String(opacity)})`;
  const a = color("accent");
  const fg = color("foreground");
  const input = color("input");
  const button = color("button");
  const border = color("accent", 0.4);
  const icon = (stem: string, path: string) =>
    image(
      stem,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="${path}" fill="none" stroke="${a}" stroke-width="2"/></svg>`,
    );
  const controls = "input, textarea, select, button, progress, meter";
  const fields =
    'input:not([type]), input:is([type="text"], [type="search"], [type="email"], [type="url"], [type="tel"], [type="password"], [type="number"], [type="date"], [type="time"], [type="datetime-local"], [type="month"], [type="week"]), textarea, select';
  const buttons =
    'button, input:is([type="button"], [type="reset"], [type="submit"]), input::file-selector-button';
  const font = `"${CORE_FONT_FACES.vt323.family}", sans-serif`;
  return `
@namespace url("http://www.w3.org/1999/xhtml");
${fontData ? `@font-face { font-family: "${CORE_FONT_FACES.vt323.family}"; src: url("data:font/woff2;base64,${fontData}") format("woff2"); }` : ""}
${webThemeCss(mode, accent, image)}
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
select::picker-icon { appearance: none; content: ""; width: 16px; height: 16px; background: ${icon("select-arrow", "M4 6l4 4 4-4")} center / 16px 16px no-repeat; }
/* Chromium does not expose the picker icon for appearance:none selects. */
@supports not (-moz-appearance: none) {
  select:not([multiple]):is(:not([size]), [size="1"]) { background-image: ${icon("select-arrow", "M4 6l4 4 4-4")}; background-position: right 4px center; background-repeat: no-repeat; background-size: 16px; }
}
select:is([multiple], [size]:not([size="1"])) { padding: 2px; }
select:-moz-select-list-box { appearance: none; background-color: ${input}; color: ${fg}; }
option:checked { background-color: ${color("accent", 0.18)}; color: ${fg}; }
input:is([type="checkbox"], [type="radio"]) { appearance: none; width: 14px; height: 14px; padding: 0; border: 1px solid ${color("accent", 0.6)}; border-radius: 0; background-color: ${input}; background-position: center; background-repeat: no-repeat; background-size: 14px 14px; vertical-align: -2px; }
input[type="checkbox"]:checked { background-image: ${icon("checkbox-check", "M3 8l3 3 7-7")}; }
input[type="checkbox"]:indeterminate { background-image: ${icon("checkbox-mixed", "M3 8h10")}; }
input[type="radio"] { border-radius: 50%; }
input[type="radio"]:checked { background-image: radial-gradient(circle, ${a} 0 3px, transparent 3px); }
input[type="range"] { appearance: none; background: transparent; padding: 0; }
input[type="range"]::-moz-range-track { height: 4px; border: 1px solid ${border}; background: ${input}; }
input[type="range"]::-moz-range-progress { height: 4px; background: ${a}; }
input[type="range"]::-moz-range-thumb { width: 10px; height: 18px; border: 1px solid ${a}; border-radius: 0; background: ${button}; }
input[type="range"]::-webkit-slider-runnable-track { height: 6px; border: 1px solid ${border}; background: ${input}; }
input[type="range"]::-webkit-slider-thumb { appearance: none; width: 10px; height: 18px; margin-top: -7px; border: 1px solid ${a}; border-radius: 0; background: ${button}; }
progress, meter { appearance: none; height: 14px; border: 1px solid ${border}; border-radius: 0; background: ${input}; }
progress::-moz-progress-bar, meter::-moz-meter-bar { background: ${a}; }
meter:-moz-meter-optimum::-moz-meter-bar { background: ${a}; }
meter:-moz-meter-sub-optimum::-moz-meter-bar { background: ${color("warning")}; }
meter:-moz-meter-sub-sub-optimum::-moz-meter-bar { background: ${color("danger")}; }
progress::-webkit-progress-bar, meter::-webkit-meter-bar { border: 0; border-radius: 0; background: ${input}; }
progress::-webkit-progress-value, meter::-webkit-meter-optimum-value { background: ${a}; }
meter::-webkit-meter-suboptimum-value { background: ${color("warning")}; }
meter::-webkit-meter-even-less-good-value { background: ${color("danger")}; }
input[type="color"] { appearance: none; border: 1px solid ${border}; border-radius: 0; padding: 3px; background: ${button}; }
`;
}
