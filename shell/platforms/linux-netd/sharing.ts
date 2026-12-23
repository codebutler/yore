// What this computer serves its neighbors beside its files, as `yore-netd`
// serves it whatever apps run: the user's web site. Off until the user
// switches it on; the switches are settings, which every process hears.
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { serveOnBus } from "../../../sdk/platform/native/linux/service-bus.ts";
import { on } from "../../../sdk/system/bus.ts";
import {
  TOPIC_SHARING_REQUEST,
  recentSharingClients,
} from "../../../sdk/system/sharing/internal/activity.ts";
import * as web from "../../../sdk/system/web/internal/bootstrap.ts";
import { serveLocal } from "../../../sdk/system/web/internal/host.ts";
import type { WebReqPayload } from "../../../sdk/system/web/protocol.ts";
import { clearLog, getLog, getStats, subscribe } from "../../../sdk/system/web/request-log.ts";
import { TOPIC_KV_CHANGED } from "../../../sdk/system/web/storage.ts";
import { SHARING_SERVICE, type SharingServiceState } from "../linux-app/sharing-service.ts";
import { runPages } from "./pages.ts";

const calls = {
  // As it would come from a visitor: `serve` takes nothing on trust.
  serve: (request: unknown) => serveLocal(request as WebReqPayload),
  clearLog: () => {
    clearLog();
  },
};

/** What `SharingServiceState` is asked for by name. */
export type SharingCalls = typeof calls;

export async function startSharingService(bus: DBusConnection): Promise<() => Promise<void>> {
  const endPages = runPages();
  let kept = 0;
  const served = serveOnBus<SharingServiceState>(bus, SHARING_SERVICE, {
    read: () => ({
      web: { ...getStats(), log: getLog(), kept },
      recent: recentSharingClients(),
    }),
    calls,
  });
  const quiet = [
    subscribe(served.changed),
    on(TOPIC_SHARING_REQUEST, served.changed),
    on(TOPIC_KV_CHANGED, () => {
      kept++;
      served.changed();
    }),
  ];
  await web.start();
  return async () => {
    for (const stop of quiet) stop();
    served.stop();
    web.stop();
    await endPages();
  };
}
