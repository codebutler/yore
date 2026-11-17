import { fixturePromise } from "../../../std/testing/promise.ts";
import { describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { ShareRecord } from "./store.ts";
import type { ShareRoomHooks } from "./lobby.ts";
import { PROTOCOL_VERSION } from "./protocol.ts";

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
  leaving: Promise<void> = Promise.resolve();
  leaveCalls = 0;
  leave() {
    this.leaveCalls++;
    return this.leaving;
  }
}

const rooms: TestRoom[] = [];
let activeIdentity = "alice";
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
}));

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
