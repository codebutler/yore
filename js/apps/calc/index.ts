// Calc — a four-function calculator on the sdk/gui toolkit. The manifest's
// press / display / clear verbs map to the methods below (app-dispatch calls
// mod[verb]); they drive the frontmost open window's engine, or a detached
// engine when none is open so scripts work headless.

import { appWindows } from "../../app-registry.js";
import { toolkitApp } from "../../gui-app.ts";
import { mountCalc, Engine, dispatchKey } from "./calc.ts";

type CalcWindow = Element & { _calc?: Engine };

function badArgs(message: string): Error {
  const err = new Error(message);
  (err as Error & { code?: string }).code = "BAD_ARGS";
  return err;
}

export function create() {
  const base = toolkitApp(
    { app: "calc", title: "Calc", minimized: true, noResize: true, noMaximize: true },
    (chrome, win) => {
      (win as CalcWindow)._calc = mountCalc(chrome);
    },
  );

  let scriptEngine: Engine | null = null;
  function targetEngine(): Engine {
    const wins = appWindows("calc") as CalcWindow[];
    for (let i = wins.length - 1; i >= 0; i--) {
      const eng = wins[i]._calc;
      if (eng) return eng;
    }
    return (scriptEngine ||= new Engine());
  }

  function press(args?: { key?: unknown }) {
    const raw = args?.key;
    if (typeof raw !== "string" || raw.length === 0) {
      throw badArgs('Calc.press: arg "key" must be a non-empty string');
    }
    if (!dispatchKey(targetEngine(), raw)) {
      throw badArgs(`Calc.press: unrecognised key "${raw}"`);
    }
  }
  const display = (): string => targetEngine().display.get();
  const clear = (): void => targetEngine().clear();

  return { ...base, press, display, clear };
}
