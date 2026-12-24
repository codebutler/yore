// Whether this computer is on YoreNet, and the switch, as Settings shows
// them. A browser's desktop is on it itself; on Linux a service of the
// computer's is (`yore-netd`), whatever apps run.
import {
  yoreNetServiceHost,
  type YoreNetAway,
  type YoreNetOffer,
  type YoreNetServiceState,
} from "../platform/yorenet-service.ts";
import { ownTestNetwork } from "./yorenet/internal/relays.ts";
import { disconnect, ensureOnline, getRelayCount, networkState, peerStats } from "./yorenet.ts";

export interface YoreNetConnection {
  read(): YoreNetServiceState;
  subscribe(listener: () => void): () => void;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
}

const NOT_RUNNING: YoreNetServiceState = {
  state: "offline",
  error: "",
  relays: 0,
  peerCount: 0,
  roomCount: 0,
  txBytes: 0,
  rxBytes: 0,
};

/** YoreNet as this computer is connected to it: its own service's where it
 *  has one, else this desktop's. */
export function yoreNetConnection(): YoreNetConnection {
  const service = yoreNetServiceHost();
  if (service)
    return {
      read: (): YoreNetServiceState => service.read() ?? NOT_RUNNING,
      subscribe: service.subscribe.bind(service),
      connect: service.connect.bind(service),
      disconnect: service.disconnect.bind(service),
    };
  return {
    read: (): YoreNetServiceState => ({
      ...peerStats.get(),
      state: networkState.get(),
      error: "",
      relays: getRelayCount(),
    }),
    subscribe(listener: () => void) {
      const stops = [networkState.on(listener), peerStats.on(listener)];
      return () => {
        for (const stop of stops) stop();
      };
    },
    connect: ensureOnline,
    disconnect,
  };
}

/** Whether this desktop is under test: it meets others at the test's own
 *  relay or nobody, never on YoreNet. */
export const onTestNetwork = (): boolean => ownTestNetwork() !== null;

/** Whether sync and the web site go on after logging out, where that can be
 *  set; null where it cannot. */
export const yoreNetAway = (): YoreNetAway | null => yoreNetServiceHost()?.away ?? null;

/** Whether this computer can offer neighbors `what` at all. */
export const canOffer = (what: YoreNetOffer): boolean =>
  yoreNetServiceHost()?.offers.has(what) ?? true;
