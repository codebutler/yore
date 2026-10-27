// Calc — a four-function calculator on the sdk/gui toolkit. create() is
// lifecycle-only (show/hide/isVisible/active via toolkitApp); the scriptable
// verbs live in ./scripting.ts. Each window's build returns its engine, which
// toolkitApp tracks so active() and the verbs reach the focused one.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { Engine } from "./engine.ts";
import { CALC_FRAME_OPTIONS, mountCalc } from "./view.ts";

export function create(context: AppFactoryContext) {
  return toolkitApp(
    context,
    {
      app: "calc-native-control",
      title: CALC_FRAME_OPTIONS.name,
      minimized: true,
      noResize: CALC_FRAME_OPTIONS.noResize,
      noMaximize: CALC_FRAME_OPTIONS.noMaximize,
    },
    (window) => {
      const engine = new Engine();
      mountCalc(window, engine, isMobile());
      return engine;
    },
  );
}
