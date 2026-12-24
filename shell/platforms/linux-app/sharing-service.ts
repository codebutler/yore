// What this computer serves its neighbors, as a program of Yore's shows it on
// Linux, where `yore-netd` serves it (../linux-netd/sharing.ts). The switches
// are settings, which that hears.
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { serviceOnBus } from "../../../sdk/platform/native/linux/service-bus.ts";
import { errorText } from "../../../sdk/std/errors.ts";
import { emit } from "../../../sdk/system/bus.ts";
import { sharingEnabledProp } from "../../../sdk/system/neighbors/identity.ts";
import { hearSharingClients } from "../../../sdk/system/sharing/internal/activity.ts";
import { followServing as followShellServing } from "../../../sdk/system/shell-server/config.ts";
import { followServing as followWebServing } from "../../../sdk/system/web/config.ts";
import {
  setWebRequestLogWorkerTransport,
  setWebSiteTransport,
} from "../../../sdk/system/web/internal/transport.ts";
import type { WebResp } from "../../../sdk/system/web/protocol.ts";
import type { RequestEntry } from "../../../sdk/system/web/request-log.ts";
import { TOPIC_KV_CHANGED } from "../../../sdk/system/web/storage.ts";
import { access } from "../../../sdk/system/shell-server/internal/access.ts";
import { setShellServerWorkerTransport } from "../../../sdk/system/shell-server/internal/transport.ts";
import { notify } from "../../../sdk/system/notify.ts";
import type { SharingCalls } from "../linux-netd/sharing.ts";
import { SHARING_SERVICE, type SharingServiceState } from "./sharing-state.ts";

/** Shows and steers the service of `connection`'s bus until released. */
export function followSharing(connection: () => Promise<DBusConnection>): () => void {
  const service = serviceOnBus<SharingServiceState>(connection, SHARING_SERVICE);
  const ask = <Value>(member: keyof SharingCalls, ...args: readonly unknown[]) =>
    service.ask<Value>(member, ...args);
  const seen = new Set<(entry: RequestEntry | null) => void>();
  let before: SharingServiceState | null = null;
  const unhear = service.subscribe(() => {
    const state = service.read();
    const last = before;
    before = state;
    if (!state) return;
    if (last?.files !== state.files) sharingEnabledProp.set(state.files);
    hearSharingClients(state.recent);
    const { trusted, blocked } = state.shell;
    access.state.set({ trusted, blocked });
    if (last && last.web.kept !== state.web.kept) emit(TOPIC_KV_CHANGED, null);
    if (last?.web.total !== state.web.total) for (const listener of seen) listener(state.web.last);
  });
  const releases = [
    followWebServing(),
    followShellServing(),
    setWebSiteTransport({ serve: (request) => ask<WebResp>("serve", request) }),
    setShellServerWorkerTransport({
      forgetPeer(pubkey) {
        ask<boolean>("forgetShellPeer", pubkey)
          .then((done) => {
            if (done) return;
            notify("You can't change this during a remote session. Disconnect first.", {
              title: "Remote Shell",
            });
          })
          .catch((error: unknown) => {
            notify(errorText(error), { title: "Remote Shell" });
          });
        return true;
      },
    }),
    setWebRequestLogWorkerTransport({
      getLog: () => service.read()?.web.log ?? [],
      getStats() {
        const { total = 0, last = null, peerCount = 0 } = service.read()?.web ?? {};
        return { total, last, peerCount };
      },
      clearLog() {
        ask("clearLog").catch((error: unknown) => {
          console.warn("[yorenet] the site's log stays:", String(error));
        });
      },
      subscribe(listener) {
        seen.add(listener);
        return () => seen.delete(listener);
      },
    }),
  ];
  return () => {
    unhear();
    for (const release of releases) release();
    service.dispose();
  };
}
