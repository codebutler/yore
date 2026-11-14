import { defined } from "../invariants.ts";
/** The forms Wren entered, innermost last, with the block active at entry. */
export interface EnteredForms {
  enter(fid: string, block: number | null): void;
  leave(fid: string): void;
  current(running: readonly number[], ownerOf: (block: number) => string | null): string | null;
  interpretSettled(): void;
}

/** Match a form's Load/Unload to the block it ran in, rather than to the
 * outer block whose host call happened to be parked. */
export function createEnteredForms(onDrop?: (fid: string, block: number) => void): EnteredForms {
  const entries: { fid: string; block: number | null }[] = [];
  return {
    enter(fid, block) {
      entries.push({ fid, block });
    },
    leave(fid) {
      for (let i = entries.length - 1; i >= 0; i--)
        if (entries[i].fid === fid) {
          entries.splice(i);
          break;
        }
    },
    current(running, ownerOf) {
      const live = new Set(running);
      for (let i = entries.length - 1; i >= 0; i--)
        if (
          entries[i].block !== null &&
          !live.has(defined(entries[i].block, "entries[i].block must exist"))
        ) {
          const [dropped] = entries.splice(i, 1);
          onDrop?.(dropped.fid, defined(dropped.block, "dropped.block must exist"));
        }
      const inner = running.at(-1) ?? null;
      for (let i = entries.length - 1; i >= 0; i--)
        if (entries[i].block === inner) return entries[i].fid;
      return inner === null ? null : ownerOf(inner);
    },
    interpretSettled() {
      for (let i = entries.length - 1; i >= 0; i--)
        if (entries[i].block === null) entries.splice(i, 1);
    },
  };
}
