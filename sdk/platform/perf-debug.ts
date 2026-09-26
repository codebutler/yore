// Value-only, opt-in diagnostics. No native identity crosses this boundary.
import { readPersistentValue } from "./renderer/persistent-storage.ts";

type Phase = { calls: number; ms: number };
let active: Map<string, Phase> | null = null;

export function perfPhase<T>(name: string, run: () => T): T {
  const phases = active;
  if (!phases) return run();
  const start = performance.now();
  try {
    return run();
  } finally {
    const phase = phases.get(name) ?? { calls: 0, ms: 0 };
    phase.calls++;
    phase.ms += performance.now() - start;
    phases.set(name, phase);
  }
}

function dbg(prefix: string, phases: Map<string, Phase>): void {
  console.log(`[${prefix}]`, JSON.stringify(Object.fromEntries(phases)));
}

/** The optional settle probe runs only with the persistent flag enabled. */
export function perfTrace<T>(flag: string, prefix: string, run: () => T, settle: () => void): T {
  if (readPersistentValue(flag) !== "1" || active) return run();
  const phases = new Map<string, Phase>();
  active = phases;
  try {
    return perfPhase("total", () => {
      const result = perfPhase("reactive", run);
      settle();
      return result;
    });
  } finally {
    active = null;
    dbg(prefix, phases);
  }
}

/** A timestamped diagnostic line, printed only while the persistent `flag` is
 *  "1" (`localStorage["<flag>"]="1"` in a browser session). Values only. */
export function flagLog(flag: string, prefix: string, ...values: unknown[]): void {
  if (readPersistentValue(flag) !== "1") return;
  console.log(`[${prefix}]`, performance.now().toFixed(1), ...values);
}
