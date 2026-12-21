// An app's generated Wren service at run time (`import "atlas" for Atlas`,
// generated from apps/<id>/wren.ts into sdk/wren/generated/apps/<id>/). The
// generated adapter never imports the app: each call asks here, on the
// calling program's behalf:
//
//   1. the app must be installed (UNKNOWN_APP);
//   2. the caller must be allowed to control it — the same "Allow scripts to
//      control <App>?" Apps.tell asks (PERMISSION_DENIED), so an app's own
//      trust never stands in for the program calling it;
//   3. for a function, the app's instance is loaded (as Apps.tell would) and
//      must publish the member. A bus property needs no instance: its
//      adapter opens the topic's cell itself (appAccess alone).

import { YoreError } from "../../../std/errors.ts";
import { programSpec, type Program } from "../../program/internal/program.ts";
import { appControlGate } from "./app-control.ts";

/** Who is calling: its lifetime (a "Once" answer lasts as long) and, for a
 *  Wren program, its Program. A program that ships with the desktop is never
 *  asked, as with Apps.tell. */
export interface AppCaller {
  readonly signal: AbortSignal;
  readonly program?: Program;
}

const shipped = (caller: AppCaller): boolean =>
  caller.program !== undefined && programSpec(caller.program).shipped === true;

/** Steps 1 and 2: the app exists and `caller` may use `member` on it. */
export async function appAccess(id: string, member: string, caller: AppCaller): Promise<void> {
  const registry = await import("../../apps.ts");
  const entry = registry.APPS[id];
  if (!entry) throw new YoreError(`no app "${id}"`, "UNKNOWN_APP");
  if (shipped(caller)) return;
  await appControlGate(caller.signal).check(id, member, entry.label || id);
}

/** Whether `caller` may still use the app, without asking: a subscription
 *  checks it before each delivery, so a later Never stops it. */
export function appStillAllowed(id: string, caller: AppCaller): Promise<boolean> {
  if (shipped(caller)) return Promise.resolve(true);
  return appControlGate(caller.signal).allowed(id);
}

/** The app's `wrenService`, after asking for `caller`'s permission to call
 *  `member` on it. */
export async function appWrenService<S extends object>(
  id: string,
  member: string,
  caller: AppCaller,
): Promise<S> {
  await appAccess(id, member, caller);
  const registry = await import("../../apps.ts");
  const service = (await registry.loadAppModule(id)).wrenService;
  if (!service || !(member in service))
    throw new YoreError(`${id} does not publish ${member} to Wren`, "UNKNOWN_APP");
  // The generator checked the app's wrenService against apps/<id>/wren.ts.
  return service as S;
}
