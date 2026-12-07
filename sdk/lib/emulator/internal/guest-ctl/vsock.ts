// vsock.js — the /Ctl protocol over AF_VSOCK (sdk/lib/emulator/internal/guest-ctl), the wasm Linux
// guest's transport (nix-wasm#10 option 3, #66, nix-wasm#60 Phase 2). The host
// transport device (vendor/linux-wasm/runtime/virtio/vsock-device.ts,
// VsockVirtioDevice) is handed in via the `vsock.onReady(device)` boot hook in
// sdk/lib/linux.js. Protocol + seams contract: ./protocol.js.

import {
  CTL_PORT,
  handleCtlConnection,
  type CtlSeams,
} from "../../../../system/vnet/internal/guest-ctl/protocol.ts";

// The per-connection callback surface VsockVirtioDevice yields — structurally
// the same onData/write/onClose/close shape as protocol.ts's (unexported)
// CtlConnection, so handleCtlConnection accepts it unchanged.
interface VsockConn {
  onData: (cb: (b: Uint8Array) => void) => void;
  onClose?: (cb: () => void) => void;
  write: (b: Uint8Array) => void;
  close?: () => void;
}

// The subset of vendor/linux-wasm/runtime/virtio/vsock-device.ts's
// VsockVirtioDevice this module drives — just enough to register/unregister a
// host-side port listener (mirrors sdk/system/vnet/internal/services.ts's TcpStack comment:
// vendor/ is excluded from the project tsconfig, so this is hand-declared
// from actual usage rather than imported).
interface VsockDevice {
  listen: (port: number, cb: (conn: VsockConn) => void) => void;
  unlisten?: (port: number) => void;
}

/**
 * Install the /Ctl vsock service on a host VsockVirtioDevice: listen on CTL_PORT
 * and bind each guest-initiated connection to the /Ctl protocol. Called from the
 * `vsock.onReady(device)` boot hook. Returns a teardown fn that stops listening.
 * @param {VsockDevice} device
 * @param {CtlSeams} seams
 * @param {{ port?: number }} [opts]
 * @returns {() => void}
 */
export function serveCtlVsock(
  device: VsockDevice,
  seams: CtlSeams,
  opts: { port?: number } = {},
): () => void {
  const port = opts.port ?? CTL_PORT;
  device.listen(port, (conn) => {
    handleCtlConnection(conn, seams);
  });
  return () => device.unlisten?.(port);
}
