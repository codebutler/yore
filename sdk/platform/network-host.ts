import type { WebRtcProbeCallbacks, WebRtcProbeResult } from "./network-probe.ts";
export interface NetworkHost {
  read(): {
    online: boolean;
    effectiveType: string | null;
    downlink: number | null;
    rtt: number | null;
  };
  subscribe(listener: () => void): () => void;
  /** The WebRTC peer connection class this host provides (the browser's own,
   *  or the native host's over libdatachannel), or null when it has none.
   *  YoreNet hands it to Trystero, so peers connect on every host the same way. */
  peerConnection(): typeof RTCPeerConnection | null;
  probe(
    stunUrls: readonly string[],
    timeoutMs: number,
    callbacks: WebRtcProbeCallbacks,
  ): Promise<WebRtcProbeResult>;
}
let current: NetworkHost | null = null;
export function networkHost(): NetworkHost {
  if (!current) throw new Error("Network host is not bound");
  return current;
}
export function bindNetworkHost(host: NetworkHost): () => void {
  if (current) throw new Error("Network host is already bound");
  current = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === host) current = null;
  };
}
