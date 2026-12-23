// net-backend.ts — the main-thread NetBackend for the WASI net bridge. It turns
// the abstract connect/resolve the net-bridge socket table needs into action on
// the ONE virtual network: the vnet lwIP stack (sdk/system/vnet/internal/). It does NOT open its
// own Wisp client — every socket a terminal net program (curl, later wget) opens
// is originated via `vnet.hostConnect`, so lwIP routes it (a LAN destination
// switches across the bridge to a Machines guest; an off-LAN one is forwarded
// out the wan0 TUN and re-originated by the slirp terminator as a Wisp stream).
// Names resolve through `vnet.hostResolve`, the same gateway resolver guests use.
//
// This is what makes terminal `curl` a first-class citizen of the virtual LAN:
// `curl http://10.0.2.100/` reaches a running VM, and `curl https://example.com`
// reaches the internet, over the SAME stack, with the SAME consent + uplink the
// rest of the desktop uses. The uplink WebSocket is owned by the wan0 terminator
// alone — there is no second one.
//
// First use with the network off brings the stack up (and, for an off-LAN
// destination with the uplink off, fires the same "Connect to the Internet?"
// consent hostConnect/hostResolve already drive). A decline surfaces to the
// guest as a connection/resolution failure. Kept DOM-free at load: vnet is
// imported lazily so this module stays headless-importable (bun test / no-DOM).

import type { Opener } from "../../../vnet/internal/reach.ts";
import type { NetBackend, SockStream } from "./net-bridge.ts";

/** The vnet surface this backend drives — injected so it's headless-testable
 *  and so the heavy vnet module (which pulls in the tcpip stack) loads lazily. */
export interface VnetSeam {
  isEnabled(): boolean;
  enable(opts?: { persist?: boolean }): Promise<void>;
  hostConnect(host: string, port: number, opener: Opener): Promise<SockStream>;
  hostResolve(host: string): Promise<string | null>;
  /** pc's own gateway IPv4 (dotted), or null when the network is down. */
  hostAddress(): string | null;
}

export interface NetProvider {
  backend: NetBackend;
  /** No-op: the backend holds no socket of its own (the wan0 terminator owns
   *  the single uplink). Present so callers can dispose uniformly. */
  dispose(): void;
}

/** The real vnet, dynamically imported once so load stays DOM-free. */
let vnetSeam: Promise<VnetSeam> | null = null;
function loadVnet(): Promise<VnetSeam> {
  return (vnetSeam ??= import("../../../vnet.ts") as Promise<VnetSeam>);
}

/**
 * Build a NetProvider that drives the vnet stack for `opener`: this computer's
 * own listeners answer by it. `vnet` is injected in tests; production lazily
 * imports sdk/system/vnet.ts.
 */
export function createVnetNetProvider(
  opener: Opener,
  vnet: () => Promise<VnetSeam> = loadVnet,
): NetProvider {
  /** Ensure the virtual network is up before any socket work. */
  async function ready(): Promise<VnetSeam> {
    const v = await vnet();
    if (!v.isEnabled()) await v.enable({ persist: false });
    return v;
  }

  const backend: NetBackend = {
    // hostConnect returns a HostSocket — structurally the SockStream the bridge
    // drives (send/close/onData/onClose(error)). lwIP does the routing.
    async connect(host, port) {
      const v = await ready();
      return v.hostConnect(host, port, opener);
    },
    async resolve(host) {
      const v = await ready();
      return v.hostResolve(host);
    },
    async localAddr() {
      const v = await ready();
      return v.hostAddress();
    },
  };

  return { backend, dispose() {} };
}

/** One provider for each kind of caller — one desktop, one virtual network. */
const shared = new Map<Opener, NetProvider>();
export function getSharedNetProvider(opener: "terminal" | "emulated"): NetProvider {
  let provider = shared.get(opener);
  if (!provider) shared.set(opener, (provider = createVnetNetProvider(opener)));
  return provider;
}
