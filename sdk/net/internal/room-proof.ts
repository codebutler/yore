// Proof of whose computer a peer is (sdk/system/yorenet/internal/peer-proof.ts)
// for the rooms of sdk/net/rooms.ts, whose public face says nothing of
// connections, and a room that only one proven peer takes part in.

import type { JsonValue } from "../../std/json-value.ts";
import { loadOrCreate } from "../../system/identity/internal/keys.ts";
import {
  installPeerProof,
  proofOf,
  type PeerProof,
  type ProofRoom,
  type RoomProof,
} from "../../system/yorenet/internal/peer-proof.ts";
import type { ByteMessage, RoomMessage } from "../rooms.ts";

interface Noted {
  readonly native: ProofRoom;
  readonly app: string;
  readonly name: string;
  proof?: RoomProof;
}
const natives = new WeakMap<object, Noted>();

/** rooms.ts says which room of the fabric a Room is. */
export function noteNativeRoom(room: object, noted: Noted): void {
  natives.set(room, noted);
}

/** The proofs of the peers in `room`; at most once for each. */
export function proveRoom(
  room: object,
  options: { app: string; room: string; key: () => Promise<string> },
): PeerProof {
  const native = natives.get(room)?.native;
  if (!native) throw new Error("This room has no connections to prove a key on");
  return installPeerProof(native, options);
}

/** The proofs of the peers in `room` between ordinary programs, wherever this one
 *  runs. The same one each time: they end with the room. */
export function roomProof(room: object): RoomProof {
  const noted = natives.get(room);
  if (!noted) throw new Error("This room has no connections to prove a key on");
  return (noted.proof ??= proofOf(noted.native, {
    app: noted.app,
    room: noted.name,
    key: async () => (await loadOrCreate()).signingPubkey,
  }));
}

export interface SessionChannel {
  send(data: JsonValue, to?: string): void;
  onMessage(handler: (message: RoomMessage) => void): () => void;
}

export interface SessionByteChannel {
  send(bytes: Uint8Array, to?: string, meta?: JsonValue): void;
  sendAwait(bytes: Uint8Array, to?: string, meta?: JsonValue): Promise<void>;
  onMessage(handler: (message: ByteMessage) => void): () => void;
}

/** What a session between two computers needs of a room. A Room is one. */
export interface SessionRoom {
  readonly peerId: string;
  readonly joined: boolean;
  peers(): string[];
  channel(name: string): SessionChannel;
  byteChannel(name: string): SessionByteChannel;
  onJoin(handler: (peer: string) => void): () => void;
  onLeave(handler: (peer: string) => void): () => void;
  leave(): void;
}

/**
 * `room`, in which nobody is but `peer`, and that only while it is proven to be
 * the computer of `key`: what others send is not heard and nothing is sent to
 * them. `onUnproven` is called once when `peer` does not prove it in time or is
 * no longer sure to be it.
 */
export function onlyProven(
  room: SessionRoom,
  proof: PeerProof,
  peer: string,
  key: string,
  onUnproven: (why: "old" | "failed") => void,
): SessionRoom {
  const joined = new Set<(peer: string) => void>();
  const isIn = () => proof.keyOf(peer) === key;
  let told = false;
  const refuse = () => {
    if (told || !room.joined) return;
    told = true;
    onUnproven(proof.verdict(peer));
  };
  let wasIn = isIn();
  proof.onChange((changed) => {
    if (changed !== peer) return;
    if (isIn()) {
      wasIn = true;
      for (const fn of joined) fn(peer);
    } else if (wasIn && room.peers().includes(peer)) refuse();
  });
  room.onJoin((id) => {
    if (id !== peer) return;
    void proof.whenProven(peer).then(() => {
      if (!isIn() && room.peers().includes(peer)) refuse();
    });
  });
  const mayReach = (to: string | undefined) => (to === undefined || to === peer) && isIn();
  return {
    get peerId() {
      return room.peerId;
    },
    get joined() {
      return room.joined;
    },
    peers: () => (isIn() ? [peer] : []),
    channel(name) {
      const channel = room.channel(name);
      return {
        send(data, to) {
          if (mayReach(to)) channel.send(data, peer);
        },
        onMessage: (handler) =>
          channel.onMessage((message) => {
            if (message.from === peer && isIn()) handler(message);
          }),
      };
    },
    byteChannel(name) {
      const channel = room.byteChannel(name);
      return {
        send(bytes, to, meta) {
          if (mayReach(to)) channel.send(bytes, peer, meta);
        },
        sendAwait(bytes, to, meta) {
          return mayReach(to) ? channel.sendAwait(bytes, peer, meta) : Promise.resolve();
        },
        onMessage: (handler) =>
          channel.onMessage((message) => {
            if (message.from === peer && isIn()) handler(message);
          }),
      };
    },
    onJoin(handler) {
      joined.add(handler);
      if (isIn()) handler(peer);
      return () => joined.delete(handler);
    },
    onLeave: (handler) =>
      room.onLeave((id) => {
        if (id === peer) handler(id);
      }),
    leave() {
      proof.stop();
      room.leave();
    },
  };
}
