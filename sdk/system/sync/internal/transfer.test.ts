import { describe, expect, test } from "bun:test";
import {
  StreamingChunkReceiver,
  sendFileChunks,
  verifyBlobHash,
  type ChunkStreamWriter,
} from "./transfer.ts";
import { CHUNK_SIZE, PROTOCOL_VERSION, type ChunkMeta } from "./protocol.ts";
import { sha256Hex } from "./hash.ts";

const base = { shareId: "room", reqId: "request", path: "file", hash: "hash", peerId: "peer" };

/** In-memory durable file backing that mimics `vfs.openWrite(..., { append })`. */
class FakeStagingFile {
  private parts: Uint8Array[] = [];
  closedCount = 0;
  abortedCount = 0;
  writeCalls = 0;
  truncateCalls: number[] = [];

  bytes(): Uint8Array {
    const total = this.parts.reduce((sum, p) => sum + p.byteLength, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of this.parts) {
      out.set(p, off);
      off += p.byteLength;
    }
    return out;
  }

  blob(): Blob {
    return new Blob([this.bytes()]);
  }

  seed(data: Uint8Array): void {
    this.parts = data.byteLength ? [new Uint8Array(data)] : [];
  }

  openWriter(opts: { append?: boolean } = {}): ChunkStreamWriter {
    if (!opts.append) this.parts = [];
    let closed = false;
    const guard = () => {
      if (closed) throw new Error("EBADF: writer is closed");
    };
    const currentSize = () => this.parts.reduce((sum, p) => sum + p.byteLength, 0);
    return {
      get size() {
        return currentSize();
      },
      write: async (data: BufferSource | Blob) => {
        guard();
        this.writeCalls += 1;
        const u8 =
          data instanceof Blob
            ? new Uint8Array(await data.arrayBuffer())
            : ArrayBuffer.isView(data)
              ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
              : new Uint8Array(data);
        if (u8.byteLength > 0) this.parts.push(new Uint8Array(u8));
      },
      truncate: (size: number) => {
        guard();
        this.truncateCalls.push(size);
        const cur = this.bytes();
        this.parts = size > 0 ? [cur.slice(0, size)] : [];
        return Promise.resolve();
      },
      close: () => {
        if (closed) return Promise.resolve();
        closed = true;
        this.closedCount += 1;
        return Promise.resolve();
      },
      abort: () => {
        if (closed) return Promise.resolve();
        closed = true;
        this.abortedCount += 1;
        return Promise.resolve();
      },
    };
  }
}

function makePattern(length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = (i * 31 + 17) & 0xff;
  return out;
}

test("chunk progress and next chunk wait for the actual send completion", async () => {
  const first = Promise.withResolvers<undefined>();
  const seqs: number[] = [];
  const progress: number[] = [];
  const completion = sendFileChunks({
    ...base,
    bytes: new Uint8Array(CHUNK_SIZE + 1),
    send: (_bytes, meta) => {
      seqs.push(meta.seq);
      return meta.seq === 0 ? first.promise : undefined;
    },
    onProgress: (done) => {
      progress.push(done);
    },
  });
  expect(seqs).toEqual([0]);
  expect(progress).toEqual([]);
  first.resolve(undefined);
  await completion;
  expect(seqs).toEqual([0, 1]);
  expect(progress).toEqual([CHUNK_SIZE, CHUNK_SIZE + 1]);
});

test("an asynchronous send failure preserves identity and does not report progress", async () => {
  const sent = Promise.withResolvers<undefined>();
  const failure = new Error("send failed");
  const progress: number[] = [];
  const completion = sendFileChunks({
    ...base,
    bytes: new Uint8Array(0),
    send: () => sent.promise,
    onProgress: (done) => {
      progress.push(done);
    },
  });
  const result = completion.catch((error: unknown) => error);
  sent.reject(failure);
  expect(await result).toBe(failure);
  expect(progress).toEqual([]);
});

describe("sendFileChunks Blob streaming & resume offset", () => {
  test("streams from a Blob starting at a chunk-aligned resume offset", async () => {
    const chunkSize = 1024;
    const payload = makePattern(chunkSize * 4 + 300);
    const hash = await sha256Hex(payload);
    const sent: Array<{ seq: number; total: number; done: boolean; len: number }> = [];
    const progress: number[] = [];

    await sendFileChunks({
      ...base,
      hash,
      bytes: new Blob([payload]),
      offset: chunkSize * 2,
      chunkSize,
      send: (bytes, meta) => {
        sent.push({ seq: meta.seq, total: meta.total, done: meta.done, len: bytes.byteLength });
      },
      onProgress: (done) => {
        progress.push(done);
      },
    });

    expect(sent).toEqual([
      { seq: 2, total: 5, done: false, len: 1024 },
      { seq: 3, total: 5, done: false, len: 1024 },
      { seq: 4, total: 5, done: true, len: 300 },
    ]);
    expect(progress).toEqual([3072, 4096, 4396]);
  });
});

describe("StreamingChunkReceiver (openWrite streaming & resumable recovery)", () => {
  test("streams chunks directly to writer without buffering whole file and verifies hash", async () => {
    const chunkSize = 1024;
    const payload = makePattern(chunkSize * 3 + 123);
    const hash = await sha256Hex(payload);
    const staging = new FakeStagingFile();
    const receiver = new StreamingChunkReceiver({
      writer: staging.openWriter({ append: true }),
      expectedHash: hash,
      expectedPath: "big.bin",
      expectedSize: payload.byteLength,
      chunkSize,
    });

    expect(await receiver.prepare()).toBe(0);
    let finished = false;
    await sendFileChunks({
      shareId: "room",
      reqId: "r1",
      path: "big.bin",
      hash,
      bytes: new Blob([payload]),
      peerId: "peer",
      chunkSize,
      send: async (bytes, meta) => {
        const res = await receiver.accept(bytes, meta);
        expect(receiver.pendingCount()).toBe(0);
        finished = res.done;
      },
    });

    expect(finished).toBe(true);
    expect(staging.closedCount).toBe(1);
    expect(staging.writeCalls).toBe(4);
    expect(await verifyBlobHash(staging.blob(), hash)).toBe(true);
    expect(staging.bytes()).toEqual(payload);
  });

  test("recovers across an aborted download and resumes from the persisted chunk boundary", async () => {
    const chunkSize = 1024;
    const payload = makePattern(chunkSize * 5 + 250);
    const hash = await sha256Hex(payload);
    const staging = new FakeStagingFile();

    // First attempt: receive 2 chunks, then peer disconnects and writer aborts.
    const first = new StreamingChunkReceiver({
      writer: staging.openWriter({ append: true }),
      expectedHash: hash,
      expectedPath: "video.bin",
      expectedSize: payload.byteLength,
      chunkSize,
    });
    expect(await first.prepare()).toBe(0);
    await first.accept(payload.subarray(0, chunkSize), {
      v: PROTOCOL_VERSION,
      reqId: "r1",
      shareId: "room",
      path: "video.bin",
      hash,
      seq: 0,
      total: 6,
      done: false,
      size: payload.byteLength,
    });
    await first.accept(payload.subarray(chunkSize, chunkSize * 2), {
      v: PROTOCOL_VERSION,
      reqId: "r1",
      shareId: "room",
      path: "video.bin",
      hash,
      seq: 1,
      total: 6,
      done: false,
      size: payload.byteLength,
    });
    await first.abort();
    expect(staging.abortedCount).toBe(1);
    expect(staging.bytes().byteLength).toBe(chunkSize * 2);

    // Second attempt: open same staging file with append: true, resume from chunk 2.
    const second = new StreamingChunkReceiver({
      writer: staging.openWriter({ append: true }),
      expectedHash: hash,
      expectedPath: "video.bin",
      expectedSize: payload.byteLength,
      chunkSize,
    });
    const resumeOffset = await second.prepare();
    expect(resumeOffset).toBe(chunkSize * 2);

    const sentSeqs: number[] = [];
    let finalDone = false;
    await sendFileChunks({
      shareId: "room",
      reqId: "r2",
      path: "video.bin",
      hash,
      bytes: new Blob([payload]),
      offset: resumeOffset,
      peerId: "peer",
      chunkSize,
      send: async (bytes, meta) => {
        sentSeqs.push(meta.seq);
        const res = await second.accept(bytes, meta);
        finalDone = res.done;
      },
    });

    expect(sentSeqs).toEqual([2, 3, 4, 5]);
    expect(finalDone).toBe(true);
    expect(staging.closedCount).toBe(1);
    expect(await verifyBlobHash(staging.blob(), hash)).toBe(true);
    expect(staging.bytes()).toEqual(payload);
  });

  test("truncates unaligned partial tail bytes back to a chunk boundary before resuming", async () => {
    const chunkSize = 1024;
    const payload = makePattern(chunkSize * 3 + 100);
    const hash = await sha256Hex(payload);
    const staging = new FakeStagingFile();
    // Simulate a torn write: 1 full chunk + 333 trailing bytes.
    staging.seed(payload.subarray(0, chunkSize + 333));

    const receiver = new StreamingChunkReceiver({
      writer: staging.openWriter({ append: true }),
      expectedHash: hash,
      expectedPath: "torn.bin",
      expectedSize: payload.byteLength,
      chunkSize,
    });
    const offset = await receiver.prepare();
    expect(offset).toBe(chunkSize);
    expect(staging.truncateCalls).toEqual([chunkSize]);

    await sendFileChunks({
      shareId: "room",
      reqId: "r3",
      path: "torn.bin",
      hash,
      bytes: payload,
      offset,
      peerId: "peer",
      chunkSize,
      send: async (bytes, meta) => {
        await receiver.accept(bytes, meta);
      },
    });
    expect(await verifyBlobHash(staging.blob(), hash)).toBe(true);
  });

  test("ignores already-written duplicate chunks if a peer resends from seq 0", async () => {
    const chunkSize = 512;
    const payload = makePattern(chunkSize * 3);
    const hash = await sha256Hex(payload);
    const staging = new FakeStagingFile();
    staging.seed(payload.subarray(0, chunkSize));

    const receiver = new StreamingChunkReceiver({
      writer: staging.openWriter({ append: true }),
      expectedHash: hash,
      expectedPath: "dup.bin",
      expectedSize: payload.byteLength,
      chunkSize,
    });
    expect(await receiver.prepare()).toBe(chunkSize);

    // Peer ignores offset and sends all chunks starting at seq 0.
    await sendFileChunks({
      shareId: "room",
      reqId: "r4",
      path: "dup.bin",
      hash,
      bytes: payload,
      peerId: "peer",
      chunkSize,
      send: async (bytes, meta) => {
        await receiver.accept(bytes, meta);
      },
    });
    expect(staging.writeCalls).toBe(2); // Only chunks 1 and 2 written.
    expect(staging.bytes()).toEqual(payload);
  });

  test("handles out-of-order chunks within the bounded reorder window and rejects overflow", async () => {
    const chunkSize = 256;
    const payload = makePattern(chunkSize * 3);
    const hash = await sha256Hex(payload);
    const staging = new FakeStagingFile();
    const receiver = new StreamingChunkReceiver({
      writer: staging.openWriter({ append: true }),
      expectedHash: hash,
      expectedPath: "ooo.bin",
      expectedSize: payload.byteLength,
      chunkSize,
      maxPendingChunks: 2,
    });
    await receiver.prepare();

    const metaFor = (seq: number): ChunkMeta => ({
      v: PROTOCOL_VERSION,
      reqId: "r5",
      shareId: "room",
      path: "ooo.bin",
      hash,
      seq,
      total: 3,
      done: seq === 2,
      size: payload.byteLength,
    });

    // Arrive out of order: 2, then 1, then 0.
    expect((await receiver.accept(payload.subarray(512, 768), metaFor(2))).done).toBe(false);
    expect((await receiver.accept(payload.subarray(256, 512), metaFor(1))).done).toBe(false);
    expect(receiver.pendingCount()).toBe(2);
    const done = await receiver.accept(payload.subarray(0, 256), metaFor(0));
    expect(done.done).toBe(true);
    expect(receiver.pendingCount()).toBe(0);
    expect(staging.bytes()).toEqual(payload);

    // Verify overflow rejection when pending window cap is exceeded.
    const staging2 = new FakeStagingFile();
    const tinyWindow = new StreamingChunkReceiver({
      writer: staging2.openWriter(),
      expectedHash: hash,
      expectedPath: "cap.bin",
      expectedSize: chunkSize * 4,
      chunkSize,
      maxPendingChunks: 1,
    });
    await tinyWindow.prepare();
    await tinyWindow.accept(new Uint8Array(chunkSize), {
      ...metaFor(1),
      total: 4,
      done: false,
      size: chunkSize * 4,
    });
    const overflowErr = await tinyWindow
      .accept(new Uint8Array(chunkSize), {
        ...metaFor(2),
        total: 4,
        done: false,
        size: chunkSize * 4,
      })
      .catch((error: unknown) => error);
    expect(overflowErr).toBeInstanceOf(Error);
    expect((overflowErr as Error).message).toContain("reorder buffer full");
  });

  test("handles zero-byte files and already-complete or oversized staging files", async () => {
    const emptyHash = await sha256Hex(new Uint8Array(0));
    const emptyStage = new FakeStagingFile();
    const emptyRx = new StreamingChunkReceiver({
      writer: emptyStage.openWriter(),
      expectedHash: emptyHash,
      expectedPath: "empty.txt",
      expectedSize: 0,
    });
    expect(await emptyRx.prepare()).toBe(0);
    const res = await emptyRx.accept(new Uint8Array(0), {
      v: PROTOCOL_VERSION,
      reqId: "e1",
      shareId: "room",
      path: "empty.txt",
      hash: emptyHash,
      seq: 0,
      total: 1,
      done: true,
      size: 0,
    });
    expect(res).toEqual({ done: true, bytesWritten: 0, bytesTotal: 0 });
    expect(emptyStage.closedCount).toBe(1);

    // Already-complete staging file returns expectedSize from prepare().
    const payload = makePattern(500);
    const fullHash = await sha256Hex(payload);
    const fullStage = new FakeStagingFile();
    fullStage.seed(payload);
    const fullRx = new StreamingChunkReceiver({
      writer: fullStage.openWriter({ append: true }),
      expectedHash: fullHash,
      expectedPath: "full.bin",
      expectedSize: payload.byteLength,
    });
    expect(await fullRx.prepare()).toBe(payload.byteLength);

    // Oversized corrupt staging file truncates to 0.
    const corruptStage = new FakeStagingFile();
    corruptStage.seed(makePattern(900));
    const corruptRx = new StreamingChunkReceiver({
      writer: corruptStage.openWriter({ append: true }),
      expectedHash: fullHash,
      expectedPath: "corrupt.bin",
      expectedSize: payload.byteLength,
    });
    expect(await corruptRx.prepare()).toBe(0);
    expect(corruptStage.truncateCalls).toEqual([0]);
  });
});
