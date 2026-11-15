// Which handler block each of a program's open asks (a verb, an export) was
// fired into, so a block that fails rejects ITS ask with its own error —
// never another block's, and never "did not answer" for an error the block
// raised. Shared by the run (runtime.ts) and the test host
// (testing/program-host.ts). Pure: no VM, no DOM.
//
// One handler can be invoked recursively while an outer invocation waits.
// The bindings' run token identifies the ask; the callback id only identifies
// its handler. Successful early returns may answer later, so callers leave
// those asks pending until their answer or the program's idle/end policy.

import type { JsonValue } from "../../std/json-value.ts";
import type { PendingAsk } from "../../system/program/internal/program.ts";

/** The block the bindings fired last, and a serial that grows per fire
 *  (`HostBindings.lastFired`). */
export interface FiredBlock {
  readonly block: number;
  readonly serial: number;
  readonly run: number;
}

export interface AskLedger {
  /** Ask (through `start`) and note the block the ask was fired into, if
   *  `start` fired one. The ask's answer is returned unchanged. */
  track(start: () => PendingAsk): Promise<JsonValue>;
  /** This handler invocation settled: only the ask that invocation holds is over,
   *  rejected with `error` (the block's own) or, when it simply finished,
   *  "The app did not answer." An ask already answered is unaffected. */
  settled(run: number, error: string | null): void;
  /** How many asks are open per block (tests). */
  open(block: number): number;
}

export function createAskLedger(lastFired: () => FiredBlock | null): AskLedger {
  const byRun = new Map<number, { block: number; pending: PendingAsk }>();
  return {
    track(start) {
      const before = lastFired()?.serial ?? 0;
      const pending = start();
      const fired = lastFired();
      if (fired && fired.serial !== before) {
        byRun.set(fired.run, { block: fired.block, pending });
        const leave = () => {
          if (byRun.get(fired.run)?.pending === pending) byRun.delete(fired.run);
        };
        void pending.answer.then(leave, leave);
      }
      return pending.answer;
    },
    settled(run, error) {
      const entry = byRun.get(run);
      if (!entry) return;
      byRun.delete(run);
      entry.pending.abandon(new Error(error ?? "The app did not answer."));
    },
    open: (block) => [...byRun.values()].filter((entry) => entry.block === block).length,
  };
}
