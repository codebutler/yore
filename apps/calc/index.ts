// Calc — a four-function calculator on the sdk/gui toolkit. create() is
// lifecycle-only (show/hide/isVisible/active via toolkitApp); the scriptable
// verbs live in ./scripting.ts. Each window's build returns its engine, which
// toolkitApp tracks so active() and the verbs reach the focused one.

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { Engine } from "./engine.ts";
import { CALC_FRAME_OPTIONS, mountCalc } from "./view.ts";

export function create(context: AppFactoryContext) {
  return toolkitApp(
    context,
    {
      app: "calc",
      title: CALC_FRAME_OPTIONS.name,
      minimized: true,
      noResize: CALC_FRAME_OPTIONS.noResize,
      noMaximize: CALC_FRAME_OPTIONS.noMaximize,
    },
    (window) => {
      const engine = new Engine();
      mountCalc(window, engine);
      return engine;
    },
  );
}
