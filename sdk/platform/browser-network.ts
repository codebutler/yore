import type { NetworkHost } from "./network-host.ts";
import type { WebRtcProbeCallbacks, WebRtcProbeResult } from "./network-probe.ts";

/** Gather ICE candidates until public reachability is proven or time expires. */
function probeWebRtcConnectivity(
  stunUrls: readonly string[],
  timeoutMs: number,
  callbacks: WebRtcProbeCallbacks = {},
): Promise<WebRtcProbeResult> {
  if (typeof globalThis.RTCPeerConnection !== "function")
    return Promise.resolve({
      ok: false,
      unavailable: true,
      reason: "rtcpc-unavailable",
      candidates: [],
    });
  return new Promise((resolve) => {
    let connection: RTCPeerConnection;
    try {
      connection = new RTCPeerConnection({
        iceServers: stunUrls.map((url) => ({ urls: url })),
      });
    } catch {
      resolve({ ok: false, reason: "rtcpc-construct-failed", candidates: [] });
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
    let sawHost = false;
    const candidates: string[] = [];
    const finish = (ok: boolean, reason: string): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try {
        connection.close();
      } catch {
        /* already closed */
      }
      resolve({ ok, reason, candidates });
    };

    connection.onicecandidate = (event) => {
      const candidate = event.candidate?.candidate ?? "";
      if (!candidate) return;
      candidates.push(candidate);
      if (!sawHost && candidate.includes(" typ host ")) {
        sawHost = true;
        try {
          callbacks.onHostCandidate?.();
        } catch {
          /* observer failures do not invalidate connectivity */
        }
      }
      if (candidate.includes(" typ srflx ")) {
        try {
          callbacks.onReflexiveCandidate?.(candidate);
        } catch {
          /* observer failures do not invalidate connectivity */
        }
        finish(true, "srflx-seen");
      }
    };

    connection.createDataChannel("probe");
    void connection
      .createOffer()
      .then((offer) => connection.setLocalDescription(offer))
      .catch((error: Error) => finish(false, `createOffer-failed: ${error.message}`));
    timer = setTimeout(() => finish(false, "timeout"), timeoutMs);
  });
}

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
    const handleOnline = () => fn();
    const handleOffline = () => fn();
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }
  // Listen to both window events and connection.change
  const handleOnline = () => fn();
  const handleOffline = () => fn();
  const handleChange = () => fn();
  window.addEventListener("online", handleOnline);
  window.addEventListener("offline", handleOffline);
  conn.addEventListener?.("change", handleChange);
  return () => {
    window.removeEventListener("online", handleOnline);
    window.removeEventListener("offline", handleOffline);
    conn.removeEventListener?.("change", handleChange);
  };
}

export const browserNetwork: NetworkHost = {
  read: networkStatus,
  subscribe: onNetworkChange,
  probe: probeWebRtcConnectivity,
};
