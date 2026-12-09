// Value-only, opt-in diagnostics. No native identity crosses this boundary.
import { readPersistentValue } from "./renderer/persistent-storage.ts";
import { storageHost, storageHostBound, type StorageHost } from "./storage-host.ts";

/** How long a debug flag's value is trusted before it is read again, ms. */
const FLAG_READ_MS = 1000;

let flags: {
  readonly host: StorageHost;
  readonly values: Map<string, { readonly value: string | null; readonly at: number }>;
  readonly stop: () => void;
} | null = null;

/** A persistent debug or kill switch's stored value. Hot paths check them on
 *  every frame or every queued patch, and a native host's storage read is a
 *  database transaction, so a value is kept for `FLAG_READ_MS` and dropped
 *  at once when this session writes the key. A switch flipped elsewhere (a
 *  browser console, another process) takes effect within a second. */
export function debugValue(key: string): string | null {
  if (!storageHostBound()) return null;
  const host = storageHost();
  if (flags?.host !== host) {
    flags?.stop();
    const values = new Map<string, { readonly value: string | null; readonly at: number }>();
    let stop = () => {};
    try {
      stop = host.onLocalChange((change) => {
        if (change.key === null) values.clear();
        else values.delete(change.key);
      });
    } catch {
      // A host that cannot report changes still gets the timed re-read.
    }
    flags = { host, values, stop };
  }
  const now = performance.now();
  const known = flags.values.get(key);
  if (known && now - known.at < FLAG_READ_MS) return known.value;
  const value = readPersistentValue(key);
  flags.values.set(key, { value, at: now });
  return value;
}

/** Whether the persistent debug `flag` is "1" (see `debugValue`). */
export function debugFlag(flag: string): boolean {
  return debugValue(flag) === "1";
}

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
  if (!debugFlag(flag) || active) return run();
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
  if (!debugFlag(flag)) return;
  console.log(`[${prefix}]`, performance.now().toFixed(1), ...values);
}
