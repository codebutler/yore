// DOM realization of the `colorScheme` paint property: a subtree painted as
// the desktop would be in light or dark mode, whatever mode it is in.
//
// `color-scheme` alone flips `light-dark()` pairs, but the theme tokens are
// custom properties set on :root under a media query, so they are set here
// from the palette for that mode and the user's current accent — and set
// again when the accent changes.

import { onAccentChange } from "../preferences.ts";
import { ACCENT_IDS, themePalette, themeSurfaces, type AccentId } from "../theme-palette.ts";
import { themeChannelVar, type ChannelToken } from "./theme-channel.ts";

const CHANNELS: readonly ChannelToken[] = [
  "accent",
  "foreground",
  "background",
  "warning",
  "success",
  "danger",
  "share",
];

const previews = new Map<HTMLElement, "light" | "dark">();
let unwatch: (() => void) | null = null;

function accentId(element: HTMLElement): AccentId {
  const selected = element.ownerDocument.documentElement.getAttribute("data-accent");
  return ACCENT_IDS.find((id) => id === selected) ?? "blue";
}

const hex = (rgb: readonly number[]) =>
  `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;

function paint(element: HTMLElement, mode: "light" | "dark"): void {
  const accent = accentId(element);
  const palette = themePalette(mode, accent);
  const style = element.style;
  style.setProperty("color-scheme", mode);
  for (const token of CHANNELS)
    style.setProperty(themeChannelVar(token), palette[token].rgb.map(Math.round).join(" "));
  const surfaces = themeSurfaces(mode, accent);
  style.setProperty("--bg-window", hex(surfaces.window));
  style.setProperty("--bg-button", hex(surfaces.button));
  style.setProperty("--bg-input", hex(surfaces.input));
  style.setProperty("--bg-scroll-track", hex(surfaces.scrollTrack));
  style.setProperty("--bg-desktop", hex(surfaces.desktop));
  style.setProperty("--bg-start", hex(surfaces.start));
}

function clear(element: HTMLElement): void {
  const style = element.style;
  style.removeProperty("color-scheme");
  for (const token of CHANNELS) style.removeProperty(themeChannelVar(token));
  for (const name of ["window", "button", "input", "scroll-track", "desktop", "start"])
    style.removeProperty(`--bg-${name}`);
}

/** Apply (or, with undefined, remove) a subtree's colour-scheme preview. */
export function applyColorScheme(element: HTMLElement, mode: "light" | "dark" | undefined): void {
  if (!mode) {
    previews.delete(element);
    clear(element);
  } else {
    previews.set(element, mode);
    paint(element, mode);
  }
  if (previews.size && !unwatch)
    unwatch = onAccentChange(() => {
      for (const [el, m] of previews) {
        if (el.isConnected) paint(el, m);
        else previews.delete(el);
      }
    });
  if (!previews.size && unwatch) {
    unwatch();
    unwatch = null;
  }
}
