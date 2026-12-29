// import "system/presence" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// Who is on YoreNet: the buddies online, their status, and this user's own
// status.
class Presence {
  // The bus signal fired whenever the roster or this user's own status
  // changes.
  static TOPIC_PRESENCE_CHANGED = "yore.buzz.presence.changed"

  // Fired when a Trystero lobby peer's data channel opens — payload `{ peerId
  // }`.
  static TOPIC_PEER_JOINED = "yore.buzz.presence.peer-joined"

  // The bus topic `buddies` changes on.
  static TOPIC_BUDDIES = "yore.presence.buddies"

  // The peer-id prefix of an IRC or AIM guest this desktop hosts (not a
  // YoreNet peer).
  static PROXY_PEER_PREFIX = "yore-proxy:"

  // Everyone on YoreNet who has announced themselves, kept current as they
  // come, go and change status.
  static buddies as List(of RosterEntry) // read-only

  // Fires each time buddies changes, for as long as the program runs.
  static onBuddiesChange(fn as Fn(BuddiesChangeEvent))

  // The peer id a locally hosted IRC or AIM guest with `pubkey` goes by.
  static proxyPeerIdFor(pubkey as String) as String

  // Whether `peerId` is a locally hosted IRC or AIM guest rather than a
  // YoreNet peer.
  static isProxyPeerId(peerId as String) as Bool

  // Everyone on YoreNet who has announced themselves now: `buddies`' current
  // value.
  static getRoster() as List(of RosterEntry)

  // The peer id `pubkey` is reachable at now, or null when they are not
  // online.
  static findPeerByPubkey(pubkey as String) as String or Null

  // The roster entry for `pubkey`, or null when they are not online.
  static getByPubkey(pubkey as String) as RosterEntry or Null

  // Waits until the computer `pubkey` is at has proven to be theirs (true),
  // or has not in time (false).
  static whenProven(pubkey as String) as Bool

  // The first roster entry that comes from `peerId`, or null.
  static getRecord(peerId as String) as RosterEntry or Null

  // Every roster entry that comes from `peerId`.
  static recordsForPeer(peerId as String) as List(of RosterEntry)

  // This user's own status: "available", "away", "idle" or "offline".
  static getStatus() as String

  // This user's away message ("" when none).
  static getAwayMessage() as String

  // Sets this user's status ("available", "away", …) and away message, and
  // tells everyone.
  static setStatus(status as String)

  // Sets this user's status ("available", "away", …) and away message, and
  // tells everyone.
  static setStatus(status as String, awayMsg as String)

  // Set the automatic meeting status policy and whether its generated message
  // may be shared.
  static setMeetingAway(enabled as Bool, shareMeetings as Bool)

  // Goes away by itself (the screen saver started), remembering the status to
  // come back to.
  static beginAutoAway(awayMsg as String)

  // Comes back from an automatic away (unless the status was changed
  // meanwhile).
  static endAutoAway()

  // The user did something: an idle status turns back to available.
  static noteActivity()

  // Tells everyone which chat rooms this user is in.
  static setRoomList(rooms as List(of String))

  // Announces this user's presence again: to everyone, or to one peer.
  static broadcastPresence()

  // Announces this user's presence again: to everyone, or to one peer.
  static broadcastPresence(targetPeerId as String)

  // Whether presence is running (the user is signed on to the lobby).
  static isPresenceRunning() as Bool
}

// Someone on YoreNet (or an IRC/AIM guest hosted here): who they are and what
// they are up to.
class RosterEntry {
  // Their public key: who they are, however they are named.
  pubkey as String

  // Their encryption key (the same key today).
  ecdhPubkey as String

  // Their screen name.
  screenName as String

  // "available", "away", "idle" or "offline".
  status as String

  // Their away message ("" when none).
  awayMsg as String

  // Their profile text.
  profile as String

  // The chat rooms they are in.
  rooms as List(of String)

  // What they are listening to ("" when nothing).
  nowPlaying as String

  // The game they are playing ("" when none).
  playingGame as String

  // When their shared meeting ends in real epoch milliseconds, or 0 when
  // none.
  meetingUntil as Num

  // Its title when they chose to show it, or an empty string.
  meetingLabel as String

  // Their My Card, or null when they publish none.
  card as ContactCard or Null

  // When they last announced themselves, in milliseconds since 1970.
  ts as Num

  // The peer id their messages come from.
  peerId as String

  // Whether the computer they are at has proven to be theirs.
  proven as Bool

  // What to say of one that has not: "Needs a newer Yore", "Unverified", or
  // "" (it has, or still may).
  unproven as String
}

// What a change of Presence.buddies carries.
class BuddiesChangeEvent {
  // The new value.
  value as List(of RosterEntry)

  // The value before the change.
  previous as List(of RosterEntry) or Null
}
