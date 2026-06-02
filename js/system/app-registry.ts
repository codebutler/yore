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
import { manifest as widgetGallery } from "/js/apps/widget-gallery/manifest.ts";
import { manifest as starfield } from "/js/apps/starfield/manifest.ts";

export interface AppEntry {
  id: string;
  title: string;
  // Launcher/display name when it differs from the window-identity title (v1's
  // registry "label" — e.g. Filer's window identity is "Filer" but it launches
  // as "PC"). The Start menu shows `label ?? title`.
  label?: string;
  // px-style glyph name (resolved by recipes/icon.ts — "px-" optional).
  icon: string;
  kind: string;
  category?: string;
}

// Launcher order: tools first, games, then wallpapers. New apps slot in as their phases land.
export const APPS: readonly AppEntry[] = [calc, clock, filer, text, mines, widgetGallery, starfield];
