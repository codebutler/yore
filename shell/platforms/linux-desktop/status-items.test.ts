import { afterAll, beforeAll, expect, test } from "bun:test";
import type {
  DBusConnection,
  DBusInterface,
  DBusMatch,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import {
  Variant,
  type DBusMessage,
  type DBusValue,
} from "../../../sdk/platform/native/linux/dbus/wire.ts";
import { menuOpening, menuRows } from "../../../sdk/gui/internal/menu-tree.ts";
import { installAppRuntimeFixture } from "../../../sdk/system/apps/internal/app-service-test-fixture.ts";
import { iconById } from "../../../sdk/system/tray/internal/model.ts";
import { serveStatusItems } from "./status-items.ts";

installAppRuntimeFixture(beforeAll, afterAll);

async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(10);
  expect(done()).toBe(true);
}

test("a menu that changes as it is about to be shown is not asked for without end", async () => {
  const listeners: { member: string | undefined; iface: string; hear(message: object): void }[] =
    [];
  const asked: string[] = [];
  let made = 0;
  let register: (sender: string) => void = () => {};
  const fake = {
    name: ":1.1",
    subscribe(match: DBusMatch, hear: (message: object) => void) {
      listeners.push({ member: match.member, iface: match.interface, hear });
      return () => {};
    },
    serve(_path: string, [watcher]: readonly DBusInterface[]) {
      register = (sender) =>
        void watcher?.methods?.["RegisterStatusNotifierItem"]?.call(["/Item"], {
          sender,
        } as DBusMessage);
      return () => {};
    },
    own: () => Promise.resolve(true),
    disown() {},
    emit() {},
    call({ member }: { member: string }): Promise<DBusValue[]> {
      asked.push(member);
      if (member === "GetAll")
        return Promise.resolve([
          new Map([
            ["Id", "demo"],
            ["Menu", "/Menu"],
          ]),
        ]);
      if (member === "AboutToShow") {
        made++;
        setTimeout(() => {
          for (const each of listeners)
            if (each.iface === "com.canonical.dbusmenu")
              each.hear({ path: "/Menu", body: [made, 0] });
        });
        return Promise.resolve([true]);
      }
      return Promise.resolve([
        made,
        [
          0,
          new Map(),
          [new Variant("(ia{sv}av)", [1, new Map([["label", `Made ${String(made)}`]]), []])],
        ],
      ]);
    },
  } as unknown as DBusConnection;
  const stop = await serveStatusItems(fake, { icon: () => Promise.resolve(null) });
  register(":1.9");
  const id = "status::1.9/Item";
  const labels = () => {
    const menu = iconById(id)?.spec.get().menu;
    return menu ? menuRows(menu).map((row) => row.label) : [];
  };
  await until(() => labels().length === 1);
  await Bun.sleep(400);
  const times = (member: string) => asked.filter((each) => each === member).length;
  expect(times("AboutToShow")).toBe(1);
  expect(times("GetLayout")).toBeLessThanOrEqual(2);
  // The user opens it: it is asked once more, and shows what it is then.
  const menu = iconById(id)?.spec.get().menu;
  if (!menu) throw new Error("No menu");
  menuOpening(menu);
  await until(() => labels()[0] === "Made 2");
  await Bun.sleep(400);
  expect(iconById(id)?.spec.get().menu).toBe(menu);
  expect(times("AboutToShow")).toBe(2);
  expect(times("GetLayout")).toBeLessThanOrEqual(4);
  stop();
});

test("an icon that changes faster than its pictures are read ends with its last", async () => {
  let changed: () => void = () => {};
  let register: () => void = () => {};
  let name = "picture-1";
  const fake = {
    name: ":1.1",
    subscribe(match: DBusMatch, hear: (message: object) => void) {
      if (match.interface === "org.kde.StatusNotifierItem")
        changed = () => {
          hear({});
        };
      return () => {};
    },
    serve(_path: string, [watcher]: readonly DBusInterface[]) {
      register = () =>
        void watcher?.methods?.["RegisterStatusNotifierItem"]?.call(["/Item"], {
          sender: ":1.9",
        } as DBusMessage);
      return () => {};
    },
    own: () => Promise.resolve(true),
    disown() {},
    emit() {},
    call: ({ member }: { member: string }): Promise<DBusValue[]> =>
      Promise.resolve(
        member === "GetAll"
          ? [
              new Map([
                ["Id", "demo"],
                ["IconName", name],
              ]),
            ]
          : [],
      ),
  } as unknown as DBusConnection;
  const asked: string[] = [];
  let read: () => void = () => {};
  const stop = await serveStatusItems(fake, {
    icon: (wanted) => {
      asked.push(wanted);
      return new Promise((resolve) => {
        read = () => {
          resolve({ mask: wanted });
        };
      });
    },
  });
  register();
  await until(() => asked.length === 1);
  for (name of ["picture-2", "picture-3", "picture-4"]) {
    changed();
    await Bun.sleep(40);
  }
  expect(asked).toEqual(["picture-1"]);
  read();
  await until(() => asked.length === 2);
  read();
  await until(() => iconById("status::1.9/Item")?.spec.get().mask === "picture-4");
  expect(asked).toEqual(["picture-1", "picture-4"]);
  stop();
});
