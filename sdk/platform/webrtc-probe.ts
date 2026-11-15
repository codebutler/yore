// The WebRTC reachability probe, shared by every host: gather ICE candidates
// with the host's RTCPeerConnection class (the browser's, or the native
// host's over libdatachannel) and report whether a public address was found.
import type { WebRtcProbeCallbacks, WebRtcProbeResult } from "./network-probe.ts";

/** Gather ICE candidates with the host's peer connection class until public
 *  reachability is proven (a server-reflexive candidate) or time expires.
 *  `missing` is the reason reported when the host has no class. */
export function probeIceGathering(
  PeerConnection: typeof RTCPeerConnection | null,
  missing: string,
  stunUrls: readonly string[],
  timeoutMs: number,
  callbacks: WebRtcProbeCallbacks = {},
): Promise<WebRtcProbeResult> {
  if (!PeerConnection)
    return Promise.resolve({ ok: false, unavailable: true, reason: missing, candidates: [] });
  return new Promise((resolve) => {
    let connection: RTCPeerConnection;
    try {
      connection = new PeerConnection({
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
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "unknown failure";
        finish(false, `createOffer-failed: ${message}`);
      });
    timer = setTimeout(() => {
      finish(false, "timeout");
    }, timeoutMs);
  });
}
