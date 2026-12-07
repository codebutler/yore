// Starts the SMB file server & neighbor browser (sdk/system/smb.ts) the first
// time a guest attaches to the virtual LAN — zero boot cost for desktops that
// never run a VM. Mirrors shell/appletalk-trigger.ts without importing vnet.ts.

import { on as busOn } from "../sdk/system/bus.ts";

const TOPIC_VNET_STATE = "vnet:state";

interface PortsShape {
  readonly ports?: readonly { readonly attached?: boolean }[];
}

/** Watches for the first attached guest; returns the stop function. */
export function initSmbTrigger(): () => void {
  let fired = false;
  const off = busOn<PortsShape>(TOPIC_VNET_STATE, (status) => {
    if (fired || !status.ports?.some((p) => p.attached)) return;
    fired = true;
    off();
    import("../sdk/system/smb.ts")
      .then(({ startSmb }) => startSmb())
      .catch((error: unknown) => {
        console.warn("[smb] the service did not start:", error);
      });
  });
  return () => {
    if (!fired) off();
  };
}
