// Hears of what other programs do to the file that a window shows. One that
// goes on changing it (a log) is heard once a second, not once a change.
import type { FileBase, statById, watch } from "../../files.ts";
import type { DocWin } from "../model.ts";

/** So long the file has to be left alone first, … */
const RESTS_MS = 300;
/** … and so long goes by between one time and the next. */
const EVERY_MS = 1000;

/** Calls `changed` when the file `id` may be another than it was, until the
 *  window closes; `look` says how it is then. */
export function watchFile(
  win: Pick<DocWin, "own">,
  id: string,
  changed: (look: () => Promise<FileBase | null>) => Promise<void>,
  files: { readonly statById: typeof statById; readonly watch: typeof watch },
): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let last = -Infinity;
  let isTelling = false;
  let isLate = false;
  let isOver = false;

  function soon(): void {
    if (isOver || timer !== null) return;
    if (isTelling) {
      isLate = true;
      return;
    }
    const wait = Math.max(RESTS_MS, last + EVERY_MS - performance.now());
    timer = setTimeout(() => void tell(), wait);
  }

  async function tell(): Promise<void> {
    timer = null;
    isTelling = true;
    last = performance.now();
    try {
      await changed(() => files.statById(id));
    } catch (error) {
      console.warn("[document] the file as it is now is not shown:", error);
    }
    isTelling = false;
    if (!isLate) return;
    isLate = false;
    soon();
  }

  const watching = files.watch("/", (event) => {
    if (event.kind === "lost" || (event.id === id && !event.kind && !event.bookkeeping)) soon();
  });
  win.own(() => {
    isOver = true;
    if (timer !== null) clearTimeout(timer);
    watching.cancel();
  });
}
