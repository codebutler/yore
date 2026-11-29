// Thin async client for the chunk worker (chunk-worker.ts): one lazy module
// worker per page, request/response by id, streams transferred in and chunk
// data transferred back. A dead worker fails what is in flight and is
// respawned on the next request (the macintalk pattern, workers.md).

import { createModuleWorker, type ModuleWorker } from "../../../platform/make-worker.ts";
import type { EncodedChunk } from "./chunk-codec.ts";

import type { ChunkRequest, ChunkReply } from "./chunk-protocol.ts";
import { AsyncRetirement } from "../../../platform/async-retirement.ts";
import { promiseFrom } from "../../../std/promise.ts";

const WORKER_URL = new URL("./chunk-worker.ts", import.meta.url);

let worker: ModuleWorker | null = null;
let retirements = new AsyncRetirement();
let nextId = 1;
const pending = new Map<
  number,
  { resolve: (r: EncodedChunk[][]) => void; reject: (e: Error) => void }
>();

function getWorker(): ModuleWorker {
  if (worker) return worker;
  const w = createModuleWorker(WORKER_URL);
  w.onmessage = (e: MessageEvent<ChunkReply>) => {
    const { id } = e.data;
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    if ("error" in e.data) p.reject(new Error(e.data.error));
    else p.resolve(e.data.results);
  };
  w.onerror = (e) => {
    if (worker !== w) return;
    for (const p of pending.values()) p.reject(new Error(e.message || "chunk worker error"));
    pending.clear();
    retirements.own(promiseFrom(() => w.terminate()));
    if (worker === w) worker = null;
  };
  worker = w;
  return w;
}

/** Chunk, hash and compress byte streams in the worker. The buffers are
 *  transferred (neutered here). */
export function encodeStreams(streams: ArrayBuffer[]): Promise<EncodedChunk[][]> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try {
      getWorker().postMessage({ id, streams } satisfies ChunkRequest, streams);
    } catch (error) {
      pending.delete(id);
      // Propagate the original worker creation/transfer error.
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors
      reject(error);
    }
  });
}

/** Called by the filesystem owner after its admitted packing work settles. */
export async function disposeChunkWorker(): Promise<void> {
  const retiring = retirements;
  retirements = new AsyncRetirement();
  const owned = worker;
  worker = null;
  for (const request of pending.values()) request.reject(new Error("Chunk worker disposed"));
  pending.clear();
  if (owned) {
    owned.onmessage = null;
    owned.onerror = null;
    retiring.own(promiseFrom(() => owned.terminate()));
  }
  await retiring.settled();
}
