import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { required as requireFixture } from "../../std/testing/required.ts";
import { createNativeVfs } from "../../system/apps/internal/native-app-vfs.ts";
import { SoftwareCanvas } from "../../std/software-canvas2d.ts";
import { WORKER_FRAME_PORTS } from "../../std/worker-frame-protocol.ts";
import { workerFramePublisher } from "../worker-frame-publisher.ts";
import {
  applyDiskOverlayStream,
  inspectDiskOverlayStream,
  packDiskOverlay,
  V86_BLOCK_SIZE,
} from "../../lib/emulator/disk-overlay.ts";
import {
  bindLegacyWorkerInput,
  type LegacyWorkerInputCanvas,
} from "../../lib/legacy-worker-input.ts";
import { createTcpTransport } from "../../lib/gecko/transport.ts";
import { serveWorkerWebSockets, type WorkerSocket } from "../../lib/worker-websocket.ts";
import { createLegacyScriptProcessor } from "./legacy-worker-script-processor.ts";
import { createScheduledAudioContextClass } from "./scheduled-audio-context.ts";
import { createSnapshotIndexedDB, type SnapshotRecord } from "./snapshot-indexeddb.ts";
import { installWorkerWebSockets } from "./worker-websocket-client.ts";

describe("M8 cross-renderer persistence matrix", () => {
  test("DOSBox/ScummVM/TIC-80/Wine/Executor SQLite VFS survives full process reopen with stable inodes and bytes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "m8-vfs-persist-"));
    try {
      const first = createNativeVfs({ rootDirectory: dir, catalog: [] });
      await first.init();
      await first.mkdir("/Home/DOS");
      await first.writeBlob("/Home/DOS/A.TXT", new Blob([new Uint8Array([104, 105, 13, 10])]));
      const beforeStat = await first.stat("/Home/DOS/A.TXT");
      expect(beforeStat).not.toBeNull();
      await first.dispose();

      // Reopen a brand-new VFS instance on the same profile directory.
      const second = createNativeVfs({ rootDirectory: dir, catalog: [] });
      await second.init();
      try {
        const afterStat = await second.stat("/Home/DOS/A.TXT");
        expect(afterStat?.id).toBe(beforeStat?.id);
        const bytes = new Uint8Array(
          await (await second.readBlob("/Home/DOS/A.TXT")).arrayBuffer(),
        );
        expect([...bytes]).toEqual([104, 105, 13, 10]);
      } finally {
        await second.dispose();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("Machines dirty-block overlay stream replays multiple flushes and detects trailing truncation", () => {
    const base = new Uint8Array(V86_BLOCK_SIZE * 4);
    const block0 = new Uint8Array(V86_BLOCK_SIZE).fill(0x11);
    const block2 = new Uint8Array(V86_BLOCK_SIZE).fill(0x22);
    const block0Updated = new Uint8Array(V86_BLOCK_SIZE).fill(0x33);

    const frame1 = packDiskOverlay(
      [
        { index: 0, data: block0 },
        { index: 2, data: block2 },
      ],
      V86_BLOCK_SIZE,
    );
    const frame2 = packDiskOverlay([{ index: 0, data: block0Updated }], V86_BLOCK_SIZE);
    const stream = new Uint8Array(frame1.length + frame2.length);
    stream.set(frame1, 0);
    stream.set(frame2, frame1.length);

    const inspected = inspectDiskOverlayStream(stream, V86_BLOCK_SIZE);
    expect(inspected).toEqual({ frames: 2, blocks: 3 });

    const merged = applyDiskOverlayStream(base, stream);
    expect(merged[0]).toBe(0x33); // newer flush wins
    expect(merged[V86_BLOCK_SIZE]).toBe(0); // untouched block stays pristine
    expect(merged[V86_BLOCK_SIZE * 2]).toBe(0x22); // earlier flush preserved

    // Simulate power loss mid-write of a third frame: stream validation rejects corruption explicitly.
    const truncated = new Uint8Array(stream.length + 12);
    truncated.set(stream, 0);
    truncated.set([0x43, 0x42, 0x48, 0x44, 1, 0, 0, 0], stream.length);
    expect(() => inspectDiskOverlayStream(truncated, V86_BLOCK_SIZE)).toThrow("truncated");
  });

  test("SnapshotIndexedDB persists ClassiCube/Retro/IDBFS records across fresh worker sessions", async () => {
    const persisted = new Map<string, SnapshotRecord>();
    const db1 = createSnapshotIndexedDB({
      records: new Map(),
      onChange(key, record) {
        if (record) persisted.set(key, record);
        else persisted.delete(key);
      },
    });
    const open = (idb: ReturnType<typeof createSnapshotIndexedDB>) =>
      new Promise<{
        transaction(
          store: string,
          mode?: string,
        ): {
          objectStore(name: string): {
            put(value: SnapshotRecord, key: string): unknown;
            get(key: string): { result?: SnapshotRecord; onsuccess: (() => void) | null };
            delete(key: string): unknown;
          };
          oncomplete: (() => void) | null;
        };
      }>((resolve) => {
        const req = idb.open("/saves", 1);
        req.onupgradeneeded = () => {
          req.result?.createObjectStore("FILE_DATA");
        };
        req.onsuccess = () => {
          resolve(req.result as never);
        };
      });

    const handle1 = await open(db1);
    await new Promise<void>((resolve) => {
      const tx = handle1.transaction("FILE_DATA", "readwrite");
      const store = tx.objectStore("FILE_DATA");
      store.put(
        { timestamp: 1000, mode: 0o100644, contents: Uint8Array.of(1, 2, 3) },
        "/saves/slot1.sav",
      );
      store.put({ timestamp: 1001, mode: 0o100644, contents: Uint8Array.of(9) }, "/saves/tmp.sav");
      store.delete("/saves/tmp.sav");
      tx.oncomplete = () => {
        resolve();
      };
    });
    expect(persisted.has("/saves/slot1.sav")).toBe(true);
    expect(persisted.has("/saves/tmp.sav")).toBe(false);

    // Second session seeded from persisted map restores the saved slot.
    const db2 = createSnapshotIndexedDB({ records: new Map(persisted), onChange() {} });
    const handle2 = await open(db2);
    const loaded = await new Promise<SnapshotRecord | undefined>((resolve) => {
      const tx = handle2.transaction("FILE_DATA", "readonly");
      const req = tx.objectStore("FILE_DATA").get("/saves/slot1.sav");
      req.onsuccess = () => {
        resolve(req.result);
      };
    });
    expect([...(loaded?.contents ?? [])]).toEqual([1, 2, 3]);
  });
});

describe("M8 cross-renderer audio matrix", () => {
  test("ScummVM/TIC-80/Executor ScriptProcessor clock emits stereo PCM, filters silence, forwards errors, and stops cleanly", async () => {
    const frames: Float32Array[][] = [];
    const errors: unknown[] = [];
    const proc = createLegacyScriptProcessor({
      sampleRate: 44100,
      bufferSize: 256,
      outputChannels: 2,
      dropSilent: true,
      onFrame: (channels) => frames.push(channels),
      onError: (err) => errors.push(err),
    });
    let call = 0;
    proc.node.onaudioprocess = ({ outputBuffer }) => {
      call++;
      if (call === 1) return; // silent -> dropped
      if (call === 2) throw new Error("audio fault");
      outputBuffer.getChannelData(0).fill(0.25);
      outputBuffer.getChannelData(1).fill(-0.25);
    };
    await new Promise((resolve) => setTimeout(resolve, 40));
    proc.stop();
    const countAfterStop = frames.length;
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(errors.length).toBeGreaterThanOrEqual(1);
    expect(frames.length).toBeGreaterThanOrEqual(1);
    expect(frames[0]?.[0]?.[0]).toBeCloseTo(0.25, 5);
    expect(frames[0]?.[1]?.[0]).toBeCloseTo(-0.25, 5);
    expect(frames.length).toBe(countAfterStop);
  });

  test("Retro/Flash scheduled AudioContext streams PCM chunks and halts on close()", async () => {
    const chunks: Float32Array[][] = [];
    const Ctx = createScheduledAudioContextClass({
      onPcm: (_rate, channels) => {
        chunks.push(channels);
      },
    });
    const ctx = new Ctx({ sampleRate: 44100 });
    const buf = ctx.createBuffer(2, 512, 44100);
    buf.getChannelData(0).fill(0.5);
    buf.getChannelData(1).fill(-0.5);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.start(0);
    await new Promise((resolve) => setTimeout(resolve, 35));
    await ctx.close();
    const afterClose = chunks.length;
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    expect(chunks.length).toBe(afterClose);
  });
});

describe("M8 cross-renderer network & fault-recovery matrix", () => {
  test("Gecko tcpTransport queues pre-connect writes, delivers data, and cancels cleanly if closed mid-dial", async () => {
    const sent: Uint8Array[] = [];
    let resolveConnect!: (socket: {
      send(bytes: Uint8Array): void;
      close(): void;
      onData: ((bytes: Uint8Array) => void) | null;
      onClose: ((error?: boolean) => void) | null;
    }) => void;
    let closedEarlySocket = false;
    const transport = createTcpTransport(
      () =>
        new Promise((resolve) => {
          resolveConnect = resolve;
        }),
    );

    const events: string[] = [];
    const handle = transport("example.test", 80, {
      onConnected: () => events.push("connected"),
      onData: (bytes) => events.push(`data:${String(bytes.length)}`),
      onEof: () => events.push("eof"),
      onError: (code) => events.push(`err:${String(code)}`),
    });
    handle.send(Uint8Array.of(1, 2, 3));
    const fakeSocket: {
      send(bytes: Uint8Array): void;
      close(): void;
      onData: ((bytes: Uint8Array) => void) | null;
      onClose: ((error?: boolean) => void) | null;
    } = {
      send: (b) => sent.push(b),
      close: () => {},
      onData: null,
      onClose: null,
    };
    resolveConnect(fakeSocket);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(events).toEqual(["connected"]);
    expect([...(sent[0] ?? [])]).toEqual([1, 2, 3]);
    fakeSocket.onData?.(Uint8Array.of(9, 8));
    fakeSocket.onClose?.(false);
    expect(events).toEqual(["connected", "data:2", "eof"]);

    // Mid-dial close must immediately close the socket once connect settles.
    const cancelHandle = transport("slow.test", 443, {
      onConnected: () => events.push("should-not-connect"),
      onData: () => {},
      onEof: () => {},
      onError: () => {},
    });
    cancelHandle.close();
    resolveConnect({
      send() {},
      close() {
        closedEarlySocket = true;
      },
      onData: null,
      onClose: null,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(closedEarlySocket).toBe(true);
    expect(events).not.toContain("should-not-connect");
  });

  test("worker socket bridge isolates concurrent sockets on one MessagePort", async () => {
    const previous = globalThis.WebSocket;
    const channel = new MessageChannel();
    const peers = new Map<string, EventTarget & WorkerSocket>();
    const stop = serveWorkerWebSockets(channel.port1, (url) => {
      const sock = Object.assign(new EventTarget(), {
        binaryType: "arraybuffer" as BinaryType,
        protocol: "",
        extensions: "",
        send(data: string | ArrayBufferLike | Blob | ArrayBufferView) {
          sock.dispatchEvent(new MessageEvent("message", { data }));
        },
        close(code = 1000, reason = "") {
          sock.dispatchEvent(Object.assign(new Event("close"), { code, reason, wasClean: true }));
        },
      });
      peers.set(url, sock);
      queueMicrotask(() => sock.dispatchEvent(new Event("open")));
      return sock;
    });
    try {
      installWorkerWebSockets(channel.port2);
      const a = new WebSocket("ws://slot-a/");
      const b = new WebSocket("ws://slot-b/");
      await Promise.all([
        new Promise<void>((r) => {
          a.onopen = () => {
            r();
          };
        }),
        new Promise<void>((r) => {
          b.onopen = () => {
            r();
          };
        }),
      ]);
      const receivedB: string[] = [];
      b.onmessage = (e: MessageEvent<unknown>) => receivedB.push(String(e.data));
      a.close(1000, "bye-a");
      b.send("hello-b");
      await new Promise((resolve) => setTimeout(resolve, 15));
      expect(receivedB).toEqual(["hello-b"]);
    } finally {
      stop();
      channel.port2.close();
      globalThis.WebSocket = previous;
    }
  });

  test("bounded frame mailbox keeps at most one frame in flight and coalesces dirty commits", async () => {
    const canvas = new SoftwareCanvas(8, 8);
    const channel = new MessageChannel();
    const boot = { [WORKER_FRAME_PORTS]: { canvas: channel.port1 } };
    const publish = requireFixture(
      workerFramePublisher(boot, "canvas", canvas),
      "workerFramePublisher",
    );
    const received: number[] = [];
    channel.port2.onmessage = (
      event: MessageEvent<{ type: string; pixels: Uint8ClampedArray }>,
    ) => {
      if (event.data.type === "frame") received.push(event.data.pixels[0] ?? -1);
    };
    channel.port2.start();
    try {
      // Burst 5 commits before any renderer ack: only frame #1 enters flight.
      for (let v = 1; v <= 5; v++) {
        canvas.pixels().fill(v);
        publish();
      }
      await new Promise((resolve) => setTimeout(resolve, 15));
      expect(received).toEqual([1]);

      // One ack releases the coalesced latest frame (#5), skipping #2-#4.
      channel.port2.postMessage({ type: "ack" });
      await new Promise((resolve) => setTimeout(resolve, 15));
      expect(received).toEqual([1, 5]);

      // Stop permanently halts further publishing.
      channel.port2.postMessage({ type: "stop" });
      await new Promise((resolve) => setTimeout(resolve, 10));
      canvas.pixels().fill(9);
      publish();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(received).toEqual([1, 5]);
    } finally {
      channel.port1.close();
      channel.port2.close();
    }
  });

  test("shared worker input binding releases all held keys and buttons on blur, cancel, and teardown", () => {
    const posted: Record<string, unknown>[] = [];
    let onPointerHandler: ((e: never) => void) | null = null;
    let onKeyHandler: ((e: never) => unknown) | null = null;
    let onBlurHandler: (() => void) | null = null;
    const canvas: LegacyWorkerInputCanvas = {
      measure: () => ({ left: 10, top: 20, width: 100, height: 100 }),
      focus() {},
      capturePointer() {},
      onPointer(h) {
        onPointerHandler = h as never;
      },
      onWheel() {},
      onKeyStroke(h) {
        onKeyHandler = h as never;
      },
      onBlur(h) {
        onBlurHandler = h;
      },
    };
    const dispose = bindLegacyWorkerInput(
      canvas,
      { postMessage: (m) => posted.push(m as Record<string, unknown>) },
      {
        release: "capture",
      },
    );

    const mods = { ctrl: false, shift: false, alt: false, meta: false };
    onPointerHandler?.({
      phase: "down",
      pointerId: 1,
      button: 0,
      clientX: 60,
      clientY: 70,
      modifiers: mods,
    } as never);
    onKeyHandler?.({
      kind: "down",
      key: "ArrowUp",
      code: "ArrowUp",
      keyCode: 38,
      location: 0,
      repeat: false,
      ...mods,
    } as never);

    // Blur releases both held key and held mouse button.
    onBlurHandler?.();
    expect(posted.some((m) => m.ev === "key" && m.kind === "keyup" && m.code === "ArrowUp")).toBe(
      true,
    );
    expect(posted.some((m) => m.ev === "mouse" && m.kind === "mouseup" && m.button === 0)).toBe(
      true,
    );

    // Re-press and dispose: teardown releases held inputs and blocks further events.
    posted.length = 0;
    onKeyHandler?.({
      kind: "down",
      key: "Space",
      code: "Space",
      keyCode: 32,
      location: 0,
      repeat: false,
      ...mods,
    } as never);
    dispose();
    expect(posted.map((m) => `${String(m.ev)}:${String(m.kind)}`)).toEqual([
      "key:keydown",
      "key:keyup",
    ]);

    posted.length = 0;
    onKeyHandler?.({
      kind: "down",
      key: "KeyA",
      code: "KeyA",
      keyCode: 65,
      location: 0,
      repeat: false,
      ...mods,
    } as never);
    expect(posted).toEqual([]);
  });
});
