// An icon the desktop itself keeps in the tray: there while it has something
// to say.
import {
  putIcon,
  removeIcon,
  type TrayIconState,
} from "../../../sdk/system/tray/internal/model.ts";
import { effect, untrack } from "../../../sdk/std/signal.ts";

export type TrayLook = Omit<TrayIconState, "id">;

/** Shows what `look` answers, and shows it anew whenever a signal it read
 *  changes; nothing while that is null. Until `ended` aborts. */
export function keepTrayIcon(id: string, ended: AbortSignal, look: () => TrayLook | null): void {
  const stop = effect(() => {
    const now = look();
    untrack(() => {
      if (now) putIcon({ id, ...now });
      else removeIcon(id);
    });
  });
  ended.addEventListener(
    "abort",
    () => {
      stop();
      removeIcon(id);
    },
    { once: true },
  );
}
