import { expect, test } from "bun:test";
import { DBusError, type DBusCall } from "./dbus/connection.ts";
import { text } from "./dbus/objects.ts";
import { Variant, type DBusValue } from "./dbus/wire.ts";
import { portalPermissionStore } from "./portal-permissions.ts";

const setUp = (kept: Readonly<Record<string, ReadonlyMap<string, readonly string[]>>>) => {
  const calls: unknown[] = [];
  const store = portalPermissionStore(
    () =>
      Promise.resolve({
        call({ member, body = [] }: DBusCall): Promise<readonly DBusValue[]> {
          if (member !== "Lookup") {
            calls.push([member, ...body]);
            return Promise.resolve([]);
          }
          const apps = kept[body.map(text).join("/")];
          if (!apps)
            return Promise.reject(new DBusError("org.freedesktop.portal.Error.NotFound", ""));
          return Promise.resolve([
            new Map([...apps].map(([app, said]) => [app, [...said]])),
            new Variant("y", 0),
          ]);
        },
      }),
    (app) => (app ? app.toUpperCase() : "Programs without a name"),
  );
  return { store, calls };
};

test("what the portal remembers of each program, and nothing it still asks about", async () => {
  const { store } = setUp({
    "screenshot/screenshot": new Map([
      ["shots", ["yes"]],
      ["", ["no"]],
      ["later", ["ask"]],
    ]),
  });
  expect(await store.list()).toEqual([
    { app: "shots", name: "SHOTS", what: "picture", value: "always" },
    { app: "", name: "Programs without a name", what: "picture", value: "never" },
  ]);
});

test("an answer is changed where the portal looks, and Ask forgets it", async () => {
  const { store, calls } = setUp({});
  expect(await store.list()).toEqual([]);
  await store.set({ app: "shots", what: "picture" }, "never");
  await store.set({ app: "call", what: "camera" }, "always");
  await store.set({ app: "shots", what: "picture" }, "ask");
  expect(calls).toEqual([
    ["SetPermission", "screenshot", true, "screenshot", "shots", ["no"]],
    ["SetPermission", "devices", true, "camera", "call", ["yes"]],
    ["DeletePermission", "screenshot", "screenshot", "shots"],
  ]);
});
