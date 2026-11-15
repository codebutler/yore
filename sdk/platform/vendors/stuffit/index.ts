// StuffIt (.sit) decoder — thin async client over ./worker.ts, which hosts
// the vendored wasm decoder (vendor/stuffit/). Decodes classic `SIT!`
// (StuffIt 1.x–4.x) and StuffIt 5.0 archives, preserving each entry's data
// fork, resource fork, and Finder type/creator/flags. The Archiver engine
// uses this for `.sit` files (libarchive has no StuffIt support).
//
// Pure service module: no DOM, no VFS import — callers pass bytes in and get
// bytes out, so it stays reusable (and the worker owns all the heavy work per
// .claude/rules/workers.md). Lazy: the worker + wasm spawn on first open.

import type { SitEntryMeta } from "./wasm-abi.ts";

export type { SitEntryMeta } from "./wasm-abi.ts";

/** One operation the worker performs. */
type StuffitCall =
  | { op: "open"; buf: ArrayBuffer }
  | { op: "fork"; handleId: number; index: number; fork: 0 | 1 }
  | { op: "close"; handleId: number };

/** A request to the worker. */
export type StuffitRequest = StuffitCall & { reqId: number };

/** What `open` answers. */
export interface StuffitOpened {
  handleId: number;
  entries: SitEntryMeta[];
}

/** The worker's answer to one request. */
export interface StuffitResponse {
  reqId: number;
  result?: StuffitOpened | ArrayBuffer | null;
  error?: string;
}

type StuffitResult = StuffitResponse["result"];

/** An open StuffIt archive. */
export interface SitHandle {
  entries: SitEntryMeta[];
  fork(index: number, fork: 0 | 1): Promise<Uint8Array<ArrayBuffer>>;
  close(): void;
}

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<
  number,
  { resolve: (result: StuffitResult) => void; reject: (error: Error) => void }
>();

function ensureWorker(): Worker {
  if (worker) return worker;
  const spawned = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  spawned.onmessage = (e: MessageEvent<StuffitResponse>) => {
    const { reqId, result, error } = e.data;
    const p = pending.get(reqId);
    if (!p) return;
    pending.delete(reqId);
    if (error) p.reject(new Error(error));
    else p.resolve(result);
  };
  spawned.onerror = () => {
    // A crash kills every in-flight request; the next call respawns a fresh
    // worker (macintalk-style death handling).
    for (const p of pending.values()) p.reject(new Error("StuffIt worker crashed"));
    pending.clear();
    spawned.terminate();
    worker = null;
  };
  worker = spawned;
  return spawned;
}

function call(msg: StuffitCall, transfer?: Transferable[]): Promise<StuffitResult> {
  const w = ensureWorker();
  const reqId = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(reqId, { resolve, reject });
    const request: StuffitRequest = { reqId, ...msg };
    w.postMessage(request, transfer || []);
  });
}

// Seconds between the classic Mac epoch (1904-01-01) and the Unix epoch.
const MAC_EPOCH_OFFSET = 2082844800;

/**
 * Sniff whether a blob's leading bytes are a StuffIt archive we can open —
 * classic `SIT!` or StuffIt 5's `StuffIt ` banner. Cheap: reads only the
 * first 8 bytes. (`.sitx` — StuffIt X — is a different container the decoder
 * does not support, and its banner isn't `StuffIt (c)1997`, so it won't match.)
 */
export async function isStuffit(blob: Blob): Promise<boolean> {
  const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  const ascii = String.fromCharCode(...head);
  return ascii.startsWith("SIT!") || ascii.startsWith("StuffIt ");
}

/**
 * Open a StuffIt archive. Rejects if the bytes aren't a supported StuffIt
 * container (or use a compression method the decoder doesn't implement).
 */
export async function openStuffit(blob: Blob): Promise<SitHandle> {
  const buf = await blob.arrayBuffer();
  const opened = await call({ op: "open", buf }, [buf]);
  if (!opened || opened instanceof ArrayBuffer)
    throw new Error("StuffIt worker answered open oddly");
  const { handleId, entries } = opened;
  return {
    entries,
    async fork(index, fork) {
      const ab = await call({ op: "fork", handleId, index, fork });
      if (!(ab instanceof ArrayBuffer)) throw new Error("StuffIt worker answered fork oddly");
      return new Uint8Array(ab);
    },
    close() {
      void call({ op: "close", handleId }).catch(() => {});
    },
  };
}

/** Convert a classic Mac epoch timestamp (seconds since 1904) to epoch ms. */
export function macTimeToMillis(macSeconds: number): number {
  if (!macSeconds) return 0;
  return (macSeconds - MAC_EPOCH_OFFSET) * 1000;
}
