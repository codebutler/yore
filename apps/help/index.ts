// Help — documentation/help center (sdk/gui toolkit). Lifecycle-only.
// `show({ app })` / `show({ topic })` deep-links into a specific page so
// other apps can hand off to the right help page via loadAppModule("help").

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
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

  function targetValue(opts?: { topic?: string; app?: string }): string | null {
    if (!opts) return null;
    if (opts.topic) return opts.topic;
    if (opts.app && APPS[opts.app]?.help) return "app:" + opts.app;
    return null;
  }

  async function show(opts?: { topic?: string; app?: string }) {
    await app.show();
    await app.active()?.navigate(targetValue(opts));
  }

  return { ...app, show };
}
