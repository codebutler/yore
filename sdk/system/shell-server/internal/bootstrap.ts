// Shell-server bootstrap. Registers a Task Manager service row, joins the
// P2P lobby when the network is online, and binds vnet telnet (:23) + P2P
// host accept whenever serving is enabled.

import { promiseFrom } from "../../../std/promise.ts";
import { registerService, notifyServicesChanged } from "../../apps.ts";
import { getState, networkState } from "../../yorenet.ts";
import {
  followServing,
  getServingEnabledSync,
  setServingEnabled,
  servingEnabledProp,
} from "../config.ts";
import { askPeer } from "../../yorenet/internal/peer-request.ts";
import { access } from "./access.ts";
import { kickAll, listSessions, sessionCount } from "./sessions.ts";
import { isTelnetListening, startTelnetTcp, stopTelnetTcp } from "./tcp.ts";
import { isSshListening, startSshTcp, stopSshTcp } from "./ssh.ts";
import * as lobby from "./lobby.ts";
import * as p2pHost from "./p2p-host.ts";

let booted = false;
let unsubscribe: Array<() => unknown> = [];

function isActive() {
  return getServingEnabledSync() && (sessionCount() > 0 || isTelnetListening() || isSshListening());
}

function startListeners() {
  startTelnetTcp();
  startSshTcp();
  if (lobby.isStarted()) p2pHost.start((request) => askPeer(access, request));
}

function stopListeners() {
  stopTelnetTcp();
  stopSshTcp();
  p2pHost.stop();
}

function applyServing(on: boolean) {
  if (on) startListeners();
  else {
    stopListeners();
    kickAll();
  }
  if (lobby.isStarted())
    lobby.broadcastHello().catch((error: unknown) => {
      console.warn("[shell-server] re-announce failed:", error);
    });
  notifyServicesChanged();
}

async function startLobbyIfOnline() {
  if (getState() !== "online") return;
  try {
    await lobby.start();
    if (getServingEnabledSync()) startListeners();
    notifyServicesChanged();
  } catch (e) {
    console.error("[shell-server] lobby start failed:", e);
  }
}

function stopLobby() {
  stopListeners();
  kickAll();
  try {
    lobby.stop();
  } catch {
    /* */
  }
  notifyServicesChanged();
}

export function start() {
  return promiseFrom(() => {
    if (booted) return;
    booted = true;
    lobby.setHosting(true);

    registerService("shell-server", {
      label: "Shell Server",
      isActive,
      quit: () => setServingEnabled(false),
    });

    unsubscribe = [
      followServing(),
      networkState.on((next: string, prev: string | undefined) => {
        if (prev === undefined) return;
        if (next === "online" && prev !== "online") {
          startLobbyIfOnline().catch((e: unknown) => {
            console.warn("[shell-server] start failed:", e);
          });
        }
        if (prev === "online" && next !== "online") stopLobby();
      }),
      servingEnabledProp.on((_v: boolean, prev: boolean | undefined) => {
        if (prev === undefined) return;
        applyServing(getServingEnabledSync());
      }),
    ];

    // vnet telnet/ssh do NOT need Trystero. Start them before (and independently
    // of) the P2P lobby — otherwise a hung lobby.start() (mocknet / no relays)
    // leaves Settings saying "Remote shell on" while :23 never binds, and sync
    // guests (Flynn MacTCP ActiveOpen / Wine winsock) black-hole on a dead
    // listener.
    if (getServingEnabledSync()) {
      startTelnetTcp();
      startSshTcp();
    }

    // Lobby is best-effort for peer discovery; never gate local listeners on it.
    if (getState() === "online") {
      startLobbyIfOnline().catch((e: unknown) => {
        console.warn("[shell-server] lobby start failed:", e);
      });
    }
  });
}

/** Undoes start() when the desktop session ends: listeners closed, lobby
 *  left, subscriptions dropped, so nothing announces into a finished session
 *  and the next session starts it again. */
export function stop() {
  if (!booted) return;
  booted = false;
  lobby.setHosting(false);
  for (const off of unsubscribe.splice(0)) off();
  stopListeners();
  kickAll();
  try {
    lobby.stop();
  } catch {
    /* already stopped */
  }
}

/** Control-panel / scripting surface. */
export function getStatus() {
  return {
    serving: getServingEnabledSync(),
    telnetListening: isTelnetListening(),
    sshListening: isSshListening(),
    p2pLobby: lobby.isStarted(),
    roster: lobby.getRoster(),
    sessions: listSessions(),
  };
}

export { setServingEnabled, getServingEnabledSync, listSessions, kickAll };
export { kickSession } from "./sessions.ts";
export { openRemoteSession, listRemoteShells } from "./p2p-client.ts";
