// The desktop's services and Yore's apps' side of them, over a real bus where
// the machine has one to run.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  connectDBus,
  type DBusConnection,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { Variant, type DBusValue } from "../../../sdk/platform/native/linux/dbus/wire.ts";
import { pngDataUrlFromRgba } from "../../../sdk/platform/pixels-png.ts";
import { menuOpening, menuRows, watchMenu } from "../../../sdk/gui/internal/menu-tree.ts";
import { liveMenu } from "../../../sdk/gui/menu.ts";
import { Menu } from "../../../sdk/gui/toolkit.ts";
import type { notifyGuest } from "../../../sdk/system/notify/internal/guest.ts";
import {
  iconById,
  putIcon,
  removeIcon,
  trayIcons,
} from "../../../sdk/system/tray/internal/model.ts";
import { busNotices } from "../linux-app/notices.ts";
import { menuLayouts, showStatusIcons } from "../linux-app/status-icons.ts";
import { installAppRuntimeFixture } from "../../../sdk/system/apps/internal/app-service-test-fixture.ts";
import { showsNotice } from "../../../sdk/system/notices.ts";
import { createNoticeLog } from "./notice-log.ts";
import { plainBody, readActions, serveNotifications } from "./notifications.ts";
import { itemAddress, pickPixmap, serveStatusItems, themePicture } from "./status-items.ts";
import { statusMenu } from "./status-menu.ts";

installAppRuntimeFixture(beforeAll, afterAll);

test("a notice's text and buttons are read from what programs send", () => {
  expect(plainBody('<b>Two</b> &lt;new&gt; <a href="x">mails</a><br/>1 < 2 &amp;amp;')).toBe(
    "Two <new> mails\n1 < 2 &amp;",
  );
  expect(readActions(["default", "Open", "reply", "Reply"])).toEqual({
    whole: true,
    buttons: [{ key: "reply", label: "Reply" }],
  });
});

test("an icon's picture is the one nearest the size it is drawn at", () => {
  const square = (size: number) => [size, size, new Uint8Array(size * size * 4).fill(size)];
  expect(pickPixmap([square(16), square(64), square(48)])?.width).toBe(48);
  expect(pickPixmap([square(16), square(22)])?.width).toBe(22);
  expect(pickPixmap([[1, 1, new Uint8Array([10, 20, 30, 40])]])?.data).toEqual(
    new Uint8ClampedArray([20, 30, 40, 10]),
  );
  expect(pickPixmap([[9, 9, new Uint8Array(3)]])).toBeNull();
  expect(pickPixmap([[5000, 1, new Uint8Array(20_000)]])).toBeNull();
  expect(pickPixmap([[512, 512, new Uint8Array(512 * 512 * 4)]])?.width).toBe(128);
  expect(itemAddress("/org/x/Item", ":1.4")).toEqual({ name: ":1.4", path: "/org/x/Item" });
  expect(itemAddress("org.x", ":1.4")).toEqual({ name: "org.x", path: "/StatusNotifierItem" });
});

test("a menu goes to another tray and comes back the same", () => {
  const ran: string[] = [];
  const menu = new Menu().add(new Menu("Show _all").onClick(() => void ran.push("all")));
  menu.add(new Menu().separator());
  menu.add(new Menu("Mute").indicator("check").checked(true).enabled(false));
  menu.add(new Menu("More").add(new Menu("Quit").onClick(() => void ran.push("quit"))));
  const { nodes, run } = menuLayouts()(menu);
  const back = statusMenu({ activate: (id) => run.get(id)?.() });
  back.show(nodes.get(0));
  const rows = menuRows(back.menu);
  expect(rows.map((row) => (row.separator ? "—" : row.label))).toEqual([
    "Show _all",
    "—",
    "Mute",
    "More",
  ]);
  expect([rows[2]?.current, rows[2]?.disabled]).toEqual([true, true]);
  void rows[0]?.action?.();
  const more = rows[3]?.items;
  if (!(more instanceof Menu)) throw new Error("More is not a submenu");
  void menuRows(more)[0]?.action?.();
  expect(ran).toEqual(["all", "quit"]);
});

test("an open menu follows the program's, and a row that is gone is not taken for another", () => {
  const ran: string[] = [];
  const pick = (name: string) => new Menu(name).onClick(() => void ran.push(name));
  const files = new Menu("Files").icon("folder").add(pick("a.txt"));
  const menu = new Menu().replaceItems([new Menu("Now Playing").header(), pick("Play"), files]);
  const read = menuLayouts();
  let { nodes, run } = read(menu);
  const back = statusMenu({ activate: (id) => run.get(id)?.() });
  const show = () => {
    ({ nodes, run } = read(menu));
    back.show(nodes.get(0));
  };
  show();
  const before = menuRows(back.menu);
  expect(before.map((row) => row.header ?? row.label)).toEqual(["Now Playing", "Play", "Files"]);
  expect(before[2]?.iconName).toBe("folder");
  let drawn = 0;
  watchMenu(back.menu, () => drawn++);

  // Only the submenu changes: the menu above it is not drawn again.
  files.replaceItems([pick("a.txt"), pick("b.txt")]);
  show();
  expect(drawn).toBe(0);
  const submenu = before[2]?.items;
  if (!(submenu instanceof Menu)) throw new Error("Files is not a submenu");
  expect(menuRows(submenu).map((row) => row.label)).toEqual(["a.txt", "b.txt"]);

  // It plays now. Whoever still sees the old row does not pause it.
  menu.replaceItems([new Menu("Now Playing").header(), pick("Pause"), files]);
  ({ nodes, run } = read(menu));
  void before[1]?.action?.();
  expect(ran).toEqual([]);
  back.show(nodes.get(0));
  const after = menuRows(back.menu);
  expect(after[2]?.items).toBe(submenu);
  void after[1]?.action?.();
  expect(ran).toEqual(["Pause"]);
});

let daemon: ChildProcess | null = null;
let address: string | null = null;
const open: DBusConnection[] = [];
beforeAll(async () => {
  const started = spawn("dbus-daemon", [
    "--session",
    `--address=unix:path=${join(tmpdir(), `yore-services-${String(process.pid)}`)}`,
    "--print-address",
    "--nofork",
  ]);
  daemon = started;
  address = await new Promise((resolve) => {
    started.once("error", () => {
      resolve(null);
    });
    started.stdout.once("data", (bytes: Buffer) => {
      resolve(bytes.toString().trim());
    });
  });
});
afterAll(() => {
  for (const each of open) each.close();
  daemon?.kill();
});
const bus = async () => {
  const made = await connectDBus(address ?? "");
  open.push(made);
  return made;
};
async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(10);
  expect(done()).toBe(true);
}

/** The desktop's side of a notice, as the test sees and answers it. */
function noticeBoard() {
  const shown: { text: string; title?: string; press(i: number): void; gone: boolean }[] = [];
  const show: typeof notifyGuest = (text, opts, onAction, onClose) => {
    const notice = {
      text,
      ...(opts.title === undefined ? {} : { title: opts.title }),
      gone: false,
      press(i: number) {
        onAction(i);
        notice.gone = true;
        onClose(2);
      },
    };
    shown.push(notice);
    return {
      dismiss() {
        notice.gone = true;
        onClose(3);
      },
    };
  };
  return { shown, show };
}

test("a program's notice is shown, replaced, answered and closed", async () => {
  if (!address) return;
  const { shown, show } = noticeBoard();
  const stop = await serveNotifications(await bus(), {
    activationToken: () => "token",
    pictures: { ofProgram: () => null, named: () => Promise.resolve(null) },
    nameOf: () => "",
    shows: () => true,
    log: createNoticeLog(),
    show,
  });
  const client = await bus();
  const pressed: string[] = [];
  const notices = busNotices(() => Promise.resolve(client), { id: "mail", name: "Mail" });
  notices.show("a < b", { title: "New", actions: ["Read", "Later"] }, (label) => {
    pressed.push(label);
  });
  await until(() => shown.length === 1);
  expect([shown[0]?.title, shown[0]?.text]).toEqual(["New", "a < b"]);
  await Bun.sleep(30);
  shown[0]?.press(1);
  await until(() => pressed.length === 1);
  expect(pressed).toEqual(["Later"]);

  const job = notices.progress("Copying", { title: "Files" });
  job.update({ value: 1, max: 4 });
  job.update({ value: 1, max: 4 });
  await until(() => shown.length === 3);
  expect([shown[1]?.gone, shown[2]?.text]).toEqual([true, "Copying (25%)"]);
  job.dismiss();
  await until(() => shown[2]?.gone === true);
  stop();
});

test("an app that quits hears when its last notification is with the desktop", async () => {
  if (!address) return;
  const { shown, show } = noticeBoard();
  const stop = await serveNotifications(await bus(), {
    activationToken: () => "token",
    pictures: { ofProgram: () => null, named: () => Promise.resolve(null) },
    nameOf: () => "",
    shows: () => true,
    log: createNoticeLog(),
    show,
  });
  // The bus is opened with the first one.
  const notices = busNotices(bus, { id: "machines", name: "Machines" });
  notices.show("text", { title: "one" });
  notices.show("text", { title: "two" });
  await notices.told();
  expect(shown.map(({ title }) => title).sort()).toEqual(["one", "two"]);
  stop();
});

test("what is not shown is kept to read later, and whoever waits hears that it is over", async () => {
  if (!address) return;
  const { shown, show } = noticeBoard();
  const log = createNoticeLog();
  let settings = { quiet: true, muted: {} };
  const stop = await serveNotifications(await bus(), {
    activationToken: () => "token",
    pictures: { ofProgram: () => null, named: () => Promise.resolve(null) },
    nameOf: () => "Mailer",
    shows: (program, urgent) => showsNotice(settings, program, urgent),
    log,
    show,
  });
  const client = await bus();
  const closed: number[] = [];
  const of = { interface: "org.freedesktop.Notifications", member: "NotificationClosed" };
  client.subscribe(of, ({ body = [] }) => {
    closed.push(Number(body[0]));
  });
  const notify = async (summary: string, hints: [string, string, DBusValue][], replaces = 0) => {
    const [id] = await client.call({
      destination: "org.freedesktop.Notifications",
      path: "/org/freedesktop/Notifications",
      interface: "org.freedesktop.Notifications",
      member: "Notify",
      signature: "susssasa{sv}i",
      body: [
        "",
        replaces,
        "",
        summary,
        "<b>1</b> &lt; 2",
        [],
        new Map(hints.map(([key, type, value]) => [key, new Variant(type, value)])),
        -1,
      ],
    });
    return Number(id);
  };
  const entry: [string, string, DBusValue] = ["desktop-entry", "s", "mailer"];
  const first = await notify("10%", [entry]);
  await until(() => closed.includes(first));
  expect(await notify("20%", [entry], first)).toBe(first);
  expect(log.all()).toMatchObject([
    { program: "mailer", programName: "Mailer", title: "20%", text: "1 < 2", shown: false },
  ]);
  expect(shown).toEqual([]);
  await notify("Battery empty", [entry, ["urgency", "y", 2]]);
  expect(shown).toHaveLength(1);
  settings = { quiet: false, muted: { mailer: "Mailer" } };
  await notify("Off", [entry, ["urgency", "y", 2]]);
  await notify("Louder", [entry, ["transient", "b", true]]);
  expect(shown).toHaveLength(1);
  expect(log.all().map(({ title }) => title)).toEqual(["Off", "Battery empty", "20%"]);
  stop();
});

test("an app's tray icon shows in the desktop's tray, with its menu", async () => {
  if (!address) return;
  const at = address;
  const stop = await serveStatusItems(await bus(), { icon: () => Promise.resolve(null) });
  const ran: string[] = [];
  let opened = 0;
  const files = new Menu("Files");
  files.onOpen(() => {
    // What it shows is there a moment later.
    setTimeout(() => files.replaceItems([new Menu("a.txt")]), 5);
  });
  putIcon({
    id: "demo",
    label: "Demo",
    icon: "px-heart",
    menu: liveMenu("", () => [
      new Menu("Quit").onClick(() => void ran.push("quit")),
      new Menu(`Opened ${String(++opened)}`),
      files,
    ]),
  });
  const mine = iconById("demo");
  const hide = showStatusIcons(() => at, "demo");
  const theirs = () => trayIcons.get().find((icon) => icon.id.startsWith("status:"));
  await until(() => Boolean(theirs()?.spec.get().menu));
  const spec = theirs()?.spec.get();
  expect([spec?.label, spec?.icon, spec?.attention]).toEqual(["Demo", "px-heart", false]);
  const rows = spec?.menu ? menuRows(spec.menu) : [];
  void rows[0]?.action?.();
  await until(() => ran.length === 1);
  // It is made anew as the desktop opens it, and a submenu as that is opened.
  const menu = spec?.menu;
  if (!menu) throw new Error("No menu");
  const now = opened;
  menuOpening(menu);
  await until(() => menuRows(menu)[1]?.label === `Opened ${String(now + 1)}`);
  const submenu = menuRows(menu)[2]?.items;
  if (!(submenu instanceof Menu)) throw new Error("Files is not a submenu");
  menuOpening(submenu);
  await until(() => menuRows(submenu)[0]?.label === "a.txt");
  expect(theirs()?.spec.get().menu).toBe(menu);
  expect(mine).toBe(iconById("demo"));
  hide();
  removeIcon("demo");
  await until(() => theirs() === undefined);
  stop();
});

test("an icon whose picture takes long shows without it, then with it", async () => {
  if (!address) return;
  const pixels = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
  const picture = Promise.withResolvers<{ pixels: typeof pixels }>();
  const gone: string[] = [];
  const stop = await serveStatusItems(await bus(), {
    icon: () => picture.promise,
    gone: (program) => gone.push(program),
  });
  const program = await bus();
  const read = (signature: string, value: DBusValue) => ({ signature, read: () => value });
  program.serve("/org/x/Item", [
    {
      name: "org.kde.StatusNotifierItem",
      properties: {
        Id: read("s", "x"),
        Status: read("s", "Active"),
        IconName: read("s", "/tmp/.mount_x/x.png"),
      },
    },
  ]);
  await program.call({
    destination: "org.kde.StatusNotifierWatcher",
    path: "/StatusNotifierWatcher",
    interface: "org.kde.StatusNotifierWatcher",
    member: "RegisterStatusNotifierItem",
    signature: "s",
    body: ["/org/x/Item"],
  });
  const id = `status:${program.name}/org/x/Item`;
  await until(() => iconById(id) !== null);
  expect([iconById(id)?.spec.get().icon, iconById(id)?.spec.get().pixels ?? null]).toEqual([
    "px-app",
    null,
  ]);
  picture.resolve({ pixels });
  await until(() => iconById(id)?.spec.get().pixels === pixels);
  const { name } = program;
  program.close();
  await until(() => iconById(id) === null);
  expect(gone).toEqual([name]);
  stop();
});

test("a symbolic icon is a shape for the tray's colour, any other a picture", async () => {
  const pixels = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
  const read = (file: string) =>
    themePicture(file, new TextEncoder().encode("<svg/>"), () => Promise.resolve(pixels));
  expect(await read("/i/input-keyboard-symbolic.svg")).toEqual({
    mask: "data:image/svg+xml;base64,PHN2Zy8+",
  });
  expect(await read("/i/go-next-symbolic-rtl.svg")).toHaveProperty("mask");
  expect(await read("/i/symbolic/input-keyboard.svg")).toEqual({ pixels });
  // One of the desktop's own making, not the file's bytes.
  expect(await read("/i/go-next-symbolic.png")).toEqual({
    mask: pngDataUrlFromRgba(1, 1, pixels.data),
  });
});

test("values of a foreign item's tooltip are plain text", async () => {
  if (!address) return;
  const stop = await serveStatusItems(await bus(), { icon: () => Promise.resolve(null) });
  const program = await bus();
  const read = (signature: string, value: DBusValue) => ({ signature, read: () => value });
  program.serve("/org/x/Item", [
    {
      name: "org.kde.StatusNotifierItem",
      properties: {
        Id: read("s", "x"),
        Status: read("s", "Active"),
        ToolTip: read("(sa(iiay)ss)", ["", [], "<b>Syncing</b>", ""]),
        IconPixmap: read("a(iiay)", [[1, 1, new Uint8Array([255, 1, 2, 3])]]),
      },
    },
  ]);
  await program.call({
    destination: "org.kde.StatusNotifierWatcher",
    path: "/StatusNotifierWatcher",
    interface: "org.kde.StatusNotifierWatcher",
    member: "RegisterStatusNotifierItem",
    signature: "s",
    body: ["/org/x/Item"],
  });
  const id = `status:${program.name}/org/x/Item`;
  await until(() => iconById(id) !== null);
  const spec = iconById(id)?.spec.get();
  expect([spec?.label, [...(spec?.pixels?.data ?? [])]]).toEqual(["Syncing", [1, 2, 3, 255]]);
  program.close();
  await until(() => iconById(id) === null);
  stop();
});
