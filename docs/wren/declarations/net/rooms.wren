// import "net/rooms" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record AnnounceOptions {
  heartbeatMs as Num or Null
}

record JoinOptions {
  app as String or Null
  password as String or Null
}

// Rooms on YoreNet: join one by name, and talk to the peers in it on named
// channels.
class Rooms {
  // Joins the room called `name`, coming online first when the desktop is
  // not.
  static join(name as String) as Room

  // Joins the room called `name`, coming online first when the desktop is
  // not.
  static join(name as String, options as JoinOptions) as Room
}

// A room this program is in: its peers, its channels, and when peers come and
// go.
class Room {
  // The room's name.
  name as String // read-only

  // This program's own peer id: what the others see as `from`, and a `to`
  // that comes back here.
  peerId as String // read-only

  // Whether this program is still in the room.
  joined as Bool // read-only

  // The peers in the room now, by peer id (not counting this program).
  peers() as List(of String)

  // The channel called `name` (at most 12 bytes): the same one each time it
  // is asked for.
  channel(name as String) as RoomChannel

  // The byte channel called `name` (at most 12 bytes): the same one each time
  // it is asked for.
  byteChannel(name as String) as ByteChannel

  // Leaves the room; its channels send nothing after.
  leave()

  // A peer came into the room (peers already in it when the handler is given
  // count too).
  onJoin(fn as Fn(RoomJoinEvent))

  // A peer left the room.
  onLeave(fn as Fn(RoomLeaveEvent))
}

// A value a channel keeps telling the room: to each peer as it comes in, and
// to everyone now and then.
class Announcement {
  // What it announces (null: nothing, until it is given a value).
  value as Any // read-only

  // Announces `value` from now on, starting at once.
  update(value as Any)

  // Sends the value now: to everyone, or to the one peer `to` names.
  announce()

  // Sends the value now: to everyone, or to the one peer `to` names.
  announce(to as String)

  // Stops announcing.
  stop()
}

// One kind of message in a room: send on it, and hear what arrives on it.
class RoomChannel {
  // Its name.
  name as String // read-only

  // Sends `data` to every peer in the room, or to the one peer `to` names.
  send(data as Any)

  // Sends `data` to every peer in the room, or to the one peer `to` names.
  send(data as Any, to as String)

  // Keeps telling the room `value` on this channel: now, to each peer that
  // comes in, and on a heartbeat.
  announce(value as Any) as Announcement

  // Keeps telling the room `value` on this channel: now, to each peer that
  // comes in, and on a heartbeat.
  announce(value as Any, options as AnnounceOptions) as Announcement

  // A message arrived on the channel.
  onMessage(fn as Fn(RoomMessage))
}

// Bytes in a room: a packet, a file's chunk, a frame of audio — sent as they
// are, never as text.
class ByteChannel {
  // Its name.
  name as String // read-only

  // Sends `bytes` to every peer in the room, or to the one peer `to` names,
  // with `meta` alongside.
  send(bytes as Bytes)

  // Sends `bytes` to every peer in the room, or to the one peer `to` names,
  // with `meta` alongside.
  send(bytes as Bytes, to as String)

  // Sends `bytes` to every peer in the room, or to the one peer `to` names,
  // with `meta` alongside.
  send(bytes as Bytes, to as String, meta as Any)

  // Wait until the transport accepts this chunk. This is not a receiver ACK;
  // callers still need an application-level acknowledgement before producing
  // an unbounded stream of new frames.
  sendAwait(bytes as Bytes)

  // Wait until the transport accepts this chunk. This is not a receiver ACK;
  // callers still need an application-level acknowledgement before producing
  // an unbounded stream of new frames.
  sendAwait(bytes as Bytes, to as String)

  // Wait until the transport accepts this chunk. This is not a receiver ACK;
  // callers still need an application-level acknowledgement before producing
  // an unbounded stream of new frames.
  sendAwait(bytes as Bytes, to as String, meta as Any)

  // Bytes arrived on the channel.
  onMessage(fn as Fn(ByteMessage))
}

// A message a peer sent on a channel.
class RoomMessage(of T as RoomChannel) {
  // Who sent it: a peer id, or `room.peerId` for a message sent to yourself.
  from as String

  // What they sent.
  data as Any

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// Bytes a peer sent on a byte channel.
class ByteMessage(of T as ByteChannel) {
  // Who sent it: a peer id, or `room.peerId` for a message sent to yourself.
  from as String

  // The bytes.
  bytes as Bytes

  // The value sent with them (a header, a sequence number), or null.
  meta as Any

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Room's Join event carries.
class RoomJoinEvent(of T as Room) {
  // A peer came into the room (peers already in it when the handler is given
  // count too).
  peer as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Room's Leave event carries.
class RoomLeaveEvent(of T as Room) {
  // A peer left the room.
  peer as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
