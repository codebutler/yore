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
