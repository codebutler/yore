// Whether this platform keeps shared folders in step: takes up every share
// again when it starts and follows it (`bootstrap.ts`). The platform's root
// declares it (shell/platforms/seams.ts); where it does not, a joined share
// is filled while the program that joined it runs, and no longer.

export interface ShareKeeping {
  /** Shares go on arriving after the program that joined them has ended. */
  readonly keeps: boolean;
}

let bound: ShareKeeping | null = null;

export function bindShareKeeping(keeping: ShareKeeping): () => void {
  if (bound) throw new Error("Whether shares are kept is already bound");
  bound = keeping;
  return () => {
    if (bound === keeping) bound = null;
  };
}

export function sharesAreKept(): boolean {
  if (!bound) throw new Error("Whether shares are kept is not bound by this host");
  return bound.keeps;
}
