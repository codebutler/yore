import { expect, mock, test } from "bun:test";
import { required } from "../../sdk/std/testing/required.ts";

const isolated = process.env.DOOM_NET_SESSION_FIXTURE === "1";
if (!isolated) {
  test("Doom room lifetime fixtures keep their module mocks isolated", async () => {
    const child = Bun.spawn([process.execPath, "test", "apps/doom/net.test.ts"], {
      cwd: new URL("../..", import.meta.url).pathname,
      env: { ...process.env, DOOM_NET_SESSION_FIXTURE: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(exitCode, `${stdout}\n${stderr}`).toBe(0);
    expect(`${stdout}\n${stderr}`).toContain("3 pass");
  });
} else {
  type Message = { from: string; data: unknown };
  type Packet = { from: string; bytes: Uint8Array };
  class Channel<T> {
    readonly admitted: ((message: T) => void)[] = [];
    onMessage(handler: (message: T) => void) {
      this.admitted.push(handler);
      return () => {};
    }
    announce(_value: unknown, _options?: unknown) {
      return { update(_next: unknown) {}, stop() {} };
    }
    // A transport decode already admitted before leave may finish afterward.
    deliverQueued(message: T) {
      for (const handler of this.admitted) handler(message);
    }
  }
  class Packets extends Channel<Packet> {
    readonly sent: { bytes: Uint8Array; peer: string | undefined }[] = [];
    send(bytes: Uint8Array, peer?: string) {
      this.sent.push({ bytes, peer });
    }
  }
  class Room {
    readonly packets = new Packets();
    readonly channels = new Map<string, Channel<Message>>();
    readonly admittedJoins: ((peer: string) => void)[] = [];
    readonly admittedLeaves: ((peer: string) => void)[] = [];
    left = false;
    constructor(readonly name: string) {}
    channel(name: string) {
      let channel = this.channels.get(name);
      if (!channel) {
        channel = new Channel<Message>();
        this.channels.set(name, channel);
      }
      return channel;
    }
    byteChannel(_name: string) {
      return this.packets;
    }
    onJoin(handler: (peer: string) => void) {
      this.admittedJoins.push(handler);
      return () => {};
    }
    onLeave(handler: (peer: string) => void) {
      this.admittedLeaves.push(handler);
      return () => {};
    }
    leave() {
      this.left = true;
    }
    deliverQueuedJoin(peer: string) {
      for (const handler of this.admittedJoins) handler(peer);
    }
    deliverQueuedLeave(peer: string) {
      for (const handler of this.admittedLeaves) handler(peer);
    }
  }
  const rooms: Room[] = [];
  const roomMock = mock.module("../../sdk/net/rooms.ts", () => ({
    join: (name: string) => {
      const room = new Room(name);
      rooms.push(room);
      return Promise.resolve(room);
    },
  }));
  if (roomMock) await roomMock;
  const identityMock = mock.module("../../sdk/system/identity.ts", () => ({
    currentIdentity: () => ({ pubkey: "owner", screenName: "Owner" }),
  }));
  if (identityMock) await identityMock;
  const buzzMock = mock.module("./buzz-bridge.ts", () => ({
    syncBuzzRoom: () => Promise.resolve(),
  }));
  if (buzzMock) await buzzMock;
  const net = await import("./net.ts");
  const lastRoom = (name: string) =>
    required(rooms.filter((room) => room.name === name).at(-1), `Room ${name} was joined`);

  test("late match membership cannot mutate the replacement session", async () => {
    try {
      await net.joinMatch("old-client");
      const old = lastRoom("yore-doom-match-old-client");
      await net.leaveMatch();
      await net.joinMatch("new-client");
      const active = lastRoom("yore-doom-match-new-client");
      const state = required(net.getMatch(), "replacement match is active");
      old.deliverQueuedJoin("stale-router");
      expect(state.routerPeerId).toBeNull();
      active.deliverQueuedJoin("current-router");
      expect(state.routerPeerId).toBe("current-router");
      state.uidMap.set(42, "peer");
      old.deliverQueuedLeave("peer");
      expect(state.uidMap.get(42)).toBe("peer");
      active.deliverQueuedLeave("peer");
      expect(state.uidMap.has(42)).toBe(false);
    } finally {
      await net.leaveMatch();
    }
  });

  test("late router packets cannot learn UIDs or broadcast through the replacement room", async () => {
    try {
      await net.hostMatch("old-router");
      const old = lastRoom("yore-doom-match-old-router");
      await net.leaveMatch();
      await net.hostMatch("new-router");
      const active = lastRoom("yore-doom-match-new-router");
      const state = required(net.getMatch(), "replacement router is active");
      const bytes = new Uint8Array([0, 0, 0, 0, 7, 0, 0, 0, 9]);
      old.packets.deliverQueued({ from: "stale", bytes });
      expect(state.uidMap.has(7)).toBe(false);
      expect(active.packets.sent).toEqual([]);
      active.packets.deliverQueued({ from: "current", bytes });
      expect(state.uidMap.get(7)).toBe("current");
      expect(active.packets.sent).toEqual([
        { bytes: new Uint8Array([7, 0, 0, 0, 9]), peer: undefined },
      ]);
    } finally {
      await net.leaveMatch();
      await net.leaveLobby();
    }
  });

  test("late lobby messages and leaves cannot modify a replacement roster or match list", async () => {
    try {
      await net.joinLobby();
      const old = lastRoom("yore-doom-lobby");
      await net.leaveLobby();
      await net.joinLobby();
      const active = lastRoom("yore-doom-lobby");
      const state = required(net.getLobby(), "replacement lobby is active");
      const announcement = {
        matchId: "game",
        hostPubkey: "owner",
        label: "Game",
        currentPlayers: 1,
        maxPlayers: 4,
        ts: 1,
      };
      const presence = { pubkey: "peer", screenName: "Peer", inMatch: false, ts: 1 };
      old.channel("match").deliverQueued({ from: "old", data: announcement });
      old.channel("presence").deliverQueued({ from: "peer", data: presence });
      expect(state.matches.size).toBe(0);
      expect(state.peers.size).toBe(0);
      active.channel("match").deliverQueued({ from: "current", data: announcement });
      active.channel("presence").deliverQueued({ from: "peer", data: presence });
      expect(state.matches.get("game")?.hostPeerId).toBe("current");
      expect(state.peers.get("peer")?.screenName).toBe("Peer");
      old.deliverQueuedLeave("peer");
      expect(state.peers.has("peer")).toBe(true);
      active.deliverQueuedLeave("peer");
      expect(state.peers.has("peer")).toBe(false);
    } finally {
      await net.leaveLobby();
    }
  });
}
