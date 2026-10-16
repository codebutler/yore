// guest-worker.js — bootstrap for the Wine guest worker (issue #594).
//
// This is a CLASSIC worker on purpose: the
// vendored wine-assembly runtime is a set of classic scripts (top-level vars +
// `window.*` registrations) that only importScripts() can load, and
// importScripts doesn't exist in module workers. The engine itself lives in
// guest-main.ts — dedicated-worker fetches go through the page's service
// worker, so the dynamic import() below gets the .ts transpiled on the fly
// exactly like page code does. Messages that arrive while guest-main.ts is
// still loading (the shell posts "boot" immediately after new Worker()) are
// buffered and replayed in order once the handler exists.
// This file has no top-level import/export declarations, so without this
// TypeScript treats it as a global script rather than a module, whose
// top-level declarations collide with any other global script's. `export type {}`
// forces module scope for tsc; sucrase strips it
// to nothing at runtime (type-only export), so the emitted classic-worker
// script is unaffected.
export type {};

// Compiled under the root tsconfig's `dom` lib (alongside every other project
// .ts), where `self` resolves as `Window` and has no `importScripts` — the
// structural slice this file drives at runtime as a classic dedicated
// worker (same reasoning/shape as guest-main.ts's own `WorkerScope` cast).
interface WorkerScope {
  onmessage: ((e: MessageEvent) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  postMessage(msg: { type: "fatal"; message: string }): void;
  location: { href: string };
}

const scope = self as unknown as WorkerScope;

let handler: ((data: unknown) => void) | null = null;
const queue: unknown[] = [];

scope.onmessage = (e: MessageEvent) => {
  if (handler) handler(e.data);
  else queue.push(e.data);
};

// A script-level error before/outside the handler (importScripts failure,
// a stray throw in a vendored classic script) surfaces as a boot failure
// instead of a silently dead worker.
scope.onerror = (e: ErrorEvent) => {
  try {
    scope.postMessage({ type: "fatal", message: String(e.message || e) });
  } catch {
    /* worker already torn down */
  }
};

// Bun workers do not expose WorkerGlobalScope.location. Their entrypoint is
// available as Bun.main; keep the classic browser script free of import.meta
// so it can still be parsed before the dynamic import below.
const nativeMain = (globalThis as unknown as { Bun?: { main?: string } }).Bun?.main;
const workerBase =
  scope.location?.href ?? (nativeMain ? new URL("file://" + nativeMain).href : null);
if (!workerBase) throw new Error("Wine worker has no script URL");

import(new URL("./guest-main.ts", workerBase).href)
  .then((mod) => {
    const h = mod.createGuestMain(scope);
    handler = h;
    for (const d of queue.splice(0)) h(d);
  })
  .catch((err: unknown) =>
    scope.postMessage({
      type: "fatal",
      message: err instanceof Error ? err.message : String(err),
    }),
  );
