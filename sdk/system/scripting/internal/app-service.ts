// An app's generated Wren service at run time (`import "atlas" for Atlas`,
// generated from apps/<id>/wren.ts into sdk/wren/generated/apps/<id>/). The
// generated adapter never imports the app: each call asks for the app's
// published `wrenService` here, on the calling program's behalf:
//
//   1. the app must be installed (UNKNOWN_APP);
//   2. the caller must be allowed to control it — the same "Allow scripts to
//      control <App>?" Apps.tell asks (PERMISSION_DENIED), so an app's own
//      trust never stands in for the program calling it;
//   3. the app's instance is loaded (as Apps.tell would), and must publish
//      the member (UNKNOWN_APP otherwise: a worker app's instance, or one
//      whose create() stopped publishing it).

import { YoreError } from "../../../std/errors.ts";
import { appControlGate } from "./app-control.ts";

/** The app's `wrenService`, after asking for `caller`'s permission to call
 *  `member` on it. */
export async function appWrenService<S extends object>(
  id: string,
  member: string,
  caller: AbortSignal,
): Promise<S> {
  const registry = await import("../../apps.ts");
  const entry = registry.APPS[id];
  if (!entry) throw new YoreError(`no app "${id}"`, "UNKNOWN_APP");
  await appControlGate(caller).check(id, member, entry.label || id);
  const service = (await registry.loadAppModule(id)).wrenService;
  if (!service || !(member in service))
    throw new YoreError(`${id} does not publish ${member} to Wren`, "UNKNOWN_APP");
  // The generator checked the app's wrenService against apps/<id>/wren.ts.
  return service as S;
}
