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
    expect(`${stdout}\n${stderr}`).toContain("6 pass");
  });
} else {
  const { serveWorkerWebSockets } = await import("../../sdk/lib/worker-websocket.ts");
  const { installWorkerWebSockets } =
    await import("../../sdk/platform/vendors/worker-websocket-client.ts");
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
    readonly existingPeers: string[] = [];
    peerId = "self";
    left = false;
    constructor(readonly name: string) {}
    peers() {
      return [...this.existingPeers];
    }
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
  let nextPeers: string[] = [];
  const roomMock = mock.module("../../sdk/net/rooms.ts", () => ({
    join: (name: string) => {
      const room = new Room(name);
      room.existingPeers.push(...nextPeers.splice(0));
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

  test("client discovers an already-present router peer and clears it on disconnect", async () => {
    try {
      nextPeers = ["router-peer"];
      await net.joinMatch("existing-router");
      const active = lastRoom("yore-doom-match-existing-router");
      const state = required(net.getMatch(), "client match is active");
      expect(state.routerPeerId).toBe("router-peer");
      active.deliverQueuedLeave("router-peer");
      expect(state.routerPeerId).toBeNull();
    } finally {
      await net.leaveMatch();
    }
  });

  test("router routes DOOM envelopes over the worker socket bridge (unicast, server, broadcast)", async () => {
    const previousWs = globalThis.WebSocket;
    const channel = new MessageChannel();
    const stop = serveWorkerWebSockets(channel.port1, net.createGameSocket);
    try {
      await net.hostMatch("bridge-router");
      const room = lastRoom("yore-doom-match-bridge-router");
      installWorkerWebSockets(channel.port2);
      const ws = new WebSocket(net.DOOM_WSS_URL);
      ws.binaryType = "arraybuffer";
      const received: number[][] = [];
      ws.onmessage = (event: MessageEvent<unknown>) => {
        received.push([...new Uint8Array(event.data as ArrayBuffer)]);
      };
      await new Promise<void>((resolve) => {
        ws.onopen = () => {
          resolve();
        };
      });

      // Remote client (UID 0x22) sends a connect packet to server (UID 1).
      room.packets.deliverQueued({
        from: "client-peer-a",
        bytes: new Uint8Array([1, 0, 0, 0, 0x22, 0, 0, 0, 0xde, 0xad]),
      });
      await new Promise((resolve) => setTimeout(resolve, 15));
      expect(received).toEqual([[0x22, 0, 0, 0, 0xde, 0xad]]);

      // Server replies to learned UID 0x22 from a SharedArrayBuffer heap slice.
      const heap = new SharedArrayBuffer(12);
      const reply = new Uint8Array(heap, 0, 10);
      reply.set([0x22, 0, 0, 0, 1, 0, 0, 0, 0xbe, 0xef]);
      ws.send(reply);
      reply.fill(0);
      await new Promise((resolve) => setTimeout(resolve, 15));
      expect(room.packets.sent).toEqual([
        { bytes: new Uint8Array([1, 0, 0, 0, 0xbe, 0xef]), peer: "client-peer-a" },
      ]);

      // Server broadcasts (toIp = 0) -> delivered locally AND to all peers.
      ws.send(new Uint8Array([0, 0, 0, 0, 1, 0, 0, 0, 0x42]));
      await new Promise((resolve) => setTimeout(resolve, 15));
      expect(received.at(-1)).toEqual([1, 0, 0, 0, 0x42]);
      expect(room.packets.sent.at(-1)).toEqual({
        bytes: new Uint8Array([1, 0, 0, 0, 0x42]),
        peer: undefined,
      });

      // Leaving match closes the worker socket cleanly.
      const closed = new Promise<{ code: number; reason: string }>((resolve) => {
        ws.onclose = (event) => {
          resolve({ code: event.code, reason: event.reason });
        };
      });
      await net.leaveMatch();
      expect(await closed).toEqual({ code: 1000, reason: "match ended" });
    } finally {
      stop();
      channel.port2.close();
      globalThis.WebSocket = previousWs;
      await net.leaveMatch();
      await net.leaveLobby();
    }
  });

  test("client forwards outbound packets to router and rejects non-match URLs over worker bridge", async () => {
    const previousWs = globalThis.WebSocket;
    const channel = new MessageChannel();
    const stop = serveWorkerWebSockets(channel.port1, net.createGameSocket);
    try {
      nextPeers = ["router-peer"];
      await net.joinMatch("bridge-client");
      const room = lastRoom("yore-doom-match-bridge-client");
      installWorkerWebSockets(channel.port2);

      // Disallowed URL must fail with error + abnormal close.
      const blockedClose = new Promise<number>((resolve) => {
        const bad = new WebSocket("wss://not-doom.invalid/");
        bad.onclose = (event) => {
          resolve(event.code);
        };
      });
      expect(await blockedClose).toBe(1006);

      // Match URL opens and routes both directions.
      const ws = new WebSocket(net.DOOM_WSS_URL);
      ws.binaryType = "arraybuffer";
      const inbound = new Promise<number[]>((resolve) => {
        ws.onmessage = (event: MessageEvent<unknown>) => {
          resolve([...new Uint8Array(event.data as ArrayBuffer)]);
        };
      });
      await new Promise<void>((resolve) => {
        ws.onopen = () => {
          resolve();
        };
      });

      ws.send(new Uint8Array([1, 0, 0, 0, 0x33, 0, 0, 0, 0xca, 0xfe]));
      await new Promise((resolve) => setTimeout(resolve, 15));
      expect(room.packets.sent).toEqual([
        {
          bytes: new Uint8Array([1, 0, 0, 0, 0x33, 0, 0, 0, 0xca, 0xfe]),
          peer: "router-peer",
        },
      ]);

      room.packets.deliverQueued({
        from: "router-peer",
        bytes: new Uint8Array([1, 0, 0, 0, 0x77, 0x88]),
      });
      expect(await inbound).toEqual([1, 0, 0, 0, 0x77, 0x88]);
    } finally {
      stop();
      channel.port2.close();
      globalThis.WebSocket = previousWs;
      await net.leaveMatch();
    }
  });
}
