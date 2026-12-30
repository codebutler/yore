// The fake YoreNet a Wren test drives: other desktops in the program's
// rooms, other people in its chat rooms, and other members of its YoreLink
// sessions. The classes forward to the running test's fake network
// (`currentNetTest()`, sdk/net/testing/internal/host.ts), which the test
// runner provides; outside a running test every member aborts with NO_TEST,
// as system/testing's `Fake` does. It is a module of its own because
// sdk/system may not name net types. Wren's FakeNet and the classes below
// are generated from it (sdk/wren/generated/net/testing/).

/**
 * The fake YoreNet around the program under test: act as other desktops, chat users and session members — only inside a running test.
 *
 * `FakeNet.rooms` puts other peers in the program's `Rooms` rooms,
 * `FakeNet.chat` other people in its `Chat` rooms, and `FakeNet.sessions`
 * other members in its `YoreLink` sessions. Every call that reaches the
 * program waits until the program's handlers have run — and whatever they
 * set off on the network in turn — so a test can check the result on the
 * next line. Each test starts with an empty network. The test file itself
 * is the same desktop as the program: its own `Rooms`, `Chat` and
 * `YoreLink` calls act as the program's peer "me" and its user "Ada".
 *
 * @example
 * ```wren
 * import "net/testing" for FakeNet
 * var grace = FakeNet.chat.join("lounge", "Grace")
 * grace.send("hello")
 * System.print(FakeNet.chat.lines("lounge")[0].text) //> hello
 * ```
 *
 * @wren-service
 */

import type { JsonValue } from "../std/json-value.ts";
import type { TestingContext } from "../system/testing/internal/host.ts";
import type { ChatLine, ChatMember, ChatSendOptions } from "./chat.ts";
import type { Session } from "./yorelink.ts";
import {
  currentNetTest,
  type NetChatMember,
  type NetFakeSet,
  type NetBlogger,
  type NetNewsPeer,
  type NetRoomPeer,
  type NetSocketServer,
} from "./testing/internal/host.ts";

/** How a fake peer joins a room (`FakeNet.rooms.join`), as `Rooms.join` takes it. */
export interface FakeRoomOptions {
  /** The room's namespace: the program's `app` ("yore-rooms", every program's, when none). */
  readonly app?: string;
}

/** How the test hosts a session (`FakeNet.sessions.host`), as `YoreLink.host` takes it. */
export interface FakeHostOptions {
  /** The session's name, shown to the people who join ("" for none). */
  readonly name?: string;
  /** The invite's URL scheme ("yorelink" when absent). */
  readonly scheme?: string;
}

/** A message the program sent in a room (`FakeNet.rooms.sent`). */
export interface FakeRoomMessage {
  /** The room's name. */
  readonly room: string;
  /** The channel it was sent on. */
  readonly channel: string;
  /** The program's peer id. */
  readonly from: string;
  /** The peer it was sent to, or null when it went to everyone. */
  readonly to: string | null;
  /** What was sent. */
  readonly data: JsonValue;
}

/** One object per running test for each driver, so `FakeNet.chat` is `FakeNet.chat`. */
function oneEach<T>(made: WeakMap<TestingContext, T>, make: (net: NetFakeSet) => T): T {
  const { context, net } = currentNetTest();
  let found = made.get(context);
  if (!found) made.set(context, (found = make(net)));
  return found;
}

let makeFakeRooms: (rooms: NetFakeSet["rooms"]) => FakeRooms;
let makeFakeRoomPeer: (peer: NetRoomPeer) => FakeRoomPeer;
let makeFakeChat: (chat: NetFakeSet["chat"]) => FakeChat;
let makeFakeChatMember: (member: NetChatMember) => FakeChatMember;
let makeFakeSessions: (sessions: NetFakeSet["sessions"]) => FakeSessions;
let makeFakeSockets: (sockets: NetFakeSet["sockets"]) => FakeSockets;
let makeFakeSocketServer: (server: NetSocketServer) => FakeSocketServer;
let makeFakeNews: (news: NetFakeSet["news"]) => FakeNews;
let makeFakeNewsPeer: (peer: NetNewsPeer) => FakeNewsPeer;
let makeFakeMicroblog: (microblog: NetFakeSet["microblog"]) => FakeMicroblog;
let makeFakeBlogger: (person: NetBlogger) => FakeBlogger;

const roomsOf = new WeakMap<TestingContext, FakeRooms>();
const chatOf = new WeakMap<TestingContext, FakeChat>();
const sessionsOf = new WeakMap<TestingContext, FakeSessions>();
const socketsOf = new WeakMap<TestingContext, FakeSockets>();
const newsOf = new WeakMap<TestingContext, FakeNews>();
const microblogOf = new WeakMap<TestingContext, FakeMicroblog>();

/**
 * The fake YoreNet the program under test is on: arrange who else is there, and act as them.
 *
 * @example
 * ```wren
 * import "net/testing" for FakeNet
 * FakeNet.rooms.join("lounge", "bob")
 * System.print(FakeNet.rooms.sent) //> []
 * ```
 */
export class FakeNet {
  private constructor() {}

  /**
   * The test's rooms: other desktops in the program's `Rooms` rooms, and what the program sent.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * var bob = FakeNet.rooms.join("lounge", "bob")
   * System.print(bob.peerId) //> bob
   * ```
   */
  static get rooms(): FakeRooms {
    return oneEach(roomsOf, (net) => makeFakeRooms(net.rooms));
  }

  /**
   * The test's chat: other people in the program's `Chat` rooms, and what was said there.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * FakeNet.chat.join("lounge", "Grace")
   * System.print(FakeNet.chat.members("lounge").map {|m| m.screenName }.toList) //> [Grace]
   * ```
   */
  static get chat(): FakeChat {
    return oneEach(chatOf, (net) => makeFakeChat(net.chat));
  }

  /**
   * The test's YoreLink: other members of the program's sessions.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * var mine = FakeNet.sessions.host("Grace", {"name": "Board"})
   * System.print(mine.role) //> host
   * ```
   */
  static get sessions(): FakeSessions {
    return oneEach(sessionsOf, (net) => makeFakeSessions(net.sessions));
  }

  /**
   * The test's virtual network: servers the test plays, for the program's `Socket.connect`.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * var server = FakeNet.sockets.listen(2323)
   * System.print(server.connections) //> 0
   * ```
   */
  static get sockets(): FakeSockets {
    return oneEach(socketsOf, (net) => makeFakeSockets(net.sockets));
  }

  /**
   * The test's YoreNews: other desktops publishing feeds, for the program's `YoreNews` reader.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * var grace = FakeNet.news.peer("Grace")
   * System.print(grace.name) //> Grace
   * ```
   */
  static get news(): FakeNews {
    return oneEach(newsOf, (net) => makeFakeNews(net.news));
  }

  /**
   * The test's microblog: other people posting, replying and liking, for the program's `Microblog` reader.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * var grace = FakeNet.microblog.person("Grace")
   * System.print(grace.name) //> Grace
   * ```
   */
  static get microblog(): FakeMicroblog {
    return oneEach(microblogOf, (net) => makeFakeMicroblog(net.microblog));
  }
}

/**
 * The virtual network of a test: listen on a port as a server, for the program to connect to.
 *
 * The program's `Socket.connect` reaches a server the test listens with on
 * that port, whatever host it names (the test's network is this one
 * computer); a port nothing listens on refuses the connection, as the
 * real network does. The test file's own `Socket.listen` and `connect`
 * work too, on the same network. Each test starts with nothing listening.
 *
 * @example
 * ```wren
 * import "net/testing" for FakeNet
 * import "net/socket" for Socket
 * var server = FakeNet.sockets.listen(2323)
 * var c = Socket.connect("telehack.com", 2323)
 * c.send("hi")
 * System.print(server.received()) //> hi
 * ```
 *
 * @wren-handle
 */
export class FakeSockets {
  static {
    makeFakeSockets = (sockets) => new FakeSockets(sockets);
  }

  private readonly sockets: NetFakeSet["sockets"];

  private constructor(sockets: NetFakeSet["sockets"]) {
    this.sockets = sockets;
  }

  /**
   * Listens on `port` as a server the test plays: the program's connections to it are its.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * System.print(FakeNet.sockets.listen(2323).port) //> 2323
   * ```
   */
  listen(port: number): FakeSocketServer {
    return makeFakeSocketServer(this.sockets.listen(port));
  }
}

/**
 * A server the test plays: what the program sent it, and bytes to send back.
 *
 * @example
 * ```wren
 * import "net/testing" for FakeNet
 * import "net/socket" for Socket
 * var server = FakeNet.sockets.listen(2323)
 * var c = Socket.connect("localhost", 2323)
 * c.onData {|e| System.print("got " + e.bytes) }
 * server.send("welcome")
 * //> got welcome
 * ```
 *
 * @wren-handle
 */
export class FakeSocketServer {
  static {
    makeFakeSocketServer = (server) => new FakeSocketServer(server);
  }

  private readonly server: NetSocketServer;

  private constructor(server: NetSocketServer) {
    this.server = server;
  }

  /**
   * The port it listens on.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * System.print(FakeNet.sockets.listen(2323).port) //> 2323
   * ```
   */
  get port(): number {
    return this.server.port;
  }

  /**
   * Every byte the program has sent it, over all its connections, in order.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * import "net/socket" for Socket
   * var server = FakeNet.sockets.listen(2323)
   * Socket.connect("localhost", 2323).send("ping")
   * System.print(server.received()) //> ping
   * ```
   */
  received(): Uint8Array {
    return this.server.received();
  }

  /**
   * How many connections the program has opened to it.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * import "net/socket" for Socket
   * var server = FakeNet.sockets.listen(2323)
   * Socket.connect("localhost", 2323)
   * System.print(server.connections) //> 1
   * ```
   */
  get connections(): number {
    return this.server.connections();
  }

  /**
   * Sends text (as UTF-8) to the program's latest connection, and waits until its `onData` blocks have run.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * import "net/socket" for Socket
   * var server = FakeNet.sockets.listen(2323)
   * var c = Socket.connect("localhost", 2323)
   * var got = ""
   * c.onData {|e| got = e.bytes }
   * server.send("hello")
   * System.print(got) //> hello
   * ```
   */
  async send(text: string): Promise<void> {
    await this.server.send(new TextEncoder().encode(text));
  }

  /**
   * Sends these byte values (0 to 255) to the program's latest connection, and waits until its `onData` blocks have run: what a protocol's bytes are (`[255, 253, 31]`).
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * import "net/socket" for Socket
   * var server = FakeNet.sockets.listen(2323)
   * var c = Socket.connect("localhost", 2323)
   * var got = []
   * c.onData {|e| got = e.bytes.bytes.toList }
   * server.sendBytes([255, 251, 1])
   * System.print(got) //> [255, 251, 1]
   * ```
   */
  async sendBytes(values: number[]): Promise<void> {
    await this.server.send(Uint8Array.from(values));
  }

  /**
   * Closes its connections (the program's `onClose` blocks hear it) and stops listening.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * import "net/socket" for Socket
   * var server = FakeNet.sockets.listen(2323)
   * var c = Socket.connect("localhost", 2323)
   * server.close()
   * System.print(c.open) //> false
   * ```
   */
  async close(): Promise<void> {
    await this.server.close();
  }
}

/**
 * The rooms of a test: put other peers in the program's rooms, and read what the program sent.
 *
 * A room is the program's when it has the same name (and `app`) as the
 * one the program joined with `Rooms.join`. The program's own peer id is
 * "me". The test file is that same desktop: what it sends with its own
 * `Rooms` is listed in `sent` as the program's.
 *
 * @example
 * ```wren
 * import "net/testing" for FakeNet
 * var bob = FakeNet.rooms.join("lounge", "bob")
 * bob.send("chat", {"text": "hi"})
 * System.print(FakeNet.rooms.sent.count) //> 0
 * ```
 *
 * @wren-handle
 */
export class FakeRooms {
  static {
    makeFakeRooms = (rooms) => new FakeRooms(rooms);
  }

  private readonly rooms: NetFakeSet["rooms"];

  private constructor(rooms: NetFakeSet["rooms"]) {
    this.rooms = rooms;
  }

  /**
   * Another desktop, with the peer id `peer`, joins the room: the program's `onJoin` blocks hear it, and the call waits until they have run.
   *
   * Joining again as a peer still in the room answers the same peer. A peer
   * used after its test has ended aborts.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * var bob = FakeNet.rooms.join("lounge", "bob")
   * var eve = FakeNet.rooms.join("lounge", "eve")
   * System.print(bob.peers()) //> [eve]
   * ```
   *
   * @example
   * ```ts
   * import { FakeNet } from "../../sdk/net/testing.ts";
   * const bob = await FakeNet.rooms.join("lounge", "bob");
   * await bob.send("chat", { text: "hi" });
   * ```
   */
  async join(name: string, peer: string, options?: FakeRoomOptions): Promise<FakeRoomPeer> {
    return makeFakeRoomPeer(await this.rooms.join(name, peer, options?.app ?? null));
  }

  /**
   * Every message the program sent, in order.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * System.print(FakeNet.rooms.sent) //> []
   * ```
   */
  get sent(): FakeRoomMessage[] {
    return this.rooms.sent().map((m) => ({ ...m }));
  }
}

/**
 * Another desktop in one of the test's rooms: send to the program as it, and leave.
 *
 * @example
 * ```wren
 * import "net/testing" for FakeNet
 * var bob = FakeNet.rooms.join("lounge", "bob")
 * bob.leave()
 * System.print(bob.joined) //> false
 * ```
 *
 * @wren-handle
 */
export class FakeRoomPeer {
  static {
    makeFakeRoomPeer = (peer) => new FakeRoomPeer(peer);
  }

  private readonly peer: NetRoomPeer;

  private constructor(peer: NetRoomPeer) {
    this.peer = peer;
  }

  /**
   * The peer's id: what the program sees as a message's `from`.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * System.print(FakeNet.rooms.join("lounge", "bob").peerId) //> bob
   * ```
   */
  get peerId(): string {
    return this.peer.peerId;
  }

  /**
   * Whether the peer is still in the room.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * System.print(FakeNet.rooms.join("lounge", "bob").joined) //> true
   * ```
   */
  get joined(): boolean {
    return this.peer.joined;
  }

  /**
   * The ids of the other peers in the room, the program's ("me") among them once it has joined.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * System.print(FakeNet.rooms.join("lounge", "bob").peers()) //> []
   * ```
   */
  peers(): string[] {
    return [...this.peer.peers()];
  }

  /**
   * Sends `data` on the channel, to everyone in the room or to the peer `to`, and waits until the program's `onMessage` blocks have run.
   *
   * A block that fails fails the call with its error.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * var bob = FakeNet.rooms.join("lounge", "bob")
   * bob.send("chat", {"text": "hi"})
   * bob.send("chat", {"text": "just you"}, "me")
   * ```
   */
  send(channel: string, data: JsonValue, to?: string): Promise<void> {
    return this.peer.send(channel, data, to ?? null);
  }

  /**
   * Leaves the room: the program's `onLeave` blocks hear it, and the call waits until they have run.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * var bob = FakeNet.rooms.join("lounge", "bob")
   * bob.leave()
   * System.print(bob.peers()) //> []
   * ```
   */
  leave(): Promise<void> {
    return this.peer.leave();
  }
}

/**
 * The chat of a test: put other people in the program's chat rooms, and read what was said.
 *
 * A room is named as `Chat.join` names it ("#Lounge" is "lounge"). The
 * program's user, "Ada", is also the test file's: its own `Chat` calls
 * speak as the program's user. `join(room, "Ada")` brings in someone
 * else who happens to be called Ada, with another public key.
 *
 * @example
 * ```wren
 * import "net/testing" for FakeNet
 * FakeNet.chat.join("lounge", "Grace").send("hi all")
 * System.print(FakeNet.chat.lines("lounge").map {|l| l.screenName }.toList) //> [Grace]
 * ```
 *
 * @wren-handle
 */
export class FakeChat {
  static {
    makeFakeChat = (chat) => new FakeChat(chat);
  }

  private readonly chat: NetFakeSet["chat"];

  private constructor(chat: NetFakeSet["chat"]) {
    this.chat = chat;
  }

  /**
   * Someone named `screenName` joins the room: the program's `onJoin` and `onMembersChange` blocks hear it, and the call waits until they have run.
   *
   * Joining again as the same name answers the member already there. A
   * member used after its test has ended aborts.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * var grace = FakeNet.chat.join("lounge", "Grace")
   * System.print(grace.screenName) //> Grace
   * ```
   *
   * @example
   * ```ts
   * import { FakeNet } from "../../sdk/net/testing.ts";
   * const grace = await FakeNet.chat.join("lounge", "Grace");
   * await grace.send("hello");
   * ```
   */
  async join(room: string, screenName: string): Promise<FakeChatMember> {
    return makeFakeChatMember(await this.chat.join(room, screenName));
  }

  /**
   * Every line said in the room, oldest first, as the program would read them.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * System.print(FakeNet.chat.lines("lounge")) //> []
   * ```
   */
  lines(room: string): ChatLine[] {
    return this.chat.lines(room).map((l) => ({ ...l }));
  }

  /**
   * Everyone in the room now, the program's user included, in the order they joined.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * System.print(FakeNet.chat.members("lounge")) //> []
   * ```
   */
  members(room: string): ChatMember[] {
    return this.chat.members(room).map((m) => ({ ...m }));
  }

  /**
   * The room's topic ("" when none).
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * FakeNet.chat.join("lounge", "Grace").setTopic("Tea at four")
   * System.print(FakeNet.chat.topic("lounge")) //> Tea at four
   * ```
   */
  topic(room: string): string {
    return this.chat.topic(room);
  }
}

/**
 * Someone else in one of the test's chat rooms: say lines as them, set the topic, and leave.
 *
 * @example
 * ```wren
 * import "net/testing" for FakeNet
 * var grace = FakeNet.chat.join("lounge", "Grace")
 * grace.send("waves", {"action": true})
 * System.print(FakeNet.chat.lines("lounge")[0].action) //> true
 * ```
 *
 * @wren-handle
 */
export class FakeChatMember {
  static {
    makeFakeChatMember = (member) => new FakeChatMember(member);
  }

  private readonly member: NetChatMember;

  private constructor(member: NetChatMember) {
    this.member = member;
  }

  /**
   * Their public key: what the program sees as a line's `from`.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * System.print(FakeNet.chat.join("lounge", "Grace").pubkey.count) //> 64
   * ```
   */
  get pubkey(): string {
    return this.member.me.pubkey;
  }

  /**
   * Their screen name.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * System.print(FakeNet.chat.join("lounge", "Grace").screenName) //> Grace
   * ```
   */
  get screenName(): string {
    return this.member.me.screenName;
  }

  /**
   * Whether they are still in the room.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * System.print(FakeNet.chat.join("lounge", "Grace").joined) //> true
   * ```
   */
  get joined(): boolean {
    return this.member.joined;
  }

  /**
   * Says a line in the room, and waits until the program's `onMessage` blocks have run.
   *
   * A block that fails fails the call with its error.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * FakeNet.chat.join("lounge", "Grace").send("hello")
   * System.print(FakeNet.chat.lines("lounge")[0].text) //> hello
   * ```
   */
  send(text: string, options?: ChatSendOptions): Promise<void> {
    return this.member.send(text, options ?? {});
  }

  /**
   * Sets the room's topic, as a room operator, and waits until the program's `onTopic` blocks have run.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * FakeNet.chat.join("lounge", "Grace").setTopic("Quiet hours")
   * System.print(FakeNet.chat.topic("lounge")) //> Quiet hours
   * ```
   */
  setTopic(text: string): Promise<void> {
    return this.member.setTopic(text);
  }

  /**
   * Leaves the room: the program's `onLeave` and `onMembersChange` blocks hear it, and the call waits until they have run.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * var grace = FakeNet.chat.join("lounge", "Grace")
   * grace.leave()
   * System.print(FakeNet.chat.members("lounge")) //> []
   * ```
   */
  leave(): Promise<void> {
    return this.member.leave();
  }
}

/**
 * The YoreLink of a test: join the program's sessions as someone else, or host one for it to join.
 *
 * A session a test joins or hosts is a real `Session`: its maps, lists
 * and texts are edited exactly as the program edits them. An edit the
 * test makes on such a session crosses to the program a moment later:
 * call `sync()` before reading the program's side. Everything else — a
 * form's click, a driver call — waits for the program's edits on its own.
 * The program's user is also the test file's: a session the test hosts
 * with its own `YoreLink` is listed in `invites`.
 *
 * @example
 * ```wren
 * import "net/testing" for FakeNet
 * var hosted = FakeNet.sessions.host("Grace", {"name": "Board"})
 * var joined = FakeNet.sessions.join(hosted.invite, "Linus")
 * hosted.map("board").set("4", "X")
 * FakeNet.sessions.sync()
 * System.print(joined.map("board").get("4")) //> X
 * ```
 *
 * @wren-handle
 */
export class FakeSessions {
  static {
    makeFakeSessions = (sessions) => new FakeSessions(sessions);
  }

  private readonly sessions: NetFakeSet["sessions"];

  private constructor(sessions: NetFakeSet["sessions"]) {
    this.sessions = sessions;
  }

  /**
   * Joins the session `invite` as someone named `screenName`, waits until the host has let them in and the program has heard it, and answers their session.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * var hosted = FakeNet.sessions.host("Grace", {"name": "Board"})
   * var linus = FakeNet.sessions.join(hosted.invite, "Linus")
   * System.print(linus.canEdit) //> true
   * ```
   *
   * @example
   * ```ts
   * import { FakeNet } from "../../sdk/net/testing.ts";
   * const invite = FakeNet.sessions.invites[0] ?? "";
   * const linus = await FakeNet.sessions.join(invite, "Linus");
   * linus.map("board").set("4", "O");
   * await FakeNet.sessions.sync();
   * ```
   */
  join(invite: string, screenName: string): Promise<Session> {
    return this.sessions.join(invite, screenName);
  }

  /**
   * Hosts a session as someone named `screenName`, for the program to join with its invite.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * System.print(FakeNet.sessions.host("Grace", {"name": "Board"}).name) //> Board
   * ```
   */
  host(screenName: string, options?: FakeHostOptions): Session {
    return this.sessions.host(screenName, options ?? {});
  }

  /**
   * The invites of the sessions the program hosted, oldest first.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * System.print(FakeNet.sessions.invites) //> []
   * ```
   */
  get invites(): string[] {
    return [...this.sessions.invites()];
  }

  /**
   * Waits until the edits the test made on its sessions have reached the program, and the program's `onChange` blocks have run.
   *
   * A block that fails fails the call with its error.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * FakeNet.sessions.host("Grace", {"name": "Board"}).list("moves").add("e4")
   * FakeNet.sessions.sync()
   * ```
   */
  sync(): Promise<void> {
    return this.sessions.sync();
  }
}

/**
 * The YoreNews of a test: bring in other desktops, each with a feed of its own.
 *
 * The program's `YoreNews.open()` is a reader of its own in a room the
 * test's desktops join. Each desktop signs its posts with a key of its
 * own, as a real one does, and the program's posts reach them. The
 * program's RSS feeds load through `Fake.http`; the Development Blog,
 * which every reader follows from the start, is
 * `https://yore.test/blog/feed.xml`. Each test starts with an empty room
 * and nothing stored.
 *
 * @example
 * ```wren
 * import "net/testing" for FakeNet
 * import "net/yorenews" for YoreNews
 * var news = YoreNews.open()
 * var grace = FakeNet.news.peer("Grace")
 * news.follow(grace.pubkey)
 * grace.post("Hello", "From Grace.")
 * System.print(news.headlines(grace.pubkey, "")[0].title) //> Hello
 * ```
 *
 * @wren-handle
 */
export class FakeNews {
  static {
    makeFakeNews = (news) => new FakeNews(news);
  }

  private readonly news: NetFakeSet["news"];

  private constructor(news: NetFakeSet["news"]) {
    this.news = news;
  }

  /**
   * Another desktop, whose user is called `name`, joins YoreNews; the call waits until the program has heard it.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * System.print(FakeNet.news.peer("Grace").joined) //> true
   * ```
   */
  async peer(name: string): Promise<FakeNewsPeer> {
    return makeFakeNewsPeer(await this.news.peer(name));
  }
}

/**
 * Another desktop on the test's YoreNews: publish to its feed, and read what reached it.
 *
 * @example
 * ```wren
 * import "net/testing" for FakeNet
 * var grace = FakeNet.news.peer("Grace")
 * grace.post("Hello", "From Grace.")
 * System.print(grace.received()) //> []
 * ```
 *
 * @wren-handle
 */
export class FakeNewsPeer {
  static {
    makeFakeNewsPeer = (peer) => new FakeNewsPeer(peer);
  }

  private readonly peer: NetNewsPeer;

  private constructor(peer: NetNewsPeer) {
    this.peer = peer;
  }

  /**
   * Their screen name.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * System.print(FakeNet.news.peer("Grace").name) //> Grace
   * ```
   */
  get name(): string {
    return this.peer.name;
  }

  /**
   * Their key: the id of their feed, what the program follows.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * System.print(FakeNet.news.peer("Grace").pubkey.count) //> 64
   * ```
   */
  get pubkey(): string {
    return this.peer.pubkey;
  }

  /**
   * Whether they are still on YoreNews.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * var grace = FakeNet.news.peer("Grace")
   * grace.leave()
   * System.print(grace.joined) //> false
   * ```
   */
  get joined(): boolean {
    return this.peer.joined;
  }

  /**
   * Publishes a post to their feed and waits until the program has handled it; returns the post's id.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * var id = FakeNet.news.peer("Grace").post("Hello", "From Grace.")
   * System.print(id.count > 0) //> true
   * ```
   */
  post(title: string, body: string): Promise<string> {
    return this.peer.post(title, body);
  }

  /**
   * The titles of the posts this desktop has from others (the program's among them), newest first.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * System.print(FakeNet.news.peer("Grace").received()) //> []
   * ```
   */
  async received(): Promise<string[]> {
    return [...(await this.peer.received())];
  }

  /**
   * Leaves YoreNews, and waits until the program has heard it.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * var grace = FakeNet.news.peer("Grace")
   * grace.leave()
   * ```
   */
  leave(): Promise<void> {
    return this.peer.leave();
  }
}

/** A note the program posted in a test (`FakeNet.microblog.posted`). */
export interface FakePostedNote {
  /** The note's id: what a FakeBlogger likes, reposts or answers. */
  readonly id: string;
  /** What it says. */
  readonly text: string;
}

/**
 * The microblog of a test: play the people the program's user reads.
 *
 * The program's `Microblog.open()` is a reader of its own on the test's
 * Nostr, where its `Nostr` calls go too. Each test starts with nobody
 * followed and nothing written.
 *
 * @example
 * ```wren
 * import "net/testing" for FakeNet
 * import "net/microblog" for Microblog
 * var blog = Microblog.open()
 * FakeNet.microblog.person("Grace").post("Hello")
 * System.print(blog.feed("network")[0].note.text) //> Hello
 * ```
 *
 * @wren-handle
 */
export class FakeMicroblog {
  static {
    makeFakeMicroblog = (microblog) => new FakeMicroblog(microblog);
  }

  private readonly microblog: NetFakeSet["microblog"];

  private constructor(microblog: NetFakeSet["microblog"]) {
    this.microblog = microblog;
  }

  /**
   * Somebody called `name`, who has a card with that name: the same person each time.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * System.print(FakeNet.microblog.person("Grace").pubkey.count) //> 64
   * ```
   */
  async person(name: string): Promise<FakeBlogger> {
    return makeFakeBlogger(await this.microblog.person(name));
  }

  /**
   * The notes the program's user has posted, replies included, oldest first.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * import "net/microblog" for Microblog
   * Microblog.open().post("Notice me")
   * var note = FakeNet.microblog.posted[0]
   * FakeNet.microblog.person("Grace").like(note.id)
   * System.print(note.text) //> Notice me
   * ```
   */
  get posted(): FakePostedNote[] {
    return this.microblog.posted();
  }
}

/**
 * Somebody a test plays on the microblog. Everything they do waits until the program has handled it.
 *
 * @example
 * ```wren
 * import "net/testing" for FakeNet
 * var grace = FakeNet.microblog.person("Grace")
 * var id = grace.post("Hello")
 * System.print(id.count) //> 64
 * ```
 *
 * @wren-handle
 */
export class FakeBlogger {
  static {
    makeFakeBlogger = (person) => new FakeBlogger(person);
  }

  private readonly person: NetBlogger;

  private constructor(person: NetBlogger) {
    this.person = person;
  }

  /**
   * Their name.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * System.print(FakeNet.microblog.person("Grace").name) //> Grace
   * ```
   */
  get name(): string {
    return this.person.name;
  }

  /**
   * Their public key: what the program follows, mutes and blocks.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * import "net/microblog" for Microblog
   * var blog = Microblog.open()
   * var grace = FakeNet.microblog.person("Grace")
   * blog.setFollowing(grace.pubkey, true)
   * System.print(blog.profile(grace.pubkey).following) //> true
   * ```
   */
  get pubkey(): string {
    return this.person.pubkey;
  }

  /**
   * Posts a note and returns its id.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * import "net/microblog" for Microblog
   * var blog = Microblog.open()
   * var id = FakeNet.microblog.person("Grace").post("Hello")
   * System.print(blog.note(id).author.name) //> Grace
   * ```
   */
  post(text: string): Promise<string> {
    return this.person.post(text);
  }

  /**
   * Answers the note `id` and returns the reply's id.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * import "net/microblog" for Microblog
   * var blog = Microblog.open()
   * var id = blog.post("Anyone here?")
   * FakeNet.microblog.person("Grace").reply(id, "Me!")
   * System.print(blog.mentions()[0].text) //> Me!
   * ```
   */
  reply(id: string, text: string): Promise<string> {
    return this.person.reply(id, text);
  }

  /**
   * Likes the note `id`.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * import "net/microblog" for Microblog
   * var blog = Microblog.open()
   * var id = blog.post("Hello")
   * FakeNet.microblog.person("Grace").like(id)
   * System.print(blog.counts([id])[0].likes) //> 1
   * ```
   */
  like(id: string): Promise<void> {
    return this.person.like(id);
  }

  /**
   * Reposts the note `id`, quoting it when there is a `comment`, and returns the repost's id.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * import "net/microblog" for Microblog
   * var blog = Microblog.open()
   * var id = blog.post("Hello")
   * FakeNet.microblog.person("Grace").repost(id, "This!")
   * System.print(blog.mentions()[0].kind) //> repost
   * ```
   */
  repost(id: string, comment = ""): Promise<string> {
    return this.person.repost(id, comment);
  }

  /**
   * Deletes a note of theirs.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * import "net/microblog" for Microblog
   * var blog = Microblog.open()
   * var grace = FakeNet.microblog.person("Grace")
   * blog.setFollowing(grace.pubkey, true)
   * var id = grace.post("Oops")
   * grace.deleteNote(id)
   * System.print(blog.note(id)) //> null
   * ```
   */
  deleteNote(id: string): Promise<void> {
    return this.person.remove(id);
  }

  /**
   * Sends the program's user a private message.
   *
   * @example
   * ```wren
   * import "net/testing" for FakeNet
   * import "net/microblog" for Microblog
   * var blog = Microblog.open()
   * FakeNet.microblog.person("Grace").message("Psst")
   * System.print(blog.messages()[0].text) //> Psst
   * ```
   */
  message(text: string): Promise<void> {
    return this.person.message(text);
  }
}
