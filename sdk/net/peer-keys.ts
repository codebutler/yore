// Whose computer a peer of a room is, for a program whose rooms name people by
// their public key (TypeScript only).
//
// What a peer says of itself anybody can say. The proof is made on the
// connection (sdk/system/yorenet/internal/peer-proof.ts): a computer that has
// proven a key is that person's, and what is meant for the person goes to it
// alone. What is meant for anybody needs no proof.
//
// ```ts
// const keys = peerKeys(room);
// hello.onMessage(({ from, data }) => keys.ask(from, data.pubkey));
// if (await keys.proves(from, pubkey)) channel.send(file, from);
// ```

import { PROOF_TIME_MS, UNPROVEN } from "../system/yorenet/internal/peer-proof.ts";
import { roomProof } from "./internal/room-proof.ts";
import type { Room } from "./rooms.ts";

export interface PeerKeys {
  /** The key `peer` has proven on the connection it has now, or null. Ask at
   *  each use: it ends with the connection. */
  keyOf(peer: string): string | null;
  /** What to say of `peer` who goes by `pubkey`: "Needs a newer Yore",
   *  "Unverified", or "" (it has proven the key, or still has time to). */
  unproven(peer: string, pubkey: string): string;
  /** Asks `peer`, who says it goes by `pubkey`, to prove it. */
  ask(peer: string, pubkey: string): void;
  /** Whether `peer` proves `pubkey`, once it has or its time is up. */
  proves(peer: string, pubkey: string): Promise<boolean>;
  /** `fn` hears of each peer of whom something else is to be said now. */
  onChange(fn: (peer: string) => void): () => void;
}

/** The keys the peers of `room` prove. The room's own: they end when it is left. */
export function peerKeys(room: Room): PeerKeys {
  const proof = roomProof(room);
  return {
    keyOf: (peer) => proof.keyOf(peer),
    unproven(peer, pubkey) {
      const standing = proof.standing(peer);
      if (standing === "waiting" || proof.keyOf(peer) === pubkey) return "";
      return UNPROVEN[standing === "old" ? "old" : "failed"].label;
    },
    ask(peer, pubkey) {
      proof.ask(peer, pubkey);
    },
    proves(peer, pubkey) {
      proof.ask(peer, pubkey);
      const answer = () => proof.keyOf(peer) === pubkey;
      if (proof.standing(peer) !== "waiting") return Promise.resolve(answer());
      return new Promise((resolve) => {
        const settle = () => {
          clearTimeout(timer);
          off();
          resolve(answer());
        };
        // A room that is left tells nobody anything more.
        const timer = setTimeout(settle, PROOF_TIME_MS + 1000);
        const off = proof.onChange((changed) => {
          if (changed === peer && proof.standing(peer) !== "waiting") settle();
        });
      });
    },
    onChange: (fn) => proof.onChange(fn),
  };
}

/** The computers the user has said to go on with although they proved nothing.
 *  A yes is for one key at one computer, and lasts as long as this. */
export interface Consent {
  given(peer: string, pubkey: string): boolean;
  /** Puts the question; a second one for the same key waits for the first. */
  ask(peer: string, pubkey: string): Promise<boolean>;
}

export function consent(question: (peer: string, pubkey: string) => Promise<boolean>): Consent {
  const given = new Set<string>();
  const asking = new Map<string, Promise<boolean>>();
  return {
    given: (peer, pubkey) => given.has(`${peer} ${pubkey}`),
    ask(peer, pubkey) {
      const about = `${peer} ${pubkey}`;
      const pending = asking.get(about);
      if (pending) return pending;
      const answer = question(peer, pubkey)
        .then((yes) => {
          if (yes) given.add(about);
          return yes;
        })
        .finally(() => asking.delete(about));
      asking.set(about, answer);
      return answer;
    },
  };
}
