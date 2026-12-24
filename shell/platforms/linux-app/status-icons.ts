// A Yore app's tray icons in the desktop's tray: each icon of the app's own
// tray model is a StatusNotifierItem, with its menu as a dbusmenu, so it
// shows in any desktop's tray. The model stays the app's: an icon in it
// keeps the app running, as on every platform.
import {
  openBus,
  type DBusConnection,
  type DBusInterface,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { Variant, type DBusValue } from "../../../sdk/platform/native/linux/dbus/wire.ts";
import type { MenuItem } from "../../../sdk/gui/internal/menu-engine.ts";
import { menuRows } from "../../../sdk/gui/internal/menu-tree.ts";
import { Menu } from "../../../sdk/gui/toolkit.ts";
import { effect, untrack } from "../../../sdk/std/signal.ts";
import {
  trayIcons,
  type TrayClickSample,
  type TrayIcon,
} from "../../../sdk/system/tray/internal/model.ts";

const ITEM = "org.kde.StatusNotifierItem";
const ITEM_PATH = "/StatusNotifierItem";
const MENU = "com.canonical.dbusmenu";
const MENU_PATH = "/Menu";
const WATCHER = "org.kde.StatusNotifierWatcher";

/** A menu as a dbusmenu layout, and what its rows do. The rows are numbered
 *  as they are read, so a layout and its actions belong together. */
export function layoutOf(menu: Menu): {
  readonly layout: readonly DBusValue[];
  readonly run: ReadonlyMap<number, () => void>;
} {
  const run = new Map<number, () => void>();
  let last = 0;
  const node = (id: number, values: ReadonlyMap<string, Variant>, rows: readonly MenuItem[]) =>
    [
      id,
      values,
      rows.map((row) => new Variant("(ia{sv}av)", entry(row))),
    ] satisfies readonly DBusValue[];
  const entry = (row: MenuItem): readonly DBusValue[] => {
    const id = ++last;
    const values = new Map<string, Variant>();
    if (row.separator) return node(id, values.set("type", new Variant("s", "separator")), []);
    const label = (row.header ?? row.label ?? "").replaceAll("_", "__");
    values.set("label", new Variant("s", label));
    if (row.disabled || row.header !== undefined) values.set("enabled", new Variant("b", false));
    if (row.indicator || row.current) {
      const kind = row.indicator === "radio" ? "radio" : "checkmark";
      values.set("toggle-type", new Variant("s", kind));
      values.set("toggle-state", new Variant("i", row.current ? 1 : 0));
    }
    if (row.items instanceof Menu) {
      values.set("children-display", new Variant("s", "submenu"));
      return node(id, values, menuRows(row.items));
    }
    const action = row.action ?? row.run;
    if (action) run.set(id, () => void action());
    return node(id, values, []);
  };
  return { layout: node(0, new Map(), menuRows(menu)), run };
}

/** Where the tray says the pointer was, as a click on the icon. */
function sample(x: number, y: number): TrayClickSample {
  const box = { left: x, top: y, right: x, bottom: y, width: 0, height: 0 };
  return {
    ...box,
    bounds: box,
    // No widget of the app's was pressed: the icon is in another program.
    source: 0 as TrayClickSample["source"],
    x,
    y,
    button: 0,
    clickCount: 1,
    ctrl: false,
    meta: false,
    alt: false,
    shift: false,
  };
}

/** An icon needs a connection of its own: an item is found by its owner's
 *  name, at one fixed path. */
async function showIcon(
  opened: Promise<DBusConnection>,
  icon: TrayIcon,
  title: string,
): Promise<DBusConnection> {
  const bus = await opened;
  let actions: ReadonlyMap<number, () => void> = new Map();
  let revision = 1;
  const state = () => untrack(() => icon.spec.get());
  const menu = () => state().menu ?? null;
  const press = ([x, y]: readonly DBusValue[]) => {
    untrack(() => icon.handlers.get()).click?.(sample(Number(x), Number(y)));
    return undefined;
  };
  const pixmap = (): DBusValue => {
    const { pixels } = state();
    if (!pixels) return [];
    const { data, width, height } = pixels;
    const argb = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i += 4) {
      argb[i] = data[i + 3] ?? 0;
      argb[i + 1] = data[i] ?? 0;
      argb[i + 2] = data[i + 1] ?? 0;
      argb[i + 3] = data[i + 2] ?? 0;
    }
    return [[width, height, argb]];
  };
  const item: DBusInterface = {
    name: ITEM,
    methods: {
      Activate: { in: "ii", out: "", call: press },
      SecondaryActivate: { in: "ii", out: "", call: press },
      ContextMenu: {
        in: "ii",
        out: "",
        call([x, y]) {
          const at = sample(Number(x), Number(y));
          untrack(() => icon.handlers.get()).contextMenu?.({
            ...at,
            modifiers: { shift: false, alt: false, ctrl: false, meta: false },
          });
          return undefined;
        },
      },
      Scroll: { in: "is", out: "", call: () => undefined },
    },
    properties: {
      Category: { signature: "s", read: () => "ApplicationStatus" },
      Id: { signature: "s", read: () => icon.id },
      Title: { signature: "s", read: () => state().label ?? title },
      Status: { signature: "s", read: () => (state().attention ? "NeedsAttention" : "Active") },
      IconName: { signature: "s", read: () => (state().pixels ? "" : `computer.yore.${title}`) },
      IconPixmap: { signature: "a(iiay)", read: pixmap },
      // Yore's tray draws its own glyphs, which follow the theme.
      YoreIcon: { signature: "s", read: () => (state().pixels ? "" : (state().icon ?? "")) },
      ItemIsMenu: {
        signature: "b",
        read: () => menu() !== null && !untrack(() => icon.handlers.get()).click,
      },
      Menu: { signature: "o", read: () => (menu() ? MENU_PATH : "/") },
      ToolTip: { signature: "(sa(iiay)ss)", read: () => ["", [], state().label ?? "", ""] },
    },
    signals: { NewTitle: "", NewIcon: "", NewToolTip: "", NewStatus: "s", NewMenu: "" },
  };
  const rows: DBusInterface = {
    name: MENU,
    methods: {
      GetLayout: {
        in: "iias",
        out: "u(ia{sv}av)",
        call() {
          const read = layoutOf(menu() ?? new Menu());
          actions = read.run;
          return [revision, read.layout];
        },
      },
      GetGroupProperties: { in: "aias", out: "a(ia{sv})", call: () => [[]] },
      AboutToShow: { in: "i", out: "b", call: () => [false] },
      Event: {
        in: "isvu",
        out: "",
        call([row, kind]) {
          if (kind === "clicked") actions.get(Number(row))?.();
          return undefined;
        },
      },
    },
    properties: {
      Version: { signature: "u", read: () => 3 },
      Status: { signature: "s", read: () => "normal" },
    },
    signals: { LayoutUpdated: "ui" },
  };
  bus.serve(ITEM_PATH, [item]);
  bus.serve(MENU_PATH, [rows]);
  const register = () =>
    bus
      .call({
        destination: WATCHER,
        path: "/StatusNotifierWatcher",
        interface: WATCHER,
        member: "RegisterStatusNotifierItem",
        signature: "s",
        body: [bus.name],
      })
      .catch((error: unknown) => {
        console.warn(`[tray] no tray took ${icon.id}:`, String(error));
      });
  // A tray that starts later, or again, asks for nothing: it is told.
  bus.subscribe(
    {
      sender: "org.freedesktop.DBus",
      interface: "org.freedesktop.DBus",
      member: "NameOwnerChanged",
    },
    ({ body = [] }) => {
      if (body[0] === WATCHER && body[2]) void register();
    },
  );
  await register();
  const stop = effect(() => {
    const spec = icon.spec.get();
    icon.handlers.get();
    revision += 1;
    for (const signal of ["NewTitle", "NewIcon", "NewToolTip"]) bus.emit(ITEM_PATH, ITEM, signal);
    bus.emit(ITEM_PATH, ITEM, "NewStatus", {
      signature: "s",
      body: [spec.attention ? "NeedsAttention" : "Active"],
    });
    bus.emit(MENU_PATH, MENU, "LayoutUpdated", { signature: "ui", body: [revision, 0] });
  });
  bus.onLost(stop);
  return {
    ...bus,
    close() {
      stop();
      bus.close();
    },
  };
}

/** Shows the app's tray icons until the returned function is called. */
export function showStatusIcons(address: () => string, title: string): () => void {
  const shown = new Map<TrayIcon, Promise<DBusConnection | null>>();
  const hide = (icon: TrayIcon) => {
    const bus = shown.get(icon);
    shown.delete(icon);
    void bus?.then((open) => {
      open?.close();
    });
  };
  const stop = effect(() => {
    const icons = trayIcons.get();
    for (const icon of shown.keys()) if (!icons.includes(icon)) hide(icon);
    untrack(() => {
      for (const icon of icons)
        if (!shown.has(icon))
          shown.set(
            icon,
            showIcon(openBus(address), icon, title).catch((error: unknown) => {
              console.warn(`[tray] ${icon.id} is not shown:`, String(error));
              return null;
            }),
          );
    });
  });
  return () => {
    stop();
    for (const icon of shown.keys()) hide(icon);
  };
}
