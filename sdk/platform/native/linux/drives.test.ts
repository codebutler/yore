import { expect, test } from "bun:test";
import type { DBusConnection } from "./dbus/connection.ts";
import type { DBusValue } from "./dbus/wire.ts";
import { openDrives } from "./drives.ts";

const UD = "org.freedesktop.UDisks2";
const bytes = (value: string) => new TextEncoder().encode(`${value}\0`);

const until = async (done: () => boolean) => {
  for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(5);
  expect(done()).toBe(true);
};

/** UDisks2 with the sticks in `plugged`, by device. */
function udisks(plugged: Map<string, string | null>) {
  const heard = new Set<(message: object) => void>();
  const mounts: string[] = [];
  const changed = () => {
    for (const each of heard) each({});
  };
  const bus = {
    subscribe(_match: unknown, listener: (message: object) => void) {
      heard.add(listener);
      return () => heard.delete(listener);
    },
    call({ path, member }: { path: string; member: string }): Promise<DBusValue[]> {
      if (member === "GetManagedObjects")
        return Promise.resolve([
          new Map(
            [...plugged].map(([device, folder]) => [
              `/${device}`,
              new Map<string, DBusValue>([
                [
                  `${UD}.Block`,
                  new Map<string, DBusValue>([
                    ["HintSystem", false],
                    ["Device", bytes(`/dev/${device}`)],
                  ]),
                ],
                [`${UD}.Filesystem`, new Map([["MountPoints", folder ? [bytes(folder)] : []]])],
              ]),
            ]),
          ),
        ]);
      if (member === "Mount") {
        const device = path.slice(1);
        mounts.push(device);
        plugged.set(device, `/media/${device}`);
      } else if (member === "Unmount") plugged.set(path.slice(1), null);
      changed();
      return Promise.resolve([]);
    },
  } as unknown as DBusConnection;
  return { bus, mounts, changed };
}

test("a drive plugged in while nothing may be mounted waits, and is mounted once", async () => {
  const plugged = new Map<string, string | null>([["sda1", null]]);
  const { bus, mounts, changed } = udisks(plugged);
  let locked = false;
  const drives = openDrives({
    bus: () => Promise.resolve(bus),
    uid: 1000,
    automount: () => !locked,
  });
  await until(() => drives.mounted().length === 1);
  expect(mounts).toEqual(["sda1"]);

  locked = true;
  plugged.set("sdb1", null);
  changed();
  await Bun.sleep(300);
  expect(mounts).toEqual(["sda1"]);

  // One the user ejected stays out, also after a lock.
  await drives.eject("/media/sda1");
  locked = false;
  drives.mountWaiting();
  await until(() => drives.mounted().length === 1);
  drives.mountWaiting();
  expect(mounts).toEqual(["sda1", "sdb1"]);
  drives.dispose();
});

test("an app mounts nothing by itself", async () => {
  const { bus, mounts } = udisks(new Map([["sda1", null]]));
  const drives = openDrives({ bus: () => Promise.resolve(bus), uid: 1000 });
  drives.mounted();
  await Bun.sleep(20);
  drives.mountWaiting();
  expect(mounts).toEqual([]);
  drives.dispose();
});
