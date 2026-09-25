// Magic-byte sniffer — REAL file/libmagic 5.45 with the full magic database
// (vendor/file/file.wasm, the same binary behind the terminal's `file`).
// Given the head of a file's bytes, resolves { kind, mime, description } when
// libmagic recognizes the content, or null when it learns nothing (empty file
// / bare "data" / application/octet-stream). Authoritative over file
// extension — a .mp3 with PNG bytes is an image.
//
// ASYNC: detection runs in a single persistent module worker (never on the
// main thread — .claude/rules/workers.md; a warm batch is ~10ms of wasm).
// Requests issued within the same tick coalesce into one batched `file`
// invocation, so a folder render or bulk indexing pass pays one spawn, not N.
// The hand-rolled signature table this module used to be is gone — everything
// routes through the real library.
//
// Used by file-opener's mime fallback, external-drop's import classification,
// Wire's share indexer, and sdk/system/files/internal/type-detect.js (the VFS-level seam that adds
// per-entry caching for Filer / Desktop / picker / Quick Look).

import { createModuleWorker } from "../../../platform/make-worker.ts";
import { SNIFF_HEAD_BYTES } from "./magic-core.ts";

const WORKER_URL = new URL("./magic-worker.ts", import.meta.url);
const MAX_BATCH = 64; // bounds the worker's transient MemVfs (~32 MB worst case)

type SniffResult = { kind: string | null; mime: string; description: string };

let worker: Worker | null = null;
let nextId = 1;
const pending: Map<
  number,
  { resolve: (results: (SniffResult | null)[]) => void; reject: (err: Error) => void }
> = new Map();
let queue: {
  bytes: Uint8Array;
  resolve: (r: SniffResult | null) => void;
  reject: (err: unknown) => void;
}[] = [];
let flushScheduled = false;

function getWorker() {
  if (!worker) {
    worker = createModuleWorker(WORKER_URL);
    worker.onmessage = (e) => {
      const { id, results, error } = e.data;
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      if (error) p.reject(new Error(error));
      else p.resolve(results);
    };
    worker.onerror = (e) => {
      // A dead worker fails everything in flight; drop it so the next
      // sniff spawns a fresh one (macintalk pattern).
      for (const p of pending.values()) p.reject(new Error(e.message || "magic worker error"));
      pending.clear();
      worker?.terminate();
      worker = null;
    };
  }
  return worker;
}

function flush() {
  flushScheduled = false;
  while (queue.length) {
    const batch = queue.splice(0, MAX_BATCH);
    const id = nextId++;
    // Heads were sliced fresh in sniffMagic, so their buffers are ours to
    // transfer — the caller's original bytes are never neutered.
    const buffers = batch.map((r) => r.bytes.buffer);
    new Promise<(SniffResult | null)[]>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      getWorker().postMessage({ id, buffers }, buffers);
    }).then(
      (results) => batch.forEach((r, i) => r.resolve(results[i] ?? null)),
      (err) => batch.forEach((r) => r.reject(err)),
    );
  }
}

/**
 * Sniff a file's content with real libmagic. Pass the head of the file (up
 * to SNIFF_HEAD_BYTES is used; more is fine — it's sliced).
 * @param {Uint8Array | null | undefined} bytes
 * @returns {Promise<{ kind: string|null, mime: string, description: string } | null>}
 */
export async function sniffMagic(
  bytes: Uint8Array | null | undefined,
): Promise<SniffResult | null> {
  if (!bytes || bytes.byteLength === 0) return null;
  // slice() (not subarray) so the queued head owns a fresh, transferable
  // buffer and never aliases the caller's.
  const head = bytes.slice(0, Math.min(bytes.byteLength, SNIFF_HEAD_BYTES));
  return new Promise((resolve, reject) => {
    queue.push({ bytes: head, resolve, reject });
    if (!flushScheduled) {
      flushScheduled = true;
      setTimeout(flush, 0); // one tick's worth of requests → one batch
    }
  });
}
