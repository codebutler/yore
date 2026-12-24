// The screen reader: Orca, a service of the user's systemd, which runs while
// the user has it on (`sdk/system/screen-reader.ts`). It asks the accessibility
// bus to have every program say what is in its windows; when it goes, they are
// told that nobody reads them any more.
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { DBusError } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { writeProperty } from "../../../sdk/platform/native/linux/dbus/objects.ts";
import { Variant } from "../../../sdk/platform/native/linux/dbus/wire.ts";
import { NO_SUCH_UNIT, systemd } from "../../../sdk/platform/native/linux/systemd.ts";
import { errorText } from "../../../sdk/std/errors.ts";
import {
  onScreenReaderChange,
  screenReaderOn,
  setScreenReader,
} from "../../../sdk/system/screen-reader.ts";
import type { KeyMonitor } from "./key-monitor.ts";

const ORCA = "orca.service";

export interface ScreenReaderOptions {
  readonly keys: Pick<KeyMonitor, "serve" | "changed">;
  /** Resolves when the user's services know which display is theirs. */
  readonly ready: Promise<void>;
  /** It cannot be had: it is not installed, or did not start. */
  readonly failed: (why: "missing" | { readonly error: string }) => void;
}

/** Returns the stop. That leaves a running one, which the desktop that starts
 *  next starts anew: its keys were this one's to give. */
export async function runScreenReader(
  bus: DBusConnection,
  { keys, ready, failed }: ScreenReaderOptions,
): Promise<() => void> {
  const stopKeys = await keys.serve(bus);
  let runs = false;
  let ended = false;
  /** As it is now, for who has looked before a wait. */
  const hasEnded = () => ended;
  const follow = async () => {
    const on = screenReaderOn();
    if (ended || on === runs) return;
    try {
      await systemd(bus, on ? "RestartUnit" : "StopUnit", "ss", [ORCA, "replace"]);
      runs = on;
      if (!on)
        await writeProperty(
          bus,
          "org.a11y.Bus",
          "/org/a11y/bus",
          "org.a11y.Status",
          "IsEnabled",
          new Variant("b", false),
        );
    } catch (error) {
      if (!on || hasEnded()) {
        console.warn("[linux-desktop] the screen reader:", String(error));
        return;
      }
      setScreenReader(false);
      failed(
        error instanceof DBusError && error.code === NO_SUCH_UNIT
          ? "missing"
          : { error: errorText(error) },
      );
    }
  };
  let last = ready;
  const changed = () => {
    keys.changed();
    last = last.then(follow);
  };
  const unfollow = onScreenReaderChange(changed);
  changed();
  return () => {
    ended = true;
    unfollow();
    stopKeys();
  };
}
