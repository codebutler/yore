// The Wren language service's desktop seams, shared by every app with a Wren
// editor (Wrench, Scribe, Slide): the one Wren library every service reads,
// loaded once on first use, and opening Help at a class's page. A cross-app
// service cache — not app state — so it lives at module level.

import { signal, type ReadSignal } from "../../gui/toolkit.ts";
import { APPS } from "../../system/apps.ts";
import { desktopEnvironment } from "../../system/environment/internal/ui-environment.ts";
import { Help } from "../../system/scripting/clients.ts";
import type { AppsRegistry } from "../../system/scripting/internal/dictionary-model.ts";
import { loadWrenLibrary, type WrenLibrary } from "./library.ts";
import type { HelpRef } from "./types.ts";

const library = signal<WrenLibrary | null>(null);
let loading = false;

/** A file of the site, by its root-relative path (the library's sources). */
async function fetchSiteText(path: string): Promise<string> {
  const url = new URL(`../../../${path}`, import.meta.url);
  if (url.protocol === "file:") {
    try {
      const bytes = await desktopEnvironment().services.assets.read(path);
      return new TextDecoder().decode(bytes);
    } catch {
      /* Fall through to fetch when assets are not bound. */
    }
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${path}: HTTP ${String(response.status)}`);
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
      .then((next) => {
        library.set(next);
      })
      .catch((error: unknown) => {
        console.error("[wren-lang] Wren library unavailable:", error);
        loading = false;
      });
  }
  return library;
}

/** Open Help at a class's page, or at `app`'s help when there is none. */
export async function openWrenHelp(page: HelpRef | null, app?: string): Promise<void> {
  await Help.open(page ? { wrenClass: page.wrenClass } : app ? { app } : {});
}
