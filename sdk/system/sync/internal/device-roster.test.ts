import { describe, expect, test } from "bun:test";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { bytesToHex } from "../../../std/hex.ts";
import { generateKeypair } from "../../identity/internal/keys.ts";
import { parseSyncJoinParams } from "../invite.ts";
import {
  createDeviceRoster,
  deriveAccountRoom,
  type RosterRoomTransport,
} from "./device-roster.ts";
import type { ShareRecord } from "./store.ts";
import { decidedProof } from "../../yorenet/internal/testing/fake-connections.ts";

type Receiver = (payload: unknown, peerId: string) => unknown;

class FakeAccountRoom implements RosterRoomTransport {
  receivers = new Map<string, Receiver>();
  onJoin: ((peerId: string) => void) | null = null;
  onLeave: ((peerId: string) => void) | null = null;
  constructor(
    readonly peerId: string,
    readonly roomName: string,
    readonly password: string,
    readonly bus: FakeAccountRoom[],
  ) {}
  makeAction(name: string) {
    return [
      async (payload: unknown, target?: string) => {
        for (const other of this.bus) {
          if (other === this) continue;
          if (other.roomName !== this.roomName || other.password !== this.password) continue;
          if (target && other.peerId !== target) continue;
          await other.receivers.get(name)?.(payload, this.peerId);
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
    return Object.fromEntries(this.bus.map((room) => [room.peerId, {}]));
  }
  leave() {
    for (const other of this.bus) {
      if (other !== this && other.roomName === this.roomName) {
        other.onLeave?.(this.peerId);
      }
    }
    return Promise.resolve();
  }
}

const accountA = generateKeypair();
const accountOther = generateKeypair();

function makeShare(overrides: Partial<ShareRecord> = {}): ShareRecord {
  const writePair = generateKeypair();
  return {
    id: "local-1",
    name: "Documents Sync",
    secret: "share-secret-123",
    roomId: "room-docs-1",
    creatorPubkey: accountA.nostrPubkey,
    localRoot: "/Home/Sync/Documents Sync",
    createdAt: 1,
    role: "read-write",
    writeKey: bytesToHex(writePair.nostrPrivKey),
    writePubkey: writePair.nostrPubkey,
    vectorClock: {},
    localSeq: 0,
    synced: {},
    lastSyncAt: null,
    ...overrides,
  };
}

describe("same-account device roster", () => {
  test("deriveAccountRoom is deterministic per account key and isolated across accounts", async () => {
    const a1 = await deriveAccountRoom(accountA.nostrPrivKey);
    const a2 = await deriveAccountRoom(accountA.nostrPrivKey);
    const b = await deriveAccountRoom(accountOther.nostrPrivKey);
    expect(a1).toEqual(a2);
    expect(a1.roomName.startsWith("yore-fsync-acct-")).toBe(true);
    expect(a1.secret).not.toBe(b.secret);
    expect(a1.roomName).not.toBe(b.roomName);
  });

  test("same-account devices discover each other and pair shares in one click without links", async () => {
    const bus: FakeAccountRoom[] = [];
    const proven = new Map(
      ["peer-studio", "peer-laptop"].map((peerId) => [peerId, accountA.nostrPubkey]),
    );
    const proof = decidedProof(proven);
    const rwShare = makeShare();
    const roShare = makeShare({
      id: "local-2",
      name: "Archive",
      secret: "archive-secret",
      roomId: "room-archive-2",
      role: "read-only",
      writeKey: undefined,
    });
    const identityA = {
      signingPubkey: accountA.nostrPubkey,
      signingPrivateKey: accountA.nostrPrivKey,
    };

    const studio = await createDeviceRoster({
      identity: identityA,
      deviceId: "dev-studio",
      joinRoom: (cfg, roomName) => {
        const room = new FakeAccountRoom("peer-studio", roomName, cfg.password, bus);
        bus.push(room);
        return room;
      },
      getShares: () => fixturePromise(() => [rwShare, roShare]),
      getHostname: () => fixturePromise(() => "Studio Mac"),
      timeoutMs: 60_000,
      proof,
    });

    const laptopShares: ShareRecord[] = [];
    const laptop = await createDeviceRoster({
      identity: identityA,
      deviceId: "dev-laptop",
      joinRoom: (cfg, roomName) => {
        const room = new FakeAccountRoom("peer-laptop", roomName, cfg.password, bus);
        bus.push(room);
        return room;
      },
      getShares: () => fixturePromise(() => laptopShares),
      getHostname: () => fixturePromise(() => "Travel Laptop"),
      timeoutMs: 60_000,
      proof,
    });

    try {
      bus[0]?.onJoin?.("peer-laptop");
      bus[1]?.onJoin?.("peer-studio");
      // Each hello is signed and checked first, however long a busy machine takes.
      const deadline = performance.now() + 4000;
      while (laptop.listDevices().length === 0 && performance.now() < deadline) await Bun.sleep(5);

      const discoveredOnLaptop = laptop.listDevices();
      expect(discoveredOnLaptop).toHaveLength(1);
      expect(discoveredOnLaptop[0]?.hostname).toBe("Studio Mac");
      expect(discoveredOnLaptop[0]?.deviceId).toBe("dev-studio");
      expect(discoveredOnLaptop[0]?.shares).toEqual([
        { roomId: "room-docs-1", name: "Documents Sync", role: "read-write", joined: false },
        { roomId: "room-archive-2", name: "Archive", role: "read-only", joined: false },
      ]);

      // One-click pairing for the read-write share returns a signed RW invite.
      const pairedRw = await laptop.requestShare("dev-studio", "room-docs-1");
      expect(pairedRw.name).toBe("Documents Sync");
      const parsedRw = parseSyncJoinParams(new URL(pairedRw.inviteUrl));
      expect(parsedRw?.secret).toBe(rwShare.secret);
      expect(parsedRw?.role).toBe("read-write");
      expect(parsedRw?.writeKey).toBe(rwShare.writeKey);

      // Pairing a read-only share preserves read-only role and omits writeKey.
      const pairedRo = await laptop.requestShare("dev-studio", "room-archive-2");
      expect(pairedRo.name).toBe("Archive");
      const parsedRo = parseSyncJoinParams(new URL(pairedRo.inviteUrl));
      expect(parsedRo?.secret).toBe(roShare.secret);
      expect(parsedRo?.role).toBe("read-only");
      expect(parsedRo?.writeKey).toBeUndefined();
      expect(parsedRo?.writePubkey).toBe(roShare.writePubkey);

      // Once joined locally, refreshJoined flips `joined` to true.
      laptopShares.push(rwShare);
      await laptop.refreshJoined();
      expect(laptop.listDevices()[0]?.shares[0]?.joined).toBe(true);
      expect(laptop.listDevices()[0]?.shares[1]?.joined).toBe(false);

      // Spoofed devHello from a different account pubkey is ignored even if injected directly.
      await bus[1]?.receivers.get("devHello")?.(
        {
          v: 2,
          pubkey: accountOther.nostrPubkey,
          deviceId: "dev-intruder",
          hostname: "Intruder",
          shares: [],
          ts: Date.now(),
          sig: "00".repeat(64),
        },
        "peer-intruder",
      );
      expect(laptop.listDevices().map((d) => d.deviceId)).toEqual(["dev-studio"]);

      // A device whose proof has ended gets no folder's key, and offers nothing.
      const invites: unknown[] = [];
      const laptopHears = bus[1]?.receivers.get("pairPut");
      bus[1]?.receivers.set("pairPut", (raw, from) => {
        invites.push(raw);
        return laptopHears?.(raw, from);
      });
      await laptop.requestShare("dev-studio", "room-docs-1");
      expect(invites).toHaveLength(1);
      proven.clear();
      proof.changed("peer-studio");
      expect(laptop.listDevices()).toMatchObject([
        { deviceId: "dev-studio", shares: [], unproven: "Unverified" },
      ]);
      expect(await laptop.requestShare("dev-studio", "room-docs-1").catch(String)).toContain(
        "is not online",
      );
      proven.set("peer-studio", accountA.nostrPubkey);
      const unanswered = laptop.requestShare("dev-studio", "room-docs-1").catch(String);
      await Bun.sleep(20);
      expect(invites).toHaveLength(1);
      proof.changed("peer-studio");

      // Peer leave removes the device from the roster.
      await studio.stop();
      expect(laptop.listDevices()).toEqual([]);
      await laptop.stop();
      expect(await unanswered).toContain("stopped");
    } finally {
      await studio.stop();
      await laptop.stop();
    }
  });
});
