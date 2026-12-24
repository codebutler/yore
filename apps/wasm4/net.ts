// YoreNet multiplayer for WASM-4 cartridges: up to four players share a room
// on sdk/net/rooms.ts, syncing deterministic save states on join and streaming
// 2-byte gamepad masks ([playerIndex, buttons]) over a ByteChannel.
//
// A room code carries the start of the key of whoever hosts, and a guest takes
// the game from the computer that has proven such a key, whoever else says that
// it hosts. A code of an older version, or a word two people agreed on, has none:
// there the first who says so is the host.
import { peerKeys, type PeerKeys } from "../../sdk/net/peer-keys.ts";
import { publicIdentity } from "../../sdk/system/identity.ts";
import { join, type ByteChannel, type Room, type RoomChannel } from "../../sdk/net/rooms.ts";
import type { Wasm4SavedState } from "../../sdk/lib/wasm4.ts";

const APP_ID = "yore-wasm4";
const ROOM_PREFIX = "yore-wasm4-";
const MAX_PLAYERS = 4;

export interface Wasm4NetplayStatus {
  readonly active: boolean;
  readonly role: "host" | "guest" | null;
  readonly roomCode: string | null;
  readonly playerIndex: number;
  readonly players: number;
}

export interface Wasm4NetplayHooks {
  /** Called whenever active flag, role, player slot, or player count changes. */
  onStatus(status: Wasm4NetplayStatus): void;
  /** Called when a remote player updates (or releases on leave) their gamepad mask. */
  onRemoteGamepad(playerIndex: number, mask: number): void;
  /** Host-only: capture the live cartridge state to send to a newly joined peer. */
  exportState(): Promise<Wasm4SavedState>;
  /** Guest-only: apply the host's state snapshot so both cartridges run in lockstep. */
  importState(state: Wasm4SavedState): Promise<void>;
  /** Optional status notice for the player HUD. */
  onNotice?(message: string): void;
}

export interface Wasm4NetplayController {
  host(roomCode?: string): Promise<string>;
  join(roomCode: string): Promise<void>;
  sendLocalInput(mask: number): void;
  leave(): void;
  status(): Wasm4NetplayStatus;
}

interface SlotMessage {
  readonly type: "slots";
  /** Who hosts, as older versions read it; the sender is what counts. */
  readonly hostPeerId: string;
  readonly slots: Record<string, number>;
}

interface SyncMeta {
  readonly type: "sync";
  readonly globals: Record<string, string>;
  readonly diskLength: number;
}

function isSlotMessage(value: unknown): value is SlotMessage {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    record.type === "slots" &&
    typeof record.hostPeerId === "string" &&
    record.slots !== null &&
    typeof record.slots === "object"
  );
}

function isSyncMeta(value: unknown): value is SyncMeta {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    record.type === "sync" &&
    record.globals !== null &&
    typeof record.globals === "object" &&
    typeof record.diskLength === "number"
  );
}

function packState(state: Wasm4SavedState): { bytes: Uint8Array; meta: SyncMeta } {
  const bytes = new Uint8Array(state.memory.length + state.disk.length);
  bytes.set(state.memory, 0);
  bytes.set(state.disk, state.memory.length);
  const globals: Record<string, string> = {};
  for (const [key, value] of Object.entries(state.globals)) globals[key] = value;
  return {
    bytes,
    meta: { type: "sync", globals, diskLength: state.disk.length },
  };
}

function unpackState(bytes: Uint8Array, meta: SyncMeta): Wasm4SavedState | null {
  if (meta.diskLength < 0 || meta.diskLength > bytes.length) return null;
  const memoryLength = bytes.length - meta.diskLength;
  return {
    memory: bytes.slice(0, memoryLength),
    disk: bytes.slice(memoryLength),
    globals: meta.globals,
  };
}

export function normalizeRoomCode(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
}

/** No letter that reads as a digit. */
const LETTERS = "0123456789abcdefghjkmnpqrstvwxyz";
const HOSTED_CODE = new RegExp(`^[${LETTERS}]{6}-([${LETTERS}]{10})$`);

/** The start of a key (50 bits) as a room code has it. */
function keyStart(pubkey: string): string {
  let bits = BigInt(`0x${pubkey.slice(0, 13)}`) >> 2n;
  let text = "";
  for (let i = 0; i < 10; i++, bits >>= 5n) text = LETTERS.charAt(Number(bits & 31n)) + text;
  return text;
}

/** The start of the host's key in a room code, or null for one without. */
function hostIn(roomCode: string): string | null {
  return HOSTED_CODE.exec(roomCode)?.[1] ?? null;
}

function newRoomCode(pubkey: string): string {
  const random = crypto.getRandomValues(new Uint8Array(6));
  return `${Array.from(random, (byte) => LETTERS.charAt(byte & 31)).join("")}-${keyStart(pubkey)}`;
}

export function createWasm4Netplay(hooks: Wasm4NetplayHooks): Wasm4NetplayController {
  interface ActiveSession {
    readonly room: Room;
    readonly role: "host" | "guest";
    readonly roomCode: string;
    readonly control: RoomChannel;
    readonly inputs: ByteChannel;
    readonly sync: ByteChannel;
    readonly peerSlots: Map<string, number>;
    playerIndex: number;
    /** A guest's host: whoever says first that it hosts, and may (mayHost),
     *  until it leaves. */
    hostPeerId: string | null;
    lastLocalMask: number;
  }

  let active: ActiveSession | null = null;
  let generation = 0;

  const currentStatus = (): Wasm4NetplayStatus => {
    if (!active) {
      return {
        active: false,
        role: null,
        roomCode: null,
        playerIndex: 0,
        players: 1,
      };
    }
    return {
      active: true,
      role: active.role,
      roomCode: active.roomCode,
      playerIndex: active.playerIndex,
      players: Math.max(1, active.peerSlots.size),
    };
  };

  const emitStatus = () => {
    hooks.onStatus(currentStatus());
  };

  const broadcastSlots = (session: ActiveSession) => {
    const slots: Record<string, number> = {};
    for (const [peerId, slot] of session.peerSlots) slots[peerId] = slot;
    session.control.send({
      type: "slots",
      hostPeerId: session.room.peerId,
      slots,
    });
  };

  const firstFreeSlot = (session: ActiveSession): number | null => {
    const used = new Set(session.peerSlots.values());
    for (let slot = 1; slot < MAX_PLAYERS; slot++) if (!used.has(slot)) return slot;
    return null;
  };

  const sendSyncToPeer = async (session: ActiveSession, peerId: string): Promise<void> => {
    try {
      const state = await hooks.exportState();
      if (active !== session) return;
      const { bytes, meta } = packState(state);
      session.sync.send(bytes, peerId, {
        type: meta.type,
        globals: meta.globals,
        diskLength: meta.diskLength,
      });
    } catch (error) {
      if (active === session)
        hooks.onNotice?.(
          `Couldn’t send the game: ${error instanceof Error ? error.message : String(error)}`,
        );
    }
  };

  const leave = (): void => {
    generation++;
    const previous = active;
    active = null;
    if (previous) {
      for (let slot = 0; slot < MAX_PLAYERS; slot++) hooks.onRemoteGamepad(slot, 0);
      previous.room.leave();
    }
    emitStatus();
  };

  const begin = async (role: "host" | "guest", rawCode: string): Promise<string> => {
    const roomCode = normalizeRoomCode(rawCode);
    if (!roomCode) throw new Error("A room code is required for WASM-4 netplay");
    leave();
    const mine = ++generation;
    const wanted = hostIn(roomCode);
    if (role === "host" && wanted !== null) {
      if (keyStart((await publicIdentity()).pubkey) !== wanted)
        throw new Error("This room belongs to another computer. Join it instead.");
      if (mine !== generation) return roomCode;
    }
    const room = await join(ROOM_PREFIX + roomCode, { app: APP_ID });
    if (mine !== generation) {
      room.leave();
      return roomCode;
    }

    const control = room.channel("ctrl");
    const inputs = room.byteChannel("in");
    const sync = room.byteChannel("sync");
    // Both sides ask for them: the host has to answer.
    const keys: PeerKeys = peerKeys(room);
    const peerSlots = new Map<string, number>();
    if (role === "host") peerSlots.set(room.peerId, 0);

    const session: ActiveSession = {
      room,
      role,
      roomCode,
      control,
      inputs,
      sync,
      peerSlots,
      playerIndex: 0,
      hostPeerId: role === "host" ? room.peerId : null,
      lastLocalMask: 0,
    };
    active = session;

    /** Whether `peer` may be the host: its key is the one in the code. */
    const mayHost = (peer: string): boolean => {
      const key = keys.keyOf(peer);
      return wanted === null || (key !== null && keyStart(key) === wanted);
    };
    let warned = false;
    /** Says once that somebody else says it hosts. */
    const warn = (peer: string) => {
      // One that still has time to prove its key is not somebody else yet.
      if (warned || (keys.keyOf(peer) === null && !keys.unproven(peer, ""))) return;
      warned = true;
      hooks.onNotice?.("Somebody else says they host this room. Waiting for the real host.");
    };

    control.onMessage(({ from, data }) => {
      if (active !== session) return;
      if (
        role === "host" &&
        data &&
        typeof data === "object" &&
        (data as Record<string, unknown>).type === "hello"
      ) {
        if (!session.peerSlots.has(from)) {
          const slot = firstFreeSlot(session);
          if (slot !== null) {
            session.peerSlots.set(from, slot);
            hooks.onNotice?.(`Player ${String(slot + 1)} joined`);
          }
        }
        broadcastSlots(session);
        emitStatus();
        void sendSyncToPeer(session, from);
        return;
      }
      if (!isSlotMessage(data)) return;
      if (role === "guest") {
        if (data.hostPeerId !== from || (session.hostPeerId ?? from) !== from) return;
        if (!mayHost(from)) {
          warn(from);
          return;
        }
        session.hostPeerId = from;
        session.peerSlots.clear();
        for (const [peerId, slot] of Object.entries(data.slots)) {
          if (typeof slot === "number" && Number.isInteger(slot) && slot >= 0 && slot < MAX_PLAYERS)
            session.peerSlots.set(peerId, slot);
        }
        const assigned = session.peerSlots.get(room.peerId);
        if (assigned !== undefined) session.playerIndex = assigned;
        emitStatus();
      }
    });

    inputs.onMessage(({ from, bytes }) => {
      if (active !== session || bytes.length < 2) return;
      const mask = (bytes[1] ?? 0) & 0xf3;
      // The place the host gave the sender, whatever it says itself.
      const slot = session.peerSlots.get(from);
      if (slot === undefined || slot === session.playerIndex) return;
      hooks.onRemoteGamepad(slot, mask);
    });

    sync.onMessage(({ from, bytes, meta }) => {
      if (active !== session || role !== "guest" || !isSyncMeta(meta)) return;
      if (from !== session.hostPeerId || !mayHost(from)) return;
      const state = unpackState(bytes, meta);
      if (!state) return;
      void hooks.importState(state).catch((error: unknown) => {
        if (active === session)
          hooks.onNotice?.(
            `Couldn’t load the host’s game: ${error instanceof Error ? error.message : String(error)}`,
          );
      });
    });

    // What the host said before it had proven its key was not taken.
    keys.onChange((peerId) => {
      if (active === session && role === "guest" && wanted !== null && mayHost(peerId))
        control.send({ type: "hello" }, peerId);
    });

    room.onJoin((peerId) => {
      if (active !== session || peerId === room.peerId) return;
      if (role === "host") {
        if (!session.peerSlots.has(peerId)) {
          const slot = firstFreeSlot(session);
          if (slot !== null) {
            session.peerSlots.set(peerId, slot);
            hooks.onNotice?.(`Player ${String(slot + 1)} joined`);
          }
        }
        broadcastSlots(session);
        emitStatus();
        void sendSyncToPeer(session, peerId);
      }
    });

    room.onLeave((peerId) => {
      if (active !== session) return;
      const hostLeft = role === "guest" && peerId === session.hostPeerId;
      if (hostLeft) session.hostPeerId = null;
      const freed = session.peerSlots.get(peerId);
      if (freed !== undefined) {
        session.peerSlots.delete(peerId);
        hooks.onRemoteGamepad(freed, 0);
        if (role === "host") broadcastSlots(session);
        if (!hostLeft) hooks.onNotice?.(`Player ${String(freed + 1)} left`);
      }
      if (hostLeft) hooks.onNotice?.("Netplay host disconnected");
      if (hostLeft || freed !== undefined) emitStatus();
    });

    if (role === "host") {
      for (const peerId of room.peers()) {
        if (peerId === room.peerId || session.peerSlots.has(peerId)) continue;
        const slot = firstFreeSlot(session);
        if (slot !== null) session.peerSlots.set(peerId, slot);
      }
      if (session.peerSlots.size > 1) {
        broadcastSlots(session);
        for (const peerId of session.peerSlots.keys()) {
          if (peerId !== room.peerId) void sendSyncToPeer(session, peerId);
        }
      }
    } else {
      // Request slot assignment and initial state once all listeners are ready.
      control.send({ type: "hello" });
    }

    emitStatus();
    return roomCode;
  };

  return {
    async host(roomCode) {
      return begin("host", roomCode ?? newRoomCode((await publicIdentity()).pubkey));
    },
    async join(roomCode: string) {
      await begin("guest", roomCode);
    },
    sendLocalInput(mask: number) {
      if (!active) return;
      const clean = mask & 0xf3;
      if (clean === active.lastLocalMask) return;
      active.lastLocalMask = clean;
      active.inputs.send(new Uint8Array([active.playerIndex, clean]));
    },
    leave,
    status: currentStatus,
  };
}
