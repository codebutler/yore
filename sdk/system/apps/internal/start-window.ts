// The window an app is being started from (a Filer folder), while it starts. A
// question about the start (scripting/internal/script-run.ts) is asked far from
// whoever began it, where the program's text is read, and is a sheet on this
// window. A start with no window of its own (the desktop, the Start menu, a
// link) has none.
import type { DialogParent } from "../../dialog.ts";

type StartWindow = NonNullable<DialogParent>;
const starting = new Map<string, StartWindow>();

/** `start`, begun for app `id` in `win`. */
export async function startFrom<T>(
  win: DialogParent,
  id: string,
  start: () => T | Promise<T>,
): Promise<T> {
  if (!win) return start();
  starting.set(id, win);
  try {
    return await start();
  } finally {
    // Unless it was started again meanwhile, from another window.
    if (starting.get(id) === win) starting.delete(id);
  }
}

/** The window app `id` is being started from; null when there is none. */
export function startWindow(id: string): DialogParent {
  return starting.get(id) ?? null;
}
