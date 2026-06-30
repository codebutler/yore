// scripting.ts — calc's cross-app scripting verbs. The manifest declares the
// `verbs:` schema and points `scripting:` at this module; the dispatcher loads
// it lazily on the first `tell` and calls the matching export. Kept out of the
// app's create() instance, which stays lifecycle-only.
//
// Reaches the live calculator through the frontmost open window's `_calc`, or a
// detached engine when no window is open (so scripts work headless).

import { appWindows } from "../../app-registry.js";
import { Engine, dispatchKey, type CalcWindow } from "./calc.ts";

let scriptEngine: Engine | null = null;
function targetEngine(): Engine {
  const wins = appWindows("calc") as CalcWindow[];
  for (let i = wins.length - 1; i >= 0; i--) {
    const eng = wins[i]._calc;
    if (eng) return eng;
  }
  return (scriptEngine ||= new Engine());
}

function badArgs(message: string): Error {
  const err = new Error(message);
  (err as Error & { code?: string }).code = "BAD_ARGS";
  return err;
}

export function press(args?: { key?: unknown }): void {
  const raw = args?.key;
  if (typeof raw !== "string" || raw.length === 0) {
    throw badArgs('Calc.press: arg "key" must be a non-empty string');
  }
  if (!dispatchKey(targetEngine(), raw)) {
    throw badArgs(`Calc.press: unrecognised key "${raw}"`);
  }
}

export function display(): string {
  return targetEngine().display.get();
}

export function clear(): void {
  targetEngine().clear();
}
