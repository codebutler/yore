import { describe, expect, mock, test } from "bun:test";
import type { ShareRecord } from "./store.ts";
import type { ShareRoomHooks } from "./lobby.ts";

type Receiver = (payload: unknown, peerId: string, meta?: unknown) => void;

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
      (payload: unknown, target?: string, meta?: unknown) => {
        for (const other of this.bus) {
          if (other === this || (target && other.peerId !== target)) continue;
          other.receivers.get(name)?.(payload, this.peerId, meta);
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
  leave() {}
}

const rooms: TestRoom[] = [];
let activeIdentity = "alice";
mock.module("../../yorenet/internal/fabric.ts", () => ({
  SELF: "self",
  getTrystero: () => ({
    joinRoom: () => {
      const room = new TestRoom(activeIdentity, rooms);
      rooms.push(room);
      return room;
    },
  }),
}));
mock.module("../../identity/internal/keys.ts", () => ({
  loadOrCreate: async () => ({
    signingPubkey: activeIdentity,
    signingPrivateKey: new Uint8Array(),
  }),
}));
mock.module("./sign.ts", () => ({
  signPayload: async () => "signature",
  verifyPayload: async () => true,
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

      const base = { v: 1, shareId: "same-room-id", reqId: "request" };
      a.actions.sendManGet({ ...base }, "bob");
      b.actions.sendManPut({ ...base, entries: [] }, "alice");
      a.actions.sendNeed({ ...base, path: "note.txt", hash: "hash" }, "bob");
      b.actions.sendChunk(
        new Uint8Array([1]),
        { ...base, path: "note.txt", hash: "hash", seq: 0, total: 1, done: true, size: 1 },
        "alice",
      );
      a.actions.sendChg(
        {
          v: 1,
          shareId: "same-room-id",
          pubkey: "alice",
          entries: [],
          vectorClock: {},
          sig: "signature",
        },
        "bob",
      );
      b.actions.sendAck({ v: 1, shareId: "same-room-id", pubkey: "bob", vectorClock: {} }, "alice");
      await Bun.sleep(0);
      expect(aReceived).toEqual(expect.arrayContaining(["manPut", "chunk", "ack"]));
      expect(bReceived).toEqual(expect.arrayContaining(["manGet", "need", "chg"]));
      expect(a.shareId).toBe("local-a");
      expect(b.shareId).toBe("local-b");
    } finally {
      a.leave();
      b.leave();
    }
  });
});
