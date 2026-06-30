// scripting.ts — calc's cross-app scripting verbs. The manifest declares the
// `verbs:` schema and points `scripting:` here; the dispatcher loads this lazily
// on the first `tell` and calls the matching export. Kept out of the create()
// instance, which stays lifecycle-only.
//
// Targets the most-recently-focused window's engine via the app instance's
// active() (no DOM here), or a detached engine when no window is open.

import { loadAppModule } from "../../app-registry.js";
import { Engine, dispatchKey } from "./calc.ts";

interface CalcApp {
  active(): Engine | undefined;
}

let detached: Engine | null = null;
async function targetEngine(): Promise<Engine> {
  const calc = (await loadAppModule("calc")) as CalcApp;
  return calc.active() ?? (detached ||= new Engine());
}

function badArgs(message: string): Error {
  const err = new Error(message);
  (err as Error & { code?: string }).code = "BAD_ARGS";
  return err;
}

export async function press(args?: { key?: unknown }): Promise<void> {
  const raw = args?.key;
  if (typeof raw !== "string" || raw.length === 0) {
    throw badArgs('Calc.press: arg "key" must be a non-empty string');
  }
  if (!dispatchKey(await targetEngine(), raw)) {
    throw badArgs(`Calc.press: unrecognised key "${raw}"`);
  }
}

export async function display(): Promise<string> {
  return (await targetEngine()).display.get();
}

export async function clear(): Promise<void> {
  (await targetEngine()).clear();
}
