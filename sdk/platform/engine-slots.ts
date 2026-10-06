// Which EngineSurface engines share the emscripten slot
// (./emscripten-slot.ts): the ones whose glue, canvas id or audio context
// collides with another classic-glue engine's. The surface claims the slot
// when its engine starts and releases it when the engine is disposed or its
// first load fails, so a program loading `doom://sp` can never run two such
// engines at once. Per KIND, never per app.

import { acquireSlot, releaseSlot } from "./emscripten-slot.ts";
import type { EngineSurfaceKind } from "./renderer/engine-surface-contract.ts";

/** Each engine kind's name as the user sees it, and whether it holds the slot. */
const ENGINES: Readonly<Record<EngineSurfaceKind, { label: string; slot: boolean }>> = {
  doom: { label: "DOOM", slot: true },
  classicube: { label: "ClassiCube", slot: true },
  tuxracer: { label: "Tux Racer", slot: false },
  gecko: { label: "Gecko", slot: false },
};

/** The display name of an engine kind ("DOOM", "Gecko"…). */
export function engineLabel(kind: EngineSurfaceKind): string {
  return ENGINES[kind].label;
}

/** The kind's engine holds the emscripten slot while it runs. */
export function holdsSlot(kind: EngineSurfaceKind): boolean {
  return ENGINES[kind].slot;
}

let claims = 0;

/** A claim on the slot; `release()` is idempotent. Kinds that share
 *  nothing get a claim that holds nothing. */
export interface EngineSlotClaim {
  release(): void;
}

/**
 * Claims the slot for an engine kind, synchronously (before the engine's
 * first await, so two near-simultaneous starts cannot both pass). Throws
 * EngineBusyError when another engine holds it.
 */
export function claimEngineSlot(kind: EngineSurfaceKind): EngineSlotClaim {
  const { label, slot } = ENGINES[kind];
  if (!slot) return { release() {} };
  // One id per claim: two surfaces of the same kind are two engines.
  const id = `engine-surface:${kind}:${++claims}`;
  acquireSlot(id, label);
  let held = true;
  return {
    release() {
      if (!held) return;
      held = false;
      releaseSlot(id);
    },
  };
}
