// Stand-ins for the connections under a room, for tests without WebRTC: only
// what a proof reads of one, the two descriptions with their certificates.

import {
  type PeerConnectionClass,
  watchedPeerConnection,
} from "../../../../platform/connection-prints.ts";
import type { PeerProof } from "../peer-proof.ts";
import { bytesToHex } from "../../../../std/hex.ts";

class FakeConnection {
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
  readonly certificate = randomPrint();
  setLocalDescription(): Promise<void> {
    this.localDescription = { type: "offer", sdp: sdpWith(this.certificate) };
    return Promise.resolve();
  }
  setRemoteDescription(description: { type: string; sdp: string }): Promise<void> {
    this.remoteDescription = description;
    return Promise.resolve();
  }
}

const Watched = watchedPeerConnection(
  FakeConnection as unknown as PeerConnectionClass,
) as unknown as new () => FakeConnection;

export type FakePeerConnection = FakeConnection;

/** A certificate's fingerprint as a description writes it. */
export function randomPrint(): string {
  const hex = bytesToHex(crypto.getRandomValues(new Uint8Array(32))).toUpperCase();
  return `sha-256 ${(hex.match(/../g) ?? []).join(":")}`;
}

export function sdpWith(...prints: string[]): string {
  return ["v=0", ...prints.map((print) => `a=fingerprint:${print}`), "a=setup:active", ""].join(
    "\r\n",
  );
}

/** Both ends of one connection, each with a certificate of its own. */
export function connectedPair(): [FakeConnection, FakeConnection] {
  const a = new Watched();
  const b = new Watched();
  void a.setLocalDescription();
  void b.setLocalDescription();
  void a.setRemoteDescription({ type: "answer", sdp: sdpWith(b.certificate) });
  void b.setRemoteDescription({ type: "offer", sdp: sdpWith(a.certificate) });
  return [a, b];
}

type Handler = (data: unknown, peerId: string) => unknown;

/** One end of a room, of which a test decides who is in it and what arrives. */
export class FakeRoom {
  readonly peers: Record<string, unknown> = {};
  readonly sent: { action: string; data: unknown; to: string | undefined }[] = [];
  /** Where what this end sends goes. */
  deliver: (action: string, data: unknown, to: string | undefined) => void = () => {};
  /** What a send that is made now waits for. */
  sending: Promise<void> = Promise.resolve();
  readonly #handlers = new Map<string, Handler>();
  readonly #join: ((peerId: string) => void)[] = [];
  readonly #leave: ((peerId: string) => void)[] = [];

  makeAction(
    action: string,
  ): [(data: unknown, to?: string) => Promise<void>, (handler: Handler) => void] {
    return [
      (data, to) => {
        const copy: unknown = structuredClone(data);
        this.sent.push({ action, data: copy, to });
        this.deliver(action, copy, to);
        return this.sending;
      },
      (handler) => {
        this.#handlers.set(action, handler);
      },
    ];
  }
  onPeerJoin(fn: (peerId: string) => void): void {
    this.#join.push(fn);
    for (const id of Object.keys(this.peers)) fn(id);
  }
  onPeerLeave(fn: (peerId: string) => void): void {
    this.#leave.push(fn);
  }
  getPeers(): Record<string, unknown> {
    return { ...this.peers };
  }
  receive(action: string, data: unknown, from: string): void {
    void this.#handlers.get(action)?.(data, from);
  }
  /** `peerId` comes in, or comes back over another connection. */
  join(peerId: string, connection: unknown): void {
    this.peers[peerId] = connection;
    for (const fn of this.#join) fn(peerId);
  }
  leave(peerId: string): void {
    Reflect.deleteProperty(this.peers, peerId);
    for (const fn of this.#leave) fn(peerId);
  }
}

/** Joins two rooms as peers of each other, over a connection of their own. */
export function joinRooms(a: FakeRoom, aId: string, b: FakeRoom, bId: string) {
  const [toB, toA] = connectedPair();
  const bind = (from: FakeRoom, over: unknown, fromId: string, to: FakeRoom, toId: string) => {
    const before = from.deliver;
    from.deliver = (action, data, target) => {
      before(action, data, target);
      // Another one may have the peer id by now, over a connection of its own.
      if ((target === undefined || target === toId) && from.peers[toId] === over)
        queueMicrotask(() => {
          to.receive(action, data, fromId);
        });
    };
  };
  bind(a, toB, aId, b, bId);
  bind(b, toA, bId, a, aId);
  a.join(bId, toB);
  b.join(aId, toA);
  return { toA, toB };
}

/** Proofs a test decides: `keys` is who has proven what, by peer id. */
export function decidedProof(keys: ReadonlyMap<string, string>): PeerProof & {
  /** Tells whoever listens that `keys` says something else of a peer now. */
  changed(peerId: string): void;
  /** The peer id stands for another connection from now on. */
  replaced(peerId: string): void;
} {
  const listeners = new Set<(peerId: string) => void>();
  const keyOf = (peerId: string) => keys.get(peerId) ?? null;
  const links = new Map<string, number>();
  let made = 0;
  const changed = (peerId: string) => {
    for (const fn of listeners) fn(peerId);
  };
  return {
    keyOf,
    keys: () => new Map(keys),
    standing: (peerId) => (keys.has(peerId) ? "proven" : "failed"),
    linkOf(peerId) {
      const link = links.get(peerId) ?? ++made;
      links.set(peerId, link);
      return link;
    },
    verdict: () => "failed",
    ask: () => {},
    whenProven: (peerId) => Promise.resolve(keyOf(peerId)),
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    stop: () => {
      listeners.clear();
    },
    changed,
    replaced(peerId) {
      links.delete(peerId);
      changed(peerId);
    },
  };
}
