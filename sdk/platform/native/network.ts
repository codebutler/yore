import type { NetworkHost } from "../network-host.ts";
import { probeIceGathering } from "../webrtc-probe.ts";

/** OS interface presence, not proof of Internet or YoreNet reachability.
 *  `peerConnection` is the native RTCPeerConnection (peer-connection.ts over
 *  libyore-rtc.dylib), or null when that library is not built: then the
 *  probe reports YoreNet unavailable, by name. */
export function createNativeNetwork(
  readOnline: () => boolean,
  peerConnection: typeof RTCPeerConnection | null = null,
): NetworkHost {
  const nativeNetwork: NetworkHost = {
    read: () => ({
      online: readOnline(),
      effectiveType: null,
      downlink: null,
      rtt: null,
    }),
    subscribe(listener) {
      let online = nativeNetwork.read().online;
      const timer = setInterval(() => {
        const next = nativeNetwork.read().online;
        if (next !== online) {
          online = next;
          listener();
        }
      }, 2000);
      return () => {
        clearInterval(timer);
      };
    },
    peerConnection: () => peerConnection,
    probe: (stunUrls, timeoutMs, callbacks) =>
      probeIceGathering(
        peerConnection,
        "native-webrtc-unavailable",
        stunUrls,
        timeoutMs,
        callbacks,
      ),
  };

  return nativeNetwork;
}
