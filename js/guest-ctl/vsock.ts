// vsock.js — the /Ctl protocol over AF_VSOCK (js/guest-ctl), the wasm Linux
// guest's transport (nix-wasm#10 option 3, #66, nix-wasm#60 Phase 2). The host
// transport device (vendor/linux-wasm/runtime/virtio/vsock-device.js,
// VsockVirtioDevice) is handed in via the `vsock.onReady(device)` boot hook in
// js/linux/kernel-service.js. Protocol + seams contract: ./protocol.js.

import { CTL_PORT, handleCtlConnection } from "./protocol.ts";

/**
 * Install the /Ctl vsock service on a host VsockVirtioDevice: listen on CTL_PORT
 * and bind each guest-initiated connection to the /Ctl protocol. Called from the
 * `vsock.onReady(device)` boot hook. Returns a teardown fn that stops listening.
 * @param {{ listen: (port: number, cb: (conn: any) => void) => any, unlisten?: (port: number) => any }} device
 * @param {import("./protocol.ts").CtlSeams} seams
 * @param {{ port?: number }} [opts]
 * @returns {() => void}
 */
export function serveCtlVsock(
  device: {
    listen: (port: number, cb: (conn: any) => void) => any;
    unlisten?: (port: number) => any;
  },
  seams: import("./protocol.ts").CtlSeams,
  opts: { port?: number } = {},
): () => void {
  const port = opts.port ?? CTL_PORT;
  device.listen(port, (conn) => handleCtlConnection(conn, seams));
  return () => device.unlisten?.(port);
}
