import type { createGuestMain as guestMainFactory } from "./guest-main.ts";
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
  onmessage: ((e: MessageEvent<unknown>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  postMessage(msg: { type: "fatal"; message: string }): unknown;
  readonly location?: unknown;
}

const rawScope: unknown = self;
if (
  rawScope === null ||
  typeof rawScope !== "object" ||
  !("postMessage" in rawScope) ||
  typeof rawScope.postMessage !== "function"
) {
  throw new TypeError("Wine bootstrap requires a dedicated worker message transport");
}
// The entry script runs in the native worker. Only its verified transport and
// the event slots assigned below are part of this private bootstrap ABI.
const scope = rawScope as WorkerScope;

let handler: ((data: unknown) => void) | null = null;
const queue: unknown[] = [];

scope.onmessage = (e: MessageEvent<unknown>) => {
  if (handler) handler(e.data);
  else queue.push(e.data);
};

// A script-level error before/outside the handler (importScripts failure,
// a stray throw in a vendored classic script) surfaces as a boot failure
// instead of a silently dead worker.
scope.onerror = (e: ErrorEvent) => {
  try {
    const message: unknown = e.message || e;
    scope.postMessage({ type: "fatal", message: String(message) });
  } catch {
    /* worker already torn down */
  }
};

// Bun workers do not expose WorkerGlobalScope.location. Their entrypoint is
// available as Bun.main; keep the classic browser script free of import.meta
// so it can still be parsed before the dynamic import below.
const bun: unknown = Reflect.get(globalThis, "Bun");
const rawMain =
  bun !== null && (typeof bun === "object" || typeof bun === "function") && "main" in bun
    ? bun.main
    : undefined;
const nativeMain = typeof rawMain === "string" ? rawMain : undefined;
const location = scope.location;
const rawHref =
  location !== null && typeof location === "object" && "href" in location
    ? location.href
    : undefined;
const href = typeof rawHref === "string" ? rawHref : undefined;
const workerBase = href ?? (nativeMain ? new URL("file://" + nativeMain).href : null);
if (!workerBase) throw new Error("Wine worker has no script URL");

import(new URL("./guest-main.ts", workerBase).href)
  .then((namespace: unknown) => {
    if (
      namespace === null ||
      typeof namespace !== "object" ||
      !("createGuestMain" in namespace) ||
      typeof namespace.createGuestMain !== "function"
    ) {
      throw new TypeError("Missing createGuestMain worker entry point");
    }
    const createGuestMain = namespace.createGuestMain as typeof guestMainFactory;
    const h = createGuestMain(scope);
    handler = h;
    for (const d of queue.splice(0)) h(d);
  })
  .catch((err: unknown) =>
    scope.postMessage({
      type: "fatal",
      message: err instanceof Error ? err.message : String(err),
    }),
  );
