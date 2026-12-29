// import "net/yorelink" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record HostOptions {
  name as String or Null
  scheme as String or Null
}

record SessionJoinOptions {
  scheme as String or Null
}

// YoreLink: share live values with other people — host a session, send the
// invite, edit together.
class YoreLink {
  // Starts a session this program hosts, coming online first; share its
  // `invite` with the people you want in.
  static host() as Session

  // Starts a session this program hosts, coming online first; share its
  // `invite` with the people you want in.
  static host(options as HostOptions) as Session

  // Joins the session `invite` opens, coming online first; it may edit once
  // `waitForHost` says the host is there.
  static join(invite as String) as Session

  // Joins the session `invite` opens, coming online first; it may edit once
  // `waitForHost` says the host is there.
  static join(invite as String, options as SessionJoinOptions) as Session
}

// A YoreLink session this program is in: its people, its state, and its
// shared values.
class Session {
  // "host" when this program started the session, "peer" when it joined one.
  role as String // read-only

  // The invite that joins this session: pass it on to the people you want in.
  invite as String // read-only

  // The session's name as its host gave it ("" for none, or while a peer has
  // not heard).
  name as String // read-only

  // "connecting" (a peer waiting for the host), "connected", "disconnected"
  // (the host left) or "left".
  state as String // read-only

  // The host's screen name, once they have proved who they are ("" before).
  hostName as String // read-only

  // Whether this program may change the session's values now (the host
  // always; a peer while connected).
  canEdit as Bool // read-only

  // Whether the invite window is showing.
  inviteShowing as Bool // read-only

  // Who is in the session, the user first.
  members() as List(of SessionMember)

  // Waits until the host is there (true) or the session gave up on them
  // (false). The host is there at once.
  waitForHost() as Bool

  // The shared map called `name` (the same one for everyone in the session,
  // made on first use).
  map(name as String) as SharedMap

  // The shared list called `name` (the same one for everyone in the session,
  // made on first use).
  list(name as String) as SharedList

  // The shared text called `name` (the same one for everyone in the session,
  // made on first use).
  text(name as String) as SharedText

  // Shows the session's invite window, attached to the program's window: who
  // is here, a button that copies the invite link, and Stop (the host) or
  // Leave (a peer), which leaves the session. It follows the session as
  // people come and go, and goes when the session is left.
  showInvite()

  // Hides the invite window (it comes back with showInvite).
  hideInvite()

  // Leaves the session: its values stop changing here, and the others see you
  // go.
  leave()

  // The session's state changed (a peer connected, the host left, the session
  // was left).
  onStatusChange(fn as Fn(SessionStatus))

  // Someone came into the session or left it.
  onMembersChange(fn as Fn(SessionMembersChangeEvent))
}

// A map of plain values everyone in a session shares, by key.
class SharedMap {
  // How many keys have values.
  count as Num // read-only

  // The value at `key`, or null when there is none.
  get(key as String) as Any

  // Whether `key` has a value.
  has(key as String) as Bool

  // Sets `key` to `value` for everyone (a peer only once the host is there).
  set(key as String, value as Any)

  // Deletes `key` for everyone.
  delete(key as String)

  // Deletes every key for everyone.
  clear()

  // The keys that have values.
  keys() as List(of String)

  // Every key and value, as a Map.
  toMap() as Any

  // A key changed (anyone's change, this program's included): one call per
  // key.
  onChange(fn as Fn(SharedMapChange))
}

// A list of plain values everyone in a session shares, in order.
class SharedList {
  // How many items it holds.
  count as Num // read-only

  // The item at `index`, or null past the end.
  get(index as Int) as Any

  // Adds `value` at the end, for everyone.
  add(value as Any)

  // Inserts `value` at `index` (0 is the front), for everyone.
  insert(index as Int, value as Any)

  // Replaces the item at `index` with `value`, for everyone.
  set(index as Int, value as Any)

  // Removes the item at `index`, for everyone.
  removeAt(index as Int)

  // Removes every item, for everyone.
  clear()

  // Every item, in order, as a List.
  toList() as List(of Any)

  // The list changed (anyone's change, this program's included).
  onChange(fn as Fn(SharedChange))
}

// A text everyone in a session edits together: edits made at once merge,
// character by character.
class SharedText {
  // The text now. Setting it changes only what differs, so others' edits
  // elsewhere survive.
  value as String

  // The text now. Setting it changes only what differs, so others' edits
  // elsewhere survive.
  value=(value as String)

  // How many characters it holds.
  count as Num // read-only

  // Inserts `text` at `index` (0 is the start), for everyone.
  insert(index as Int, text as String)

  // Deletes `count` characters from `index`, for everyone.
  delete(index as Int, count as Int)

  // The text changed (anyone's change, this program's included).
  onChange(fn as Fn(SharedChange))
}

// Someone in a session.
class SessionMember {
  // Their screen name.
  name as String

  // Their public key, or null while they have not proven it.
  pubkey as String or Null

  // "host" or "peer".
  role as String

  // Whether this is the user.
  isSelf as Bool

  // What to say of someone who has not proven who they are: "Needs a newer
  // Yore", "Unverified", or "".
  unproven as String
}

// Where a session is.
class SessionStatus(of T as Session) {
  // "connecting", "connected", "disconnected" or "left".
  state as String

  // The host's screen name, once they have proved who they are ("" before).
  hostName as String

  // Why the host that is there cannot be connected to, as a sentence ("" when
  // nothing is wrong).
  hostProblem as String

  // How many people are in it, the user included.
  memberCount as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A key of a shared map changed.
class SharedMapChange(of T as SharedMap) {
  // The key.
  key as String

  // Its value now, or null when it was deleted.
  value as Any

  // Whether this program's user made the change (false: someone else in the
  // session).
  local as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A shared list or text changed.
class SharedChange {
  // Whether this program's user made the change (false: someone else in the
  // session).
  local as Bool
}

// What a Session's MembersChange event carries.
class SessionMembersChangeEvent(of T as Session) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
