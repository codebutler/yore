// Renderer-neutral user preference capabilities.
//
// The concrete browser media-query adapter lives here, below the GUI package.
// Its public values are plain booleans and disposers; no MediaQueryList or
// other browser object crosses the platform boundary.

export type Dispose = () => void;

interface MediaQueryListLike {
  readonly matches: boolean;
  addEventListener?: (type: "change", listener: () => void) => void;
  removeEventListener?: (type: "change", listener: () => void) => void;
}

interface PreferenceEnvironment {
  matchMedia?: (query: string) => MediaQueryListLike;
}

function mediaQuery(query: string): MediaQueryListLike | null {
  const environment = globalThis as typeof globalThis & PreferenceEnvironment;
  return environment.matchMedia?.(query) ?? null;
}

export function prefersDarkMode(): boolean {
  return mediaQuery("(prefers-color-scheme: dark)")?.matches ?? false;
}

export function onColorSchemeChange(handler: () => void): Dispose {
  const query = mediaQuery("(prefers-color-scheme: dark)");
  if (!query?.addEventListener) return () => {};
  query.addEventListener("change", handler);
  return () => query.removeEventListener?.("change", handler);
}

/** Fire when `<html data-accent>` changes. Safe to call without a document. */
export function onAccentChange(handler: () => void): Dispose {
  const root = (globalThis as typeof globalThis & { document?: Document }).document
    ?.documentElement;
  if (!root || typeof MutationObserver === "undefined") return () => {};
  const observer = new MutationObserver(handler);
  observer.observe(root, { attributes: true, attributeFilter: ["data-accent"] });
  return () => observer.disconnect();
}

export function prefersReducedMotion(): boolean {
  return mediaQuery("(prefers-reduced-motion: reduce)")?.matches ?? false;
}

/** Read a named browser media condition as a boolean value. */
export function mediaConditionMatches(query: string): boolean {
  return mediaQuery(query)?.matches ?? false;
}

/** Observe a named browser media condition without exposing its native query object. */
export function onMediaConditionChange(
  query: string,
  handler: (matches: boolean) => void,
): Dispose {
  const result = mediaQuery(query);
  if (!result?.addEventListener) return () => {};
  const listener = () => handler(result.matches);
  result.addEventListener("change", listener);
  return () => result.removeEventListener?.("change", listener);
}

function documentRoot(): Element | null {
  return (
    (globalThis as typeof globalThis & { document?: Document }).document?.documentElement ?? null
  );
}

/** RGB channels of a `--c-<token>` theme colour read off the document root, or
 *  `fallback` when there is no document or the token is unset. */
export function themeChannels(
  token: "accent" | "foreground",
  fallback: readonly [number, number, number],
): [number, number, number] {
  const root = documentRoot();
  if (!root) return [fallback[0], fallback[1], fallback[2]];
  const name = token === "foreground" ? "fg" : token;
  const value = getComputedStyle(root)
    .getPropertyValue(`--c-${name}`)
    .trim()
    .split(/\s+/)
    .map(Number);
  return value.length === 3 && value.every(Number.isFinite)
    ? [value[0], value[1], value[2]]
    : [fallback[0], fallback[1], fallback[2]];
}

/** The desktop background (`--bg-desktop`) as a CSS colour string, or `fallback`. */
export function desktopBackground(fallback: string): string {
  const root = documentRoot();
  if (!root) return fallback;
  return getComputedStyle(root).getPropertyValue("--bg-desktop").trim() || fallback;
}
