// The Wren language service's desktop seams, shared by every app with a Wren
// editor (Wrench, Scribe, Slide): the one Wren library every service reads,
// loaded once on first use, and opening Help at a class's page. A cross-app
// service cache — not app state — so it lives at module level.

import { signal, type ReadSignal } from "../../../sdk/gui/toolkit.ts";
import { APPS, loadAppModule } from "../../../sdk/system/apps.ts";
import type { AppsRegistry } from "../../../sdk/system/scripting/internal/dictionary-model.ts";
import { loadWrenLibrary, type WrenLibrary } from "./library.ts";
import type { HelpRef } from "./types.ts";

const library = signal<WrenLibrary | null>(null);
let loading = false;

/** A file of the site, by its root-relative path (the library's sources). */
async function fetchSiteText(path: string): Promise<string> {
  const response = await fetch(new URL(`../../../${path}`, import.meta.url));
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.text();
}

/** The Wren library (core, desktop library, scriptable apps), null until it
 *  has loaded. Reading it does not start the load: `wrenLibrary()` does. */
export const wrenLibraryState: ReadSignal<WrenLibrary | null> = library;

/** Start loading the library (once) and return it. A failure is retried by
 *  the next call — code intelligence is a convenience and never blocks an
 *  app. */
export function wrenLibrary(): ReadSignal<WrenLibrary | null> {
  if (!loading && !library.get()) {
    loading = true;
    void loadWrenLibrary(fetchSiteText, APPS as AppsRegistry)
      .then((next) => library.set(next))
      .catch((error: unknown) => {
        console.error("[wren-lang] Wren library unavailable:", error);
        loading = false;
      });
  }
  return library;
}

/** Open Help at a class's page, or at `app`'s help when there is none. */
export async function openWrenHelp(page: HelpRef | null, app?: string): Promise<void> {
  const help = (await loadAppModule("help")) as {
    show?: (opts: { app?: string; wrenClass?: string; objectModel?: string }) => Promise<void>;
  } | null;
  await help?.show?.(
    page
      ? {
          wrenClass: page.wrenClass,
          ...(page.objectModel ? { objectModel: page.objectModel } : {}),
        }
      : app
        ? { app }
        : {},
  );
}
