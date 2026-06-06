// v2 app registry — the launchable apps the desktop shell lists. Each app ships
// a manifest.ts ({ id, title, icon, kind, category }); this is the host-side
// catalog the Start menu enumerates. Add an app's manifest here when it's ready
// to appear in the launcher (the app itself loads lazily on launch, via
// sandbox-host.loadApp(id) — importing the manifest pulls in only the metadata).
//
// Host-realm (js/system/**): not sandboxed, so a static import of each app's
// manifest is fine — it's pure data, never the app's index.tsx.
import { manifest as calc } from "/js/apps/calc/manifest.ts";
import { manifest as clock } from "/js/apps/clock/manifest.ts";
import { manifest as filer } from "/js/apps/filer/manifest.ts";
import { manifest as text } from "/js/apps/text/manifest.ts";
import { manifest as mines } from "/js/apps/mines/manifest.ts";
import { manifest as tasks } from "/js/apps/tasks/manifest.ts";
import { manifest as glyphs } from "/js/apps/glyphs/manifest.ts";
import { manifest as page } from "/js/apps/page/manifest.ts";
import { manifest as viewer } from "/js/apps/viewer/manifest.ts";
import { manifest as calendar } from "/js/apps/calendar/manifest.ts";
import { manifest as widgetGallery } from "/js/apps/widget-gallery/manifest.ts";
import { manifest as starfield } from "/js/apps/starfield/manifest.ts";
import { manifest as stickies } from "/js/apps/stickies/manifest.ts";
import { manifest as flick } from "/js/apps/flick/manifest.ts";
import { manifest as groove } from "/js/apps/groove/manifest.ts";
import { manifest as paint } from "/js/apps/paint/manifest.ts";

export interface AppEntry {
  id: string;
  title: string;
  // Launcher/display name when it differs from the window-identity title (v1's
  // registry "label" — e.g. Filer's window identity is "Filer" but it launches
  // as "PC"). The Start menu shows `label ?? title`.
  label?: string;
  // VFS bundle name when it differs from title (e.g. calc: title="Calculator",
  // bundleName="Calc" → /Apps/Tools/Calc.app). Defaults to title when absent.
  bundleName?: string;
  // px-style glyph name (resolved by recipes/icon.ts — "px-" optional).
  icon: string;
  kind: string;
  category?: string;
  // One-line description + search keywords (v1 manifest parity). Carried for a
  // future Start-menu search; the launcher only filters by category today.
  description?: string;
  keywords?: readonly string[];
}

// Launcher order: tools first, games, then wallpapers. New apps slot in as their phases land.
export const APPS: readonly AppEntry[] = [calc, clock, filer, text, page, viewer, calendar, tasks, stickies, glyphs, mines, flick, groove, paint, widgetGallery, starfield];

// Test-fixture apps live OFF TO THE SIDE in /js/test-apps/<id>/ (loaded only by the
// e2e/escape/lint suites, never user-facing). They are exactly the ids ending "-probe"
// plus these four. Real apps (incl. the parked `egg`) live in /js/apps/<id>/.
const FIXTURE_APP_IDS: ReadonlySet<string> = new Set(["hello", "hello-evil", "specpage", "widget-spec"]);

/**
 * The served directory root for an app id's compartment source. Real apps →
 * `/js/apps/`; test fixtures → `/js/test-apps/`. Used by every compartment loader
 * (sandbox-host, launch-visual, the chrome-probe loader) so a fixture's directory
 * can sit apart from real apps while still loading by id (e2e scripts pass ids only).
 */
export function appRoot(id: string): string {
  return id.endsWith("-probe") || FIXTURE_APP_IDS.has(id) ? "/js/test-apps/" : "/js/apps/";
}

/** Category → /Apps subfolder mapping (mirrors legacy app-registry.js appPath). */
const CATEGORY_PATHS: Readonly<Record<string, string>> = {
  app: "/Apps/",
  tool: "/Apps/Tools/",
  game: "/Apps/Games/",
  internet: "/Apps/Internet/",
  media: "/Apps/Media/",
  studio: "/Apps/Studio/",
  desk: "/Apps/Desk/",
  setting: "/System/Settings/",
};

/**
 * Derive the VFS .app path for a registered app (e.g. "/Apps/Tools/Calc.app").
 * Returns null for apps that don't surface under /Apps (kind="shell", wallpaper, saver).
 */
export function appPath(id: string): string | null {
  const entry = APPS.find((a) => a.id === id);
  if (!entry) return null;
  const cat = entry.category ?? entry.kind;
  const base = CATEGORY_PATHS[cat];
  if (!base) return null;
  const name = entry.bundleName ?? entry.title;
  return `${base}${name}.app`;
}
