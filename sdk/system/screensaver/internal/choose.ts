// Which saver plays when nobody asked for one by name (idle, Lock Screen). A
// saver made from a file may have a question to ask first (may it run?). It
// would be asked behind the saver, or of nobody, so such a one is passed over
// for another. Pure; policy.ts supplies the savers.

/** Whether a saver may play now: absent for one with nothing to ask. */
export type SaverMayStart = ((ask: boolean) => Promise<boolean>) | undefined;

export function shuffled<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const [a, b] = [out[i] as T, out[j] as T];
    out[i] = b;
    out[j] = a;
  }
  return out;
}

/** Plays the first of `ids` that may play without a question. One with
 *  nothing to ask plays before this returns; `wanted` is asked again after
 *  each wait (the user may be back). */
export function playFirst(
  ids: readonly string[],
  mayStart: (id: string) => SaverMayStart,
  wanted: () => boolean,
  play: (id: string) => void,
): void {
  const [id, ...rest] = ids;
  if (id === undefined) return;
  const may = mayStart(id);
  if (!may) {
    play(id);
    return;
  }
  void may(false)
    .catch(() => false)
    .then((yes) => {
      if (!wanted()) return;
      if (yes) play(id);
      else playFirst(rest, mayStart, wanted, play);
    });
}
