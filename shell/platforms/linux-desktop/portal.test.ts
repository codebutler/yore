import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    look: () => ({ dark: true, accent: [0, 0, 0], twelveHours: true }),
    onLook: () => () => {},
    stayAwake: () => () => {},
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
  await servePortal(bus, {
    pick: (_request, _asker, closed) =>
      new Promise((resolve) => {
        // One that answers all the same is too late.
        closed.addEventListener("abort", () => {
          resolve(["/home/ada/late.txt"]);
        });
      }),
    look: () => ({ dark: true, accent: [0, 0, 0], twelveHours: true }),
    onLook: () => () => {},
    stayAwake: () => () => {},
  });
  const open = call(DESKTOP, "OpenFile", ["/r/9", "", "", "", new Map()]);
  await call("/r/9", "Close", []);
  expect((await open)?.[0]).toBe(1);
});

test("the look is told as it is, and again when it changes", async () => {
  const { bus, call, told } = fakeBus();
  let look: Look = { dark: true, accent: [255, 0, 51], twelveHours: true };
  let changed = () => {};
  await servePortal(bus, {
    pick: () => Promise.resolve(null),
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
  told.length = 0;
  look = { ...look, twelveHours: false };
  changed();
  expect(told.map((each) => each.body.slice(1))).toEqual([
    ["clock-format", new Variant("s", "24h")],
  ]);
});

test("names that lead out of the folder the user picks are refused before they are asked", async () => {
  const { bus, call } = fakeBus();
  const askers: unknown[] = [];
  await servePortal(bus, {
    pick(_request, asker) {
      askers.push(asker);
      return Promise.resolve(["/home/ada/Pictures"]);
    },
    look: () => ({ dark: false, accent: [0, 0, 0], twelveHours: true }),
    onLook: () => () => {},
    stayAwake: () => () => {},
  });
  const save = async (...names: string[]) => {
    const files = new Variant(
      "aay",
      names.map((name) => new TextEncoder().encode(`${name}\0`)),
    );
    const answer = await call(DESKTOP, "SaveFiles", [
      "/r/1",
      "org.example.Shots",
      "wayland:abc",
      "",
      new Map([["files", files]]),
    ]);
    return [answer?.[0], (answer?.[1] as Map<string, Variant> | undefined)?.get("uris")?.value];
  };
  for (const bad of ["../.bashrc", "/etc/passwd", "..", ".", "", "a/b"])
    expect(await save("one.png", bad)).toEqual([2, undefined]);
  expect(askers).toEqual([]);
  expect(await save("one.png", "two..png")).toEqual([
    0,
    ["file:///home/ada/Pictures/one.png", "file:///home/ada/Pictures/two..png"],
  ]);
  // Who asks, and for which of its windows, goes with it.
  expect(askers).toEqual([{ app: "org.example.Shots", parent: "wayland:abc" }]);
});

test("files saved together never go to a name that is taken", async () => {
  const folder = mkdtempSync(join(tmpdir(), "yore-portal-"));
  try {
    writeFileSync(join(folder, "a.txt"), "mine");
    writeFileSync(join(folder, "a 2.txt"), "mine too");
    writeFileSync(join(folder, ".profile"), "mine");
    // One that leads nowhere is written through.
    symlinkSync(join(folder, "elsewhere"), join(folder, "link"));
    const { bus, call } = fakeBus();
    await servePortal(bus, {
      pick: () => Promise.resolve([folder]),
      look: () => ({ dark: false, accent: [0, 0, 0], twelveHours: true }),
      onLook: () => () => {},
      stayAwake: () => () => {},
      keepFromSleep: () => () => {},
    });
    const names = ["a.txt", ".profile", "link", "b.txt", "b.txt"];
    const files = new Variant(
      "aay",
      names.map((name) => file(name).value),
    );
    const [code, results] =
      (await call(DESKTOP, "SaveFiles", ["/r/1", "", "", "", new Map([["files", files]])])) ?? [];
    expect(code).toBe(0);
    const uris = (results as Map<string, Variant>).get("uris")?.value as string[];
    expect(uris.map((each) => decodeURIComponent(each.slice(each.lastIndexOf("/") + 1)))).toEqual([
      "a 3.txt",
      ".profile 2",
      "link 2",
      "b.txt",
      "b 2.txt",
    ]);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test("a program that keeps the screen on does so until it closes its request", async () => {
  const { bus, call, served } = fakeBus();
  let held = 0;
  const awake: string[] = [];
  await servePortal(bus, {
    pick: () => Promise.resolve(null),
    look: () => ({ dark: false, accent: [0, 0, 0], twelveHours: true }),
    onLook: () => () => {},
    stayAwake() {
      held++;
      return () => void held--;
    },
    keepFromSleep(app, why) {
      awake.push(`${app}: ${why}`);
      return () => void awake.pop();
    },
  });
  await call(DESKTOP, "Inhibit", ["/r/0", "app", "", 3, new Map()]);
  expect(served.has("/r/0")).toBe(false);
  const reason = new Map([["reason", new Variant("s", "Copying")]]);
  await call(DESKTOP, "Inhibit", ["/r/1", "app", "", 4, reason]);
  expect([held, awake]).toEqual([0, ["app: Copying"]]);
  await call("/r/1", "Close", []);
  expect(awake).toEqual([]);
  await call(DESKTOP, "Inhibit", ["/r/2", "app", "", 8, new Map()]);
  expect(held).toBe(1);
  await call("/r/2", "Close", []);
  expect(held).toBe(0);
  expect(served.has("/r/2")).toBe(false);
});

test("a portal that ends lets the screen go off again", async () => {
  const { bus, call, served } = fakeBus();
  let held = 0;
  const stop = await servePortal(bus, {
    pick: () => Promise.resolve(null),
    look: () => ({ dark: false, accent: [0, 0, 0], twelveHours: true }),
    onLook: () => () => {},
    stayAwake() {
      held++;
      return () => void held--;
    },
    keepFromSleep: () => () => {},
  });
  for (const handle of ["/r/1", "/r/2"])
    await call(DESKTOP, "Inhibit", [handle, "app", "", 8, new Map()]);
  expect(held).toBe(2);
  stop();
  expect([held, served.size]).toEqual([0, 0]);
});
