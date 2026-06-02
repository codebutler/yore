// pc-os/theme — resolved theme-token values for app code that can't consume the
// CSS custom properties directly. Theme tokens (--c-fg, --c-accent, …) cross the
// shadow boundary as inherited CSS vars, so DOM widgets just reference them in
// emotion `style:{}`. But a Canvas 2D context can't resolve `var(--c-fg)` in
// ctx.fillStyle, so a canvas app (Clock face, Viewer, screensavers) needs the
// RESOLVED value. This curated facade reads it host-side off :root.
//
// Host-instantiated (uses getComputedStyle / matchMedia) → NOT headless. Returns
// only strings/booleans — no DOM/host object crosses the membrane.
//
//   ctx.strokeStyle = `rgb(${color("--c-fg")} / 0.95)`;   // token, theme-aware
//   if (isDark()) { … }
//
// Host APIs are reached via `globalThis.*` (property access, not a bare
// `document`/`window` identifier) — the same convention pc-os/storage uses to
// satisfy the DOM-ban lint while still being a host-realm facade.
interface ThemeHost {
  document?: { documentElement: Element };
  getComputedStyle?: (el: Element) => { getPropertyValue(name: string): string };
  matchMedia?: (q: string) => { matches: boolean };
}
// oxlint-disable-next-line typescript/consistent-type-assertions
const host = globalThis as ThemeHost;

// Resolved value of a CSS custom property on :root (e.g. "--c-fg" → "20 40 90").
// The token flips with the active theme, so a canvas color built from it stays
// theme-accurate without the app detecting dark mode itself. "" if unavailable.
export function color(varName: string): string {
  const el = host.document?.documentElement;
  if (!el || !host.getComputedStyle) return "";
  return host.getComputedStyle(el).getPropertyValue(varName).trim();
}

// True when the OS/browser prefers a dark scheme (the tokens above already flip,
// so prefer color() — this is for the rare case an app needs the boolean).
export function isDark(): boolean {
  return !!host.matchMedia && host.matchMedia("(prefers-color-scheme: dark)").matches;
}
