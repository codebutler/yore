// Help — documentation/help center (sdk/gui toolkit). Lifecycle-only.
// `show({ app })` / `show({ topic })` / `show({ wrenClass })` deep-links into
// a specific page so other apps can hand off to the right help page via
// loadAppModule("help"). A Wren class is asked for by NAME (`Files`, `Calc`,
// `Form`); Help decides which page documents it, so the caller never
// spells a Help topic. `objectModel` names the app whose object model the
// class is read in (Wrench passes "wrench").

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { APPS as APPS_RAW } from "../../sdk/system/apps.ts";

const APPS = APPS_RAW as Record<string, { help?: string }>;
import { buildHelpView, type HelpView } from "./view.ts";

export function create(context: AppFactoryContext) {
  const app = toolkitApp<HelpView>(
    context,
    { app: "help", title: "Help", singleton: true, width: 820, height: 560 },
    (window) => buildHelpView(window),
    { onQuit: (view) => view.dispose() },
  );

  interface ShowOptions {
    topic?: string;
    app?: string;
    wrenClass?: string;
    objectModel?: string;
  }

  function targetValue(opts?: ShowOptions): string | null {
    if (!opts) return null;
    if (opts.topic) return opts.topic;
    if (opts.app && APPS[opts.app]?.help) return "app:" + opts.app;
    return null;
  }

  async function show(opts?: ShowOptions) {
    await app.show();
    const view = app.active();
    if (opts?.wrenClass) await view?.navigateToClass(opts.wrenClass, opts.objectModel);
    else await view?.navigate(targetValue(opts));
  }

  return { ...app, show };
}
