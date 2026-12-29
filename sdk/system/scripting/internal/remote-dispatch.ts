// Scripting across processes: where each app is a program of its own
// (sdk/platform/remote-apps.ts), a dispatcher that sends what is asked of
// another app to that app's process, and what that process answers with.
//
// The caller's side asks the user ("Allow scripts to control <App>?"), as in
// one process: a Wren program cannot reach the transport itself. The app's
// side answers only the desktop's own apps (scripting-service.ts), and runs
// the call on its trusted dispatcher.
import { YoreError } from "../../../std/errors.ts";
import {
  RemoteAppGone,
  type RemoteAppAnswer,
  type RemoteAppCall,
  type RemoteAppsHost,
} from "../../../platform/remote-apps.ts";
import type { createAppDispatcher, DispatchAppEntry } from "./app-dispatch.ts";
import { STANDARD_VERBS } from "./app-dispatch.ts";

type Dispatcher = ReturnType<typeof createAppDispatcher>;
type Snapshot = ReturnType<Dispatcher["getWindow"]>;
type WinRef = Parameters<Dispatcher["getWindow"]>[0];

/** A dispatcher whose apps may be in other processes: every answer is
 *  waited for. */
export type AnyDispatcher = {
  readonly [Name in keyof Dispatcher]: (
    ...args: Parameters<Dispatcher[Name]>
  ) => Promise<Awaited<ReturnType<Dispatcher[Name]>>>;
};

/** What the app's process does with a window of it: the caller names it by
 *  the id it knows the app by. */
const WINDOW_OPERATIONS = new Set(["getWindow", "actOnWindow", "setWindowProp"]);
/** What the app's process answers besides. */
const APP_OPERATIONS = new Set([
  "show",
  "activate",
  "quit",
  "kill",
  "hide",
  "isVisible",
  "windows",
  "windowCount",
  "tell",
  "tellBin",
  "tellBytes",
]);
/** What leaves nothing to look at. */
const QUIET_ON_WINDOW = new Set(["minimize", "collapse", "expand"]);

export function acrossProcesses(
  local: Dispatcher,
  host: RemoteAppsHost,
  options: {
    readonly apps: Record<string, DispatchAppEntry>;
    checkPermission?(id: string, verb: string, label: unknown): Promise<void>;
    /** Whether the app declares that the verb shows its effect. */
    raises(id: string, verb: string): boolean;
  },
): AnyDispatcher {
  const { apps } = options;
  const running = async (id: string) => (await host.running([id])).has(id);
  /** Refuses what another program cannot be asked, by saying so. */
  const place = (id: string, wanted: string) => {
    const at = host.place(id);
    if (at === "program")
      throw new YoreError(
        `${apps[id]?.label ?? id} is not a Yore app: it can be opened, but not asked to ${wanted}`,
        "NOT_SCRIPTABLE",
      );
    return at;
  };
  const allow = async (id: string, verb: string) => {
    await options.checkPermission?.(id, verb, apps[id]?.label ?? id);
  };
  const ask = async (
    id: string,
    operation: string,
    args: readonly unknown[],
    forward: boolean,
    bytes?: Uint8Array,
  ): Promise<RemoteAppAnswer> =>
    host.call(id, { operation, args, ...(bytes ? { bytes } : {}) }, forward);
  /** The app's windows, as this process names the app. */
  const named = (id: string, snapshot: unknown): Snapshot => ({
    ...(snapshot as Snapshot),
    app: id,
  });

  async function start(id: string) {
    await host.start(id, false);
    await ask(id, "show", [], true);
  }
  async function launch(id: string) {
    const at = host.place(id);
    // Another program is started by its module, which asks nothing of it.
    if (at !== "elsewhere") return local.launch(id);
    await allow(id, "launch");
    if (await running(id)) await ask(id, "show", [], true);
    else await start(id);
  }
  /** Quits or ends app `id`, which may be gone before it answers. */
  async function end(id: string, operation: "quit" | "kill") {
    try {
      await ask(id, operation, [], operation === "quit");
    } catch (error) {
      if (!(error instanceof RemoteAppGone)) throw error;
    }
  }
  async function quit(id: string) {
    if (place(id, "quit") === "here") return local.quit(id);
    await allow(id, "quit");
    if (await running(id)) await end(id, "quit");
  }
  async function kill(id: string) {
    if (place(id, "end") === "here") return local.kill(id);
    await allow(id, "kill");
    await host.kill(id);
  }
  /** What needs a running app, and has an answer for one that is not. */
  async function question<T>(
    id: string,
    operation: "isVisible" | "windows" | "windowCount",
    none: T,
    here: () => T,
  ): Promise<T> {
    if (place(id, "say what windows it has") === "here") return here();
    return (await running(id)) ? ((await ask(id, operation, [], false)).value as T) : none;
  }
  const isVisible = (id: string) => question(id, "isVisible", false, () => local.isVisible(id));
  const windowCount = (id: string) => question(id, "windowCount", 0, () => local.windowCount(id));
  const windows = async (id: string) =>
    (await question<Snapshot[]>(id, "windows", [], () => local.windows(id))).map((each) =>
      host.place(id) === "here" ? each : named(id, each),
    );
  const isRunning = async (id: string) => local.exists(id) && (await running(id));
  async function show(id: string) {
    if (place(id, "show its windows") === "here") return local.show(id);
    await allow(id, "show");
    if (await running(id)) await ask(id, "show", [], true);
    else await start(id);
  }
  async function hide(id: string) {
    if (place(id, "hide its windows") === "here") return local.hide(id);
    await allow(id, "hide");
    if (await running(id)) await ask(id, "hide", [], false);
  }

  /** A verb of the app's own, in its process, which is started for it. */
  async function verb(
    operation: "tell" | "tellBin" | "tellBytes",
    id: string,
    name: string,
    args: readonly unknown[],
    bytes?: Uint8Array,
  ) {
    await allow(id, name);
    if (!(await running(id))) await host.start(id, true);
    return ask(id, operation, [name, ...args], options.raises(id, name), bytes);
  }
  const standard: Readonly<Record<string, (id: string) => Promise<unknown>>> = {
    launch,
    activate: launch,
    quit,
    kill,
    show,
    hide,
    isVisible,
    isRunning,
    windows,
    windowCount,
  };

  /** The app whose window `ref` is, when it runs elsewhere. */
  const owner = (ref: WinRef) => {
    const id = ref?.app;
    return id && host.place(id) === "elsewhere" ? id : null;
  };
  const onWindow = async (
    id: string,
    operation: string,
    ref: WinRef,
    args: readonly unknown[],
    forward: boolean,
  ) => {
    if (!(await running(id)))
      throw new YoreError(`${id}#${String(ref?.id)} not found (${id} quit)`, "UNKNOWN_WINDOW");
    return (await ask(id, operation, [ref?.id, ...args], forward)).value;
  };

  return {
    async listApps() {
      const all = local.listApps();
      const now = await host.running(all.map((app) => app.id));
      return all.map((app) => ({ ...app, isRunning: now.has(app.id) }));
    },
    exists: (id) => Promise.resolve(local.exists(id)),
    isRunning,
    launch,
    async activate(id) {
      if (host.place(id) === "here") return local.activate(id);
      return launch(id);
    },
    quit,
    kill,
    show,
    hide,
    isVisible,
    windows,
    windowCount,
    async tell(id, name, args, opts) {
      if (place(id, `“${name}”`) === "here") return local.tell(id, name, args, opts);
      if (STANDARD_VERBS.has(name)) return (await standard[name]?.(id)) ?? null;
      return (await verb("tell", id, name, [args ?? null, opts ?? null])).value;
    },
    async tellBin(id, name, args, bytes, opts) {
      if (place(id, `“${name}”`) === "here" || STANDARD_VERBS.has(name))
        return local.tellBin(id, name, args, bytes, opts);
      const answer = await verb(
        "tellBin",
        id,
        name,
        [args ?? null, opts ?? null],
        bytes ?? undefined,
      );
      return answer.bytes ?? new Uint8Array();
    },
    async tellBytes(id, name, bytes, args, opts) {
      if (place(id, `“${name}”`) === "here" || STANDARD_VERBS.has(name))
        return local.tellBytes(id, name, bytes, args, opts);
      return (await verb("tellBytes", id, name, [args ?? null, opts ?? null], bytes)).value;
    },
    async getWindow(ref) {
      const id = owner(ref);
      return id ? named(id, await onWindow(id, "getWindow", ref, [], false)) : local.getWindow(ref);
    },
    async actOnWindow(ref, method) {
      const id = owner(ref);
      if (!id) return local.actOnWindow(ref, method);
      await allow(id, method);
      await onWindow(id, "actOnWindow", ref, [method], !QUIET_ON_WINDOW.has(method));
      return null;
    },
    async setWindowProp(ref, prop, value) {
      const id = owner(ref);
      if (!id) return local.setWindowProp(ref, prop, value);
      await allow(id, "window.set");
      return named(id, await onWindow(id, "setWindowProp", ref, [prop, value], false));
    },
    windowSnapshot: (win) => Promise.resolve(local.windowSnapshot(win)),
  };
}

/** The app's side: runs a call another app sent on this process's own
 *  dispatcher. `id` is what this process calls its app. */
export async function answerRemoteCall(
  dispatcher: Dispatcher,
  id: string,
  call: RemoteAppCall,
): Promise<RemoteAppAnswer> {
  const { operation, args, bytes } = call;
  if (WINDOW_OPERATIONS.has(operation)) {
    const [windowId, ...rest] = args;
    const run = dispatcher[operation as "setWindowProp"];
    return { value: await run({ app: id, id: windowId }, ...(rest as [string, unknown])) };
  }
  if (!APP_OPERATIONS.has(operation))
    throw new YoreError(`${id} does not take “${operation}”`, "UNKNOWN_VERB");
  if (operation === "tellBin") {
    const [name, given, opts] = args as [string, unknown, unknown];
    return {
      value: null,
      bytes: await dispatcher.tellBin(id, name, given, bytes ?? null, opts),
    };
  }
  if (operation === "tellBytes") {
    const [name, given, opts] = args as [string, unknown, unknown];
    return {
      value: await dispatcher.tellBytes(id, name, bytes ?? new Uint8Array(), given, opts),
    };
  }
  const run = dispatcher[operation as "tell"];
  return { value: await run(id, ...(args as [string, unknown, unknown])) };
}
