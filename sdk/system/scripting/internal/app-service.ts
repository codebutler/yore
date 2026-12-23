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
import { remoteAppsHost } from "../../../platform/remote-apps.ts";
import { appControlGate } from "./app-control.ts";
import { deliverBridgedProperty, propertyTopics, readExistingProperty } from "../../bus.ts";
import { safeJsonable } from "./safe-jsonable.ts";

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
  if (!shipped(caller)) await appControlGate(caller.signal).check(id, member, entry.label || id);
  await readProperties(id);
}

// ── An app in a process of its own ──────────────────────────────────────
// Its service's members are asked there; its bus properties are read when a
// caller first asks for one, and follow by its process's events from then on
// (sdk/platform/remote-apps.ts, app-events.ts).

/** An argument as it crosses: absent is not null, and a caller's lifetime
 *  does not cross at all. */
type Crossing = { readonly value: unknown } | { readonly absent: true } | { readonly signal: true };

function crossing(value: unknown): Crossing {
  if (value === undefined) return { absent: true };
  if (typeof value === "function")
    throw new YoreError("a block cannot be given to an app in another process", "ENOTSUP");
  return value instanceof AbortSignal ? { signal: true } : { value };
}

/** App `id`'s service in its own process; null when it runs in this one. */
async function remoteService(id: string, member: string): Promise<object | null> {
  const host = remoteAppsHost();
  if (host?.place(id) !== "elsewhere") return null;
  if (!(await host.running([id])).has(id)) await host.start(id, true);
  return {
    [member]: async (...args: readonly unknown[]) =>
      (await host.call(id, { operation: "service", args: [member, args.map(crossing)] }, false))
        .value,
  };
}

async function readProperties(id: string): Promise<void> {
  const host = remoteAppsHost();
  if (host?.place(id) !== "elsewhere" || !(await host.running([id])).has(id)) return;
  const { value } = await host.call(id, { operation: "properties", args: [] }, false);
  for (const [topic, held] of Object.entries((value ?? {}) as Record<string, unknown>))
    if (topic.startsWith(servicePrefix(id))) deliverBridgedProperty(topic, held);
}

/** The topics an app's service keeps its properties in. */
export const servicePrefix = (id: string): string => `yore.${id}.`;

/** The app's side: what its service's properties hold, by topic. */
export async function serviceProperties(id: string): Promise<Record<string, unknown>> {
  const registry = await import("../../apps.ts");
  if (!(await registry.loadAppModule(id)).wrenService) return {};
  return Object.fromEntries(
    propertyTopics()
      .filter((topic) => topic.startsWith(servicePrefix(id)))
      .map((topic) => {
        const held = readExistingProperty(topic);
        return [topic, held.found ? (safeJsonable(held.value) ?? null) : null];
      }),
  );
}

/** The app's side: runs a member of its service for another process. */
export async function answerService(id: string, member: unknown, given: unknown): Promise<unknown> {
  const registry = await import("../../apps.ts");
  const service = (await registry.loadAppModule(id)).wrenService as
    | Record<string, unknown>
    | undefined;
  const run =
    typeof member === "string" && service && Object.hasOwn(service, member)
      ? service[member]
      : undefined;
  if (typeof run !== "function")
    throw new YoreError(`${id} does not publish ${String(member)}`, "UNKNOWN_APP");
  const args = (Array.isArray(given) ? (given as Crossing[]) : []).map((each) =>
    "value" in each ? each.value : "signal" in each ? new AbortController().signal : undefined,
  );
  return (await Reflect.apply(run, service, args)) as unknown;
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
  const remote = await remoteService(id, member);
  if (remote) return remote as S;
  const registry = await import("../../apps.ts");
  const service = (await registry.loadAppModule(id)).wrenService;
  if (!service || !(member in service))
    throw new YoreError(`${id} does not publish ${member} to Wren`, "UNKNOWN_APP");
  // The generator checked the app's wrenService against apps/<id>/wren.ts.
  return service as S;
}
