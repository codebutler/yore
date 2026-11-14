// Which handler block each of a program's open asks (a verb, an export) was
// fired into, so a block that fails rejects ITS ask with its own error —
// never another block's, and never "did not answer" for an error the block
// raised. Shared by the run (runtime.ts) and the test host
// (testing/program-host.ts). Pure: no VM, no DOM.
//
// A block's call settles in one of three ways the bindings report
// (`onBlockSettled`): a queued call that finished (`failed` its id or null),
// a block run early inside a host call the VM was parked in that FAILED
// (`early`, `failed` its id), or not at all — a successful early block is
// not reported. So an ask leaves the ledger when its answer settles, too:
// an early answer cannot leave a stale entry for the block's next call to
// consume in place of its own.

import type { JsonValue } from "../../std/json-value.ts";
import type { PendingAsk } from "../../system/program/internal/program.ts";

/** The block the bindings fired last, and a serial that grows per fire
 *  (`HostBindings.lastFired`). */
export interface FiredBlock {
  readonly block: number;
  readonly serial: number;
}

export interface AskLedger {
  /** Ask (through `start`) and note the block the ask was fired into, if
   *  `start` fired one. The ask's answer is returned unchanged. */
  track(start: () => PendingAsk): Promise<JsonValue>;
  /** A handler block's call settled: the oldest ask it still holds is over,
   *  rejected with `error` (the block's own) or, when it simply finished,
   *  "The app did not answer." An ask already answered is unaffected. */
  settled(block: number, error: string | null): void;
  /** How many asks are open per block (tests). */
  open(block: number): number;
}

export function createAskLedger(lastFired: () => FiredBlock | null): AskLedger {
  const byBlock = new Map<number, PendingAsk[]>();
  const drop = (block: number, pending: PendingAsk) => {
    const list = byBlock.get(block);
    if (!list) return;
    const at = list.indexOf(pending);
    if (at < 0) return;
    list.splice(at, 1);
    if (!list.length) byBlock.delete(block);
  };
  return {
    track(start) {
      const before = lastFired()?.serial ?? 0;
      const pending = start();
      const fired = lastFired();
      if (fired && fired.serial !== before) {
        const list = byBlock.get(fired.block) ?? [];
        list.push(pending);
        byBlock.set(fired.block, list);
        const leave = () => {
          drop(fired.block, pending);
        };
        void pending.answer.then(leave, leave);
      }
      return pending.answer;
    },
    settled(block, error) {
      const pending = byBlock.get(block)?.[0];
      if (!pending) return;
      drop(block, pending);
      pending.abandon(new Error(error ?? "The app did not answer."));
    },
    open: (block) => byBlock.get(block)?.length ?? 0,
  };
}
