// scripting.ts — calc's cross-app scripting verbs: the Zod arg schemas AND the
// handlers. The manifest declares the verb names/descriptions and points
// `scripting:` here; the dispatcher loads this lazily on the first `tell`,
// validates args against `schemas.<verb>`, then calls the matching export.
//
// Targets the most-recently-focused window's engine via the app instance's
// active() (no DOM here), or a detached engine when no window is open.

import { z } from "../../../vendor/zod/zod.mjs";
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

// Verb arg schemas — the dispatcher validates against these before the handler
// runs, so handlers receive parsed, typed args (z.infer).
export const schemas = {
  press: z.object({ key: z.string().min(1) }),
  display: z.object({}),
  clear: z.object({}),
};

export async function press(args: z.infer<typeof schemas.press>): Promise<void> {
  if (!dispatchKey(await targetEngine(), args.key)) {
    const err = new Error(`Calc.press: unrecognised key "${args.key}"`);
    (err as Error & { code?: string }).code = "BAD_ARGS";
    throw err;
  }
}

export async function display(): Promise<string> {
  return (await targetEngine()).display.get();
}

export async function clear(): Promise<void> {
  (await targetEngine()).clear();
}
