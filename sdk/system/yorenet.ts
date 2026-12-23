// YoreNet's public face: whether the desktop is on the peer-to-peer fabric,
// coming online and going off it, and how much of it is in use. The fabric
// itself (Trystero, the probes, TURN, the traffic counters) is
// yorenet/internal/fabric.ts; a program talks to peers through a room
// (sdk/net/rooms.ts). This module has no UI: the tray and the Status window
// (shell/tray/yorenet*.ts) subscribe to what it publishes (issue #843).

/**
 * YoreNet, the desktop's peer-to-peer network: whether it is online, coming online, and what is on it.
 *
 * A program that talks to other desktops joins a room (`import "net/rooms"
 * for Rooms`), which comes online by itself; this is for a program that
 * shows the connection or waits on it. `networkState` is "offline",
 * "connecting" or "online", and `onNetworkStateChange` hears it change.
 *
 * @example
 * ```wren
 * import "system/yorenet" for YoreNet
 * System.print(YoreNet.peerStats.peerCount >= 0) //> true
 * YoreNet.onNetworkStateChange {|e| System.print("YoreNet is %(e.value)") }
 * YoreNet.ensureOnline()
 * //> YoreNet is connecting
 * //> YoreNet is online
 * ```
 *
 * @wren-service YoreNet
 */

import { systemPreference } from "../platform/system-preferences.ts";
import { readLocalStorage, writeLocalStorage } from "../platform/storage.ts";

export {
  TOPIC_NETWORK_STATE,
  TOPIC_NETWORK_PEER_STATS,
  TOPIC_NETWORK_PROGRESS,
  TOPIC_NETWORK_ACTIVITY,
  TOPIC_NETWORK_MESSAGE,
  networkState,
  peerStats,
  getState,
  getLastError,
  cancelConnect,
  ensureOnline,
  disconnect,
  noteActivity,
  getRelayCount,
  getConnections,
  getMessageLog,
  clearMessageLog,
  type NetworkState,
  type PeerStats,
  type ConnectError,
  type NetworkProgress,
  type JoinedRoom,
  type MessageLogOptions,
  type NetworkMessage,
} from "./yorenet/internal/fabric.ts";

const AUTO_CONNECT_KEY = systemPreference("yore.yorenet.autoConnect");

/** Whether desktop boot should connect to YoreNet. Enabled by default. */
export function getAutoConnect(): boolean {
  return readLocalStorage(AUTO_CONNECT_KEY) !== "0";
}

/** Save the next boot's policy without changing the current connection. */
export function setAutoConnect(enabled: boolean): void {
  writeLocalStorage(AUTO_CONNECT_KEY, enabled ? "1" : "0");
}
