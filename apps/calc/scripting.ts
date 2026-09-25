// scripting.ts — calc's cross-app scripting verbs: the Zod arg schemas AND the
// handlers. The manifest declares the verb names/descriptions and points
// `scripting:` here; the dispatcher loads this lazily on the first `tell`,
// validates args against `schemas.<verb>`, then calls the matching export.
//
// Targets the most-recently-focused window's engine via the app instance's
// active() (no DOM here). With no window open it OPENS one and drives that —
// never a detached off-screen engine, whose results the user could never see
// (issue #440).

import { z } from "../../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../../sdk/system/apps.ts";
import { YoreError } from "../../../sdk/std/errors.ts";
import { Engine, dispatchKey } from "./engine.ts";

interface CalcApp {
  show(): Promise<void>;
  active(): Engine | undefined;
}

async function targetEngine(): Promise<Engine> {
  const calc = (await loadAppModule("calc")) as CalcApp;
  let eng = calc.active();
  if (!eng) {
    // show() mounts + focuses a fresh Calc window synchronously enough that
    // active() (frontmostWindow over the focus stack) resolves right after.
    await calc.show();
    eng = calc.active();
  }
  if (!eng) {
    throw new YoreError("Could not open a Calc window", "APP_NOT_RUNNING");
  }
  return eng;
}

// Verb arg schemas — the dispatcher validates against these before the handler
// runs, so handlers receive parsed, typed args (z.infer).
export const schemas = {
  press: z.object({ key: z.string().min(1) }),
  display: z.object({}),
  clear: z.object({}),
  evaluate: z.object({ expression: z.string().min(1) }),
};

export async function press(args: z.infer<typeof schemas.press>): Promise<void> {
  if (!dispatchKey(await targetEngine(), args.key)) {
    throw new YoreError(`Calc.press: unrecognised key "${args.key}"`, "BAD_ARGS");
  }
}

export async function display(): Promise<string> {
  return (await targetEngine()).display.get();
}

export async function clear(): Promise<void> {
  (await targetEngine()).clear();
}

// High-level "do the whole sum" verb — the right altitude for an LLM (or any
// script) that thinks in expressions, not keypresses. Feeds the expression
// through the SAME engine the keypad drives (clear → each char → =), so the
// result is exactly what the calculator computes (left-to-right, no operator
// precedence — a four-function calculator) and the window shows it happen.
export async function evaluate(args: z.infer<typeof schemas.evaluate>): Promise<string> {
  const eng = await targetEngine();
  eng.clear();
  for (const ch of args.expression) {
    if (ch === " " || ch === "=") continue; // ignore spaces; we press = ourselves
    if (!dispatchKey(eng, ch)) {
      throw new YoreError(
        `Calc.evaluate: unsupported character "${ch}" (digits, . and + - * / only)`,
        "BAD_ARGS",
      );
    }
  }
  dispatchKey(eng, "=");
  return eng.display.get();
}
