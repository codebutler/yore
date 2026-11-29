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
        if (defined(entries[i], "entered form").fid === fid) {
          entries.splice(i);
          break;
        }
    },
    current(running, ownerOf) {
      const live = new Set(running);
      for (let i = entries.length - 1; i >= 0; i--)
        if (
          defined(entries[i], "entered form").block !== null &&
          !live.has(
            defined(defined(entries[i], "entered form").block, "entered form block must exist"),
          )
        ) {
          const dropped = defined(entries.splice(i, 1)[0], "dropped form");
          onDrop?.(dropped.fid, defined(dropped.block, "dropped.block must exist"));
        }
      const inner = running.at(-1) ?? null;
      for (let i = entries.length - 1; i >= 0; i--)
        if (defined(entries[i], "entered form").block === inner)
          return defined(entries[i], "entered form").fid;
      return inner === null ? null : ownerOf(inner);
    },
    interpretSettled() {
      for (let i = entries.length - 1; i >= 0; i--)
        if (defined(entries[i], "entered form").block === null) entries.splice(i, 1);
    },
  };
}
