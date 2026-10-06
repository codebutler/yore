// Thin async client for the chunk worker (chunk-worker.ts): one lazy module
// worker per page, request/response by id, streams transferred in and chunk
// data transferred back. A dead worker fails what is in flight and is
// respawned on the next request (the macintalk pattern, workers.md).

import { createModuleWorker } from "../../../platform/make-worker.ts";
import type { EncodedChunk } from "./chunk-codec.ts";

const WORKER_URL = new URL("./chunk-worker.ts", import.meta.url);

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<
  number,
  { resolve: (r: EncodedChunk[][]) => void; reject: (e: Error) => void }
>();

function getWorker(): Worker {
  if (worker) return worker;
  const w = createModuleWorker(WORKER_URL);
  w.onmessage = (e) => {
    const { id, results, error } = e.data;
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    if (error) p.reject(new Error(error));
    else p.resolve(results);
  };
  w.onerror = (e) => {
    for (const p of pending.values()) p.reject(new Error(e.message || "chunk worker error"));
    pending.clear();
    w.terminate();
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
    getWorker().postMessage({ id, streams }, streams);
  });
}

/** Called by the filesystem owner after its admitted packing work settles. */
export function disposeChunkWorker(): void {
  const owned = worker;
  worker = null;
  for (const request of pending.values()) request.reject(new Error("Chunk worker disposed"));
  pending.clear();
  owned?.terminate();
}
