// Calc — a four-function calculator on the sdk/gui toolkit. create() is
// lifecycle-only (show/hide/isVisible via toolkitApp); the scriptable verbs
// live in ./scripting.ts (manifest `scripting:`). Each window stashes its
// engine on `_calc` so the scripting module can reach it.

import { toolkitApp } from "../../gui-app.ts";
import { mountCalc, type CalcWindow } from "./calc.ts";

export function create() {
  return toolkitApp(
    { app: "calc", title: "Calc", minimized: true, noResize: true, noMaximize: true },
    (chrome, win) => {
      (win as CalcWindow)._calc = mountCalc(chrome);
    },
  );
}
