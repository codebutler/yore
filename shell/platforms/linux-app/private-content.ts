// What this program shows that nobody else is to see, told to the desktop: it
// keeps whoever looks from another computer out for as long. A crash writes none
// of it to the disk either, from then on.
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { keepOutOfDumps } from "../../../sdk/platform/native/linux/core-dumps.ts";
import {
  askDesktop,
  DESKTOP_BUS,
  DESKTOP_PATH,
} from "../../../sdk/platform/native/linux/desktop-bus.ts";
import type { PrivateContentHost } from "../../../sdk/platform/private-content.ts";

export function linuxPrivateContent(
  bus: () => Promise<Pick<DBusConnection, "call" | "subscribe" | "name">>,
): PrivateContentHost {
  const kept = new Set<{ readonly cancel: (() => void) | undefined }>();
  let hearing: Promise<unknown> | null = null;
  let said = "";
  /** One after the other, or the last would not be the one that holds. */
  let told: Promise<unknown> = Promise.resolve();
  const tell = () => {
    const cancels = [...kept].every(({ cancel }) => cancel);
    const now = `${String(kept.size > 0)} ${String(cancels)}`;
    if (now === said) return;
    said = now;
    const on = kept.size > 0;
    hearing ??= bus().then((made) =>
      made.subscribe(
        {
          sender: DESKTOP_BUS,
          path: DESKTOP_PATH,
          interface: DESKTOP_BUS,
          member: "PrivateCancelled",
        },
        ({ body }) => {
          if (body?.[0] !== made.name) return;
          for (const { cancel } of Array.from(kept)) cancel?.();
        },
      ),
    );
    told = Promise.all([bus(), told, hearing])
      .then(([made]) => askDesktop(made as DBusConnection, "KeepPrivate", "bb", [on, cancels]))
      // Another desktop does not know of it, and lets nobody look.
      .catch(() => false);
  };
  return {
    keep(cancel) {
      keepOutOfDumps();
      const mine = { cancel };
      kept.add(mine);
      tell();
      return () => {
        if (kept.delete(mine)) tell();
      };
    },
  };
}
