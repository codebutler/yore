import { expect, test } from "bun:test";
import { sendFileChunks } from "./transfer.ts";
import { CHUNK_SIZE } from "./protocol.ts";

const base = { shareId: "room", reqId: "request", path: "file", hash: "hash", peerId: "peer" };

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
