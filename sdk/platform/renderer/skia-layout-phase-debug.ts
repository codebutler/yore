// Enable before reload: localStorage["yore.skia.layoutPhaseDebug"] = "1".
// yoreSkiaLayoutPhases.dump() reports per-root layout and observer time.
import { storageHost } from "../storage-host.ts";
import type { WidgetId } from "./types.ts";

type Phase = "engine" | "sizes" | "visibility";
type Counts = Record<Phase, { calls: number; ms: number }>;
const records = new Map<WidgetId, Counts>();
let enabled: boolean | undefined;
let legacyVisibility = false;

export function layoutPhaseDebugEnabled(): boolean {
  if (enabled !== undefined) return enabled;
  try {
    enabled = storageHost().local.get("yore.skia.layoutPhaseDebug") === "1";
  } catch {
    enabled = false;
  }
  if (enabled)
    (globalThis as { yoreSkiaLayoutPhases?: unknown }).yoreSkiaLayoutPhases = {
      reset: () => {
        records.clear();
      },
      legacyVisibility: (value: boolean) => {
        legacyVisibility = value;
      },
      dump: () => {
        const rows = [...records].map(([root, phases]) => ({ root, ...phases }));
        console.info("[skia-layout-phase]", rows);
        return rows;
      },
    };
  return enabled;
}

/** Diagnostic A/B: walk every visibility observer as before. */
export function legacyVisibilityWalk(): boolean {
  return layoutPhaseDebugEnabled() && legacyVisibility;
}

export function noteLayoutPhase(root: WidgetId, phase: Phase, ms: number): void {
  let counts = records.get(root);
  if (!counts) {
    counts = {
      engine: { calls: 0, ms: 0 },
      sizes: { calls: 0, ms: 0 },
      visibility: { calls: 0, ms: 0 },
    };
    records.set(root, counts);
  }
  counts[phase].calls++;
  counts[phase].ms += ms;
}
