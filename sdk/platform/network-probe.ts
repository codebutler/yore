import { networkHost } from "./network-host.ts";
// Browser connectivity probes expressed as plain values and callbacks.

export interface WebRtcProbeResult {
  readonly ok: boolean;
  readonly unavailable?: true;
  readonly reason: string;
  readonly candidates: readonly string[];
}

export interface WebRtcProbeCallbacks {
  readonly onHostCandidate?: () => void;
  readonly onReflexiveCandidate?: (candidate: string) => void;
}

export function probeWebRtcConnectivity(
  stunUrls: readonly string[],
  timeoutMs: number,
  callbacks: WebRtcProbeCallbacks = {},
): Promise<WebRtcProbeResult> {
  return networkHost().probe(stunUrls, timeoutMs, callbacks);
}
