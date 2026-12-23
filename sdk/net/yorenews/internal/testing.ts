// What YoreNews's tests share: a person's keypair that signs as native
// Beacon does, an in-memory room for several desktops, and the deps of a
// reader core over memory storage. Used by core.test.ts and by the Wren
// test fake (sdk/wren/runtime/test-news.ts). Not imported by app code.

import { generateKeypair, signBytes } from "../../../system/identity/internal/keys.ts";
import { bytesToHex } from "../../../std/hex.ts";
import type { JsonValue } from "../../../std/json-value.ts";
import type { RssFeed } from "../../../lib/rss.ts";
import type { NewsDeps, NewsRoom } from "./core.ts";
import { memoryStorage, type NewsStorage } from "./store.ts";
import { EVENT_KINDS, makeEvent, type SignedPost } from "./protocol.ts";

/** A person: a key, and posts signed with it exactly as native Beacon signs. */
export interface TestPerson {
  readonly pubkey: string;
  sign(message: Uint8Array): Promise<string>;
  post(title: string, body: string, ts: number): Promise<SignedPost>;
}

export function testPerson(): TestPerson {
  const keys = generateKeypair();
  const sign = async (message: Uint8Array) =>
    bytesToHex(await signBytes(keys.nostrPrivKey, message));
  return {
    pubkey: keys.nostrPubkey,
    sign,
    post: (title, body, ts) =>
      makeEvent({ kind: EVENT_KINDS.POST, author: keys.nostrPubkey, ts, title, body }, sign),
  };
}

/** One member's view of a test room. */
export interface TestNewsRoomMember extends NewsRoom {
  readonly peerId: string;
}

/** An in-memory room: what a member sends reaches the others on a microtask. */
export function testNewsRoom() {
  interface Member {
    readonly peerId: string;
    readonly channels: Map<string, ((data: JsonValue, from: string) => void)[]>;
    readonly joins: ((peer: string) => void)[];
    readonly leaves: ((peer: string) => void)[];
    /** What the others have proven to it, by peer id. */
    readonly keys: Map<string, string>;
    readonly proofs: ((peer: string) => void)[];
    readonly honest: boolean;
    joined: boolean;
  }
  const members: Member[] = [];
  let inFlight = 0;
  const later = (fn: () => void) => {
    inFlight++;
    queueMicrotask(() => {
      inFlight--;
      fn();
    });
  };
  return {
    /** Whether a message, join or leave is still on its way. */
    pending: () => inFlight > 0,
    /** `peerId` joins: the members already in the room hear it. It proves the
     *  key it says it goes by, unless it is not `honest`. */
    member(peerId: string, honest = true): TestNewsRoomMember {
      const me: Member = {
        peerId,
        channels: new Map(),
        joins: [],
        leaves: [],
        keys: new Map(),
        proofs: [],
        honest,
        joined: true,
      };
      for (const other of members)
        if (other.joined)
          for (const fire of other.joins)
            later(() => {
              fire(peerId);
            });
      members.push(me);
      return {
        peerId,
        send(channel, data, to) {
          if (!me.joined) return;
          for (const other of members) {
            if (other === me || !other.joined || (to && other.peerId !== to)) continue;
            // Read at delivery, as a network does: a member wires its
            // channels after it has joined.
            later(() => {
              for (const fire of other.channels.get(channel) ?? [])
                fire(structuredClone(data), peerId);
            });
          }
        },
        onMessage(channel, handler) {
          const list = me.channels.get(channel) ?? [];
          list.push(handler);
          me.channels.set(channel, list);
        },
        onJoin(handler) {
          me.joins.push(handler);
        },
        onLeave(handler) {
          me.leaves.push(handler);
        },
        askKey(peer, pubkey) {
          const asked = members.find((other) => other.peerId === peer && other.joined);
          if (!asked?.honest || me.keys.get(peer) === pubkey) return;
          later(() => {
            me.keys.set(peer, pubkey);
            for (const fire of me.proofs) fire(peer);
          });
        },
        keyOf: (peer) => me.keys.get(peer) ?? null,
        onKey(handler) {
          me.proofs.push(handler);
        },
        leave() {
          if (!me.joined) return;
          me.joined = false;
          for (const other of members)
            if (other.joined)
              for (const fire of other.leaves)
                later(() => {
                  other.keys.delete(peerId);
                  fire(peerId);
                });
        },
      };
    },
  };
}

/** What a test desktop is made of. */
export interface TestNewsOptions {
  readonly person?: TestPerson;
  readonly screenName?: string;
  readonly storage?: NewsStorage;
  readonly join?: () => Promise<NewsRoom>;
  readonly feeds?: (url: string) => Promise<RssFeed>;
  readonly now?: () => number;
  readonly network?: () => string;
}

/** A reader core's deps over memory storage, signing as `person`. */
export function testNewsDeps(options: TestNewsOptions = {}): NewsDeps {
  const person = options.person ?? testPerson();
  let ids = 0;
  return {
    storage: options.storage ?? memoryStorage(),
    identity: () =>
      Promise.resolve({ pubkey: person.pubkey, screenName: options.screenName ?? "" }),
    sign: (message) => person.sign(message),
    join: options.join ?? (() => Promise.reject(new Error("no room in this test"))),
    fetchFeed: options.feeds ?? ((url) => Promise.reject(new Error(`no feed at ${url}`))),
    now: options.now ?? (() => 1_700_000_000_000),
    externalLink: (url) => `https://yore.computer/#link=${encodeURIComponent(url)}`,
    networkState: options.network ?? (() => "online"),
    onNetworkState: () => () => {},
    noteActivity: () => {},
    wait: () => new Promise(() => {}),
    requestId: () => `req${String(++ids)}`,
    warn: () => {},
  };
}
