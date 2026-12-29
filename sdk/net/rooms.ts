// YoreNet rooms, as a program joins them: a named room of peers and the
// named channels messages travel on. It drives the fabric YoreNet already
// runs (sdk/system/yorenet.ts: the connect sequence, TURN, the traffic
// counters Internals shows, the SELF loopback) — a Room is a Trystero room,
// a RoomChannel one of its actions — so a program never reaches Trystero
// and never rolls its own. Wren's Rooms is generated from this file.

/**
 * Rooms on YoreNet: join one by name, and talk to the peers in it on named channels.
 *
 * Everyone who joins the same room name (in the same `app`) is in the room
 * together, on this desktop's network of peers. A channel carries one kind
 * of message; both sides open it by name, and a message sent on it reaches
 * the peers that opened it too. Messages are plain values: Maps, Lists,
 * Strings, Nums, Bools and null. A room is left when the program ends.
 *
 * @example
 * ```wren
 * import "net/rooms" for Rooms
 * var room = Rooms.join("lounge")
 * var chat = room.channel("chat")
 * chat.onMessage {|e|
 *   var who = e.from == room.peerId ? "me" : e.from
 *   System.print("%(who): %(e.data["text"])")
 * }
 * chat.send({"text": "hello, room"})
 * chat.send({"text": "and me"}, room.peerId)
 * //> me: and me
 * ```
 *
 * @wren-service
 */

import type { JsonValue } from "../std/json-value.ts";
import type { Program } from "../system/program/internal/program.ts";
import { checkMayUseNetwork } from "../system/scripting/internal/program-network.ts";
import { ensureOnline } from "../system/yorenet.ts";
import { getTrystero, SELF } from "../system/yorenet/internal/fabric.ts";
import { roomsWorkerTransport } from "../system/yorenet/internal/rooms-transport.ts";
import { noteNativeRoom } from "./internal/room-proof.ts";

/** The name every program's rooms share unless it gives its own `app`. */
const PROGRAM_APP = "yore-rooms";

/** Trystero's cap on an action name, in bytes. */
const CHANNEL_NAME_MAX = 12;

/** How to join a room. */
export interface JoinOptions {
  /** A namespace for the room name: programs that pick the same `app` and
   *  name meet ("yore-rooms", every program's, when none). */
  readonly app?: string;
  /** A password the room's members share: without it a peer cannot join
   *  (it also encrypts how peers find each other). */
  readonly password?: string;
  /** Leaves the room when aborted (its program ended). */
  readonly signal?: AbortSignal;
  /** The program joining (the caller supplies it): the user is asked once
   *  whether it may use the network, and a program may not use
   *  another `yore-` namespace than its own `yore-rooms` (those are the
   *  desktop's apps' rooms: Buzz, Mail, Beacon…). */
  readonly program?: Program;
}

/** A message a peer sent on a channel. */
export interface RoomMessage {
  /** Who sent it: a peer id, or `room.peerId` for a message sent to yourself. */
  readonly from: string;
  /** What they sent. */
  readonly data: JsonValue;
}

/** Bytes a peer sent on a byte channel. */
export interface ByteMessage {
  /** Who sent it: a peer id, or `room.peerId` for a message sent to yourself. */
  readonly from: string;
  /** The bytes. */
  readonly bytes: Uint8Array;
  /** The value sent with them (a header, a sequence number), or null. */
  readonly meta: JsonValue | null;
}

// The slice of a (YoreNet-instrumented) Trystero room this module drives.
type Send = (data: unknown, target?: unknown, meta?: unknown) => unknown;
type Receive = (handler: (data: unknown, peerId: unknown, meta: unknown) => void) => void;
interface TrysteroRoom {
  makeAction(name: string, binary?: boolean): [Send, Receive];
  onPeerJoin(fn: (peerId: string) => void): void;
  onPeerLeave(fn: (peerId: string) => void): void;
  getPeers(): Record<string, unknown> | null | undefined;
  leave(): void;
}

/** How often an announcement repeats itself. */
export interface AnnounceOptions {
  /** Milliseconds between repeats to everyone (15000 when absent): the
   *  backstop for a peer that missed the hello it got when it came in. */
  readonly heartbeatMs?: number;
}

/** After a peer comes in: one hello to it at once, then these repeats to
 *  everyone, in case its connection was still settling. */
const ANNOUNCE_RETRIES = [100, 1500, 5000];
const ANNOUNCE_HEARTBEAT_MS = 15_000;

let makeAnnouncement: (
  channel: RoomChannel,
  room: Room,
  value: JsonValue | null,
  options: AnnounceOptions,
) => Announcement;

/**
 * A value a channel keeps telling the room: to each peer as it comes in, and to everyone now and then.
 *
 * This is how peers in a room learn who else is there (a name, a status, a
 * game they host): each side announces its own, and hears the others' on
 * the same channel. The same value may arrive more than once, so a
 * receiver keeps the latest by peer. It stops when the room is left.
 *
 * @example
 * ```wren
 * import "net/rooms" for Rooms
 * var room = Rooms.join("arcade")
 * var hello = room.channel("hello")
 * hello.onMessage {|e| System.print("%(e.data["name"]) is here") }
 * var me = hello.announce({"name": "Ada"})
 * me.announce(room.peerId)
 * //> Ada is here
 * me.stop()
 * ```
 */
export class Announcement {
  readonly #channel: RoomChannel;
  #value: JsonValue | null;
  readonly #timers = new Set<ReturnType<typeof setTimeout>>();
  readonly #heartbeat: ReturnType<typeof setInterval>;
  #stopped = false;

  static {
    makeAnnouncement = (channel, room, value, options) =>
      new Announcement(channel, room, value, options);
  }

  private constructor(
    channel: RoomChannel,
    room: Room,
    value: JsonValue | null,
    options: AnnounceOptions,
  ) {
    this.#channel = channel;
    this.#value = value;
    room.onJoin((peer) => {
      if (this.#stopped) return;
      this.announce(peer);
      for (const delay of ANNOUNCE_RETRIES) {
        const t = setTimeout(() => {
          this.#timers.delete(t);
          this.announce();
        }, delay);
        this.#timers.add(t);
      }
    });
    whenLeft(room, () => {
      this.stop();
    });
    this.#heartbeat = setInterval(() => {
      this.announce();
    }, options.heartbeatMs ?? ANNOUNCE_HEARTBEAT_MS);
    this.announce();
  }

  /** What it announces (null: nothing, until it is given a value). */
  get value(): JsonValue | null {
    return this.#value;
  }

  /** Announces `value` from now on, starting at once. */
  update(value: JsonValue | null): void {
    this.#value = value;
    this.announce();
  }

  /** Sends the value now: to everyone, or to the one peer `to` names. */
  announce(to?: string): void {
    if (this.#stopped || this.#value === null) return;
    this.#channel.send(this.#value, to);
  }

  /** Stops announcing. */
  stop(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    clearInterval(this.#heartbeat);
    for (const t of this.#timers) clearTimeout(t);
    this.#timers.clear();
  }
}

let makeChannel: (room: Room, name: string, pair: [Send, Receive]) => RoomChannel;

/**
 * One kind of message in a room: send on it, and hear what arrives on it.
 *
 * @example
 * ```wren
 * import "net/rooms" for Rooms
 * var room = Rooms.join("chess")
 * var moves = room.channel("move")
 * moves.onMessage {|e| System.print(e.data) }
 * moves.send("e4", room.peerId)
 * //> e4
 * ```
 */
export class RoomChannel {
  readonly #room: Room;
  readonly #name: string;
  readonly #send: Send;
  readonly #handlers = new Set<(message: RoomMessage) => void>();

  static {
    makeChannel = (room, name, pair) => new RoomChannel(room, name, pair);
  }

  private constructor(room: Room, name: string, [send, receive]: [Send, Receive]) {
    this.#room = room;
    this.#name = name;
    this.#send = send;
    receive((data, peerId) => {
      const message: RoomMessage = {
        from: peerId === SELF ? room.peerId : String(peerId),
        data: data as JsonValue,
      };
      for (const fn of Array.from(this.#handlers)) fn(message);
    });
  }

  /** Its name. */
  get name(): string {
    return this.#name;
  }

  /**
   * Sends `data` to every peer in the room, or to the one peer `to` names.
   *
   * `to` may be `room.peerId`: the message comes back to this program's own
   * handlers (a mail to yourself, a move echoed locally). Nothing is sent
   * once the room is left.
   */
  send(data: JsonValue, to?: string): void {
    if (!this.#room.joined) return;
    void this.#send(data, to === undefined ? undefined : to === this.#room.peerId ? SELF : to);
  }

  /** A message arrived on the channel. */
  onMessage(handler: (message: RoomMessage) => void): () => void {
    this.#handlers.add(handler);
    return () => this.#handlers.delete(handler);
  }

  /**
   * Keeps telling the room `value` on this channel: now, to each peer that comes in, and on a heartbeat.
   *
   * A null value announces nothing until `update` gives it one.
   */
  announce(value: JsonValue | null, options: AnnounceOptions = {}): Announcement {
    return makeAnnouncement(this, this.#room, value, options);
  }
}

let makeByteChannel: (room: Room, name: string, pair: [Send, Receive]) => ByteChannel;

/**
 * Bytes in a room: a packet, a file's chunk, a frame of audio — sent as they are, never as text.
 *
 * Each message may carry a small value alongside its bytes (`meta`: a
 * header, a sequence number), so a protocol need not pack one into them.
 *
 * @example
 * ```wren
 * import "net/rooms" for Rooms
 * var room = Rooms.join("files")
 * var chunks = room.byteChannel("chunk")
 * chunks.onMessage {|e| System.print("%(e.bytes.bytes.count) bytes, part %(e.meta["part"])") }
 * chunks.send("\x00\x01\xff", room.peerId, {"part": 1})
 * //> 3 bytes, part 1
 * ```
 */
export class ByteChannel {
  readonly #room: Room;
  readonly #name: string;
  readonly #send: Send;
  readonly #handlers = new Set<(message: ByteMessage) => void>();

  static {
    makeByteChannel = (room, name, pair) => new ByteChannel(room, name, pair);
  }

  private constructor(room: Room, name: string, [send, receive]: [Send, Receive]) {
    this.#room = room;
    this.#name = name;
    this.#send = send;
    receive((data, peerId, meta) => {
      const message: ByteMessage = {
        from: peerId === SELF ? room.peerId : String(peerId),
        bytes: data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBuffer),
        meta: (meta ?? null) as JsonValue | null,
      };
      for (const fn of Array.from(this.#handlers)) fn(message);
    });
  }

  /** Its name. */
  get name(): string {
    return this.#name;
  }

  /**
   * Sends `bytes` to every peer in the room, or to the one peer `to` names, with `meta` alongside.
   *
   * `to` may be `room.peerId`: the bytes come back to this program's own
   * handlers. Nothing is sent once the room is left.
   */
  send(bytes: Uint8Array, to?: string, meta?: JsonValue): void {
    if (!this.#room.joined) return;
    const target = to === undefined ? undefined : to === this.#room.peerId ? SELF : to;
    void this.#send(bytes, target, meta);
  }

  /** Wait until the transport accepts this chunk. This is not a receiver ACK;
   * callers still need an application-level acknowledgement before producing
   * an unbounded stream of new frames. */
  async sendAwait(bytes: Uint8Array, to?: string, meta?: JsonValue): Promise<void> {
    if (!this.#room.joined) throw new Error("Room was left");
    const target = to === undefined ? undefined : to === this.#room.peerId ? SELF : to;
    await this.#send(bytes, target, meta);
  }

  /** Bytes arrived on the channel. */
  onMessage(handler: (message: ByteMessage) => void): () => void {
    this.#handlers.add(handler);
    return () => this.#handlers.delete(handler);
  }
}

let makeRoom: (name: string, app: string, native: TrysteroRoom, self: string) => Room;
/** Runs `fn` when `room` is left (an announcement stops with its room). */
let whenLeft: (room: Room, fn: () => void) => void;

/**
 * A room this program is in: its peers, its channels, and when peers come and go.
 *
 * @example
 * ```wren
 * import "net/rooms" for Rooms
 * var room = Rooms.join("lounge")
 * room.onJoin {|e| System.print("%(e.peer) came in") }
 * room.onLeave {|e| System.print("%(e.peer) left") }
 * System.print(room.peers().count >= 0) //> true
 * room.leave()
 * System.print(room.joined) //> false
 * ```
 */
export class Room {
  readonly #name: string;
  readonly #native: TrysteroRoom;
  readonly #self: string;
  readonly #channels = new Map<string, RoomChannel | ByteChannel>();
  readonly #joinHandlers = new Set<(peer: string) => void>();
  readonly #leaveHandlers = new Set<(peer: string) => void>();
  #joinBound = false;
  #leaveBound = false;
  #joined = true;
  readonly #onLeft: (() => void)[] = [];

  static {
    makeRoom = (name, app, native, self) => {
      const room = new Room(name, native, self);
      noteNativeRoom(room, { native, app, name });
      return room;
    };
    whenLeft = (room, fn) => void room.#onLeft.push(fn);
  }

  private constructor(name: string, native: TrysteroRoom, self: string) {
    this.#name = name;
    this.#native = native;
    this.#self = self;
  }

  /** The room's name. */
  get name(): string {
    return this.#name;
  }

  /** This program's own peer id: what the others see as `from`, and a `to` that comes back here. */
  get peerId(): string {
    return this.#self;
  }

  /** Whether this program is still in the room. */
  get joined(): boolean {
    return this.#joined;
  }

  /** The peers in the room now, by peer id (not counting this program). */
  peers(): string[] {
    return this.#joined ? Object.keys(this.#native.getPeers() ?? {}) : [];
  }

  /**
   * The channel called `name` (at most 12 bytes): the same one each time it is asked for.
   *
   * Every peer that wants its messages opens it by the same name.
   */
  channel(name: string): RoomChannel {
    const known = this.#channels.get(name);
    if (known instanceof RoomChannel) return known;
    const channel = makeChannel(this, name, this.#action(name, known, false));
    this.#channels.set(name, channel);
    return channel;
  }

  /**
   * The byte channel called `name` (at most 12 bytes): the same one each time it is asked for.
   *
   * A name is a message channel or a byte channel, never both.
   */
  byteChannel(name: string): ByteChannel {
    const known = this.#channels.get(name);
    if (known instanceof ByteChannel) return known;
    const channel = makeByteChannel(this, name, this.#action(name, known, true));
    this.#channels.set(name, channel);
    return channel;
  }

  #action(
    name: string,
    taken: RoomChannel | ByteChannel | undefined,
    binary: boolean,
  ): [Send, Receive] {
    if (taken)
      throw new Error(
        `"${name}" is already a ${taken instanceof ByteChannel ? "byte" : "message"} channel in this room.`,
      );
    if (!name || new TextEncoder().encode(name).length > CHANNEL_NAME_MAX)
      throw new Error(
        `A channel's name is 1 to ${String(CHANNEL_NAME_MAX)} bytes: "${name}" is not.`,
      );
    return this.#native.makeAction(name, binary);
  }

  /** A peer came into the room (peers already in it when the handler is given count too). */
  onJoin(handler: (peer: string) => void): () => void {
    this.#joinHandlers.add(handler);
    if (!this.#joinBound) {
      this.#joinBound = true;
      this.#native.onPeerJoin((peerId) => {
        if (!this.#joined) return;
        for (const fn of Array.from(this.#joinHandlers))
          try {
            fn(peerId);
          } catch (error) {
            console.error("[rooms] join listener failed", error);
          }
      });
    } else {
      for (const peerId of this.peers())
        try {
          handler(peerId);
        } catch (error) {
          console.error("[rooms] join listener failed", error);
        }
    }
    return () => this.#joinHandlers.delete(handler);
  }

  /** A peer left the room. */
  onLeave(handler: (peer: string) => void): () => void {
    this.#leaveHandlers.add(handler);
    if (!this.#leaveBound) {
      this.#leaveBound = true;
      this.#native.onPeerLeave((peerId) => {
        if (!this.#joined) return;
        for (const fn of Array.from(this.#leaveHandlers))
          try {
            fn(peerId);
          } catch (error) {
            console.error("[rooms] leave listener failed", error);
          }
      });
    }
    return () => this.#leaveHandlers.delete(handler);
  }

  /** Leaves the room; its channels send nothing after. */
  leave(): void {
    if (!this.#joined) return;
    this.#joined = false;
    this.#joinHandlers.clear();
    this.#leaveHandlers.clear();
    for (const fn of this.#onLeft.splice(0)) fn();
    try {
      this.#native.leave();
    } catch {
      /* already torn down */
    }
  }
}

/**
 * Joins the room called `name`, coming online first when the desktop is not.
 *
 * Coming online can take a few seconds the first time. The room is left
 * when the program ends.
 */
export async function join(name: string, options: JoinOptions = {}): Promise<Room> {
  if (!name) throw new Error("Rooms.join needs a room name.");
  const app = options.app || PROGRAM_APP;
  if (options.program && app !== PROGRAM_APP && app.startsWith("yore-"))
    throw new Error(
      `Rooms.join: "${app}" belongs to the desktop; a program's app may not start with "yore-".`,
    );
  await checkMayUseNetwork(options.program);
  const remote = roomsWorkerTransport();
  let room: Room;
  if (remote && !options.program) {
    const joined = await remote.join(name, {
      app,
      ...(options.password ? { password: options.password } : {}),
    });
    room = makeRoom(name, app, joined.native, joined.peerId);
  } else {
    await ensureOnline();
    const trystero = getTrystero();
    const native = trystero.joinRoom(
      {
        appId: app,
        ...(options.password ? { password: options.password } : {}),
      },
      name,
    ) as unknown as TrysteroRoom;
    room = makeRoom(name, app, native, trystero.selfId);
  }
  const signal = options.signal;
  if (signal?.aborted) room.leave();
  else
    signal?.addEventListener(
      "abort",
      () => {
        room.leave();
      },
      { once: true },
    );
  return room;
}
