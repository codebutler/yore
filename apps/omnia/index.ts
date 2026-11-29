// Omnia — multimedia reference library (sdk/gui toolkit). Lifecycle-only:
// the UI lives in view.ts, the corpus/section logic in sections.ts, and the
// reading pane's content DOM in reader-host.js.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { CancelError } from "../../sdk/system/packages/cancel.ts";
import { buildOmniaView, type OmniaView } from "./view.ts";

export function create(context: AppFactoryContext) {
  const app = toolkitApp<OmniaView>(
    context,
    { app: "omnia", title: "Omnia", singleton: true, width: 820, height: 560 },
    (window) => buildOmniaView(window),
    {
      onShow: (view) => {
        view.handle.onShown();
      },
      onQuit: (view) => {
        view.dispose();
      },
    },
  );

  /**
   * `omnia:article?title=…&title=…` (Atlas's place card, through the URL
   * registry): opens the first title the encyclopedia has; when none is,
   * searches the encyclopedia for the last one.
   */
  async function openUrl(url: URL | string): Promise<void> {
    const parsed = typeof url === "string" ? new URL(url) : url;
    const titles = parsed.searchParams.getAll("title").filter(Boolean);
    await app.show();
    try {
      if (titles.length) await app.active()?.handle.openTitles(titles);
    } catch (err) {
      // The corpus disc's Setup was cancelled: Omnia stays on its Home.
      if (!(err instanceof CancelError)) throw err;
    }
  }

  return { ...app, openUrl };
}
