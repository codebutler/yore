// Starts the AppleTalk file server's service (sdk/system/appletalk.ts) the
// first time a guest attaches to the virtual LAN — the cheapest honest
// trigger: only a VM can be a Mac looking for a server, so a desktop that
// never runs one never loads the engine, its worker or its wasm. From then on
// the service itself follows the LAN and the sharing settings.
//
// It follows vnet's state topic and nothing else. The topic string mirrors
// TOPIC_VNET_STATE: importing vnet.ts here would load the TCP/IP stack at
// boot, which boot.ts keeps lazy (internet-toast.ts does the same).

import { on as busOn } from "../sdk/system/bus.ts";

const TOPIC_VNET_STATE = "vnet:state";

interface PortsShape {
  readonly ports?: readonly { readonly attached?: boolean }[];
}

/** Watches for the first attached guest; returns the stop function. */
export function initAppleTalkTrigger(): () => void {
  let fired = false;
  const off = busOn<PortsShape>(TOPIC_VNET_STATE, (status) => {
    if (fired || !status.ports?.some((p) => p.attached)) return;
    fired = true;
    off();
    import("../sdk/system/appletalk.ts")
      .then(({ startAppleTalk }) => startAppleTalk())
      .catch((error: unknown) => {
        console.warn("[appletalk] the service did not start:", error);
      });
  });
  return () => {
    if (!fired) off();
  };
}
