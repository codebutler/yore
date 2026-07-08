// tcp.js — the /Ctl protocol over the virtual LAN (js/guest-ctl). Registers a
// TCP listener on the vnet gateway at CTL_PORT so any guest with a plain TCP
// stack — a Machines (v86) guest, or the wasm Linux guest if it prefers TCP —
// can drive the desktop. No agent required: the protocol is nc-able, e.g.
//   printf 'OPEN 4\ncalc' | nc <gateway> 1024
// Protocol + seams contract: ./protocol.js. Wired by js/guest-services.js.

import { registerService, connSurface } from "../vnet/services.js";
import { CTL_PORT, handleCtlConnection } from "./protocol.js";

/**
 * Register the /Ctl service on the virtual LAN. The listener starts when the
 * LAN is up (now, if already enabled). Returns the unregister handle.
 * @param {import("./protocol.js").CtlSeams} seams
 * @param {{ port?: number }} [opts]
 * @returns {{ port: number, unregister: () => void }}
 */
export function serveCtlTcp(seams, opts = {}) {
  const port = opts.port ?? CTL_PORT;
  return registerService({
    port,
    label: "/Ctl desktop control",
    onConnection(conn) {
      handleCtlConnection(connSurface(conn), seams);
    },
  });
}
