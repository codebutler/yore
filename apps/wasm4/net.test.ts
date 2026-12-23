import { expect, mock, test } from "bun:test";
import type { Wasm4SavedState } from "../../sdk/lib/wasm4.ts";

const isolated = process.env.WASM4_NETPLAY_FIXTURE === "1";
if (!isolated) {
  test("WASM-4 netplay fixtures keep their module mocks isolated", async () => {
    const child = Bun.spawn([process.execPath, "test", "apps/wasm4/net.test.ts"], {
      cwd: new URL("../..", import.meta.url).pathname,
      env: { ...process.env, WASM4_NETPLAY_FIXTURE: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(exitCode, `${stdout}\n${stderr}`).toBe(0);
    expect(`${stdout}\n${stderr}`).toContain("5 pass");
  });
} else {
  interface FakePeerRoom {
    readonly name: string;
    readonly peerId: string;
    peers(): string[];
    channel(name: string): {
      send(data: unknown, to?: string): void;
      onMessage(handler: (msg: { from: string; data: unknown }) => void): () => void;
    };
    byteChannel(name: string): {
      send(bytes: Uint8Array, to?: string, meta?: unknown): void;
      onMessage(
        handler: (msg: { from: string; bytes: Uint8Array; meta: unknown }) => void,
      ): () => void;
    };
    onJoin(handler: (peerId: string) => void): () => void;
    onLeave(handler: (peerId: string) => void): () => void;
    leave(): void;
  }

  // An in-memory room hub connecting multiple peers joined to the same room name.
  class Hub {
    readonly members = new Map<
      string,
      {
        readonly roomName: string;
        readonly channels: Map<string, Set<(msg: { from: string; data: unknown }) => void>>;
        readonly byteChannels: Map<
          string,
          Set<(msg: { from: string; bytes: Uint8Array; meta: unknown }) => void>
        >;
        readonly joins: Set<(peerId: string) => void>;
        readonly leaves: Set<(peerId: string) => void>;
      }
    >();
    nextPeer = 1;

    join(roomName: string): FakePeerRoom {
      const peerId = `peer-${String(this.nextPeer++)}`;
      const record = {
        roomName,
        channels: new Map<string, Set<(msg: { from: string; data: unknown }) => void>>(),
        byteChannels: new Map<
          string,
          Set<(msg: { from: string; bytes: Uint8Array; meta: unknown }) => void>
        >(),
        joins: new Set<(peerId: string) => void>(),
        leaves: new Set<(peerId: string) => void>(),
      };
      const existing = [...this.members.entries()]
        .filter(([, entry]) => entry.roomName === roomName)
        .map(([id]) => id);
      this.members.set(peerId, record);

      const deliverChannel = (name: string, data: unknown, to?: string) => {
        for (const [id, entry] of this.members) {
          if (entry.roomName !== roomName || id === peerId) continue;
          if (to && id !== to) continue;
          for (const handler of entry.channels.get(name) ?? []) handler({ from: peerId, data });
        }
      };
      const deliverBytes = (name: string, bytes: Uint8Array, to?: string, meta?: unknown) => {
        for (const [id, entry] of this.members) {
          if (entry.roomName !== roomName || id === peerId) continue;
          if (to && id !== to) continue;
          for (const handler of entry.byteChannels.get(name) ?? [])
            handler({ from: peerId, bytes: bytes.slice(), meta: meta ?? null });
        }
      };

      // Notify existing peers asynchronously after the joiner installs its handlers.
      queueMicrotask(() => {
        if (!this.members.has(peerId)) return;
        for (const id of existing) {
          const entry = this.members.get(id);
          if (!entry) continue;
          for (const handler of entry.joins) handler(peerId);
          for (const handler of record.joins) handler(id);
        }
      });

      return {
        name: roomName,
        peerId,
        peers: () =>
          [...this.members.entries()]
            .filter(([id, entry]) => entry.roomName === roomName && id !== peerId)
            .map(([id]) => id),
        channel(name: string) {
          let set = record.channels.get(name);
          if (!set) record.channels.set(name, (set = new Set()));
          return {
            send(data: unknown, to?: string) {
              deliverChannel(name, data, to);
            },
            onMessage(handler: (msg: { from: string; data: unknown }) => void) {
              set.add(handler);
              return () => set.delete(handler);
            },
          };
        },
        byteChannel(name: string) {
          let set = record.byteChannels.get(name);
          if (!set) record.byteChannels.set(name, (set = new Set()));
          return {
            send(bytes: Uint8Array, to?: string, meta?: unknown) {
              deliverBytes(name, bytes, to, meta);
            },
            onMessage(handler: (msg: { from: string; bytes: Uint8Array; meta: unknown }) => void) {
              set.add(handler);
              return () => set.delete(handler);
            },
          };
        },
        onJoin(handler: (id: string) => void) {
          record.joins.add(handler);
          return () => record.joins.delete(handler);
        },
        onLeave(handler: (id: string) => void) {
          record.leaves.add(handler);
          return () => record.leaves.delete(handler);
        },
        leave: () => {
          if (!this.members.delete(peerId)) return;
          for (const [, entry] of this.members) {
            if (entry.roomName !== roomName) continue;
            for (const handler of entry.leaves) handler(peerId);
          }
        },
      };
    }
  }

  const hub = new Hub();
  const roomMock = mock.module("../../sdk/net/rooms.ts", () => ({
    join: (name: string) => Promise.resolve(hub.join(name)),
  }));
  if (roomMock) await roomMock;

  const { createWasm4Netplay, normalizeRoomCode } = await import("./net.ts");
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 15));

  test("normalizeRoomCode cleans room codes deterministically", () => {
    expect(normalizeRoomCode("  My Room! 42  ")).toBe("my-room-42");
    expect(normalizeRoomCode("___")).toBe("");
  });

  test("host and guest synchronize state snapshot, player slots, and live gamepad inputs", async () => {
    const hostState: Wasm4SavedState = {
      memory: Uint8Array.from({ length: 64 }, (_, i) => i),
      globals: { g0: "123" },
      disk: Uint8Array.of(9, 8, 7),
    };
    const hostRemotes = [0, 0, 0, 0];
    const guestRemotes = [0, 0, 0, 0];
    let guestImported: Wasm4SavedState | null = null;

    const host = createWasm4Netplay({
      onStatus() {},
      onRemoteGamepad(slot, mask) {
        hostRemotes[slot] = mask;
      },
      exportState: () => Promise.resolve(hostState),
      importState: () => Promise.resolve(),
    });
    const guest = createWasm4Netplay({
      onStatus() {},
      onRemoteGamepad(slot, mask) {
        guestRemotes[slot] = mask;
      },
      exportState: () => Promise.reject(new Error("guest does not export")),
      importState: (state) => {
        guestImported = state;
        return Promise.resolve();
      },
    });

    try {
      const code = await host.host("arcade-1");
      expect(code).toBe("arcade-1");
      expect(host.status()).toEqual({
        active: true,
        role: "host",
        roomCode: "arcade-1",
        playerIndex: 0,
        players: 1,
      });

      await guest.join("arcade-1");
      await flush();

      expect(host.status().players).toBe(2);
      expect(guest.status()).toEqual({
        active: true,
        role: "guest",
        roomCode: "arcade-1",
        playerIndex: 1,
        players: 2,
      });
      expect(guestImported).not.toBeNull();
      expect([...(guestImported as unknown as Wasm4SavedState).memory]).toEqual([
        ...hostState.memory,
      ]);
      expect([...(guestImported as unknown as Wasm4SavedState).disk]).toEqual([9, 8, 7]);
      expect((guestImported as unknown as Wasm4SavedState).globals).toEqual({ g0: "123" });

      // Bidirectional gamepad streaming.
      host.sendLocalInput(0x11); // LEFT + X
      guest.sendLocalInput(0x22); // RIGHT + Z
      await flush();
      expect(guestRemotes[0]).toBe(0x11);
      expect(hostRemotes[1]).toBe(0x22);

      // Guest leaves: host clears slot 1 gamepad and updates player count.
      guest.leave();
      await flush();
      expect(hostRemotes[1]).toBe(0);
      expect(host.status().players).toBe(1);
    } finally {
      guest.leave();
      host.leave();
    }
  });

  test("host allocates slots 1..3 cleanly and reuses freed slots after a peer leaves", async () => {
    const emptyState: Wasm4SavedState = {
      memory: new Uint8Array(4),
      globals: {},
      disk: new Uint8Array(),
    };
    const make = () =>
      createWasm4Netplay({
        onStatus() {},
        onRemoteGamepad() {},
        exportState: () => Promise.resolve(emptyState),
        importState: () => Promise.resolve(),
      });
    const host = make();
    const p2 = make();
    const p3 = make();
    const p4 = make();
    const replacement = make();
    try {
      await host.host("quad");
      await p2.join("quad");
      await flush();
      await p3.join("quad");
      await flush();
      await p4.join("quad");
      await flush();
      expect([
        host.status().playerIndex,
        p2.status().playerIndex,
        p3.status().playerIndex,
        p4.status().playerIndex,
      ]).toEqual([0, 1, 2, 3]);
      expect(host.status().players).toBe(4);

      p3.leave();
      await flush();
      await replacement.join("quad");
      await flush();
      expect(replacement.status().playerIndex).toBe(2);
    } finally {
      replacement.leave();
      p4.leave();
      p3.leave();
      p2.leave();
      host.leave();
    }
  });

  test("a guest takes the game from its host alone, and each input as its sender's", async () => {
    const state = (first: number): Wasm4SavedState => ({
      memory: Uint8Array.of(first, 0, 0, 0),
      globals: {},
      disk: new Uint8Array(),
    });
    const taken: number[] = [];
    const remotes: [number, number][] = [];
    const notices: string[] = [];
    const host = createWasm4Netplay({
      onStatus() {},
      onRemoteGamepad() {},
      exportState: () => Promise.resolve(state(1)),
      importState: () => Promise.resolve(),
    });
    const guest = createWasm4Netplay({
      onStatus() {},
      onRemoteGamepad: (slot, mask) => remotes.push([slot, mask]),
      exportState: () => Promise.reject(new Error("guest does not export")),
      importState: (given) => {
        taken.push(given.memory[0] ?? -1);
        return Promise.resolve();
      },
      onNotice: (message) => notices.push(message),
    });
    try {
      await host.host("trio");
      await guest.join("trio");
      await flush();
      expect(new Set(taken)).toEqual(new Set([1]));
      const before = taken.length;
      const other = hub.join("yore-wasm4-trio");
      const says = (hostPeerId: string) => {
        other.channel("ctrl").send({ type: "slots", hostPeerId, slots: { [other.peerId]: 0 } });
        other.byteChannel("sync").send(Uint8Array.of(7, 0, 0, 0), undefined, {
          type: "sync",
          globals: {},
          diskLength: 0,
        });
      };
      says(other.peerId);
      says("peer-1");
      remotes.length = 0;
      // Not known to the guest yet: no place, whatever it says.
      other.byteChannel("in").send(Uint8Array.of(0, 1));
      await flush();
      expect(taken).toHaveLength(before);
      expect(guest.status()).toMatchObject({ playerIndex: 1, players: 3 });
      expect(remotes).toEqual([]);
      // The host has given it the third place by now.
      other.byteChannel("in").send(Uint8Array.of(0, 1));
      await flush();
      expect(remotes).toEqual([[2, 1]]);
      host.leave();
      await flush();
      expect(notices.at(-1)).toBe("Netplay host disconnected");
      other.leave();
    } finally {
      guest.leave();
      host.leave();
    }
  });

  test("leaving a session zeroes remote gamepads and resets status to inactive", async () => {
    const remotes = [1, 2, 3, 4];
    const emptyState: Wasm4SavedState = {
      memory: new Uint8Array(4),
      globals: {},
      disk: new Uint8Array(),
    };
    const session = createWasm4Netplay({
      onStatus() {},
      onRemoteGamepad(slot, mask) {
        remotes[slot] = mask;
      },
      exportState: () => Promise.resolve(emptyState),
      importState: () => Promise.resolve(),
    });
    await session.host("cleanup");
    session.leave();
    expect(remotes).toEqual([0, 0, 0, 0]);
    expect(session.status()).toEqual({
      active: false,
      role: null,
      roomCode: null,
      playerIndex: 0,
      players: 1,
    });
  });
}
