// Shell-server bootstrap. Registers a Task Manager service row and binds
// vnet telnet (:23) whenever serving is enabled. P2P + SSH doors land later
// on the same serving switch / session table.

import { registerService, notifyServicesChanged } from "../app-registry.ts";
import { getServingEnabledSync, setServingEnabled, servingEnabledProp } from "./config.ts";
import { kickAll, listSessions, sessionCount } from "./sessions.ts";
import { isTelnetListening, startTelnetTcp, stopTelnetTcp } from "./tcp.ts";

let booted = false;

function isActive() {
  return getServingEnabledSync() && (sessionCount() > 0 || isTelnetListening());
}

function applyServing(on: boolean) {
  if (on) startTelnetTcp();
  else {
    stopTelnetTcp();
    kickAll();
  }
  notifyServicesChanged();
}

export async function start() {
  if (booted) return;
  booted = true;

  registerService("shell-server", {
    label: "Shell Server",
    isActive,
    quit: () => setServingEnabled(false),
  });

  servingEnabledProp.on((_v: boolean, prev: boolean | undefined) => {
    if (prev === undefined) return;
    applyServing(getServingEnabledSync());
  });

  if (getServingEnabledSync()) applyServing(true);
}

/** Control-panel / scripting surface. */
export function getStatus() {
  return {
    serving: getServingEnabledSync(),
    telnetListening: isTelnetListening(),
    sessions: listSessions(),
  };
}

export { setServingEnabled, getServingEnabledSync, listSessions, kickAll };
export { kickSession } from "./sessions.ts";
