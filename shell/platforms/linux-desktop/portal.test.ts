import { expect, test } from "bun:test";
import type {
  DBusConnection,
  DBusInterface,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import {
  Variant,
  type DBusMessage,
  type DBusValue,
} from "../../../sdk/platform/native/linux/dbus/wire.ts";
import type { PickRequest } from "../linux-programs/file-picker/index.ts";
import { readFilters, servePortal, type Look } from "./portal.ts";

const file = (path: string) => new Variant("ay", new TextEncoder().encode(`${path}\0`));

test("filters keep plain extensions and types, and never hide a file by mistake", () => {
  expect(
    readFilters([
      [
        "Pictures",
        [
          [0, "*.[pP][nN][gG]"],
          [1, "image/jpeg"],
        ],
      ],
      ["All Files", [[0, "*"]]],
      [
        "Odd",
        [
          [0, "*.txt"],
          [0, "README*"],
        ],
      ],
    ]),
  ).toEqual([
    { label: "Pictures", accept: ".png,image/jpeg" },
    { label: "All Files", accept: "" },
    { label: "Odd", accept: "" },
  ]);
});

/** A bus with only our side of it: what is served can be called. */
function fakeBus() {
  const served = new Map<string, readonly DBusInterface[]>();
  const told: { member: string; body: readonly DBusValue[] }[] = [];
  const bus = {
    name: ":1.1",
    serve(path: string, interfaces: readonly DBusInterface[]) {
      served.set(path, interfaces);
      return () => served.delete(path);
    },
    own: () => Promise.resolve(true),
    disown() {},
    emit: (
      _path: string,
      _iface: string,
      member: string,
      answer?: { body: readonly DBusValue[] },
    ) => void told.push({ member, body: answer?.body ?? [] }),
  } as unknown as DBusConnection;
  const call = async (path: string, member: string, args: readonly DBusValue[]) => {
    for (const each of served.get(path) ?? [])
      if (each.methods?.[member])
        return each.methods[member].call(args, { sender: ":1.2" } as DBusMessage);
    throw new Error(`No ${member} at ${path}`);
  };
  return { bus, served, told, call };
}

const DESKTOP = "/org/freedesktop/portal/desktop";

test("a file chosen for another program comes back as an address", async () => {
  const { bus, call, served } = fakeBus();
  const asked: PickRequest[] = [];
  let answer: readonly string[] | null = ["/home/ada/a b#1.png"];
  await servePortal(bus, {
    pick(request) {
      asked.push(request);
      return Promise.resolve(answer);
    },
    cancel: () => Promise.resolve(),
    look: () => ({ dark: true, accent: [0, 0, 0] }),
    onLook: () => () => {},
  });
  const options = new Map<string, Variant>([
    ["accept_label", new Variant("s", "_Upload")],
    [
      "filters",
      new Variant("a(sa(us))", [
        ["All", [[0, "*"]]],
        ["Pictures", [[0, "*.png"]]],
      ]),
    ],
    ["current_filter", new Variant("(sa(us))", ["Pictures", [[0, "*.png"]]])],
  ]);
  const [code, results] =
    (await call(DESKTOP, "OpenFile", ["/r/1", "app", "", "Send", options])) ?? [];
  expect(code).toBe(0);
  expect((results as Map<string, Variant>).get("uris")?.value).toEqual([
    "file:///home/ada/a%20b%231.png",
  ]);
  expect(asked[0]).toEqual({
    id: "/r/1",
    title: "Send",
    okLabel: "Upload",
    mode: "file",
    filters: [
      { label: "Pictures", accept: ".png" },
      { label: "All", accept: "" },
    ],
  });
  answer = null;
  const saved = await call(DESKTOP, "SaveFile", [
    "/r/2",
    "app",
    "",
    "",
    new Map([["current_file", file("/home/ada/notes/one.txt")]]),
  ]);
  expect(saved?.[0]).toBe(1);
  expect(asked[1]).toEqual({
    id: "/r/2",
    folder: "/home/ada/notes",
    name: "one.txt",
    mode: "save",
  });
  answer = ["/home/ada"];
  const several = await call(DESKTOP, "SaveFiles", [
    "/r/3",
    "app",
    "",
    "",
    new Map([["files", new Variant("aay", [file("a.txt").value, file("b.txt").value])]]),
  ]);
  const [, places] = several ?? [];
  expect((places as Map<string, Variant>).get("uris")?.value).toEqual([
    "file:///home/ada/a.txt",
    "file:///home/ada/b.txt",
  ]);
  expect([...served.keys()]).toEqual([DESKTOP]);
});

test("a caller that closes its request takes the picker away", async () => {
  const { bus, call } = fakeBus();
  let end: (paths: null) => void = () => {};
  await servePortal(bus, {
    pick: () => new Promise((resolve) => (end = resolve)),
    cancel(id) {
      expect(id).toBe("/r/9");
      end(null);
      return Promise.resolve();
    },
    look: () => ({ dark: true, accent: [0, 0, 0] }),
    onLook: () => () => {},
  });
  const open = call(DESKTOP, "OpenFile", ["/r/9", "", "", "", new Map()]);
  await call("/r/9", "Close", []);
  expect((await open)?.[0]).toBe(1);
});

test("the look is told as it is, and again when it changes", async () => {
  const { bus, call, told } = fakeBus();
  let look: Look = { dark: true, accent: [255, 0, 51] };
  let changed = () => {};
  await servePortal(bus, {
    pick: () => Promise.resolve(null),
    cancel: () => Promise.resolve(),
    look: () => look,
    onLook(listener) {
      changed = listener;
      return () => {};
    },
  });
  const [scheme] =
    (await call(DESKTOP, "Read", ["org.freedesktop.appearance", "color-scheme"])) ?? [];
  expect(scheme).toEqual(new Variant("u", 1));
  const [all] = (await call(DESKTOP, "ReadAll", [["org.freedesktop.*"]])) ?? [];
  const values = (all as Map<string, Map<string, Variant>>).get("org.freedesktop.appearance");
  expect(values?.get("accent-color")?.value).toEqual([1, 0, 0.2]);
  expect((await call(DESKTOP, "ReadAll", [["org.gnome"]]))?.[0]).toEqual(new Map());
  expect(call(DESKTOP, "Read", ["x", "y"])).rejects.toThrow("no setting");
  changed();
  expect(told).toEqual([]);
  look = { ...look, dark: false };
  changed();
  expect(told.map((each) => each.body[1])).toEqual(["color-scheme", "color-scheme", "gtk-theme"]);
  expect(told[0]?.body[2]).toEqual(new Variant("u", 2));
});
