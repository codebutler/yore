import { fixturePromise } from "../std/testing/promise.ts";
import { required as requireFixture } from "../std/testing/required.ts";
import { expect, spyOn, test } from "bun:test";
import { isUnknownArray } from "../std/array.ts";

function isVoidCallback(value: unknown): value is () => void {
  return typeof value === "function";
}
import type { Room, ByteMessage } from "./rooms.ts";
import {
  RemoteDesktopConnection,
  type HostCaps,
  type RemoteAudioFrame,
  type RemoteFrame,
} from "./remote-desktop.ts";
import { bindDesktopImageDecoder } from "../platform/desktop-image.ts";
import { remoteDesktopClientActive } from "../system/remote-desktop/internal/client-activity.ts";
import { encodeTiles } from "../platform/desktop-tiles.ts";
import { float32ToPcm16, pcm16ToBytes } from "../platform/desktop-audio-tap.ts";
import { registerDesktopVideoCodec } from "../platform/desktop-video-codec.ts";
import { VERSION, type DisplayResizeResult } from "./remote-desktop/internal/protocol.ts";

async function waitFor(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for a remote frame");
}

test("a private session presents PNG, raw and compressed tiles, then resyncs a stale base", async () => {
  let receivePixels: ((message: ByteMessage) => void) | null = null;
  const sent: Array<{ channel: string; data: unknown; peer: string | undefined }> = [];
  const room = {
    byteChannel(name: string) {
      expect(name).toBe("pixels");
      return {
        onMessage(handler: (message: ByteMessage) => void) {
          receivePixels = handler;
        },
      };
    },
    channel(name: string) {
      return {
        onMessage() {},
        send(data: unknown, peer?: string) {
          sent.push({ channel: name, data, peer });
        },
      };
    },
    onJoin() {},
    onLeave() {},
    peers: () => ["host"],
    leave() {},
  } as unknown as Room;
  const decoded: number[][] = [];
  const unbind = bindDesktopImageDecoder({
    decode(bytes, width, height) {
      return fixturePromise(() => {
        decoded.push([...bytes]);
        return { width, height, data: new Uint8ClampedArray(4) };
      });
    },
  });
  const frames: RemoteFrame[] = [];
  const connection = new RemoteDesktopConnection(
    room,
    "host",
    "session-1",
    {
      v: VERSION,
      sid: "session-1",
      nonce: "nonce-123",
      from: "client",
      to: "host",
      pubkey: "a".repeat(64),
      sig: "b".repeat(128),
    },
    (frame) => frames.push(frame),
    () => {},
  );
  expect(remoteDesktopClientActive()).toBe(true);
  try {
    const png = new Uint8Array(33);
    png.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
    new DataView(png.buffer).setUint32(16, 1);
    new DataView(png.buffer).setUint32(20, 1);
    const meta = {
      v: VERSION,
      sid: "session-1",
      frame: 1,
      encoding: "png",
      base: 0,
      part: 0,
      parts: 2,
      length: png.length,
      width: 1,
      height: 1,
      logicalWidth: 1,
      logicalHeight: 1,
    };
    receivePixels?.({ from: "stranger", bytes: new Uint8Array([9]), meta });
    receivePixels?.({ from: "host", bytes: png.subarray(0, 16), meta });
    receivePixels?.({ from: "host", bytes: png.subarray(16), meta: { ...meta, part: 1 } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(decoded).toEqual([[...png]]);
    expect(frames).toHaveLength(1);
    expect(sent).toContainEqual({
      channel: "ack",
      data: { sid: "session-1", frame: 1 },
      peer: "host",
    });
    receivePixels?.({ from: "host", bytes: png.subarray(0, 16), meta });
    expect(decoded).toHaveLength(1);
    const before = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
    const after = { width: 1, height: 1, data: new Uint8ClampedArray([42, 0, 0, 255]) };
    const tile = requireFixture(
      encodeTiles(before, after),
      "remote-desktop.test.ts:101: expected encodeTiles(before, after)",
    );
    receivePixels?.({
      from: "host",
      bytes: tile,
      meta: { ...meta, frame: 2, encoding: "tiles", base: 1, parts: 1, length: tile.length },
    });
    await waitFor(() => frames.length === 2);
    expect(frames[1]?.pixels.data).toEqual(after.data);
    expect(sent).toContainEqual({
      channel: "ack",
      data: { sid: "session-1", frame: 2 },
      peer: "host",
    });
    const next = { width: 1, height: 1, data: new Uint8ClampedArray([43, 0, 0, 255]) };
    const raw = requireFixture(
      encodeTiles(after, next),
      "remote-desktop.test.ts:115: expected encodeTiles(after, next)",
    );
    const compressed = new Uint8Array(
      await new Response(
        new Blob([new Uint8Array(raw)]).stream().pipeThrough(new CompressionStream("deflate")),
      ).arrayBuffer(),
    );
    receivePixels?.({
      from: "host",
      bytes: compressed,
      meta: {
        ...meta,
        frame: 3,
        encoding: "tiles-deflate",
        base: 2,
        parts: 1,
        length: compressed.length,
      },
    });
    await waitFor(() => frames.length === 3);
    expect(frames[2]?.pixels.data).toEqual(next.data);
    receivePixels?.({
      from: "host",
      bytes: tile,
      meta: { ...meta, frame: 4, encoding: "tiles", base: 1, parts: 1, length: tile.length },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent).toContainEqual({
      channel: "resync",
      data: { sid: "session-1", frame: 3 },
      peer: "host",
    });
  } finally {
    connection.close();
    expect(remoteDesktopClientActive()).toBe(false);
    unbind();
  }
});

test("a partial frame times out into view-only resync and ignores late parts", async () => {
  let receivePixels: ((message: ByteMessage) => void) | null = null;
  let receiveGrant: ((message: { from: string; data: unknown }) => void) | null = null;
  const sent: Array<{ channel: string; data: unknown }> = [];
  const room = {
    byteChannel() {
      return {
        onMessage(handler: (message: ByteMessage) => void) {
          receivePixels = handler;
        },
      };
    },
    channel(name: string) {
      return {
        onMessage(handler: (message: { from: string; data: unknown }) => void) {
          if (name === "grant") receiveGrant = handler;
        },
        send(data: unknown) {
          sent.push({ channel: name, data });
        },
      };
    },
    onJoin() {},
    onLeave() {},
    peers: () => ["host"],
    leave() {},
  } as unknown as Room;
  const unbind = bindDesktopImageDecoder({
    decode(_bytes, width, height) {
      return fixturePromise(() => {
        return { width, height, data: new Uint8ClampedArray(4) };
      });
    },
  });
  const frames: RemoteFrame[] = [];
  const grants: boolean[] = [];
  let closed = "";
  const heartbeat = spyOn(globalThis, "setInterval");
  const connection = new RemoteDesktopConnection(
    room,
    "host",
    "session-1",
    {
      v: VERSION,
      sid: "session-1",
      nonce: "nonce-123",
      from: "client",
      to: "host",
      pubkey: "a".repeat(64),
      sig: "b".repeat(128),
    },
    (frame) => frames.push(frame),
    (reason) => {
      closed = reason;
    },
    (control) => grants.push(control),
  );
  const timer = spyOn(globalThis, "setTimeout");
  try {
    const png = new Uint8Array(33);
    png.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
    new DataView(png.buffer).setUint32(16, 1);
    new DataView(png.buffer).setUint32(20, 1);
    const meta = {
      v: VERSION,
      sid: "session-1",
      frame: 1,
      encoding: "png",
      base: 0,
      part: 0,
      parts: 1,
      length: png.length,
      width: 1,
      height: 1,
      logicalWidth: 1,
      logicalHeight: 1,
    };
    receivePixels?.({ from: "host", bytes: png, meta });
    await waitFor(() => frames.length === 1);
    receiveGrant?.({ from: "host", data: { sid: "session-1", control: true, lease: 1 } });
    expect(connection.control).toBe(true);
    receivePixels?.({
      from: "host",
      bytes: png.subarray(0, 16),
      meta: { ...meta, frame: 2, parts: 2 },
    });
    const ping = heartbeat.mock.calls.find((call) => call[1] === 1000)?.[0];
    expect(typeof ping).toBe("function");
    if (typeof ping === "function") for (let probe = 0; probe < 12; probe++) ping();
    expect(closed).toBe("");
    expect(connection.control).toBe(false);
    const timerCalls: unknown = timer.mock.calls;
    if (!isUnknownArray(timerCalls)) throw new Error("Expected timeout spy call list");
    let timeoutCallback: unknown;
    for (let index = timerCalls.length - 1; index >= 0; index--) {
      const call = timerCalls[index];
      if (isUnknownArray(call) && call[1] === 20_000) {
        timeoutCallback = call[0];
        break;
      }
    }
    expect(isVoidCallback(timeoutCallback)).toBe(true);
    if (isVoidCallback(timeoutCallback)) timeoutCallback();
    expect(closed).toBe("");
    expect(connection.control).toBe(false);
    expect(grants[0]).toBe(true);
    expect(grants.at(-1)).toBe(false);
    expect(sent).toContainEqual({ channel: "resync", data: { sid: "session-1", frame: 1 } });
    receivePixels?.({
      from: "host",
      bytes: png.subarray(16),
      meta: { ...meta, frame: 2, parts: 2, part: 1 },
    });
    expect(frames).toHaveLength(1);
    receivePixels?.({ from: "host", bytes: png, meta: { ...meta, frame: 3 } });
    await waitFor(() => frames.length === 2);
    expect(frames[1]?.number).toBe(3);
    expect(sent).toContainEqual({ channel: "ack", data: { sid: "session-1", frame: 3 } });
    expect(closed).toBe("");
    if (typeof ping === "function") for (let probe = 0; probe < 11; probe++) ping();
    expect(closed).toBe("Host connection timed out");
  } finally {
    timer.mockRestore();
    heartbeat.mockRestore();
    connection.close();
    unbind();
  }
});

test("a peer cannot queue another frame while the first one is decoding", async () => {
  let receivePixels: ((message: ByteMessage) => void) | null = null;
  const room = {
    byteChannel() {
      return {
        onMessage(handler: (message: ByteMessage) => void) {
          receivePixels = handler;
        },
      };
    },
    channel() {
      return { onMessage() {}, send() {} };
    },
    onJoin() {},
    onLeave() {},
    peers: () => ["host"],
    leave() {},
  } as unknown as Room;
  let finishDecode:
    | ((pixels: { width: number; height: number; data: Uint8ClampedArray }) => void)
    | null = null;
  const unbind = bindDesktopImageDecoder({
    decode: () =>
      new Promise((resolve) => {
        finishDecode = resolve;
      }),
  });
  const frames: RemoteFrame[] = [];
  let reason = "";
  const connection = new RemoteDesktopConnection(
    room,
    "host",
    "session-1",
    {
      v: VERSION,
      sid: "session-1",
      nonce: "nonce-123",
      from: "client",
      to: "host",
      pubkey: "a".repeat(64),
      sig: "b".repeat(128),
    },
    (frame) => frames.push(frame),
    (value) => {
      reason = value;
    },
  );
  try {
    const png = new Uint8Array(33);
    png.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
    new DataView(png.buffer).setUint32(16, 1);
    new DataView(png.buffer).setUint32(20, 1);
    const meta = {
      v: VERSION,
      sid: "session-1",
      frame: 1,
      encoding: "png",
      base: 0,
      part: 0,
      parts: 1,
      length: png.length,
      width: 1,
      height: 1,
      logicalWidth: 1,
      logicalHeight: 1,
    };
    receivePixels?.({ from: "host", bytes: png, meta });
    expect(finishDecode).not.toBeNull();
    receivePixels?.({ from: "host", bytes: png, meta: { ...meta, frame: 2 } });
    expect(reason).toBe("Overlapping frame");
    finishDecode?.({ width: 1, height: 1, data: new Uint8ClampedArray(4) });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(frames).toHaveLength(0);
  } finally {
    connection.close();
    unbind();
  }
});

test("release cancels pending control and keeps viewing; a granted lease clears locally", () => {
  let receiveGrant: ((message: { from: string; data: unknown }) => void) | null = null;
  const sent: Array<{ channel: string; data: unknown }> = [];
  let left = false;
  const room = {
    byteChannel() {
      return { onMessage() {} };
    },
    channel(name: string) {
      return {
        onMessage(handler: (message: { from: string; data: unknown }) => void) {
          if (name === "grant") receiveGrant = handler;
        },
        send(data: unknown) {
          sent.push({ channel: name, data });
        },
      };
    },
    onJoin() {},
    onLeave() {},
    peers: () => ["host"],
    leave() {
      left = true;
    },
  } as unknown as Room;
  const grants: boolean[] = [];
  const connection = new RemoteDesktopConnection(
    room,
    "host",
    "session-1",
    {
      v: VERSION,
      sid: "session-1",
      nonce: "nonce-123",
      from: "client",
      to: "host",
      pubkey: "a".repeat(64),
      sig: "b".repeat(128),
    },
    () => {},
    () => {},
    (control) => grants.push(control),
  );
  try {
    connection.releaseControl();
    expect(sent).toContainEqual({ channel: "ctrlrel", data: "session-1" });
    expect(left).toBe(false);
    receiveGrant?.({ from: "host", data: { sid: "session-1", control: true, lease: 1 } });
    expect(connection.control).toBe(true);
    connection.releaseControl();
    expect(connection.control).toBe(false);
    expect(grants).toEqual([true, false]);
    expect(sent.filter((message) => message.channel === "ctrlrel")).toHaveLength(2);
    expect(left).toBe(false);
  } finally {
    connection.close();
  }
});

test("a stalled decoder closes viewing and releases control without waiting for a host ACK timeout", async () => {
  let receivePixels: ((message: ByteMessage) => void) | null = null;
  let receiveGrant: ((message: { from: string; data: unknown }) => void) | null = null;
  const room = {
    byteChannel() {
      return {
        onMessage(handler: (message: ByteMessage) => void) {
          receivePixels = handler;
        },
      };
    },
    channel(name: string) {
      return {
        onMessage(handler: (message: { from: string; data: unknown }) => void) {
          if (name === "grant") receiveGrant = handler;
        },
        send() {},
      };
    },
    onJoin() {},
    onLeave() {},
    peers: () => ["host"],
    leave() {},
  } as unknown as Room;
  const pixels = { width: 1, height: 1, data: new Uint8ClampedArray([1, 2, 3, 255]) };
  let decodeCount = 0;
  let finishDecode: (() => void) | null = null;
  const unbind = bindDesktopImageDecoder({
    decode() {
      if (++decodeCount === 1) return Promise.resolve(pixels);
      return new Promise((resolve) => {
        finishDecode = () => {
          resolve(pixels);
        };
      });
    },
  });
  const frames: RemoteFrame[] = [];
  const grants: boolean[] = [];
  let reason = "";
  const connection = new RemoteDesktopConnection(
    room,
    "host",
    "session-1",
    {
      v: VERSION,
      sid: "session-1",
      nonce: "nonce-123",
      from: "client",
      to: "host",
      pubkey: "a".repeat(64),
      sig: "b".repeat(128),
    },
    (frame) => frames.push(frame),
    (value) => {
      reason = value;
    },
    (value) => grants.push(value),
  );
  try {
    const png = new Uint8Array(33);
    png.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
    new DataView(png.buffer).setUint32(16, 1);
    new DataView(png.buffer).setUint32(20, 1);
    const meta = {
      v: VERSION,
      sid: "session-1",
      frame: 1,
      encoding: "png",
      base: 0,
      part: 0,
      parts: 1,
      length: png.length,
      width: 1,
      height: 1,
      logicalWidth: 1,
      logicalHeight: 1,
    };
    receivePixels?.({ from: "host", bytes: png, meta });
    await waitFor(() => frames.length === 1);
    receiveGrant?.({ from: "host", data: { sid: "session-1", control: true, lease: 1 } });
    expect(connection.control).toBe(true);
    receivePixels?.({ from: "host", bytes: png, meta: { ...meta, frame: 2 } });
    expect(finishDecode).not.toBeNull();
    const deadline = performance.now() + 7_000;
    while (!reason && performance.now() < deadline) await Bun.sleep(50);
    expect(reason).toBe("Frame decode timed out");
    expect(connection.control).toBe(false);
    expect(grants).toEqual([true, false]);
    expect(remoteDesktopClientActive()).toBe(false);
    finishDecode?.();
    await Bun.sleep(0);
    expect(frames).toHaveLength(1);
  } finally {
    connection.close();
    finishDecode?.();
    unbind();
  }
}, 10_000);

test("Phase 7 connection negotiates caps, clipboard, resize, pointer-lock, audio, and video codec hooks", async () => {
  const jsonHandlers = new Map<string, (message: { from: string; data: unknown }) => void>();
  const byteHandlers = new Map<string, (message: ByteMessage) => void>();
  const sent: Array<{ channel: string; data: unknown; peer: string | undefined }> = [];
  const room = {
    byteChannel(name: string) {
      return {
        onMessage(handler: (message: ByteMessage) => void) {
          byteHandlers.set(name, handler);
        },
      };
    },
    channel(name: string) {
      return {
        onMessage(handler: (message: { from: string; data: unknown }) => void) {
          jsonHandlers.set(name, handler);
        },
        send(data: unknown, peer?: string) {
          sent.push({ channel: name, data, peer });
        },
      };
    },
    onJoin() {},
    onLeave() {},
    peers: () => ["host"],
    leave() {},
  } as unknown as Room;

  const unregisterCodec = registerDesktopVideoCodec({
    name: "test-raw",
    createEncoder: () => null,
    createDecoder: () => ({
      decode(bytes, width, height) {
        if (bytes.length !== width * height * 4) return Promise.resolve(null);
        return Promise.resolve({ width, height, data: new Uint8ClampedArray(bytes) });
      },
      reset() {},
      close() {},
    }),
  });

  const frames: RemoteFrame[] = [];
  const receivedCaps: HostCaps[] = [];
  const clipboards: string[] = [];
  const resizes: DisplayResizeResult[] = [];
  const ptrLocks: boolean[] = [];
  const audioFrames: RemoteAudioFrame[] = [];

  const connection = new RemoteDesktopConnection(
    room,
    "host",
    "session-p7",
    {
      v: VERSION,
      sid: "session-p7",
      nonce: "nonce-p7",
      from: "client",
      to: "host",
      pubkey: "a".repeat(64),
      sig: "b".repeat(128),
    },
    (frame) => frames.push(frame),
    () => {},
    () => {},
    {
      onCapabilities: (caps) => receivedCaps.push(caps),
      onClipboard: (text) => clipboards.push(text),
      onResizeResult: (result) => resizes.push(result),
      onPointerLockRequest: (locked) => ptrLocks.push(locked),
      onAudio: (frame) => audioFrames.push(frame),
    },
  );
  try {
    // Client advertises Phase 7 capabilities including the registered video codec.
    expect(sent).toContainEqual({
      channel: "caps",
      peer: "host",
      data: {
        sid: "session-p7",
        formats: ["tiles-deflate"],
        features: ["clipboard", "resize", "pointer-lock", "audio", "video"],
        codecs: ["test-raw"],
      },
    });

    // Host advertises negotiated capabilities.
    jsonHandlers.get("caps")?.({
      from: "host",
      data: {
        v: VERSION,
        sid: "session-p7",
        clipboard: "bidirectional",
        resize: true,
        pointerLock: true,
        audio: true,
        videoCodec: "test-raw",
        viewers: 2,
        maxViewers: 4,
      },
    });
    expect(receivedCaps).toHaveLength(1);
    expect(connection.capabilities?.videoCodec).toBe("test-raw");
    expect(connection.capabilities?.viewers).toBe(2);

    // Video codec keyframe + subsequent delta tile fallback both decode cleanly.
    const videoPixels = new Uint8Array([10, 20, 30, 255, 40, 50, 60, 255]);
    byteHandlers.get("pixels")?.({
      from: "host",
      bytes: videoPixels,
      meta: {
        v: VERSION,
        sid: "session-p7",
        frame: 1,
        encoding: "video",
        codec: "test-raw",
        keyframe: true,
        base: 0,
        part: 0,
        parts: 1,
        length: videoPixels.length,
        width: 2,
        height: 1,
        logicalWidth: 2,
        logicalHeight: 1,
      },
    });
    await waitFor(() => frames.length === 1);
    expect(frames[0]?.pixels.data).toEqual(new Uint8ClampedArray(videoPixels));

    // Corrupt video frame triggers resync rather than presenting bad pixels.
    byteHandlers.get("pixels")?.({
      from: "host",
      bytes: new Uint8Array([1, 2, 3]),
      meta: {
        v: VERSION,
        sid: "session-p7",
        frame: 2,
        encoding: "video",
        codec: "test-raw",
        keyframe: false,
        base: 1,
        part: 0,
        parts: 1,
        length: 3,
        width: 2,
        height: 1,
        logicalWidth: 2,
        logicalHeight: 1,
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent).toContainEqual({
      channel: "resync",
      peer: "host",
      data: { sid: "session-p7", frame: 1 },
    });

    // Clipboard & resize require active control before sending.
    expect(connection.sendClipboard("blocked-without-control")).toBe(false);
    expect(connection.requestDisplayResize(1280, 720)).toBe(false);

    // Host clipboard arrives with monotonic sequence enforcement.
    jsonHandlers.get("clip")?.({
      from: "host",
      data: { v: VERSION, sid: "session-p7", seq: 1, text: "from host" },
    });
    jsonHandlers.get("clip")?.({
      from: "host",
      data: { v: VERSION, sid: "session-p7", seq: 1, text: "replayed" },
    });
    expect(clipboards).toEqual(["from host"]);

    // Grant control and exercise clipboard send, display resize, and pointer lock.
    jsonHandlers.get("grant")?.({
      from: "host",
      data: { sid: "session-p7", control: true, lease: 2 },
    });
    expect(connection.sendClipboard("from viewer")).toBe(true);
    expect(sent).toContainEqual({
      channel: "clip",
      peer: "host",
      data: { v: VERSION, sid: "session-p7", seq: 1, text: "from viewer" },
    });
    expect(connection.requestDisplayResize(200, 100)).toBe(false);
    expect(connection.requestDisplayResize(1280, 720)).toBe(true);
    expect(sent).toContainEqual({
      channel: "resize",
      peer: "host",
      data: { v: VERSION, sid: "session-p7", seq: 1, lease: 2, width: 1280, height: 720 },
    });
    jsonHandlers.get("resize")?.({
      from: "host",
      data: { v: VERSION, sid: "session-p7", seq: 1, accepted: true, width: 1280, height: 720 },
    });
    expect(resizes).toHaveLength(1);
    expect(resizes[0]?.accepted).toBe(true);

    // Resync automatically cleared pointer lock; now test matching vs wrong lease.
    expect(ptrLocks).toEqual([false]);
    ptrLocks.length = 0;
    jsonHandlers.get("ptrlock")?.({
      from: "host",
      data: { v: VERSION, sid: "session-p7", lease: 99, locked: true },
    });
    expect(ptrLocks).toEqual([]);
    jsonHandlers.get("ptrlock")?.({
      from: "host",
      data: { v: VERSION, sid: "session-p7", lease: 2, locked: true },
    });
    expect(ptrLocks).toEqual([true]);
    connection.reportPointerLock(true);
    expect(sent).toContainEqual({
      channel: "ptrlock",
      peer: "host",
      data: { v: VERSION, sid: "session-p7", lease: 2, locked: true },
    });

    // Audio frame decoding and monotonic sequence filtering.
    const pcmChunk = requireFixture(
      float32ToPcm16([new Float32Array([0.5, -0.5]), new Float32Array([-0.25, 0.25])], 48000)[0],
      "remote-desktop.test.ts: expected pcm chunk",
    );
    const pcmBytes = pcm16ToBytes(pcmChunk.pcm16);
    byteHandlers.get("audio")?.({
      from: "host",
      bytes: pcmBytes,
      meta: {
        v: VERSION,
        sid: "session-p7",
        seq: 1,
        sampleRate: 48000,
        channels: 2,
        frames: 2,
        format: "pcm16",
      },
    });
    byteHandlers.get("audio")?.({
      from: "host",
      bytes: pcmBytes,
      meta: {
        v: VERSION,
        sid: "session-p7",
        seq: 1,
        sampleRate: 48000,
        channels: 2,
        frames: 2,
        format: "pcm16",
      },
    });
    expect(audioFrames).toHaveLength(1);
    expect(audioFrames[0]?.sampleRate).toBe(48000);
    expect(audioFrames[0]?.channels).toBe(2);
    expect(audioFrames[0]?.pcm[0]?.[0]).toBeCloseTo(0.5, 3);
  } finally {
    connection.close();
    unregisterCodec();
  }
});
