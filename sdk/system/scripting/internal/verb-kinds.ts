// A verb argument declared `mailKind` names a letter's kind: what card the
// recipient's Mail draws for it with another app's renderer (Calendar's
// invite, with Accept). The app that answers the verb (Mail's compose) may
// be trusted to send any kind, so the kind is checked here, against the
// program that called the verb: it may pass only a kind its own app
// declares (`mailKinds`). The desktop's own code (Calendar, Atlas) passes
// what it likes. Without this, any program could have Mail put Calendar's
// kind on a letter (a confused deputy).

import type { JsonValue } from "../../../std/json-value.ts";
import type { ProgramSpec } from "../../program/internal/program.ts";

/** The declared type of argument `name` in a verb's registry entry
 *  (`{ args: { kind: "mailKind" } }` or `{ type, optional }`). */
function argType(verb: unknown, name: string): string | null {
  if (!verb || typeof verb !== "object") return null;
  const args = (verb as { args?: unknown }).args;
  if (!args || typeof args !== "object") return null;
  const spec = (args as Record<string, unknown>)[name];
  if (typeof spec === "string") return spec;
  if (spec && typeof spec === "object") {
    const type = (spec as { type?: unknown }).type;
    return typeof type === "string" ? type : null;
  }
  return null;
}

/** Throws PERMISSION_DENIED when `caller` (null: the desktop's own code)
 *  passes a `mailKind` argument its app does not declare. */
export function checkVerbMailKinds(
  verb: unknown,
  args: JsonValue | undefined,
  caller: ProgramSpec | null,
  kindsOf: (app: string) => readonly string[],
): void {
  if (!caller || caller.trusted) return;
  if (!args || typeof args !== "object" || Array.isArray(args)) return;
  for (const [name, value] of Object.entries(args)) {
    if (value == null || value === "" || argType(verb, name) !== "mailKind") continue;
    if (typeof value === "string" && caller.app && kindsOf(caller.app).includes(value)) continue;
    const error = new Error(
      `a program may only pass the mail kinds its own app declares, not ${JSON.stringify(value)}`,
    ) as Error & { code: string };
    error.code = "PERMISSION_DENIED";
    throw error;
  }
}
