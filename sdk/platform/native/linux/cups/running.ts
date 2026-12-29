// Whether CUPS runs, as systemd keeps it: it is started by the first who
// prints and ends when it has nothing to do, and watching it must do neither.
import type { DBusConnection } from "../dbus/connection.ts";
import { readProperties, text } from "../dbus/objects.ts";

const SYSTEMD = "org.freedesktop.systemd1";

/** Tells `runs` now and at each change, until the returned function runs. */
export async function followCups(
  bus: DBusConnection,
  runs: (on: boolean) => void,
): Promise<() => void> {
  const manager = (member: string, signature = "", body: readonly string[] = []) =>
    bus.call({
      destination: SYSTEMD,
      path: "/org/freedesktop/systemd1",
      interface: `${SYSTEMD}.Manager`,
      member,
      signature,
      body,
    });
  // Changes are told only while somebody has asked for them.
  await manager("Subscribe");
  const path = text((await manager("LoadUnit", "s", ["cups.service"]))[0]);
  const read = async () => {
    const { ActiveState: state } = await readProperties(bus, SYSTEMD, path, `${SYSTEMD}.Unit`);
    if (!isOver.signal.aborted) runs(state === "active" || state === "reloading");
  };
  const isOver = new AbortController();
  const stop = bus.subscribe(
    { sender: SYSTEMD, path, interface: "org.freedesktop.DBus.Properties" },
    () => {
      read().catch(() => {});
    },
  );
  await read();
  return () => {
    isOver.abort();
    stop();
  };
}
