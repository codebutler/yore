// What this computer serves its neighbors beside its files, as `yore-netd`
// serves it whatever apps run: the user's web site, and a shell. Both are off
// until the user switches them on; the switches are settings, which every
// process hears.
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { serveOnBus } from "../../../sdk/platform/native/linux/service-bus.ts";
import { on } from "../../../sdk/system/bus.ts";
import { sharingEnabledProp } from "../../../sdk/system/neighbors/identity.ts";
import {
  TOPIC_SHARING_REQUEST,
  recentSharingClients,
} from "../../../sdk/system/sharing/internal/activity.ts";
import { access } from "../../../sdk/system/shell-server/internal/access.ts";
import {
  TOPIC_SHELL_SESSIONS,
  listSessions,
} from "../../../sdk/system/shell-server/internal/sessions.ts";
import * as web from "../../../sdk/system/web/internal/bootstrap.ts";
import { serveLocal } from "../../../sdk/system/web/internal/host.ts";
import type { WebReqPayload } from "../../../sdk/system/web/protocol.ts";
import { clearLog, getLog, getStats, subscribe } from "../../../sdk/system/web/request-log.ts";
import { TOPIC_KV_CHANGED } from "../../../sdk/system/web/storage.ts";
import { SHARING_SERVICE, type SharingServiceState } from "../linux-app/sharing-state.ts";
import { runPages } from "./pages.ts";
import type { DesktopUser } from "./remote-desktop.ts";
import { startRemoteShell } from "./remote-shell.ts";

const callsFor = (user: Pick<DesktopUser, "controlled"> | null) => ({
  // As it would come from a visitor: `serve` takes nothing on trust.
  serve: (request: unknown) => serveLocal(request as WebReqPayload),
  clearLog: () => {
    clearLog();
  },
  /** They are asked about again; false while someone uses the desktop from afar. */
  forgetShellPeer: (key: unknown) => !user?.controlled() && access.forget(String(key)),
});

/** What `SharingServiceState` is asked for by name. */
export type SharingCalls = ReturnType<typeof callsFor>;

export async function startSharingService(
  bus: DBusConnection,
  /** Whom a shell is asked of; without a desktop nobody has one. */
  user: DesktopUser | null,
): Promise<{
  /** Ends the shells, and gives nobody another. */
  readonly hangUp: () => void;
  readonly stop: () => Promise<void>;
}> {
  const endPages = runPages();
  let kept = 0;
  const served = serveOnBus(bus, SHARING_SERVICE, {
    read: (): SharingServiceState => ({
      files: sharingEnabledProp.get(),
      web: { ...getStats(), log: getLog(), kept },
      recent: recentSharingClients(),
      shell: { ...access.state.get(), sessions: listSessions() },
    }),
    calls: callsFor(user),
  });
  const quiet = [
    sharingEnabledProp.on(served.changed),
    subscribe(served.changed),
    on(TOPIC_SHARING_REQUEST, served.changed),
    on(TOPIC_SHELL_SESSIONS, served.changed),
    access.state.on(served.changed),
    on(TOPIC_KV_CHANGED, () => {
      kept++;
      served.changed();
    }),
  ];
  let shell = user && startRemoteShell(user);
  const hangUp = () => {
    shell?.stop();
    shell = null;
  };
  await web.startWeb();
  return {
    hangUp,
    async stop() {
      for (const stop of quiet) stop();
      served.stop();
      web.stop();
      hangUp();
      await endPages();
    },
  };
}
