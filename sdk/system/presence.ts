// Presence's public face: who is on YoreNet (the roster Buzz, Cards and Doom
// read), this user's own status, and the rooms they announce. The lobby
// protocol, heartbeat and idle timer are presence/internal/roster.ts; the
// chat service starts and stops them (sdk/net/chat.ts, sdk/system/chat-proxy.ts).

/**
 * Who is on YoreNet: the buddies online, their status, and this user's own status.
 *
 * Presence runs while the user is signed on to Buzz's lobby. `buddies` is
 * everyone who has announced themselves, kept current; `setStatus` tells
 * them all this user is away.
 *
 * @example
 * ```wren
 * import "system/presence" for Presence
 * Presence.onBuddiesChange {|e| System.print("%(e.value.count) buddies online") }
 * System.print(Presence.getStatus()) //> available
 * ```
 *
 * @wren-service
 */

export {
  TOPIC_PRESENCE_CHANGED,
  TOPIC_PEER_JOINED,
  TOPIC_BUDDIES,
  PROXY_PEER_PREFIX,
  buddies,
  proxyPeerIdFor,
  isProxyPeerId,
  getRoster,
  findPeerByPubkey,
  getByPubkey,
  whenProven,
  getRecord,
  recordsForPeer,
  getStatus,
  getAwayMessage,
  setStatus,
  setMeetingAway,
  beginAutoAway,
  endAutoAway,
  noteActivity,
  setRoomList,
  broadcastPresence,
  isPresenceRunning,
  type RosterEntry,
} from "./presence/internal/roster.ts";
