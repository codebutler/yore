// The desktop's chat rooms (Yore Chat Protocol, what Buzz shows): named rooms
// on YoreNet where every line is signed by its author. The room coordinator —
// history, backfill from peers, topic, founder and ops, kicks, private
// (password-derived transport and encrypted) rooms, curated rooms, the IRC/OSCAR proxy's guests —
// is chat/internal/rooms.ts, over the chat store (chat/internal/storage.ts).
// A ChatRoom is one program's handle on a room: Buzz holds one per window, a
// Wren program its own; the room is left when the last handle leaves. The
// lobby (IMs, presence) is chat/lobby.ts.

/**
 * Chat rooms, as the user: join one by name, read what was said, and talk.
 *
 * Every line is signed with the user's key and every peer checks it. A
 * room remembers what was said (a newcomer is sent the last day's lines);
 * its founder and ops set the topic and kick. A room with a password is
 * private: its transport is derived from the password, hiding its membership
 * and activity, while its lines, founder, topic and kicks are encrypted.
 * The first time a program joins a room, the user is asked whether it may
 * chat as them. Buzz shows the
 * same rooms.
 *
 * @example
 * ```wren
 * import "net/chat" for Chat
 * var room = Chat.join("wren-lounge")
 * room.onMessage {|e| System.print("%(e.screenName): %(e.text)") }
 * room.send("hello, room")
 * //> Ada: hello, room
 * ```
 *
 * @wren-service
 */

import type { Program } from "../system/program/internal/program.ts";
import type { SignedProof } from "../system/proof.ts";
import { checkProgramMay } from "../system/scripting/internal/permissions.ts";
import { currentIdentity } from "../system/identity.ts";
import {
  isInRoom,
  isOwnerOrOpOf,
  joinRoom,
  kickFromRoom,
  leaveRoom,
  listRooms,
  localEcho,
  onRoomEvent,
  roomMembers,
  roomHistory,
  roomIsPrivate,
  roomMeta,
  roomTopic,
  sendChatMessage,
  setTopic,
  type RoomEventData,
} from "./chat/internal/rooms.ts";
import { CURATED_ROOMS } from "./chat/internal/curated-rooms.ts";
import { slugifyRoomName as slugify } from "./chat/internal/room-name.ts";
import type { MessageStyle } from "./chat/message.ts";

/** How to join a room. */
export interface ChatJoinOptions {
  /** The room's password, used to derive its hidden transport and encrypt its actions. */
  readonly password?: string;
  /** Leaves the room when aborted (its program ended). */
  readonly signal?: AbortSignal;
  /** The program joining (the caller supplies it). */
  readonly program?: Program;
}

/** How to send a line. */
export interface ChatSendOptions {
  /** A `/me` line: shown as "* name text". */
  readonly action?: boolean;
  /** The composer's styling (bold, italic, underline, colour). */
  readonly style?: MessageStyle;
}

/** A line said in a room. */
export interface ChatLine {
  /** Its id. */
  readonly msgId: string;
  /** The author's public key. */
  readonly from: string;
  /** The author's screen name when they said it. */
  readonly screenName: string;
  /** What they said. */
  readonly text: string;
  /** Whether it is a `/me` action. */
  readonly action: boolean;
  /** Its styling, or null for plain text. */
  readonly style: MessageStyle | null;
  /** When it was said, in milliseconds since 1970. */
  readonly ts: number;
  /** Whether this desktop's user said it. */
  readonly fromSelf: boolean;
  /** Whether it was only shown here (`echo`), never sent. */
  readonly local: boolean;
  /** Signed proof of the original line, when retained. */
  readonly proof?: SignedProof;
}

/** Someone in a room. */
export interface ChatMember {
  /** Their public key. */
  readonly pubkey: string;
  /** Their screen name. */
  readonly screenName: string;
  /** Why it is not sure to be them ("Unverified", "Needs a newer Yore"), or "": their computer has proven it, or still has time to. A guest another desktop hosts (from IRC, say) is known as its guest while this one is signed on to chat. */
  readonly unproven: string;
}

/** A room's topic changed. */
export interface ChatTopic {
  /** The new topic. */
  readonly text: string;
  /** Who set it (a public key), or null when it came with the room's history. */
  readonly setter: string | null;
}

/** Someone was kicked from a room. */
export interface ChatKick {
  /** Who was kicked (a public key). */
  readonly target: string;
  /** Why, as the op said it ("" for no reason). */
  readonly reason: string;
  /** The op who kicked them. */
  readonly signer: string;
}

/** A curated room: one the desktop ships, with a fixed owner. */
export interface CuratedRoom {
  /** Its name (slug). */
  readonly name: string;
  /** How it is shown ("#lobby"). */
  readonly label: string;
  /** What it is for. */
  readonly description: string;
  /** Its owner's public key (who may set its topic and kick), or null. */
  readonly owner: string | null;
}

/** How many program handles each joined room has: left at zero. */
const handles = new Map<string, number>();

let makeRoom: (slug: string, signal?: AbortSignal) => ChatRoom;

function line(data: RoomEventData, myPubkey: string | undefined): ChatLine {
  return {
    msgId: data.msgId ?? "",
    from: data.fromPubkey ?? "",
    screenName: data.screenName ?? "",
    text: data.body?.text ?? "",
    action: data.body?.action === true,
    style: data.body?.style ?? null,
    ts: data.ts ?? 0,
    fromSelf: data.fromSelf === true || (!!myPubkey && data.fromPubkey === myPubkey),
    local: data.local === true,
    proof: data.proof,
  };
}

/**
 * A room this program is in: its members, topic and history; send lines and hear them.
 *
 * @example
 * ```wren
 * import "net/chat" for Chat
 * var room = Chat.join("wren-lounge")
 * System.print(room.name) //> wren-lounge
 * room.leave()
 * System.print(room.joined) //> false
 * ```
 */
export class ChatRoom {
  readonly #slug: string;
  #joined = true;
  readonly #unsubs: (() => void)[] = [];

  static {
    makeRoom = (slug, signal) => new ChatRoom(slug, signal);
  }

  private constructor(slug: string, signal?: AbortSignal) {
    this.#slug = slug;
    handles.set(slug, (handles.get(slug) ?? 0) + 1);
    if (signal?.aborted) void this.leave();
    else signal?.addEventListener("abort", () => void this.leave(), { once: true });
  }

  #on(fn: (event: string, data: RoomEventData) => void): () => void {
    const off = onRoomEvent(this.#slug, fn);
    this.#unsubs.push(off);
    return () => {
      const index = this.#unsubs.indexOf(off);
      if (index < 0) return;
      this.#unsubs.splice(index, 1);
      off();
    };
  }

  /** The room's name (a slug: lowercase, dashes). */
  get name(): string {
    return this.#slug;
  }

  /** Whether this handle is still in the room. */
  get joined(): boolean {
    return this.#joined && isInRoom(this.#slug);
  }

  /** The room's topic ("" when none). */
  get topic(): string {
    return roomTopic(this.#slug) || "";
  }

  /** Who founded the room (a public key), or null while nobody has claimed it. */
  get founder(): string | null {
    return roomMeta(this.#slug)?.founderPubkey ?? null;
  }

  /** Whether this is a private room (its room actions are encrypted with a password). */
  get isPrivate(): boolean {
    return roomIsPrivate(this.#slug);
  }

  /** Who is in the room now (not counting this desktop's user). */
  members(): ChatMember[] {
    // Of two who go by one key the proven one is said, whoever came first.
    const members = roomMembers(this.#slug);
    const proven = new Set(members.flatMap((m) => (m.unproven ? [] : [m.pubkey])));
    const shown = members.filter((m) => !m.unproven || !proven.has(m.pubkey));
    return shown.map((m) => ({
      pubkey: m.pubkey,
      screenName: m.screenName,
      unproven: m.unproven,
    }));
  }

  /** Whether `pubkey` is the room's founder or one of its ops (who may set the topic and kick). */
  isOp(pubkey: string): boolean {
    return isOwnerOrOpOf(this.#slug, pubkey);
  }

  /**
   * The lines said in the room that this desktop remembers, oldest first (at most `limit`).
   * Returns [] after this desktop leaves the room.
   *
   * @wren-int limit
   */
  async history(limit = 200): Promise<ChatLine[]> {
    const me = currentIdentity()?.pubkey;
    const stored = await roomHistory(this.#slug, limit);
    return stored.map((m) =>
      line(
        {
          msgId: m.msgId,
          fromPubkey: m.fromPubkey,
          screenName: m.screenName,
          body: m.body,
          ts: m.ts,
          local: m.local,
          proof: m.proof,
        },
        me,
      ),
    );
  }

  /** Says `text` in the room, signed as the user (nothing once it is left). */
  async send(text: string, options: ChatSendOptions = {}): Promise<void> {
    if (!this.#joined) return;
    await sendChatMessage(this.#slug, text, {
      ...(options.action ? { action: true } : {}),
      ...(options.style ? { style: options.style } : {}),
    });
  }

  /** Shows `text` in the room on this desktop only (Buzz's /echo): remembered, never sent. */
  async echo(text: string): Promise<void> {
    if (this.#joined) await localEcho(this.#slug, text);
  }

  /** Sets the room's topic; false when the user is not its founder or an op. */
  async setTopic(text: string | undefined): Promise<boolean> {
    return this.#joined ? setTopic(this.#slug, text) : false;
  }

  /** Kicks `pubkey` from the room (its lines are ignored from now on); false when the user is not an op. */
  async kick(pubkey: string, reason = ""): Promise<boolean> {
    return this.#joined ? kickFromRoom(this.#slug, pubkey, reason) : false;
  }

  /** Leaves the room (the desktop leaves it once no program holds it). */
  async leave(): Promise<void> {
    if (!this.#joined) return;
    this.#joined = false;
    for (const off of this.#unsubs.splice(0)) off();
    const left = (handles.get(this.#slug) ?? 1) - 1;
    if (left > 0) handles.set(this.#slug, left);
    else {
      handles.delete(this.#slug);
      await leaveRoom(this.#slug);
    }
  }

  /** A line was said (by anyone, this program included). */
  onMessage(handler: (line: ChatLine) => void): void {
    this.#on((event, data) => {
      if (event === "message") handler(line(data, currentIdentity()?.pubkey));
    });
  }

  /** Someone came into the room. */
  onJoin(handler: (member: ChatMember) => void): void {
    this.#on((event, data) => {
      if (event !== "system" || data.kind !== "joined") return;
      const pubkey = data.pubkey ?? "";
      const unproven = this.members().find((m) => m.pubkey === pubkey)?.unproven ?? "";
      handler({ pubkey, screenName: data.screenName ?? "", unproven });
    });
  }

  /** Someone left the room. */
  onLeave(handler: (member: ChatMember) => void): void {
    this.#on((event, data) => {
      if (event === "system" && data.kind === "left")
        handler({ pubkey: data.pubkey ?? "", screenName: data.screenName ?? "", unproven: "" });
    });
  }

  /** Who is in the room, or who runs it (founder, ops), changed. */
  onMembersChange(handler: () => void): () => void {
    return this.#on((event) => {
      if (event === "members" || event === "meta" || event === "kick") handler();
    });
  }

  /** The topic changed. */
  onTopic(handler: (topic: ChatTopic) => void): void {
    this.#on((event, data) => {
      if (event === "topic")
        handler({ text: data.text ?? this.topic, setter: data.setterPubkey ?? null });
    });
  }

  /** Someone was kicked (the user included: see `onKicked`). */
  onKick(handler: (kick: ChatKick) => void): void {
    this.#on((event, data) => {
      if (event === "kick")
        handler({
          target: data.targetPubkey ?? "",
          reason: data.reason ?? "",
          signer: data.signerPubkey ?? "",
        });
    });
  }

  /** The user was kicked from the room: their lines are ignored now. */
  onKicked(handler: (kick: ChatKick) => void): void {
    this.#on((event, data) => {
      if (event === "kicked-self")
        handler({
          target: data.targetPubkey ?? "",
          reason: data.reason ?? "",
          signer: data.signerPubkey ?? "",
        });
    });
  }

  /** Earlier lines arrived from a peer (the room's history grew: read `history()` again). */
  onHistory(handler: () => void): void {
    this.#on((event) => {
      if (event === "history-loaded") handler();
    });
  }
}

/**
 * Joins the room called `name` (made a slug: "Cool Lounge" is "cool-lounge"), coming online first.
 *
 * A program is asked once whether it may chat as the user. A private
 * room needs its password.
 */
export async function join(name: string, options: ChatJoinOptions = {}): Promise<ChatRoom> {
  const slug = slugify(name);
  if (!slug) throw new Error(`Chat.join: "${name}" is not a room name.`);
  await checkProgramMay(options.program, "chat");
  await joinRoom(slug, options.password ?? null);
  return makeRoom(slug, options.signal);
}

/** The rooms this desktop is in now, by name. */
export function rooms(): string[] {
  return listRooms();
}

/**
 * Normalize a room name: lowercase, with runs of anything else made one dash.
 *
 * @example
 * ```wren
 * import "net/chat" for Chat
 * System.print(Chat.slugifyRoomName("#Cool Lounge!")) //> cool-lounge
 * ```
 */
export function slugifyRoomName(name: string): string {
  return slugify(name);
}

/** The rooms the desktop ships, with their fixed owners (Buzz lists them even when empty). */
export function curatedRooms(): CuratedRoom[] {
  return Object.entries(CURATED_ROOMS).map(([name, room]) => ({
    name,
    label: room.label,
    description: room.description,
    owner: room.ownerPubkey || null,
  }));
}
