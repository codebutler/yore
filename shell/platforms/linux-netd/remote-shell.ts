// Shells of the user's for people at other computers, as `yore-netd` gives
// them: over YoreNet only, by the rules of the desktop's visitors. The user at
// the desktop is asked, sees who has one and can end it, and none is there
// while the desktop is locked.
import { on } from "../../../sdk/system/bus.ts";
import {
  followServing,
  getServingEnabledSync,
  servingEnabledProp,
} from "../../../sdk/system/shell-server/config.ts";
import { access } from "../../../sdk/system/shell-server/internal/access.ts";
import * as lobby from "../../../sdk/system/shell-server/internal/lobby.ts";
import * as p2pHost from "../../../sdk/system/shell-server/internal/p2p-host.ts";
import {
  TOPIC_SHELL_SESSIONS,
  kickAll,
  kickSession,
  listSessions,
  registerSessionFactory,
} from "../../../sdk/system/shell-server/internal/sessions.ts";
import { getState, networkState } from "../../../sdk/system/yorenet.ts";
import { createAdmission, type DesktopUser } from "./remote-desktop.ts";
import { shellFactory } from "./shells.ts";

export function startRemoteShell(user: DesktopUser): { stop(): void } {
  registerSessionFactory(shellFactory());
  lobby.setHosting(true);
  const admission = createAdmission(access, user.ask, ["shell"]);
  const guests = user.serve({
    wanted: getServingEnabledSync,
    here: () =>
      listSessions().map(({ id, peer, name }) => ({
        id,
        name,
        key: peer,
        control: false,
        shell: true,
      })),
    sendAway(id) {
      const session = listSessions().find((each) => each.id === id);
      if (session) admission.sentAway(session.peer, ["shell"]);
      kickSession(id);
    },
  });

  /** One agreed to just before the screen locked may open just after. */
  const keepOut = () => {
    if (!user.open() && listSessions().length > 0) kickAll();
  };
  const serve = () => {
    if (getServingEnabledSync() && lobby.isStarted())
      p2pHost.start((request) =>
        user.open() ? admission.ask(request) : Promise.resolve("deny" as const),
      );
    else p2pHost.stop();
  };
  const announce = () => {
    if (lobby.isStarted())
      lobby.broadcastHello().catch((error: unknown) => {
        console.warn("[yore-netd] neighbors do not know of the shell:", error);
      });
  };
  const network = () => {
    if (getState() !== "online") {
      p2pHost.stop();
      lobby.stop();
      return;
    }
    lobby.start().then(serve, (error: unknown) => {
      console.warn("[yore-netd] no shell on YoreNet:", error);
    });
  };
  const quiet = [
    followServing(),
    networkState.on((_state, before) => {
      if (before !== undefined) network();
    }),
    servingEnabledProp.on((_on, before) => {
      if (before === undefined) return;
      serve();
      guests.changed();
      announce();
    }),
    on(TOPIC_SHELL_SESSIONS, () => {
      keepOut();
      guests.changed();
    }),
    user.onChanged(keepOut),
  ];
  network();
  return {
    stop() {
      for (const stop of quiet) stop();
      p2pHost.stop();
      kickAll();
      lobby.stop();
      guests.stop();
    },
  };
}
