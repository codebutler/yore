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

import type { OwnedHostWorker } from "../../../platform/host-worker.ts";
import { hostWorkerEvents } from "../../../platform/host-worker-events.ts";
import { magicWorkers } from "./magic-worker-factory.ts";
import {
  MAGIC_MAX_BATCH,
  SNIFF_HEAD_BYTES,
  type MagicRequest,
  type MagicReply,
  type SniffResult,
} from "./magic-contract.ts";

// Keep native String coercion for host failures, including arbitrary thrown values.
function magicFailureText(error: unknown): string {
  // oxlint-disable-next-line typescript/no-base-to-string
  return String(error || "magic worker error");
}

type MagicOwner = OwnedHostWorker<MagicRequest, MagicReply>;
interface RunningWorker {
  readonly owned: MagicOwner;
  removeEvents: () => void;
}

/** One desktop generation. Disposal drains accepted work, then awaits every
 * owned thread, including crashed workers replaced earlier in the session. */
export function createMagicSniffer(spawn: () => MagicOwner = () => magicWorkers.create()) {
  let worker: RunningWorker | null = null;
  let nextId = 1;
  const pending = new Map<
    number,
    {
      resolve: (results: readonly (SniffResult | null)[]) => void;
      reject: (error: unknown) => void;
    }
  >();
  const queue: {
    bytes: Uint8Array<ArrayBuffer>;
    resolve: (result: SniffResult | null) => void;
    reject: (error: unknown) => void;
  }[] = [];
  let flushScheduled = false;
  const requests = new Set<Promise<SniffResult | null>>();
  const retiring = new Set<Promise<void>>();
  const retirementFailures: unknown[] = [];
  let closing: Promise<void> | null = null;

  function retire(): void {
    const previous = worker;
    if (!previous) return;
    worker = null;
    previous.removeEvents();
    let retirement: Promise<void>;
    try {
      retirement = previous.owned.dispose();
    } catch (error) {
      // Preserve an opaque disposal failure for the owning session barrier.
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors
      retirement = Promise.reject(error);
    }
    retiring.add(retirement);
    void retirement.then(
      () => {
        retiring.delete(retirement);
      },
      (error: unknown) => {
        retirementFailures.push(error);
        retiring.delete(retirement);
      },
    );
  }

  function dispose(): Promise<void> {
    return (closing ??= Promise.resolve().then(async () => {
      await Promise.allSettled(requests);
      retire();
      await Promise.allSettled(retiring);
      if (retirementFailures.length === 1) throw retirementFailures[0];
      if (retirementFailures.length)
        throw new AggregateError(retirementFailures, "File sniffer worker retirement failed");
    }));
  }

  function getWorker(): MagicOwner {
    if (!worker) {
      const running: RunningWorker = { owned: spawn(), removeEvents: () => {} };
      worker = running;
      let registrationFailure: unknown;
      try {
        running.removeEvents = hostWorkerEvents(
          running.owned,
          (reply) => {
            if (worker !== running) return;
            const request = pending.get(reply.id);
            if (!request) return;
            pending.delete(reply.id);
            if ("error" in reply) request.reject(new Error(reply.error));
            else request.resolve(reply.results);
          },
          (error) => {
            if (worker !== running) return;
            const failure = error instanceof Error ? error : new Error(magicFailureText(error));
            registrationFailure = failure;
            for (const request of pending.values()) request.reject(failure);
            pending.clear();
            // Replacement stays lazy and may start while this exact old thread
            // exits. Its retirement remains owned by the session above.
            retire();
          },
        );
        // A host may report failure while subscribing. Retire already cleared
        // the active handle; detach the subscriptions returned afterward too.
        if (worker !== running) {
          running.removeEvents();
          throw registrationFailure;
        }
      } catch (error) {
        retire();
        throw error;
      }
    }
    return worker.owned;
  }

  function flush(): void {
    flushScheduled = false;
    while (queue.length) {
      const batch = queue.splice(0, MAGIC_MAX_BATCH);
      const id = nextId++;
      // Only the freshly copied heads cross by transfer. Never detach input
      // owned by the caller, including subviews or shared-buffer inputs.
      const buffers = batch.map((request) => request.bytes.buffer);
      new Promise<readonly (SniffResult | null)[]>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        try {
          getWorker().worker.postMessage({ id, buffers } satisfies MagicRequest, buffers);
        } catch (error) {
          pending.delete(id);
          // Preserve the original postMessage transport failure.
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors
          reject(error);
        }
      }).then(
        (results) => {
          batch.forEach((r, i) => {
            r.resolve(results[i] ?? null);
          });
        },
        (err: unknown) => {
          batch.forEach((r) => {
            r.reject(err);
          });
        },
      );
    }
  }

  async function sniff(bytes: Uint8Array | null | undefined): Promise<SniffResult | null> {
    if (closing) throw new Error("File sniffer session has ended");
    if (!bytes || bytes.byteLength === 0) return null;
    const head = bytes.slice(0, Math.min(bytes.byteLength, SNIFF_HEAD_BYTES));
    const request = new Promise<SniffResult | null>((resolve, reject) => {
      queue.push({ bytes: head, resolve, reject });
      if (!flushScheduled) {
        flushScheduled = true;
        setTimeout(flush, 0);
      }
    });
    requests.add(request);
    void request.then(
      () => requests.delete(request),
      () => requests.delete(request),
    );
    return request;
  }

  return {
    sniff,
    dispose,
    get closing() {
      return closing !== null;
    },
  };
}
let current = createMagicSniffer();

/** Acquire the shared service for one desktop lifetime. */
export function beginMagicSnifferSession(): () => Promise<void> {
  if (current.closing) current = createMagicSniffer();
  const owned = current;
  return () => owned.dispose();
}

export function sniffMagic(bytes: Uint8Array | null | undefined): Promise<SniffResult | null> {
  return current.sniff(bytes);
}
