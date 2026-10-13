import type { NetworkHost } from "../network-host.ts";

/** OS interface presence, not proof of Internet or YoreNet reachability. */
export function createNativeNetwork(readOnline: () => boolean): NetworkHost {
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
      return () => clearInterval(timer);
    },
    async probe() {
      return { ok: false, unavailable: true, reason: "native-webrtc-unavailable", candidates: [] };
    },
  };

  return nativeNetwork;
}
