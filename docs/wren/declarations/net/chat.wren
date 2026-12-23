// import "net/chat" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record ChatJoinOptions {
  password as String or Null
}

record ChatSendOptions {
  action as Bool or Null
  style as MessageStyle or Null
}

// Chat rooms, as the user: join one by name, read what was said, and talk.
class Chat {
  // Joins the room called `name` (made a slug: "Cool Lounge" is
  // "cool-lounge"), coming online first.
  static join(name as String) as ChatRoom

  // Joins the room called `name` (made a slug: "Cool Lounge" is
  // "cool-lounge"), coming online first.
  static join(name as String, options as ChatJoinOptions) as ChatRoom

  // The rooms this desktop is in now, by name.
  static rooms() as List(of String)

  // Normalize a room name: lowercase, with runs of anything else made one
  // dash.
  static slugifyRoomName(name as String) as String

  // The rooms the desktop ships, with their fixed owners (Buzz lists them
  // even when empty).
  static curatedRooms() as List(of CuratedRoom)
}

// A room this program is in: its members, topic and history; send lines and
// hear them.
class ChatRoom {
  // The room's name (a slug: lowercase, dashes).
  name as String // read-only

  // Whether this handle is still in the room.
  joined as Bool // read-only

  // The room's topic ("" when none).
  topic as String // read-only

  // Who founded the room (a public key), or null while nobody has claimed it.
  founder as String or Null // read-only

  // Whether this is a private room (its room actions are encrypted with a
  // password).
  isPrivate as Bool // read-only

  // Who is in the room now (not counting this desktop's user).
  members() as List(of ChatMember)

  // Whether `pubkey` is the room's founder or one of its ops (who may set the
  // topic and kick).
  isOp(pubkey as String) as Bool

  // The lines said in the room that this desktop remembers, oldest first (at
  // most `limit`). Returns [] after this desktop leaves the room.
  history() as List(of ChatLine)

  // The lines said in the room that this desktop remembers, oldest first (at
  // most `limit`). Returns [] after this desktop leaves the room.
  history(limit as Int) as List(of ChatLine)

  // Says `text` in the room, signed as the user (nothing once it is left).
  send(text as String)

  // Says `text` in the room, signed as the user (nothing once it is left).
  send(text as String, options as ChatSendOptions)

  // Shows `text` in the room on this desktop only (Buzz's /echo): remembered,
  // never sent.
  echo(text as String)

  // Sets the room's topic; false when the user is not its founder or an op.
  setTopic() as Bool

  // Sets the room's topic; false when the user is not its founder or an op.
  setTopic(text as String) as Bool

  // Kicks `pubkey` from the room (its lines are ignored from now on); false
  // when the user is not an op.
  kick(pubkey as String) as Bool

  // Kicks `pubkey` from the room (its lines are ignored from now on); false
  // when the user is not an op.
  kick(pubkey as String, reason as String) as Bool

  // Leaves the room (the desktop leaves it once no program holds it).
  leave()

  // A line was said (by anyone, this program included).
  onMessage(fn as Fn(ChatLine))

  // Someone came into the room.
  onJoin(fn as Fn(ChatMember))

  // Someone left the room.
  onLeave(fn as Fn(ChatMember))

  // Who is in the room, or who runs it (founder, ops), changed.
  onMembersChange(fn as Fn(ChatRoomMembersChangeEvent))

  // The topic changed.
  onTopic(fn as Fn(ChatTopic))

  // Someone was kicked (the user included: see `onKicked`).
  onKick(fn as Fn(ChatKick))

  // The user was kicked from the room: their lines are ignored now.
  onKicked(fn as Fn(ChatKick))

  // Earlier lines arrived from a peer (the room's history grew: read
  // `history()` again).
  onHistory(fn as Fn(ChatRoomHistoryEvent))
}

// A curated room: one the desktop ships, with a fixed owner.
class CuratedRoom {
  // Its name (slug).
  name as String

  // How it is shown ("#lobby").
  label as String

  // What it is for.
  description as String

  // Its owner's public key (who may set its topic and kick), or null.
  owner as String or Null
}

// Someone in a room.
class ChatMember(of T as ChatRoom) {
  // Their public key.
  pubkey as String

  // Their screen name.
  screenName as String

  // Why it is not sure to be them ("Unverified", "Needs a newer Yore"), or
  // "": their computer has proven it, or still has time to. A guest another
  // desktop hosts (from IRC, say) is known as its guest while this one is
  // signed on to chat.
  unproven as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A line said in a room.
class ChatLine(of T as ChatRoom) {
  // Its id.
  msgId as String

  // The author's public key.
  from as String

  // The author's screen name when they said it.
  screenName as String

  // What they said.
  text as String

  // Whether it is a `/me` action.
  action as Bool

  // Its styling, or null for plain text.
  style as MessageStyle or Null

  // When it was said, in milliseconds since 1970.
  ts as Num

  // Whether this desktop's user said it.
  fromSelf as Bool

  // Whether it was only shown here (`echo`), never sent.
  local as Bool

  // Signed proof of the original line, when retained.
  proof as SignedProof or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A room's topic changed.
class ChatTopic(of T as ChatRoom) {
  // The new topic.
  text as String

  // Who set it (a public key), or null when it came with the room's history.
  setter as String or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// Someone was kicked from a room.
class ChatKick(of T as ChatRoom) {
  // Who was kicked (a public key).
  target as String

  // Why, as the op said it ("" for no reason).
  reason as String

  // The op who kicked them.
  signer as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a ChatRoom's MembersChange event carries.
class ChatRoomMembersChangeEvent(of T as ChatRoom) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a ChatRoom's History event carries.
class ChatRoomHistoryEvent(of T as ChatRoom) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
