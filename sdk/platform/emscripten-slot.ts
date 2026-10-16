// Exclusive slot for classic-script SDL/emscripten engines.
//
// DOOM, ScummVM, and TIC-80 are all emscripten builds compiled as
// classic (non-module) scripts. Their glues land top-level vars —
// `findEventTarget`, `UTF8ToString`, `HEAPU8`, `Module`, `Browser`, …
// — directly on `window`. Running two engines concurrently causes the
// second boot to overwrite those globals; the first engine's live
// callbacks then call the wrong `findEventTarget` (the new engine's
// version), which reads from the wrong wasm heap and produces an empty
// selector string, crashing with:
//   Failed to execute 'querySelector': The provided selector is empty.
//
// The engines an app hosts itself (ScummVM, TIC-80, Machines' Basilisk II and
// Mini vMac) claim it through sdk/lib/emscripten.ts. An EngineSurface's
// engines run in workers of their own and share no globals, so they never do.
//
// Only one of these engines can run at a time, so the slot enforces
// mutual exclusion by REFUSING a second engine rather than evicting the
// first (which would leave a dead window behind). The whole point is
// that `acquireSlot` is SYNCHRONOUS and called at the app's launch entry
// — before any `await` — so two near-simultaneous launches can't both
// pass, and `acquireSlot` immediately reflects "an engine is starting"
// (the engine doesn't actually load its glue until several awaits later,
// so a deferred/read-only check would race the boot). On a busy slot it
// throws {@link EngineBusyError}; the app catches it and surfaces a
// "quit X first" message. `releaseSlot(id)` frees it once the engine is
// torn down (or its boot failed without ever running).

let holder: { id: string; label: string } | null = null;

export class EngineBusyError extends Error {
  holderLabel: string;

  /** @param {string} label human-readable name of the holding engine */
  constructor(label: string) {
    super(`${label} is already running`);
    this.name = "EngineBusyError";
    this.holderLabel = label;
  }
}

/**
 * Claim the emscripten global namespace for `id`. No-op if already ours
 * (re-launch of the running engine). Throws {@link EngineBusyError} if a
 * different engine holds the slot. Call this synchronously at the app's
 * boot entry, before any await.
 * @param {string} id
 * @param {string} label
 */
export function acquireSlot(id: string, label: string) {
  if (holder && holder.id !== id) throw new EngineBusyError(holder.label);
  holder = { id, label };
}

/**
 * Release the slot when the engine is torn down. No-op if `id` doesn't
 * currently hold it (safe to call on a boot-failure path that never
 * actually claimed).
 * @param {string} id
 */
export function releaseSlot(id: string) {
  if (holder?.id === id) holder = null;
}
