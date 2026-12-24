import { expect, test } from "bun:test";
import { driveLeaving, driveStays, onDriveLeaving } from "../../drives.ts";
import { DBusError, type DBusConnection } from "./dbus/connection.ts";
import type { DBusMessage, DBusValue } from "./dbus/wire.ts";
import { hearDrivesLeave, openDrives } from "./drives.ts";

const UD = "org.freedesktop.UDisks2";
const bytes = (value: string) => new TextEncoder().encode(`${value}\0`);

const until = async (done: () => boolean) => {
  for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(5);
  expect(done()).toBe(true);
};

/** UDisks2 with the sticks in `plugged`, by device; "" for a drive with no
 *  disc in it. `discs` tells which is in. */
function udisks(
  plugged: Map<string, string | null>,
  isBusy = (_folder: string) => false,
  discs = new Map<string, string>(),
) {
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
                    ["IdUUID", discs.get(device) ?? device],
                  ]),
                ],
                ...(folder === ""
                  ? []
                  : [
                      [
                        `${UD}.Filesystem`,
                        new Map<string, DBusValue>([
                          ["MountPoints", folder ? [bytes(folder)] : []],
                        ]),
                      ] as const,
                    ]),
              ]),
            ]),
          ),
        ]);
      if (member === "Mount") {
        const device = path.slice(1);
        mounts.push(device);
        plugged.set(device, `/media/${device}`);
      } else if (member === "Unmount") {
        if (isBusy(plugged.get(path.slice(1)) ?? ""))
          return Promise.reject(new DBusError(`${UD}.Error.DeviceBusy`, "target is busy"));
        plugged.set(path.slice(1), null);
      }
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

test("another disc in the same drive is mounted, and the ejected one is not again", async () => {
  const plugged = new Map<string, string | null>([["sr0", null]]);
  const discs = new Map([["sr0", "first"]]);
  const { bus, mounts, changed } = udisks(plugged, () => false, discs);
  const drives = openDrives({ bus: () => Promise.resolve(bus), uid: 1000, automount: () => true });
  await until(() => drives.mounted().length === 1);
  await drives.eject("/media/sr0");
  await until(() => drives.mounted().length === 0);
  drives.mountWaiting();
  expect(mounts).toEqual(["sr0"]);

  // The same one taken out and put in again is a new one, too.
  plugged.set("sr0", "");
  changed();
  await Bun.sleep(300);
  plugged.set("sr0", null);
  changed();
  await until(() => drives.mounted().length === 1);
  await drives.eject("/media/sr0");
  await until(() => drives.mounted().length === 0);
  expect(mounts).toHaveLength(2);

  // Nobody saw the drive empty.
  discs.set("sr0", "second");
  changed();
  await until(() => drives.mounted().length === 1);
  expect(mounts).toHaveLength(3);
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

/** A session's bus with one connection on it. */
function sessionBus() {
  const heard = new Set<(message: DBusMessage) => void>();
  return {
    subscribe(_match: unknown, listener: (message: DBusMessage) => void) {
      heard.add(listener);
      return () => heard.delete(listener);
    },
    emit(path: string, iface: string, member: string, { body }: { body: readonly DBusValue[] }) {
      for (const each of heard) each({ type: 4, serial: 1, path, interface: iface, member, body });
    },
  } as unknown as DBusConnection;
}

test("a drive is ejected once what Yore holds there is let go of, here and elsewhere", async () => {
  const folder = "/media/sda1";
  // Closing takes a moment.
  const held = new Set(["here", "elsewhere"]);
  const said: string[] = [];
  const { bus } = udisks(new Map([["sda1", folder]]), () => held.size > 0);
  const session = sessionBus();
  const stops = [
    onDriveLeaving({
      letGo(at) {
        expect(at).toBe(folder);
        held.delete("here");
        return Promise.resolve();
      },
      takeBack: () => Promise.resolve(void said.push("stays")),
      forget: (at) => Promise.resolve(void said.push(`gone ${at}`)),
    }),
    session.subscribe({ interface: "computer.yore.Drives" }, () => {
      setTimeout(() => held.delete("elsewhere"), 50);
    }),
  ];
  const drives = openDrives({
    bus: () => Promise.resolve(bus),
    session: () => Promise.resolve(session),
    uid: 1000,
  });
  drives.mounted();
  await until(() => drives.mounted().length === 1);
  await drives.eject(folder);
  await until(() => drives.mounted().length === 0);
  expect(said).toEqual([`gone ${folder}`]);
  for (const stop of stops) stop();
  drives.dispose();
});

test("a drive that a program uses is not ejected, and is said to be in use", async () => {
  const { bus } = udisks(new Map([["sda1", "/media/HOLIDAY"]]), () => true);
  const drives = openDrives({ bus: () => Promise.resolve(bus), uid: 1000 });
  drives.mounted();
  await until(() => drives.mounted().length === 1);
  const said: string[] = [];
  const stop = onDriveLeaving({
    letGo: (folder) => Promise.resolve(void said.push(`leaves ${folder}`)),
    takeBack: (folder) => Promise.resolve(void said.push(`stays ${folder}`)),
  });
  const refused = await drives.eject("/media/HOLIDAY").catch((error: unknown) => error);
  stop();
  expect(String(refused)).toContain("“HOLIDAY” is in use");
  // Who let go of its files takes them back.
  expect(new Set(said)).toEqual(new Set(["leaves /media/HOLIDAY", "stays /media/HOLIDAY"]));
  expect(said.at(-1)).toBe("stays /media/HOLIDAY");
  expect(drives.mounted()).toHaveLength(1);
  drives.dispose();
});

test("a drive that another program ejects is let go of here", async () => {
  const session = sessionBus();
  const asked: string[] = [];
  const stop = onDriveLeaving({
    letGo(folder) {
      asked.push(folder);
      return folder === "/media/bad" ? Promise.reject(new Error("no")) : Promise.resolve();
    },
  });
  const quiet = hearDrivesLeave(session);
  session.emit("/", "computer.yore.Drives", "Leaving", { signature: "s", body: ["/media/a"] });
  session.emit("/", "computer.yore.Drives", "Other", { signature: "s", body: ["/media/b"] });
  await until(() => asked.length === 1);
  // One that cannot let go stops nobody.
  await driveLeaving("/media/bad");
  expect(asked).toEqual(["/media/a", "/media/bad"]);
  quiet();
  stop();
});

test("a drive that answers no more keeps no other from being ejected", async () => {
  const asked: string[] = [];
  const stops = [
    onDriveLeaving({ letGo: () => new Promise(() => {}) }),
    onDriveLeaving({
      letGo: (folder) => Promise.resolve(void asked.push(folder)),
      takeBack: (folder) => Promise.resolve(void asked.push(`stays ${folder}`)),
    }),
  ];
  // (Said without waiting: the second is heard after the first all the same.)
  await Promise.all([driveLeaving("/media/dead"), driveStays("/media/dead")]);
  expect(asked).toEqual(["/media/dead", "stays /media/dead"]);
  for (const stop of stops) stop();
});
