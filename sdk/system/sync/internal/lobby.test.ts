import { fixturePromise } from "../../../std/testing/promise.ts";
import { describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { ShareRecord } from "./store.ts";
import type { ShareRoomHooks } from "./lobby.ts";
import { PROTOCOL_VERSION } from "./protocol.ts";
import * as peerProof from "../../yorenet/internal/peer-proof.ts";
import { decidedProof } from "../../yorenet/internal/testing/fake-connections.ts";

type Receiver = (payload: unknown, peerId: string, meta?: unknown) => unknown;

class TestRoom {
  receivers = new Map<string, Receiver>();
  onJoin: ((peerId: string) => void) | null = null;
  onLeave: ((peerId: string) => void) | null = null;
  constructor(
    readonly peerId: string,
    readonly bus: TestRoom[],
  ) {}
  makeAction(name: string) {
    return [
      async (payload: unknown, target?: string, meta?: unknown) => {
        for (const other of this.bus) {
          if (other === this || (target && other.peerId !== target)) continue;
          await other.receivers.get(name)?.(payload, this.peerId, meta);
        }
      },
      (recv: Receiver) => this.receivers.set(name, recv),
    ] as const;
  }
  onPeerJoin(fn: (peerId: string) => void) {
    this.onJoin = fn;
  }
  onPeerLeave(fn: (peerId: string) => void) {
    this.onLeave = fn;
  }
  getPeers() {
    return Object.fromEntries([...proven.keys()].map((peerId) => [peerId, {}]));
  }
  leaving: Promise<void> = Promise.resolve();
  leaveCalls = 0;
  leave() {
    this.leaveCalls++;
    return this.leaving;
  }
}

/** peer id → the key it has proven */
const proven = new Map([
  ["alice", "alice"],
  ["bob", "bob"],
  ["mallory", "mallory"],
  ["peer-laptop", "alice"],
]);
let proof = decidedProof(proven);
const rooms: TestRoom[] = [];
let activeIdentity = "alice";
let writeSigValid = true;
await mock.module("../../yorenet/internal/fabric.ts", () => ({
  SELF: "self",
  getTrystero: () => ({
    joinRoom: () => {
      const room = new TestRoom(activeIdentity, rooms);
      rooms.push(room);
      return room;
    },
  }),
}));
await mock.module("../../yorenet/internal/peer-proof.ts", () => ({
  ...peerProof,
  installPeerProof: () => (proof = decidedProof(proven)),
}));
await mock.module("../../identity/internal/keys.ts", () => ({
  loadOrCreate: () =>
    fixturePromise(() => ({
      signingPubkey: activeIdentity,
      signingPrivateKey: new Uint8Array(),
    })),
}));
await mock.module("./sign.ts", () => ({
  signPayload: () => fixturePromise(() => "signature"),
  verifyPayload: () => fixturePromise(() => true),
  signWriteCapability: () => fixturePromise(() => "write-sig"),
  verifyWriteCapability: (payload: { writeSig?: string }) =>
    fixturePromise(() => writeSigValid && payload.writeSig === "write-sig"),
}));

const { setCachedDeviceIdForTest } = await import("./store.ts");
const { joinShareRoom } = await import("./lobby.ts");

function share(id: string): ShareRecord {
  return {
    id,
    name: "Family",
    secret: "same-invite-secret",
    roomId: "same-room-id",
    creatorPubkey: "alice",
    localRoot: `/Home/${id}`,
    createdAt: 1,
    vectorClock: {},
    localSeq: 0,
    synced: {},
    lastSyncAt: null,
  };
}

function hooks(received: string[]): ShareRoomHooks {
  return {
    getVectorClock: () => ({}),
    getHostname: () => "desktop",
    onPeer: () => received.push("hello"),
    onPeerLeave: () => {},
    onManGet: () => received.push("manGet"),
    onManPut: () => received.push("manPut"),
    onNeed: () => received.push("need"),
    onChunk: () => received.push("chunk"),
    onChg: () => received.push("chg"),
    onAck: () => received.push("ack"),
  };
}

describe("folder-sync room identity", () => {
  test("members with different local record IDs exchange hello, manifests, and transfers", async () => {
    rooms.length = 0;
    const aReceived: string[] = [];
    const bReceived: string[] = [];
    activeIdentity = "alice";
    const a = await joinShareRoom(share("local-a"), hooks(aReceived));
    activeIdentity = "bob";
    const b = await joinShareRoom(share("local-b"), hooks(bReceived));
    try {
      rooms[0].onJoin?.("bob");
      rooms[1].onJoin?.("alice");
      await Bun.sleep(10);
      expect(aReceived).toContain("hello");
      expect(bReceived).toContain("hello");

      const base = { v: PROTOCOL_VERSION, shareId: "same-room-id", reqId: "request" };
      await a.actions.sendManGet({ ...base }, "bob");
      await b.actions.sendManPut({ ...base, entries: [] }, "alice");
      await a.actions.sendNeed({ ...base, path: "note.txt", hash: "hash" }, "bob");
      await b.actions.sendChunk(
        new Uint8Array([1]),
        { ...base, path: "note.txt", hash: "hash", seq: 0, total: 1, done: true, size: 1 },
        "alice",
      );
      await a.actions.sendChg(
        {
          v: PROTOCOL_VERSION,
          shareId: "same-room-id",
          pubkey: "alice",
          entries: [],
          vectorClock: {},
          sig: "signature",
        },
        "bob",
      );
      await b.actions.sendAck(
        { v: PROTOCOL_VERSION, shareId: "same-room-id", pubkey: "bob", vectorClock: {} },
        "alice",
      );
      await Bun.sleep(0);
      for (const kind of ["manPut", "chunk", "ack"]) expect(aReceived).toContain(kind);
      for (const kind of ["manGet", "need", "chg"]) expect(bReceived).toContain(kind);
      expect(a.shareId).toBe("local-a");
      expect(b.shareId).toBe("local-b");
    } finally {
      await a.leave();
      await b.leave();
    }
  });

  test("v1 hello and change are rejected before signature verification", async () => {
    rooms.length = 0;
    const received: string[] = [];
    activeIdentity = "alice";
    const room = await joinShareRoom(share("local-a"), hooks(received));
    try {
      await rooms[0].receivers.get("hello")?.(
        { v: 1, shareId: "same-room-id", pubkey: "bob", sig: "signature" },
        "bob",
      );
      await rooms[0].receivers.get("chg")?.(
        { v: 1, shareId: "same-room-id", pubkey: "bob", sig: "signature" },
        "bob",
      );
      await Bun.sleep(0);
      expect(received).toEqual([]);
    } finally {
      await room.leave();
    }
  });

  test("downgrades peers without valid writeSig to read-only and blocks their chg/manPut", async () => {
    rooms.length = 0;
    writeSigValid = true;
    const received: string[] = [];
    const seenRoles: string[] = [];
    activeIdentity = "alice";
    setCachedDeviceIdForTest("dev-alice");
    const ownerShare: ShareRecord = {
      ...share("owner"),
      writeKey: "11".repeat(32),
      writePubkey: "22".repeat(32),
    };
    const room = await joinShareRoom(ownerShare, {
      ...hooks(received),
      onPeer: (p) => {
        received.push(`hello:${p.peerId}`);
        seenRoles.push(`${p.peerId}:${p.role}`);
      },
    });
    try {
      // Malicious peer strips r=ro and claims read-write without valid writeSig.
      await rooms[0].receivers.get("hello")?.(
        {
          v: PROTOCOL_VERSION,
          shareId: "same-room-id",
          pubkey: "mallory",
          hostname: "Mallory",
          vectorClock: {},
          ts: 1,
          sig: "signature",
          deviceId: "dev-mallory",
          role: "read-write",
        },
        "mallory",
      );
      expect(seenRoles).toEqual(["mallory:read-only"]);

      // Both chg and manPut from downgraded read-only peer are dropped.
      await rooms[0].receivers.get("chg")?.(
        {
          v: PROTOCOL_VERSION,
          shareId: "same-room-id",
          pubkey: "mallory",
          entries: [],
          vectorClock: {},
          sig: "signature",
          deviceId: "dev-mallory",
        },
        "mallory",
      );
      await rooms[0].receivers.get("manPut")?.(
        { v: PROTOCOL_VERSION, shareId: "same-room-id", reqId: "r1", entries: [] },
        "mallory",
      );
      expect(received).toEqual(["hello:mallory"]);

      // Authorized writer with valid writeSig is accepted as read-write.
      await rooms[0].receivers.get("hello")?.(
        {
          v: PROTOCOL_VERSION,
          shareId: "same-room-id",
          pubkey: "bob",
          hostname: "Bob",
          vectorClock: {},
          ts: 2,
          sig: "signature",
          deviceId: "dev-bob",
          role: "read-write",
          writeSig: "write-sig",
        },
        "bob",
      );
      expect(seenRoles).toEqual(["mallory:read-only", "bob:read-write"]);
      await rooms[0].receivers.get("chg")?.(
        {
          v: PROTOCOL_VERSION,
          shareId: "same-room-id",
          pubkey: "bob",
          entries: [],
          vectorClock: {},
          sig: "signature",
          deviceId: "dev-bob",
          writeSig: "write-sig",
        },
        "bob",
      );
      expect(received).toContain("chg");
    } finally {
      await room.leave();
      setCachedDeviceIdForTest(null);
    }
  });

  test("nobody is taken for another member, and a proof that ends ends the exchange", async () => {
    rooms.length = 0;
    const received: string[] = [];
    let unproven: unknown;
    activeIdentity = "alice";
    const room = await joinShareRoom(share("local-a"), {
      ...hooks(received),
      onPeerLeave: (peerId) => received.push(`left:${peerId}`),
      onUnproven: (peers) => (unproven = peers.map(({ peerId, why }) => [peerId, why])),
    });
    const sent: unknown[] = [];
    rooms.push(new TestRoom("bob", rooms));
    rooms[1].receivers.set("chg", (payload) => sent.push(payload));
    const say = (kind: string, from: string, more: object) =>
      rooms[0].receivers.get(kind)?.(
        { v: PROTOCOL_VERSION, shareId: "same-room-id", sig: "signature", ...more },
        from,
      );
    const bob = { pubkey: "bob", hostname: "Bob", vectorClock: {}, ts: 1, role: "read-write" };
    const change = { pubkey: "bob", entries: [], vectorClock: {}, sig: "signature" };
    const chg = { v: PROTOCOL_VERSION, shareId: "same-room-id", ...change };
    const base = { v: PROTOCOL_VERSION, shareId: "same-room-id", reqId: "r2" };
    try {
      // Bob's own signed hello and change, from somebody else's connection.
      await say("hello", "mallory", bob);
      await say("chg", "mallory", change);
      await say("manGet", "mallory", { reqId: "r1", since: {} });
      expect(received).toEqual([]);
      expect(unproven).toEqual([["mallory", "Unverified"]]);
      await say("hello", "bob", bob);
      await say("chg", "bob", change);
      expect(received).toEqual(["hello", "chg"]);
      await room.actions.sendChg(chg);
      expect(sent).toHaveLength(1);
      proven.delete("bob");
      proof.changed("bob");
      await say("chg", "bob", change);
      await room.actions.sendChg(chg);
      await room.actions.sendChg(chg, "bob");
      // Bob does not have a file whose pieces went nowhere.
      const piece = { ...base, path: "a", hash: "h", seq: 0, total: 1, done: true, size: 1 };
      const given = room.actions.sendChunk(new Uint8Array([1]), piece, "bob");
      expect(await given.then(() => "sent", String)).toContain("not proven");
      expect(received).toEqual(["hello", "chg", "left:bob"]);
      expect(sent).toHaveLength(1);
    } finally {
      proven.set("bob", "bob");
      await room.leave();
    }
  });

  test("same-account peer with distinct deviceId is accepted while self echo is ignored", async () => {
    rooms.length = 0;
    const seenPeers: Array<{ peerId: string; deviceId?: string; sameAccount?: boolean }> = [];
    activeIdentity = "alice";
    setCachedDeviceIdForTest("dev-studio");
    const room = await joinShareRoom(share("studio"), {
      ...hooks([]),
      onPeer: (p) => {
        seenPeers.push({ peerId: p.peerId, deviceId: p.deviceId, sameAccount: p.sameAccount });
      },
    });
    try {
      // Echo from same deviceId is ignored.
      await rooms[0].receivers.get("hello")?.(
        {
          v: PROTOCOL_VERSION,
          shareId: "same-room-id",
          pubkey: "alice",
          hostname: "Studio",
          vectorClock: {},
          ts: 1,
          sig: "signature",
          deviceId: "dev-studio",
        },
        "self-echo",
      );
      expect(seenPeers).toEqual([]);

      // Another device under the same account (distinct deviceId) is accepted!
      await rooms[0].receivers.get("hello")?.(
        {
          v: PROTOCOL_VERSION,
          shareId: "same-room-id",
          pubkey: "alice",
          hostname: "Laptop",
          vectorClock: {},
          ts: 2,
          sig: "signature",
          deviceId: "dev-laptop",
        },
        "peer-laptop",
      );
      expect(seenPeers).toEqual([
        { peerId: "peer-laptop", deviceId: "dev-laptop", sameAccount: true },
      ]);
    } finally {
      await room.leave();
      setCachedDeviceIdForTest(null);
    }
  });

  test("all six engine senders put the room ID on the wire", () => {
    // The room test above exercises receivers. Guard each engine call site too:
    // reverting any sender to the local ShareRecord.id must fail this test.
    const source = readFileSync(new URL("./engine.ts", import.meta.url), "utf8");
    const senders = [
      ["session.room.actions.sendNeed(", "session.share.roomId"],
      ["await sendFileChunks({", "session.share.roomId"],
      ["const base = {", "session.share.roomId"],
      ["session.room.actions.sendManGet(", "session.share.roomId"],
      ["s.room.actions.sendManPut(", "s.share.roomId"],
      ["s.room.actions.sendAck(", "s.share.roomId"],
    ];
    for (const [marker, expected] of senders) {
      const start = source.indexOf(marker);
      expect(start).toBeGreaterThan(-1);
      const firstShareId = source
        .slice(start + marker.length, start + marker.length + 160)
        .match(/shareId:\s*([^,\n]+)/)?.[1];
      expect(firstShareId).toBe(expected);
    }
  });
});

test("room leave retains one transport completion and its failure", async () => {
  rooms.length = 0;
  const room = await joinShareRoom(share("leaving"), hooks([]));
  const transport = rooms[0];
  const pending = Promise.withResolvers<undefined>();
  transport.leaving = pending.promise;
  const first = room.leave();
  expect(room.leave()).toBe(first);
  expect(transport.leaveCalls).toBe(1);
  let finished = false;
  const result = first.then(
    () => {
      finished = true;
    },
    (error: unknown) => error,
  );
  await Promise.resolve();
  expect(finished).toBe(false);
  const failure = new Error("leave failed");
  pending.reject(failure);
  expect(await result).toBe(failure);
});
