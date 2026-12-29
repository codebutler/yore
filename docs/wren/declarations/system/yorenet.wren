// import "system/yorenet" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// YoreNet, the desktop's peer-to-peer network: whether it is online, coming
// online, and what is on it.
class YoreNet {
  // The bus topic `networkState` changes on.
  static TOPIC_NETWORK_STATE = "yore.network.state"

  // The bus topic `peerStats` changes on.
  static TOPIC_NETWORK_PEER_STATS = "yore.network.peer-stats"

  // The bus topic the connect sequence narrates itself on (a
  // NetworkProgress).
  static TOPIC_NETWORK_PROGRESS = "yore.network.progress"

  // The bus topic YoreNet traffic flashes on (the tray's modem glyph).
  static TOPIC_NETWORK_ACTIVITY = "yore.network.activity"

  // The bus topic each YoreNet message is announced on as it goes (raw,
  // unlike `getMessageLog`).
  static TOPIC_NETWORK_MESSAGE = "yore.network.message"

  // Whether the desktop is on YoreNet: "offline", "connecting" or "online".
  static networkState as "offline" or "connecting" or "online" // read-only

  // How much of YoreNet the desktop is using: peers, rooms and traffic, kept
  // current.
  static peerStats as PeerStats // read-only

  // Whether desktop boot should connect to YoreNet. Enabled by default.
  static getAutoConnect() as Bool

  // Save the next boot's policy without changing the current connection.
  static setAutoConnect(enabled as Bool)

  // Fires each time networkState changes, for as long as the program runs.
  static onNetworkStateChange(fn as Fn(NetworkStateChangeEvent))

  // Fires each time peerStats changes, for as long as the program runs.
  static onPeerStatsChange(fn as Fn(PeerStatsChangeEvent))

  // Whether the desktop is on YoreNet now: `networkState`'s current value.
  static getState() as "offline" or "connecting" or "online"

  // Why the last attempt to come online failed, or null.
  static getLastError() as ConnectError or Null

  // Stops coming online, if the desktop is still connecting.
  static cancelConnect()

  // Brings the desktop onto YoreNet, and returns once it is online.
  static ensureOnline()

  // Takes the desktop off YoreNet (while connecting, stops the attempt).
  static disconnect()

  // Flashes the tray's traffic glyph: data just moved ("tx" or "rx"; at most
  // ten flashes a second).
  static noteActivity()

  // Flashes the tray's traffic glyph: data just moved ("tx" or "rx"; at most
  // ten flashes a second).
  static noteActivity(direction as String)

  // How many of the relays that introduce peers to each other answer now (0
  // offline). Online with none, the desktop keeps the peers it has and finds
  // no new ones until a relay answers again.
  static getRelayCount() as Num

  // Every room the desktop is in now, with its peers (Internals' Network
  // tab).
  static getConnections() as List(of JoinedRoom)

  // The last 500 messages the desktop sent and received on YoreNet, oldest
  // first (a program sees no payloads).
  static getMessageLog() as List(of NetworkMessage)

  // Empties the message log.
  static clearMessageLog()
}

// How much of YoreNet the desktop is using: peers, rooms, and traffic.
class PeerStats {
  // Peers connected, each counted once however many rooms it shares.
  peerCount as Num

  // Rooms joined.
  roomCount as Num

  // Bytes sent (approximate: the size of what programs handed over).
  txBytes as Num

  // Bytes received (approximate).
  rxBytes as Num

  // Messages sent.
  txMsgs as Num

  // Messages received.
  rxMsgs as Num
}

// Why the last attempt to come online failed.
class ConnectError {
  // What went wrong, in words for the user.
  message as String

  // A stable code: "webrtc-blocked", "relays-unreachable", "cancelled".
  code as String
}

// One room the desktop is in.
class JoinedRoom {
  // The room's name.
  roomId as String

  // When it was joined, in milliseconds since 1970.
  joinedAt as Num

  // The peers in it, by peer id.
  peers as List(of String)
}

// One message the desktop sent or received on YoreNet.
class NetworkMessage {
  // Its number, counting from the first message since the page loaded.
  id as Num

  // When, in milliseconds on the page's clock.
  ts as Num

  // "tx" (sent) or "rx" (received).
  direction as "tx" or "rx"

  // The channel (Trystero action) it went on.
  action as String

  // The room.
  roomId as String

  // Who sent it (received messages), or null.
  peerId as String or Null

  // Who it was sent to (null: everyone in the room).
  target as String or Null

  // Its approximate size in bytes.
  size as Num

  // What it carried, as a value (bytes are shown as "<n bytes>"); null for a
  // program, which sees traffic, not content.
  payload as Any
}

// What a change of YoreNet.networkState carries.
class NetworkStateChangeEvent {
  // The new value.
  value as "offline" or "connecting" or "online"

  // The value before the change.
  previous as "offline" or "connecting" or "online" or Null
}

// What a change of YoreNet.peerStats carries.
class PeerStatsChangeEvent {
  // The new value.
  value as PeerStats

  // The value before the change.
  previous as PeerStats or Null
}
