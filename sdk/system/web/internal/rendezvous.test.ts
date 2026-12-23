import { afterEach, describe, expect, test } from "bun:test";
import {
  createRendezvousManager,
  rendezvousTopic,
  signRendezvousHello,
  verifyRendezvousHello,
  type RendezvousCrypto,
  type RendezvousRoom,
  type RendezvousTransport,
  type VerifiedRendezvousTarget,
} from "./rendezvous.ts";
import {
  get as clientGet,
  resolvePeer,
  setRendezvousResolverForTests,
  start as startClient,
  stop as stopClient,
} from "./client.ts";
import { ACT_HELLO, PROTOCOL_VERSION, type WebReqPayload } from "../protocol.ts";
import type { PeerTarget } from "./lobby.ts";
import { SELF } from "../../yorenet/internal/fabric.ts";
import { PROOF_ACTION } from "../../yorenet/internal/peer-proof.ts";
import { connectedPair } from "../../yorenet/internal/testing/fake-connections.ts";

const KEY_ALICE = "a1b2c3d4e5f6789012345678abcdef01fedcba9876543210abcdef0123456789";
const KEY_BOB = "b2c3d4e5f6789012345678abcdef0123fedcba9876543210abcdef0123456789";
const KEY_CAROL = "c3d4e5f6789012345678abcdef012345fedcba9876543210abcdef0123456789";

/** Deterministic fake signer/verifier (128-hex sig = pubkey + hex hash of fields). */
function makeFakeCrypto(): RendezvousCrypto {
  const sigFor = async (pubkey: string, tag: string, fields: readonly (string | number)[]) => {
    const data = new TextEncoder().encode(`${pubkey}|${tag}|${fields.join("|")}`);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
    const h = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
    return (pubkey.toLowerCase() + h).slice(0, 128);
  };
  return {
    sign: sigFor,
    async verify(pubkey, tag, fields, sig) {
      return sig === (await sigFor(pubkey, tag, fields));
    },
  };
}

/** In-memory Trystero-compatible room bus connecting multiple peers by topic. */
class FakeTrysteroBus {
  private readonly topics = new Map<
    string,
    Map<
      string,
      {
        peerId: string;
        connections: Record<string, unknown>;
        joinCbs: Set<(peerId: string) => void>;
        leaveCbs: Set<(peerId: string) => void>;
        actionCbs: Map<string, Set<(payload: unknown, from: string | typeof SELF) => unknown>>;
      }
    >
  >();

  transportFor(peerId: string): RendezvousTransport {
    const topics = this.topics;
    return {
      selfId: peerId,
      joinRoom(_cfg, topic): RendezvousRoom {
        let members = topics.get(topic);
        if (!members) {
          members = new Map();
          topics.set(topic, members);
        }
        const entry = {
          peerId,
          connections: {} as Record<string, unknown>,
          joinCbs: new Set<(pid: string) => void>(),
          leaveCbs: new Set<(pid: string) => void>(),
          actionCbs: new Map<
            string,
            Set<(payload: unknown, from: string | typeof SELF) => unknown>
          >(),
        };
        const existingPeers = [...members.values()];
        members.set(peerId, entry);

        // Notify peers asynchronously so action handlers register first (like real WebRTC).
        queueMicrotask(() => {
          if (!members.has(peerId)) return;
          for (const other of existingPeers) {
            if (!members.has(other.peerId)) continue;
            const [mine, theirs] = connectedPair();
            entry.connections[other.peerId] = mine;
            other.connections[peerId] = theirs;
            for (const cb of other.joinCbs) cb(peerId);
            for (const cb of entry.joinCbs) cb(other.peerId);
          }
        });

        return {
          makeAction<T>(name: string) {
            const send = (payload: T, target?: PeerTarget) => {
              const roomMembers = topics.get(topic);
              if (!roomMembers) return;
              const deliverTo = (recipient: typeof entry) => {
                const cbs = recipient.actionCbs.get(name);
                if (!cbs) return;
                const cloned = structuredClone(payload);
                for (const cb of cbs) cb(cloned, peerId);
              };
              if (target === SELF) {
                const cbs = entry.actionCbs.get(name);
                if (cbs) for (const cb of cbs) cb(structuredClone(payload), SELF);
                return;
              }
              if (typeof target === "string") {
                const recipient = roomMembers.get(target);
                if (recipient)
                  queueMicrotask(() => {
                    deliverTo(recipient);
                  });
                return;
              }
              for (const other of roomMembers.values()) {
                if (other.peerId === peerId) continue;
                queueMicrotask(() => {
                  deliverTo(other);
                });
              }
            };
            const recv = (fn: (payload: T, from: string | typeof SELF) => unknown) => {
              let set = entry.actionCbs.get(name);
              if (!set) {
                set = new Set();
                entry.actionCbs.set(name, set);
              }
              set.add(fn as (payload: unknown, from: string | typeof SELF) => unknown);
            };
            return [send, recv];
          },
          onPeerJoin(fn) {
            entry.joinCbs.add(fn);
          },
          onPeerLeave(fn) {
            entry.leaveCbs.add(fn);
          },
          getPeers: () => ({ ...entry.connections }),
          leave() {
            const roomMembers = topics.get(topic);
            if (!roomMembers || roomMembers.get(peerId) !== entry) return;
            roomMembers.delete(peerId);
            for (const other of roomMembers.values()) {
              Reflect.deleteProperty(other.connections, peerId);
              for (const cb of other.leaveCbs) cb(peerId);
            }
          },
        };
      },
    };
  }
}

afterEach(() => {
  stopClient();
  setRendezvousResolverForTests(null);
});

describe("net-web pubkey rendezvous (M8.3)", () => {
  test("rendezvousTopic is deterministic, case-insensitive, and opaque", async () => {
    const t1 = await rendezvousTopic(KEY_ALICE);
    const t2 = await rendezvousTopic(KEY_ALICE.toUpperCase());
    const t3 = await rendezvousTopic(KEY_BOB);
    expect(t1).toBe(t2);
    expect(t1).not.toBe(t3);
    expect(t1).toMatch(/^rv-[0-9a-f]{32}$/);
    expect(t1).not.toContain(KEY_ALICE.slice(0, 16));
    let rejected = false;
    try {
      await rendezvousTopic("not-a-key");
    } catch {
      rejected = true;
    }
    expect(rejected).toBe(true);
  });

  test("verifyRendezvousHello accepts valid proof and rejects forged, replayed, or mismatched hellos", async () => {
    const cryptoImpl = makeFakeCrypto();
    const now = 1_700_000_000_000;
    const seen = new Map<string, number>();

    const hello = await signRendezvousHello(
      { v: PROTOCOL_VERSION, pubkey: KEY_ALICE, peerId: "peer-a", ts: now },
      cryptoImpl,
    );

    // Valid hello accepted.
    const ok = await verifyRendezvousHello(hello, "peer-a", KEY_ALICE, seen, now, cryptoImpl);
    expect(ok?.pubkey).toBe(KEY_ALICE);

    // Replay of same timestamp rejected.
    expect(
      await verifyRendezvousHello(hello, "peer-a", KEY_ALICE, seen, now, cryptoImpl),
    ).toBeNull();

    // Wrong transport peerId rejected (prevents hello relay).
    expect(
      await verifyRendezvousHello(hello, "peer-evil", KEY_ALICE, new Map(), now, cryptoImpl),
    ).toBeNull();

    // Wrong expected pubkey rejected.
    expect(
      await verifyRendezvousHello(hello, "peer-a", KEY_BOB, new Map(), now, cryptoImpl),
    ).toBeNull();

    // Tampered signature rejected.
    const forged = { ...hello, sig: "0".repeat(128) };
    expect(
      await verifyRendezvousHello(forged, "peer-a", KEY_ALICE, new Map(), now, cryptoImpl),
    ).toBeNull();

    // Stale timestamp (>3 min old) rejected.
    const stale = await signRendezvousHello(
      { v: PROTOCOL_VERSION, pubkey: KEY_ALICE, peerId: "peer-a", ts: now - 5 * 60_000 },
      cryptoImpl,
    );
    expect(
      await verifyRendezvousHello(stale, "peer-a", KEY_ALICE, new Map(), now, cryptoImpl),
    ).toBeNull();
  });

  test("client resolves and fetches from host over pubkey rendezvous with zero lobby", async () => {
    const bus = new FakeTrysteroBus();
    const cryptoImpl = makeFakeCrypto();
    let clock = 1_700_000_000_000;

    const hostMgr = createRendezvousManager({
      getTransport: () => bus.transportFor("peer-host-alice"),
      crypto: cryptoImpl,
      now: () => ++clock,
    });
    const clientMgr = createRendezvousManager({
      getTransport: () => bus.transportFor("peer-client-bob"),
      crypto: cryptoImpl,
      now: () => ++clock,
      defaultTimeoutMs: 500,
    });

    try {
      await hostMgr.startHost(
        KEY_ALICE,
        (payload: WebReqPayload | null | undefined, peerId, actions) => {
          if (!payload?.reqId) return;
          actions.sendResp(
            {
              v: PROTOCOL_VERSION,
              reqId: payload.reqId,
              ok: true,
              data: {
                type: "webpage",
                name: "index.html",
                path: payload.path || "/",
                body: "<h1>Served via Pubkey Rendezvous</h1>",
                hostname: "Alice",
              },
            },
            peerId,
          );
        },
      );

      setRendezvousResolverForTests({
        getVerified: (pk) => clientMgr.getVerifiedPeer(pk),
        dial: (pk) => clientMgr.dial(pk),
        onResponse: (fn) => clientMgr.onResponse(fn),
      });
      startClient();

      // Before dial, peer is not in lobby and not cached yet.
      expect(resolvePeer(KEY_ALICE)).toBeNull();

      // clientGet triggers pubkey rendezvous dial behind resolvePeerChannel — no lobby running!
      const page = await clientGet(KEY_ALICE, "/hello", null);
      expect(page.body).toBe("<h1>Served via Pubkey Rendezvous</h1>");
      expect(page.hostname).toBe("Alice");
      expect(page.path).toBe("/hello");

      // After dial, sync resolvePeer returns the verified peerId.
      expect(resolvePeer(KEY_ALICE)).toBe("peer-host-alice");
    } finally {
      hostMgr.stopAll();
      clientMgr.stopAll();
    }
  });

  test("a site's answer is taken from that site alone", async () => {
    let answer: (payload: unknown, pubkey: string) => void = () => {};
    let asked = "";
    const target = {
      peerId: "peer-alice",
      pubkey: KEY_ALICE,
      actions: { sendReq: (req: WebReqPayload) => (asked = req.reqId) },
    } as unknown as VerifiedRendezvousTarget;
    setRendezvousResolverForTests({
      getVerified: () => target,
      dial: () => Promise.resolve(target),
      onResponse: (fn) => {
        answer = fn;
        return () => {};
      },
    });
    startClient();
    const page = clientGet(KEY_ALICE, "/", null);
    for (let i = 0; i < 100 && !asked; i++) await Bun.sleep(1);
    const from = (hostname: string) => ({
      v: PROTOCOL_VERSION,
      reqId: asked,
      ok: true,
      data: { type: "webpage", name: "index", path: "/", body: "", hostname },
    });
    // Bob's computer has proven that it is Bob's, and was not asked.
    answer(from("Bob"), KEY_BOB);
    answer(from("Alice"), KEY_ALICE);
    expect((await page).hostname).toBe("Alice");
  });

  test("impostor peer in rendezvous room is ignored; dial times out cleanly", async () => {
    const bus = new FakeTrysteroBus();
    const cryptoImpl = makeFakeCrypto();
    const topic = await rendezvousTopic(KEY_ALICE);

    // Malicious peer joins Alice's topic and sends a forged hello.
    const evilRoom = bus.transportFor("peer-evil").joinRoom({ appId: "yore-netweb" }, topic);
    const [sendHello] = evilRoom.makeAction<unknown>(ACT_HELLO);
    evilRoom.onPeerJoin((peerId) => {
      sendHello(
        {
          v: PROTOCOL_VERSION,
          pubkey: KEY_ALICE,
          peerId: "peer-evil",
          ts: Date.now(),
          sig: "f".repeat(128), // invalid signature
        },
        peerId,
      );
    });

    const clientMgr = createRendezvousManager({
      getTransport: () => bus.transportFor("peer-client"),
      crypto: cryptoImpl,
      defaultTimeoutMs: 80,
    });

    try {
      const target = await clientMgr.dial(KEY_ALICE, { timeoutMs: 80 });
      expect(target).toBeNull();
      expect(clientMgr.getVerifiedPeer(KEY_ALICE)).toBeNull();
    } finally {
      evilRoom.leave();
      clientMgr.stopAll();
    }
  });

  test("a host that signs its hello and proves nothing is not asked", async () => {
    const bus = new FakeTrysteroBus();
    const cryptoImpl = makeFakeCrypto();
    const topic = await rendezvousTopic(KEY_ALICE);
    /** Alice's own hello, also when somebody else sends it from her peer id. */
    const hello = async () =>
      signRendezvousHello(
        { v: PROTOCOL_VERSION, pubkey: KEY_ALICE, peerId: "peer-alice", ts: Date.now() },
        cryptoImpl,
      );
    const room = bus.transportFor("peer-alice").joinRoom({ appId: "yore-netweb" }, topic);
    const [sendHello] = room.makeAction<unknown>(ACT_HELLO);
    room.onPeerJoin((peerId) => {
      void hello().then((signed) => sendHello(signed, peerId));
    });
    const clientMgr = createRendezvousManager({
      getTransport: () => bus.transportFor("peer-client"),
      crypto: cryptoImpl,
    });
    try {
      expect(await clientMgr.dial(KEY_ALICE, { timeoutMs: 80 })).toBeNull();
      expect(clientMgr.getVerifiedPeer(KEY_ALICE)).toBeNull();
      // It never spoke of proofs: an older Yore.
      expect(clientMgr.whyNotProven(KEY_ALICE)).toBe("old");
      const [sendProof] = room.makeAction<unknown>(PROOF_ACTION);
      sendProof({ v: 1, t: "is", c: "0".repeat(64), key: KEY_ALICE, sig: "0".repeat(128) });
      await Bun.sleep(10);
      expect(clientMgr.whyNotProven(KEY_ALICE)).toBe("failed");
      expect(clientMgr.whyNotProven(KEY_BOB)).toBeNull();
    } finally {
      room.leave();
      clientMgr.stopAll();
    }
  });

  test("enforces bounded LRU pool on dialed rendezvous rooms", async () => {
    const bus = new FakeTrysteroBus();
    const cryptoImpl = makeFakeCrypto();
    const clientMgr = createRendezvousManager({
      getTransport: () => bus.transportFor("peer-client"),
      crypto: cryptoImpl,
      maxDialedRooms: 2,
      defaultTimeoutMs: 20,
    });

    try {
      await clientMgr.dial(KEY_ALICE, { timeoutMs: 15 });
      await clientMgr.dial(KEY_BOB, { timeoutMs: 15 });
      expect(clientMgr.dialedCount()).toBe(2);

      // Third room evicts the oldest (KEY_ALICE).
      await clientMgr.dial(KEY_CAROL, { timeoutMs: 15 });
      expect(clientMgr.dialedCount()).toBe(2);

      clientMgr.stopAll();
      expect(clientMgr.dialedCount()).toBe(0);
    } finally {
      clientMgr.stopAll();
    }
  });
});
