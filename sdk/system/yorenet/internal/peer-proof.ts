// Whose computer is at the other end of a connection. A peer id is only a name
// a peer gives itself, and a signed announcement says who once announced, not
// who passed it on. Here the other end signs a fresh question together with
// both certificates of this very connection, so a proof holds for one
// connection and is worth nothing on another.
//
// Each side asks when a peer comes in: { t: "ask", c }, c a random challenge.
// The answer, { t: "is", c, key, sig }, signs what proofText says. Neither side
// sends certificates: each reads them from its own end of the connection.
// Belief is kept by connection, never by peer id, and ends when the connection
// goes, is replaced, or is given another certificate.

import { bytesToHex } from "../../../std/hex.ts";
import {
  connectionPrints,
  onPrintsChanged,
  printsChanged,
  type ConnectionPrints,
} from "../../../platform/connection-prints.ts";
import { readLocalStorage } from "../../../platform/storage.ts";
import type { RemoteTrysteroRoom } from "./rooms-transport.ts";
import { signSystem, verifySystem } from "../../identity/internal/system-signature.ts";

export const PROOF_ACTION = "proof";
export const PROOF_TAG = "yore-peer-proof-v1";
const PROOF_VERSION = 1;
/** How long a computer has to prove its key before this one goes on without. */
export const PROOF_TIME_MS = 10_000;
/** A question is sent again, in case the other end was not listening yet. */
const RESEND_MS = [1000, 3000, 6000];
/** Not more often is a computer that proved nothing asked anew. */
const ASK_AGAIN_MS = 5000;
/** How many answers a connection gets in a minute: each costs a signature. */
const ANSWERS_A_MINUTE = 30;

const KEY = /^[0-9a-f]{64}$/;
const SIG = /^[0-9a-f]{128}$/;
const CHALLENGE = /^[0-9a-f]{64}$/;

/** `old`: it never spoke of proofs, so its Yore is from before them. */
export type Standing = "waiting" | "proven" | "old" | "failed";

/** What is said of a computer that proved no key, and why it is not used. */
export const UNPROVEN = {
  old: {
    label: "Needs a newer Yore",
    reason:
      "It runs a version of Yore that cannot prove who it is yet. Update it, or reload its page.",
    toCaller: "that computer asks for a newer Yore on this one",
  },
  failed: {
    label: "Unverified",
    reason: "It did not prove who it is, so nothing is sent to it.",
    toCaller: "that computer could not verify who this one is",
  },
} as const;

/** The slice of a (YoreNet-instrumented) Trystero room this drives. */
export interface ProofRoom {
  makeAction(
    name: string,
  ): readonly [
    (data: unknown, target?: string) => unknown,
    (handler: (data: unknown, peerId: unknown) => unknown) => void,
  ];
  onPeerJoin(fn: (peerId: string) => void): void;
  onPeerLeave(fn: (peerId: string) => void): void;
  getPeers(): Record<string, unknown> | null | undefined;
}

export interface PeerProofOptions {
  /** The namespace and the name of the room, the same at both ends. */
  readonly app: string;
  readonly room: string;
  /** The key to prove to whoever asks. Without one this end only asks. */
  readonly key?: () => Promise<string>;
  /** PROOF_TIME_MS, unless a test cannot wait. */
  readonly timeMs?: number;
  /** This desktop's identity signs, unless a test is somebody else. */
  readonly sign?: (key: string, text: string) => Promise<string>;
  readonly verify?: (key: string, text: string, sig: string) => Promise<boolean>;
}

export interface PeerProof {
  /** The key the computer at the other end of `peerId` has proven on the
   *  connection there is now, or null. */
  keyOf(peerId: string): string | null;
  /** The same for every peer at once, by peer id. */
  keys(): Map<string, string>;
  standing(peerId: string): Standing;
  /** Which connection `peerId` stands for now: a number no other one ever has,
   *  for whatever is kept about this one alone. Null when it is not here or its
   *  certificate has changed. */
  linkOf(peerId: string): number | null;
  /** What is to be said of a peer when there is no more time to wait for it. */
  verdict(peerId: string): "old" | "failed";
  /** Asks a computer again that has proven nothing, or another key than the one
   *  it goes by now. Not too often. */
  ask(peerId: string, key?: string): void;
  /** The key the peer proves, once it does; null when it is not here, proves
   *  none in time (PROOF_TIME_MS) or leaves. */
  whenProven(peerId: string): Promise<string | null>;
  /** `fn` hears of each peer whose standing changed; a loss comes before
   *  anything the peer's next connection sends. */
  onChange(fn: (peerId: string) => void): () => void;
  stop(): void;
}

/** What a room says of its peers wherever its program runs. */
export type RoomProof = Pick<
  PeerProof,
  "keyOf" | "standing" | "linkOf" | "ask" | "onChange" | "stop"
>;

interface Round {
  readonly challenge: string;
  readonly timers: ReturnType<typeof setTimeout>[];
}

interface Peer {
  readonly id: string;
  readonly connection: object;
  readonly link: number;
  readonly offChanged: () => void;
  standing: Standing;
  key: string | null;
  /** The question in the air. An answer uses it up. */
  round: Round | null;
  checking: boolean;
  askedAt: number;
  readonly waiting: Set<() => void>;
  /** It has sent something of this protocol. */
  speaks: boolean;
  answered: number[];
}

let links = 0;

function dbg(message: string, ...details: unknown[]): void {
  if (readLocalStorage("yore.net.proofDebug") === "1")
    console.log("[peer-proof]", message, ...details);
}

const utf8 = new TextEncoder();

/** The signed text: every part with its length before it, so that no two
 *  different proofs read the same. */
export function proofText(proof: {
  app: string;
  room: string;
  key: string;
  challenge: string;
  /** Of who proves, then of who asks. */
  prints: ConnectionPrints;
}): string | null {
  const own = proof.prints.own.join(",");
  const theirs = proof.prints.theirs.join(",");
  // The two ends are never the same, so an answer cannot serve its maker.
  if (own === theirs) return null;
  const parts = [
    proof.app,
    proof.room,
    own < theirs ? "first" : "second",
    proof.key,
    proof.challenge,
    String(proof.prints.own.length),
    ...proof.prints.own,
    String(proof.prints.theirs.length),
    ...proof.prints.theirs,
  ];
  return parts.map((part) => `${String(utf8.encode(part).length)}:${part}`).join("");
}

export function installPeerProof(room: ProofRoom, options: PeerProofOptions): PeerProof {
  const { app, room: name } = options;
  const sign = options.sign ?? ((key: string, text: string) => signSystem(key, PROOF_TAG, [text]));
  const verify =
    options.verify ??
    ((key: string, text: string, sig: string) => verifySystem(key, PROOF_TAG, [text], sig));
  const [send, receive] = room.makeAction(PROOF_ACTION);
  const peers = new Map<string, Peer>();
  const listeners = new Set<(peerId: string) => void>();
  let stopped = false;

  const connectionOf = (peerId: string): object | null => {
    const connection = room.getPeers()?.[peerId];
    return typeof connection === "object" && connection ? connection : null;
  };
  /** Whether `peer` is still what its peer id stands for. */
  const current = (peer: Peer): boolean =>
    !stopped &&
    peers.get(peer.id) === peer &&
    connectionOf(peer.id) === peer.connection &&
    !printsChanged(peer.connection);

  const changed = (peerId: string) => {
    for (const fn of listeners)
      try {
        fn(peerId);
      } catch (error) {
        console.error("[peer-proof] listener failed", error);
      }
  };
  const endRound = (peer: Peer) => {
    for (const timer of peer.round?.timers ?? []) clearTimeout(timer);
    peer.round = null;
  };
  const answerWaiting = (peer: Peer) => {
    for (const fn of peer.waiting) fn();
    peer.waiting.clear();
  };
  const settle = (peer: Peer, standing: Standing, key: string | null = null) => {
    if (peer.standing !== standing || peer.key !== key) {
      peer.standing = standing;
      peer.key = key;
      dbg(peer.id, standing, key?.slice(0, 8) ?? "");
      changed(peer.id);
    }
    answerWaiting(peer);
  };
  const drop = (peer: Peer) => {
    endRound(peer);
    peer.offChanged();
    if (peers.get(peer.id) === peer) peers.delete(peer.id);
    answerWaiting(peer);
  };

  /** The peer behind `peerId`, on the connection it has now. */
  const meet = (peerId: string): Peer | null => {
    if (stopped) return null;
    const connection = connectionOf(peerId);
    const known = peers.get(peerId);
    if (known && known.connection === connection) return known;
    if (known) {
      drop(known);
      changed(peerId);
      // Whoever heard of it may have met the new one already.
      return meet(peerId);
    }
    if (!connection) return null;
    const peer: Peer = {
      id: peerId,
      connection,
      link: ++links,
      offChanged: onPrintsChanged(connection, () => {
        endRound(peer);
        settle(peer, "failed");
      }),
      standing: "waiting",
      key: null,
      round: null,
      checking: false,
      askedAt: -Infinity,
      waiting: new Set(),
      speaks: false,
      answered: [],
    };
    peers.set(peerId, peer);
    return peer;
  };

  const post = (message: Record<string, unknown>, peerId: string) => {
    void Promise.resolve(send({ v: PROOF_VERSION, ...message }, peerId)).catch(() => {});
  };

  const question = (peer: Peer, key: string | null = peer.key) => {
    if (
      (peer.key && peer.key === key) ||
      peer.round ||
      peer.checking ||
      printsChanged(peer.connection)
    )
      return;
    const now = performance.now();
    if (now - peer.askedAt < ASK_AGAIN_MS) return;
    peer.askedAt = now;
    const challenge = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
    const pose = () => {
      if (current(peer)) post({ t: "ask", c: challenge }, peer.id);
    };
    peer.round = {
      challenge,
      timers: [
        ...RESEND_MS.map((ms) => setTimeout(pose, ms)),
        setTimeout(() => {
          endRound(peer);
          settle(peer, peer.speaks ? "failed" : "old");
        }, options.timeMs ?? PROOF_TIME_MS),
      ],
    };
    pose();
  };

  const answer = async (peer: Peer, challenge: string) => {
    if (!options.key) return;
    const now = performance.now();
    peer.answered = peer.answered.filter((at) => now - at < 60_000);
    if (peer.answered.length >= ANSWERS_A_MINUTE) return;
    peer.answered.push(now);
    const [key, prints] = await Promise.all([options.key(), connectionPrints(peer.connection)]);
    const text = prints && proofText({ app, room: name, key, challenge, prints });
    if (!text) {
      dbg(peer.id, "no answer: the connection's certificates are not certain");
      return;
    }
    const sig = await sign(key, text);
    if (current(peer)) post({ t: "is", c: challenge, key, sig }, peer.id);
  };

  const check = async (peer: Peer, message: Record<string, unknown>) => {
    const { c, key, sig } = message;
    // Late, a second one, or an answer to somebody else's question.
    if (!peer.round || c !== peer.round.challenge) return;
    const { challenge } = peer.round;
    endRound(peer);
    peer.checking = true;
    let proven = false;
    try {
      if (typeof key === "string" && KEY.test(key) && typeof sig === "string" && SIG.test(sig)) {
        const prints = await connectionPrints(peer.connection);
        const text =
          prints &&
          proofText({
            app,
            room: name,
            key,
            challenge,
            prints: { own: prints.theirs, theirs: prints.own },
          });
        proven = !!text && (await verify(key, text, sig));
      }
    } catch (error) {
      console.warn("[peer-proof] check failed", error);
    }
    peer.checking = false;
    if (!current(peer)) return;
    if (proven) settle(peer, "proven", key as string);
    else settle(peer, "failed");
  };

  receive((data, peerId) => {
    if (typeof peerId !== "string" || !data || typeof data !== "object") return;
    const message = data as Record<string, unknown>;
    if (message.v !== PROOF_VERSION) return;
    const peer = meet(peerId);
    if (!peer) return;
    peer.speaks = true;
    if (message.t === "is") {
      void check(peer, message);
    } else if (message.t === "ask" && typeof message.c === "string" && CHALLENGE.test(message.c)) {
      void answer(peer, message.c).catch((error: unknown) => {
        console.warn("[peer-proof] answer failed", error);
      });
      question(peer);
    }
  });
  room.onPeerJoin((peerId) => {
    const peer = meet(peerId);
    if (peer) question(peer);
  });
  room.onPeerLeave((peerId) => {
    const peer = peers.get(peerId);
    if (!peer) return;
    drop(peer);
    changed(peerId);
  });

  const keys = () => {
    const proven = new Map<string, string>();
    if (stopped) return proven;
    const connections = room.getPeers() ?? {};
    for (const [id, peer] of peers)
      if (peer.key && connections[id] === peer.connection && !printsChanged(peer.connection))
        proven.set(id, peer.key);
    return proven;
  };
  const keyOf = (peerId: string): string | null => {
    const peer = peers.get(peerId);
    return peer?.key && current(peer) ? peer.key : null;
  };

  return {
    keyOf,
    keys,
    standing(peerId) {
      const peer = peers.get(peerId);
      if (!peer) return "waiting";
      return peer.key && !current(peer) ? "failed" : peer.standing;
    },
    linkOf(peerId) {
      const peer = meet(peerId);
      return peer && current(peer) ? peer.link : null;
    },
    verdict(peerId) {
      const peer = peers.get(peerId);
      return !peer || peer.speaks || printsChanged(peer.connection) ? "failed" : "old";
    },
    ask(peerId, key) {
      const peer = meet(peerId);
      if (peer) question(peer, key);
    },
    whenProven(peerId) {
      const peer = meet(peerId);
      if (!peer) return Promise.resolve(null);
      question(peer);
      // Refused a moment ago, and not asked again yet.
      if (peer.key || (!peer.round && !peer.checking)) return Promise.resolve(keyOf(peerId));
      return new Promise((resolve) => {
        peer.waiting.add(() => {
          resolve(keyOf(peerId));
        });
      });
    },
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    stop() {
      if (stopped) return;
      for (const peer of peers.values()) drop(peer);
      stopped = true;
      listeners.clear();
    },
  };
}

/** The proofs of the peers in `room`, a room of this realm or one an app worker
 *  has from the page: there the page proves and the worker is told. At most
 *  once for each room. */
export function proofOf(
  room: ProofRoom | (ProofRoom & RemoteTrysteroRoom),
  options: Omit<PeerProofOptions, "timeMs" | "sign" | "verify">,
): RoomProof {
  return "prove" in room ? room.prove() : installPeerProof(room, options);
}
