// Browser connectivity probes expressed as plain values and callbacks.

export interface WebRtcProbeResult {
  readonly ok: boolean;
  readonly reason: string;
  readonly candidates: readonly string[];
}

export interface WebRtcProbeCallbacks {
  readonly onHostCandidate?: () => void;
  readonly onReflexiveCandidate?: (candidate: string) => void;
}

/** Gather ICE candidates until public reachability is proven or time expires. */
export function probeWebRtcConnectivity(
  stunUrls: readonly string[],
  timeoutMs: number,
  callbacks: WebRtcProbeCallbacks = {},
): Promise<WebRtcProbeResult> {
  if (typeof globalThis.RTCPeerConnection !== "function")
    return Promise.resolve({ ok: false, reason: "rtcpc-unavailable", candidates: [] });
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

    let finished = false;
    let sawHost = false;
    const candidates: string[] = [];
    const finish = (ok: boolean, reason: string): void => {
      if (finished) return;
      finished = true;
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
    setTimeout(() => finish(false, "timeout"), timeoutMs);
  });
}
