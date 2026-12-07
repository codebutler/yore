import { afterEach, describe, expect, test } from "bun:test";
import { wasmHost } from "../../../platform/wasm.ts";
import { required } from "../../../std/testing/required.ts";
import { AfpSession, discover, UAM } from "./afp.ts";
import {
  PeerChooserGateway,
  peerRecordToBlob,
  type PeerFs,
  type PeerInfo,
  type PeerStationHost,
} from "./peer-gateway.ts";
import { encodeRecord } from "./records.ts";
import { createInbox, StationPump } from "./station.ts";
import { loadAfterTalk } from "./wasm.ts";

interface WasmNode {
  id: string;
  mac: Uint8Array;
  pump: StationPump;
}

const sameMac = (a: Uint8Array, b: Uint8Array) =>
  a.length >= 6 && b.length >= 6 && a.slice(0, 6).every((x, i) => x === b[i]);

function createWasmHub() {
  const nodes = new Map<string, WasmNode>();
  const route = (from: WasmNode, frame: Uint8Array) => {
    const multicast = ((frame[0] ?? 0) & 1) === 1;
    for (const to of nodes.values()) {
      if (to !== from && (multicast || sameMac(frame, to.mac))) to.pump.receiveFrame(frame.slice());
    }
  };
  async function spawnNode(
    id: string,
    mac: readonly number[],
    logLevel: number,
    onVolumeCall?: (record: Uint8Array) => void,
  ): Promise<WasmNode> {
    const inbox = createInbox();
    const wasm = await loadAfterTalk(wasmHost(), {
      sendFrame: (f) => inbox.frames.push(f),
      event: (r) => inbox.events.push(r),
      volumeCall: (r) => inbox.volumeCalls.push(r),
      log: () => {},
    });
    const macBytes = Uint8Array.from(mac);
    const node: WasmNode = {
      id,
      mac: macBytes,
      pump: new StationPump(wasm, inbox, {
        frame: (f) => {
          route(node, f);
        },
        volumeCall: (call) => {
          onVolumeCall?.(encodeRecord(call));
        },
      }),
    };
    node.pump.open(macBytes, logLevel);
    nodes.set(id, node);
    return node;
  }
  const peerHost: PeerStationHost = {
    async openPeer(id, mac, logLevel, onVolumeCall) {
      await spawnNode(id, mac, logLevel, onVolumeCall);
    },
    closePeer(id) {
      const node = nodes.get(id);
      if (!node) return;
      nodes.delete(id);
      node.pump.close("peer closed");
    },
    async requestStation(id, op, payload = new Uint8Array(0)) {
      const node = nodes.get(id);
      if (!node) return { status: -3, payload: new Uint8Array(0) };
      const r = await node.pump.request(op, payload);
      return { status: r.status, payload: r.payload };
    },
    volumeReplyStation(id, record) {
      nodes.get(id)?.pump.volumeReply(record);
    },
  };
  return {
    spawnNode,
    peerHost,
    closeAll() {
      for (const n of nodes.values()) n.pump.close("test end");
      nodes.clear();
    },
  };
}

describe("YoreNet-neighbors-in-Chooser (PeerChooserGateway)", () => {
  let hub: ReturnType<typeof createWasmHub> | null = null;

  afterEach(() => {
    hub?.closeAll();
    hub = null;
  });

  test("peerRecordToBlob decodes UTF-8 text, base64 data URLs, Blobs and Uint8Arrays", async () => {
    expect(await peerRecordToBlob({ body: "hello yore" }).text()).toBe("hello yore");
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47]);
    const b64 = btoa(String.fromCharCode(...png));
    const decoded = new Uint8Array(
      await peerRecordToBlob({ body: `data:image/png;base64,${b64}` }).arrayBuffer(),
    );
    expect(decoded).toEqual(png);
    expect(await peerRecordToBlob({ blob: new Blob(["raw"]) }).text()).toBe("raw");
    expect(
      new Uint8Array(await peerRecordToBlob({ blob: Uint8Array.from([1, 2, 3]) }).arrayBuffer()),
    ).toEqual(Uint8Array.from([1, 2, 3]));
    expect(peerRecordToBlob(null).size).toBe(0);
  });

  test("a classic Mac discovers a YoreNet peer in Chooser, mounts its share and reads files over real wasm", async () => {
    hub = createWasmHub();
    const mac = await hub.spawnNode("mac", [0xb2, 0x11, 0x22, 0x33, 0x44, 0x55], 3);

    const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const pngDataUrl = `data:image/png;base64,${btoa(String.fromCharCode(...pngBytes))}`;

    let roster: PeerInfo[] = [
      { pubkey: "self-key", hostname: "Yore" },
      { pubkey: "alice-key", hostname: "Alice" },
      { pubkey: "empty-key", hostname: "Quiet" },
    ];
    const rosterListeners = new Set<() => void>();
    const shareListeners = new Set<(pubkey: string) => void>();
    const watched = new Set<string>();

    const peerFs: PeerFs = {
      list(pubkey, remotePath) {
        if (pubkey === "empty-key") return Promise.resolve([]);
        if (pubkey !== "alice-key") return Promise.reject(new Error("EOFFLINE"));
        if (remotePath === "/") {
          return Promise.resolve([
            { name: "Shared", type: "folder", path: "/Shared", modifiedAt: 1_700_000_000_000 },
          ]);
        }
        if (remotePath === "/Shared") {
          return Promise.resolve([
            {
              name: "Notes.txt",
              type: "note",
              path: "/Shared/Notes.txt",
              modifiedAt: 1_700_000_000_000,
            },
            {
              name: "Logo.png",
              type: "image",
              path: "/Shared/Logo.png",
              modifiedAt: 1_700_000_000_000,
            },
          ]);
        }
        return Promise.resolve([]);
      },
      stat(pubkey, remotePath) {
        if (pubkey !== "alice-key") return Promise.resolve(null);
        if (remotePath === "/Shared/Notes.txt")
          return Promise.resolve({
            name: "Notes.txt",
            type: "note",
            path: "/Shared/Notes.txt",
            modifiedAt: 1_700_000_000_000,
          });
        if (remotePath === "/Shared/Logo.png")
          return Promise.resolve({
            name: "Logo.png",
            type: "image",
            path: "/Shared/Logo.png",
            modifiedAt: 1_700_000_000_000,
          });
        return Promise.resolve(null);
      },
      read(pubkey, remotePath) {
        if (pubkey !== "alice-key") return Promise.reject(new Error("ENOENT"));
        if (remotePath === "/Shared/Notes.txt") {
          return Promise.resolve({
            name: "Notes.txt",
            type: "note",
            path: "/Shared/Notes.txt",
            body: "Hello from Alice over YoreNet!",
          });
        }
        if (remotePath === "/Shared/Logo.png") {
          return Promise.resolve({
            name: "Logo.png",
            type: "image",
            path: "/Shared/Logo.png",
            body: pngDataUrl,
          });
        }
        return Promise.reject(new Error("ENOENT"));
      },
      watchOpen(pubkey, path) {
        watched.add(`${pubkey}:${path}`);
      },
      watchClose(pubkey, path) {
        watched.delete(`${pubkey}:${path}`);
      },
    };

    const gateway = new PeerChooserGateway({
      peers: {
        list: () => roster,
        onChange: (fn) => {
          rosterListeners.add(fn);
          return () => rosterListeners.delete(fn);
        },
        onShareListChange: (fn) => {
          shareListeners.add(fn);
          return () => shareListeners.delete(fn);
        },
      },
      peerFs,
      selfPubkey: () => "self-key",
      hostName: () => "Yore",
      logLevel: () => 3,
    });

    gateway.up(hub.peerHost);
    await gateway.settled();

    // Only Alice (non-self, has shares) is serving; Quiet has no shares.
    const active = gateway.activePeers();
    expect(active).toHaveLength(1);
    const alice = required(active[0], "Alice peer server");
    expect(alice.serverName).toBe("Alice");
    expect(alice.volumes).toEqual(["Shared"]);
    expect(alice.address).toMatch(/^\d+\.\d+$/);
    expect(gateway.ownAddresses().has(required(alice.address, "Alice address"))).toBe(true);

    // Real Mac client runs NBP lookup for AFPServer -> discovers Alice in Chooser!
    const macStation = {
      request: (op: number, payload?: Uint8Array) => mac.pump.request(op, payload),
      serverAddress: () => null,
    };
    const servers = await discover(macStation, "AFPServer", 1500);
    const found = required(
      servers.find((s) => s.object === "Alice"),
      "Alice in Chooser NBP discovery",
    );

    // Connect + Guest login + Volumes + Read files
    const session = await AfpSession.connect(macStation, found);
    await session.login(UAM.guest, "", new Uint8Array(0));
    const vols = await session.volumes();
    expect(vols.map((v) => v.name)).toEqual(["Shared"]);

    const opened = await session.openVolume("Shared", null);
    expect(opened.readOnly).toBe(true);

    const listed = await session.enumerate(opened.id, 2, 1, 20);
    expect(listed.map((e) => e.name).sort()).toEqual(["Logo.png", "Notes.txt"]);

    // Open & read Notes.txt (UTF-8 text)
    const notesFork = await session.forkOpen(opened.id, 2, "Notes.txt", false, 1);
    const notesBytes = await session.forkRead(notesFork.fork, 0, 1024);
    expect(new TextDecoder().decode(notesBytes)).toBe("Hello from Alice over YoreNet!");
    await session.forkClose(notesFork.fork);

    // Open & read Logo.png (base64 data URL -> raw PNG bytes)
    const logoFork = await session.forkOpen(opened.id, 2, "Logo.png", false, 1);
    const logoBytes = await session.forkRead(logoFork.fork, 0, 1024);
    expect(logoBytes).toEqual(pngBytes);
    await session.forkClose(logoFork.fork);

    await session.closeVolume(opened.id);
    await session.disconnect();

    // Alice leaves the roster -> her Chooser server stops and unwatch fires
    roster = [{ pubkey: "self-key", hostname: "Yore" }];
    for (const fn of rosterListeners) fn();
    await gateway.settled();
    expect(gateway.activePeers()).toEqual([]);
    expect(gateway.ownAddresses().size).toBe(0);
    expect(watched.has("alice-key:/")).toBe(false);

    await gateway.stopping(true);
  }, 30_000);
});
