// The app dispatcher of this process: over its own app registry, and over the
// apps in other processes where there are any.
import {
  remoteAppsHost,
  type RemoteAppAnswer,
  type RemoteAppCall,
} from "../../../platform/remote-apps.ts";
import { createAppDispatcher } from "./app-dispatch.ts";
import { answerAppRequest, isAppRequest } from "./app-requests.ts";
import { answerService, serviceProperties } from "./app-service.ts";
import { acrossProcesses, answerRemoteCall, type AnyDispatcher } from "./remote-dispatch.ts";
import { safeJsonable } from "./safe-jsonable.ts";

type LocalDispatcher = ReturnType<typeof createAppDispatcher>;
export type Dispatcher = LocalDispatcher | AnyDispatcher;

type CheckPermission = (id: string, verb: string, label: unknown) => Promise<void>;

/** Everything a dispatcher needs, loaded on first use (it pulls in the
 *  windowing modules). */
let loaded: Promise<Omit<Parameters<typeof createAppDispatcher>[0], "checkPermission">> | null =
  null;
function dependencies() {
  return (loaded ??= (async () => {
    const [registry, wmIndex, actions, guiApp, dictionary] = await Promise.all([
      import("../../apps.ts"),
      import("../../windows/internal/index.ts"),
      import("../../windows.ts"),
      import("../../windows/toolkit-app.ts"),
      import("../dictionary.ts"),
    ]);
    return {
      registry,
      wm: {
        activateWindow: wmIndex.activateWindow,
        restoreWindow: actions.restoreWindow,
        frontmostWindow: guiApp.frontmostAppWindow,
        clampToViewport: wmIndex.clampToViewport,
      },
      serialize: safeJsonable,
      dictionary: { getVerbDecl: dictionary.getVerbDecl, validateArgs: dictionary.validateArgs },
    };
  })());
}

/** A dispatcher that asks `checkPermission` before it acts; without one it is
 *  the desktop's own. */
export async function dispatcherOf(checkPermission?: CheckPermission): Promise<Dispatcher> {
  const base = await dependencies();
  const gate = checkPermission ? { checkPermission } : {};
  const local = createAppDispatcher({ ...base, ...gate });
  const host = remoteAppsHost();
  if (!host) return local;
  const { APPS } = base.registry;
  return acrossProcesses(local, host, {
    apps: APPS,
    ...gate,
    raises: (id, verb) => base.dictionary?.getVerbDecl(APPS, id, verb)?.raises !== false,
  });
}

let own: Promise<LocalDispatcher> | null = null;
/** Runs what another of the desktop's programs asks of this process's app. */
export async function answerCall(id: string, call: RemoteAppCall): Promise<RemoteAppAnswer> {
  if (call.operation === "service")
    return { value: await answerService(id, call.args[0], call.args[1]) };
  if (call.operation === "properties") return { value: await serviceProperties(id) };
  if (isAppRequest(call.operation))
    return { value: await answerAppRequest(id, call.operation, call.args) };
  own ??= dependencies().then((base) => createAppDispatcher(base));
  return answerRemoteCall(await own, id, call);
}
