// How large a menu may be. A program here learns neither where its windows are
// nor what the taskbar covers: the desktop moves a menu to where there is room,
// and one that is longer than that has to scroll.

import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import {
  DESKTOP_BUS,
  DESKTOP_PATH,
  popupRoom,
  type PopupRoom,
} from "../../../sdk/platform/native/linux/desktop-bus.ts";
import { on as busOn } from "../../../sdk/system/bus.ts";
import { TOPIC_WINDOWS_CHANGED } from "../../../sdk/system/windows/internal/index.ts";

/** Tells `known` the room, from the app's first window on. Another desktop does
 *  not answer, and nothing is told. */
export function followPopupRoom(
  bus: () => Promise<DBusConnection>,
  known: (room: PopupRoom) => void,
): () => void {
  let stop: (() => void) | null = null;
  let ended = false;
  const ask = (made: DBusConnection) => {
    popupRoom(made).then(
      (room) => {
        if (!ended && room.width > 0 && room.height > 0) known(room);
      },
      () => {},
    );
  };
  const unhear = busOn(TOPIC_WINDOWS_CHANGED, () => {
    unhear();
    bus().then(
      (made) => {
        if (ended) return;
        stop = made.subscribe(
          {
            sender: DESKTOP_BUS,
            path: DESKTOP_PATH,
            interface: DESKTOP_BUS,
            member: "RoomChanged",
          },
          () => {
            ask(made);
          },
        );
        ask(made);
      },
      () => {},
    );
  });
  return () => {
    ended = true;
    unhear();
    stop?.();
  };
}
