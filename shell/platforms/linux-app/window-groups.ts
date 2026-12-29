// The windows that belong together (Amp's): a program here cannot place its
// own, nor learn where they lie. It tells the desktop how they dock, which does
// so, and hears back which of their edges it is not to draw.

import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { text } from "../../../sdk/platform/native/linux/dbus/objects.ts";
import {
  askDesktop,
  DESKTOP_BUS,
  DESKTOP_PATH,
} from "../../../sdk/platform/native/linux/desktop-bus.ts";
import { coveredSide } from "../../../sdk/platform/window-group.ts";
import type { Window } from "../../../sdk/gui/toolkit.ts";
import { on as busOn } from "../../../sdk/system/bus.ts";
import { coverEdgeAsDocked, windowGroupPlace } from "../../../sdk/system/windows/cluster.ts";
import {
  listSemanticWindows,
  TOPIC_WINDOWS_CHANGED,
} from "../../../sdk/system/windows/internal/index.ts";

export function groupWindows(bus: () => Promise<DBusConnection>): () => void {
  const told = new Map<Window, string>();
  let hearing: Promise<() => void> | null = null;
  const hear = () =>
    (hearing ??= bus().then((made) =>
      made.subscribe(
        {
          sender: DESKTOP_BUS,
          path: DESKTOP_PATH,
          interface: DESKTOP_BUS,
          member: "EdgeCovered",
        },
        ({ body = [] }) => {
          const [pid, title, side] = body;
          if (pid !== process.pid) return;
          for (const [win, as] of told)
            if (as === text(title)) coverEdgeAsDocked(win, coveredSide(text(side)));
        },
      ),
    ));
  const unhear = busOn(TOPIC_WINDOWS_CHANGED, () => {
    const windows = listSemanticWindows();
    for (const win of told.keys()) if (!windows.includes(win)) told.delete(win);
    for (const win of windows) {
      if (told.has(win)) continue;
      const place = windowGroupPlace(win);
      if (!place) continue;
      const title = win.label();
      told.set(win, title);
      const { name, group, lead, dockTo, side, align, fitHeight, fitWidth } = place;
      hear()
        .then(bus)
        .then((made) =>
          askDesktop(made, "GroupWindow", "sssbsssbb", [
            title,
            name,
            group,
            lead,
            dockTo ?? "",
            side,
            align,
            fitHeight,
            fitWidth,
          ]),
        )
        // On another desktop its windows lie where that puts them.
        .catch(() => {
          coverEdgeAsDocked(win, null);
        });
    }
  });
  return () => {
    unhear();
    void hearing?.then(
      (stop) => {
        stop();
      },
      () => {},
    );
  };
}
