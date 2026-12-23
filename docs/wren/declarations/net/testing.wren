// import "net/testing" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record FakeHostOptions {
  name as String or Null
  scheme as String or Null
}

record FakeRoomOptions {
  app as String or Null
}

// The fake YoreNet the program under test is on: arrange who else is there,
// and act as them.
class FakeNet {
  // The test's rooms: other desktops in the program's `Rooms` rooms, and what
  // the program sent.
  static rooms as FakeRooms // read-only

  // The test's chat: other people in the program's `Chat` rooms, and what was
  // said there.
  static chat as FakeChat // read-only

  // The test's YoreLink: other members of the program's sessions.
  static sessions as FakeSessions // read-only

  // The test's virtual network: servers the test plays, for the program's
  // `Socket.connect`.
  static sockets as FakeSockets // read-only

  // The test's YoreNews: other desktops publishing feeds, for the program's
  // `YoreNews` reader.
  static news as FakeNews // read-only

  // The test's microblog: other people posting, replying and liking, for the
  // program's `Microblog` reader.
  static microblog as FakeMicroblog // read-only
}

// The virtual network of a test: listen on a port as a server, for the
// program to connect to.
class FakeSockets {
  // Listens on `port` as a server the test plays: the program's connections
  // to it are its.
  listen(port as Num) as FakeSocketServer
}

// A server the test plays: what the program sent it, and bytes to send back.
class FakeSocketServer {
  // The port it listens on.
  port as Num // read-only

  // How many connections the program has opened to it.
  connections as Num // read-only

  // Every byte the program has sent it, over all its connections, in order.
  received() as Bytes

  // Sends text (as UTF-8) to the program's latest connection, and waits until
  // its `onData` blocks have run.
  send(text as String)

  // Sends these byte values (0 to 255) to the program's latest connection,
  // and waits until its `onData` blocks have run: what a protocol's bytes are
  // (`[255, 253, 31]`).
  sendBytes(values as List(of Num))

  // Closes its connections (the program's `onClose` blocks hear it) and stops
  // listening.
  close()
}

// The rooms of a test: put other peers in the program's rooms, and read what
// the program sent.
class FakeRooms {
  // Every message the program sent, in order.
  sent as List(of FakeRoomMessage) // read-only

  // Another desktop, with the peer id `peer`, joins the room: the program's
  // `onJoin` blocks hear it, and the call waits until they have run.
  join(name as String, peer as String) as FakeRoomPeer

  // Another desktop, with the peer id `peer`, joins the room: the program's
  // `onJoin` blocks hear it, and the call waits until they have run.
  join(name as String, peer as String, options as FakeRoomOptions) as FakeRoomPeer
}

// Another desktop in one of the test's rooms: send to the program as it, and
// leave.
class FakeRoomPeer {
  // The peer's id: what the program sees as a message's `from`.
  peerId as String // read-only

  // Whether the peer is still in the room.
  joined as Bool // read-only

  // The ids of the other peers in the room, the program's ("me") among them
  // once it has joined.
  peers() as List(of String)

  // Sends `data` on the channel, to everyone in the room or to the peer `to`,
  // and waits until the program's `onMessage` blocks have run.
  send(channel as String, data as Any)

  // Sends `data` on the channel, to everyone in the room or to the peer `to`,
  // and waits until the program's `onMessage` blocks have run.
  send(channel as String, data as Any, to as String)

  // Leaves the room: the program's `onLeave` blocks hear it, and the call
  // waits until they have run.
  leave()
}

// The chat of a test: put other people in the program's chat rooms, and read
// what was said.
class FakeChat {
  // Someone named `screenName` joins the room: the program's `onJoin` and
  // `onMembersChange` blocks hear it, and the call waits until they have run.
  join(room as String, screenName as String) as FakeChatMember

  // Every line said in the room, oldest first, as the program would read
  // them.
  lines(room as String) as List(of ChatLine)

  // Everyone in the room now, the program's user included, in the order they
  // joined.
  members(room as String) as List(of ChatMember)

  // The room's topic ("" when none).
  topic(room as String) as String
}

// Someone else in one of the test's chat rooms: say lines as them, set the
// topic, and leave.
class FakeChatMember {
  // Their public key: what the program sees as a line's `from`.
  pubkey as String // read-only

  // Their screen name.
  screenName as String // read-only

  // Whether they are still in the room.
  joined as Bool // read-only

  // Says a line in the room, and waits until the program's `onMessage` blocks
  // have run.
  send(text as String)

  // Says a line in the room, and waits until the program's `onMessage` blocks
  // have run.
  send(text as String, options as ChatSendOptions)

  // Sets the room's topic, as a room operator, and waits until the program's
  // `onTopic` blocks have run.
  setTopic(text as String)

  // Leaves the room: the program's `onLeave` and `onMembersChange` blocks
  // hear it, and the call waits until they have run.
  leave()
}

// The YoreLink of a test: join the program's sessions as someone else, or
// host one for it to join.
class FakeSessions {
  // The invites of the sessions the program hosted, oldest first.
  invites as List(of String) // read-only

  // Joins the session `invite` as someone named `screenName`, waits until the
  // host has let them in and the program has heard it, and answers their
  // session.
  join(invite as String, screenName as String) as Session

  // Hosts a session as someone named `screenName`, for the program to join
  // with its invite.
  host(screenName as String) as Session

  // Hosts a session as someone named `screenName`, for the program to join
  // with its invite.
  host(screenName as String, options as FakeHostOptions) as Session

  // Waits until the edits the test made on its sessions have reached the
  // program, and the program's `onChange` blocks have run.
  sync()
}

// The YoreNews of a test: bring in other desktops, each with a feed of its
// own.
class FakeNews {
  // Another desktop, whose user is called `name`, joins YoreNews; the call
  // waits until the program has heard it.
  peer(name as String) as FakeNewsPeer
}

// Another desktop on the test's YoreNews: publish to its feed, and read what
// reached it.
class FakeNewsPeer {
  // Their screen name.
  name as String // read-only

  // Their key: the id of their feed, what the program follows.
  pubkey as String // read-only

  // Whether they are still on YoreNews.
  joined as Bool // read-only

  // Publishes a post to their feed and waits until the program has handled
  // it; returns the post's id.
  post(title as String, body as String) as String

  // The titles of the posts this desktop has from others (the program's among
  // them), newest first.
  received() as List(of String)

  // Leaves YoreNews, and waits until the program has heard it.
  leave()
}

// The microblog of a test: play the people the program's user reads.
class FakeMicroblog {
  // The notes the program's user has posted, replies included, oldest first.
  posted as List(of FakePostedNote) // read-only

  // Somebody called `name`, who has a card with that name: the same person
  // each time.
  person(name as String) as FakeBlogger
}

// Somebody a test plays on the microblog. Everything they do waits until the
// program has handled it.
class FakeBlogger {
  // Their name.
  name as String // read-only

  // Their public key: what the program follows, mutes and blocks.
  pubkey as String // read-only

  // Posts a note and returns its id.
  post(text as String) as String

  // Answers the note `id` and returns the reply's id.
  reply(id as String, text as String) as String

  // Likes the note `id`.
  like(id as String)

  // Reposts the note `id`, quoting it when there is a `comment`, and returns
  // the repost's id.
  repost(id as String) as String

  // Reposts the note `id`, quoting it when there is a `comment`, and returns
  // the repost's id.
  repost(id as String, comment as String) as String

  // Deletes a note of theirs.
  deleteNote(id as String)

  // Sends the program's user a private message.
  message(text as String)
}

// A message the program sent in a room (`FakeNet.rooms.sent`).
class FakeRoomMessage {
  // The room's name.
  room as String

  // The channel it was sent on.
  channel as String

  // The program's peer id.
  from as String

  // The peer it was sent to, or null when it went to everyone.
  to as String or Null

  // What was sent.
  data as Any
}

// A note the program posted in a test (`FakeNet.microblog.posted`).
class FakePostedNote {
  // The note's id: what a FakeBlogger likes, reposts or answers.
  id as String

  // What it says.
  text as String
}
