// A bus a service opens with its first question, and keeps.
import {
  connectDBus,
  openBus,
  type DBusConnection,
} from "../../../../sdk/platform/native/linux/dbus/connection.ts";

export interface LazyBus {
  /** The one connection; asked again after one that failed. */
  open(): Promise<DBusConnection>;
  close(): void;
}

export function lazyBus(address: () => string, connect = connectDBus): LazyBus {
  let bus: Promise<DBusConnection> | null = null;
  return {
    open() {
      if (bus) return bus;
      const opened = openBus(address, connect);
      bus = opened;
      opened.catch(() => {
        if (bus === opened) bus = null;
      });
      return opened;
    },
    close() {
      bus?.then(
        (made) => {
          made.close();
        },
        () => {},
      );
      bus = null;
    },
  };
}
