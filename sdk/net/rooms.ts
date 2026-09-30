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
import { ensureOnline } from "../system/yorenet.ts";
import { getTrystero, SELF } from "../system/yorenet/internal/fabric.ts";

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
}

/** A message a peer sent on a channel. */
export interface RoomMessage {
  /** Who sent it: a peer id, or `room.peerId` for a message sent to yourself. */
  readonly from: string;
  /** What they sent. */
  readonly data: JsonValue;
}

// The slice of a (YoreNet-instrumented) Trystero room this module drives.
type Send = (data: unknown, target?: unknown) => unknown;
type Receive = (handler: (data: unknown, peerId: unknown) => void) => void;
interface TrysteroRoom {
  makeAction(name: string): [Send, Receive];
  onPeerJoin(fn: (peerId: string) => void): void;
  onPeerLeave(fn: (peerId: string) => void): void;
  getPeers(): Record<string, unknown>;
  leave(): void;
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
  readonly #handlers: ((message: RoomMessage) => void)[] = [];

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
      for (const fn of this.#handlers) fn(message);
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
  onMessage(handler: (message: RoomMessage) => void): void {
    this.#handlers.push(handler);
  }
}

let makeRoom: (name: string, native: TrysteroRoom, self: string) => Room;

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
  readonly #channels = new Map<string, RoomChannel>();
  #joined = true;

  static {
    makeRoom = (name, native, self) => new Room(name, native, self);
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
    if (known) return known;
    if (!name || new TextEncoder().encode(name).length > CHANNEL_NAME_MAX)
      throw new Error(`A channel's name is 1 to ${CHANNEL_NAME_MAX} bytes: "${name}" is not.`);
    const channel = makeChannel(this, name, this.#native.makeAction(name));
    this.#channels.set(name, channel);
    return channel;
  }

  /** A peer came into the room (peers already in it when the handler is given count too). */
  onJoin(handler: (peer: string) => void): void {
    this.#native.onPeerJoin((peerId) => {
      if (this.#joined) handler(peerId);
    });
  }

  /** A peer left the room. */
  onLeave(handler: (peer: string) => void): void {
    this.#native.onPeerLeave((peerId) => {
      if (this.#joined) handler(peerId);
    });
  }

  /** Leaves the room; its channels send nothing after. */
  leave(): void {
    if (!this.#joined) return;
    this.#joined = false;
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
  await ensureOnline();
  const trystero = getTrystero();
  const native = trystero.joinRoom(
    {
      appId: options.app || PROGRAM_APP,
      ...(options.password ? { password: options.password } : {}),
    },
    name,
  ) as unknown as TrysteroRoom;
  const room = makeRoom(name, native, String(trystero.selfId));
  const signal = options.signal;
  if (signal?.aborted) room.leave();
  else signal?.addEventListener("abort", () => room.leave(), { once: true });
  return room;
}
