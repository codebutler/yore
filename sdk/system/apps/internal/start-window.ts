// The window an app is being started from (a Filer folder), while it starts. A
// question about the start (scripting/internal/script-run.ts) is asked far from
// whoever began it, where the program's text is read, and is a sheet on this
// window. A start with no window of its own (the desktop, the Start menu, a
// link) has none.
import type { DialogParent } from "../../dialog.ts";

type StartWindow = NonNullable<DialogParent>;
const starting = new Map<string, { readonly win: StartWindow }>();

/** `start`, begun for app `id` in `win`. */
export async function startFrom<T>(
  win: DialogParent,
  id: string,
  start: () => T | Promise<T>,
): Promise<T> {
  if (!win) return start();
  const noted = { win };
  starting.set(id, noted);
  try {
    return await start();
  } finally {
    // Unless it was started again meanwhile.
    if (starting.get(id) === noted) starting.delete(id);
  }
}

/** The window app `id` is being started from; null when there is none. */
export function startWindow(id: string): DialogParent {
  return starting.get(id)?.win ?? null;
}

/** App `id` is quitting, so a start still under way (a script's lasts until
 *  its own code has run) is over: the next one may come from elsewhere. */
export function forgetStart(id: string): void {
  starting.delete(id);
}
