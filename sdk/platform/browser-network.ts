import type { NetworkHost } from "./network-host.ts";
import { probeIceGathering } from "./webrtc-probe.ts";

// NetworkAwareNavigator — navigator.connection (non-standard but widely supported).
interface ConnectionInfo {
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
  addEventListener?: (type: string, fn: () => void) => void;
  removeEventListener?: (type: string, fn: () => void) => void;
}

interface NetworkAwareNavigator {
  connection?: ConnectionInfo;
}

function networkStatus(): {
  online: boolean;
  effectiveType: string | null;
  downlink: number | null;
  rtt: number | null;
} {
  const conn = (navigator as unknown as NetworkAwareNavigator).connection;
  return {
    online: navigator.onLine,
    effectiveType: conn?.effectiveType ?? null,
    downlink: conn?.downlink ?? null,
    rtt: conn?.rtt ?? null,
  };
}

function onNetworkChange(fn: () => void): () => void {
  const conn = (navigator as unknown as NetworkAwareNavigator).connection;
  if (!conn) {
    // No connection API, only listen to window online/offline
    const handleOnline = () => {
      fn();
    };
    const handleOffline = () => {
      fn();
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }
  // Listen to both window events and connection.change
  const handleOnline = () => {
    fn();
  };
  const handleOffline = () => {
    fn();
  };
  const handleChange = () => {
    fn();
  };
  window.addEventListener("online", handleOnline);
  window.addEventListener("offline", handleOffline);
  conn.addEventListener?.("change", handleChange);
  return () => {
    window.removeEventListener("online", handleOnline);
    window.removeEventListener("offline", handleOffline);
    conn.removeEventListener?.("change", handleChange);
  };
}

const browserPeerConnection = (): typeof RTCPeerConnection | null =>
  typeof globalThis.RTCPeerConnection === "function" ? globalThis.RTCPeerConnection : null;

export const browserNetwork: NetworkHost = {
  read: networkStatus,
  subscribe: onNetworkChange,
  peerConnection: browserPeerConnection,
  probe: (stunUrls, timeoutMs, callbacks) =>
    probeIceGathering(browserPeerConnection(), "rtcpc-unavailable", stunUrls, timeoutMs, callbacks),
};
