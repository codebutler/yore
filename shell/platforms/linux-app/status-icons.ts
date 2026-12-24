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
import {
  menuHasOpenHandler,
  menuOpening,
  menuRows,
  watchMenu,
} from "../../../sdk/gui/internal/menu-tree.ts";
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

/** A menu as a dbusmenu layout, and what its rows are. */
export interface MenuLayout {
  /** The layout of the menu (0), and of each row in it, by its number. */
  readonly nodes: ReadonlyMap<number, readonly DBusValue[]>;
  /** What a row does, by its number. */
  readonly run: ReadonlyMap<number, () => void>;
  /** The menu (0) and its submenus, by their row's number. */
  readonly menus: ReadonlyMap<number, Menu>;
}

/** Reads a menu's layouts, one after the other. A row that is still there
 *  keeps its number, and no other row is ever given it: a tray that shows an
 *  older layout for a moment cannot pick the wrong one. */
export function menuLayouts(): (menu: Menu) => MenuLayout {
  let last = 0;
  let numbers: ReadonlyMap<string, number> = new Map();
  return (root) => {
    const nodes = new Map<number, readonly DBusValue[]>();
    const run = new Map<number, () => void>();
    const menus = new Map([[0, root]]);
    const given = new Map<string, number>();
    const node = (id: number, values: ReadonlyMap<string, Variant>, menu?: Menu) => {
      const items = menu ? menuRows(menu) : [];
      const names = items.map((row) => (row.separator ? "" : (row.header ?? row.label ?? "")));
      const seen = new Map<string, number>();
      const rows = items.map((row, at) => {
        const name = names[at] ?? "";
        const nth = seen.get(name) ?? 0;
        seen.set(name, nth + 1);
        // (When one of several with the same name goes, none can say which.)
        const place = JSON.stringify([id, name, nth, names.filter((each) => each === name).length]);
        const mine = numbers.get(place) ?? ++last;
        given.set(place, mine);
        return new Variant("(ia{sv}av)", entry(mine, row));
      });
      const made: readonly DBusValue[] = [id, values, rows];
      nodes.set(id, made);
      return made;
    };
    const entry = (id: number, row: MenuItem): readonly DBusValue[] => {
      const values = new Map<string, Variant>();
      if (row.separator) return node(id, values.set("type", new Variant("s", "separator")));
      const label = (row.header ?? row.label ?? "").replaceAll("_", "__");
      values.set("label", new Variant("s", label));
      if (row.disabled || row.header !== undefined) values.set("enabled", new Variant("b", false));
      // Yore's tray draws them as in a menu of its own; another passes over them.
      if (row.header !== undefined) values.set("x-yore-header", new Variant("b", true));
      if (row.iconName) values.set("x-yore-icon", new Variant("s", row.iconName));
      if (row.indicator || row.current) {
        const kind = row.indicator === "radio" ? "radio" : "checkmark";
        values.set("toggle-type", new Variant("s", kind));
        values.set("toggle-state", new Variant("i", row.current ? 1 : 0));
      }
      if (row.items instanceof Menu) {
        menus.set(id, row.items);
        return node(id, values.set("children-display", new Variant("s", "submenu")), row.items);
      }
      const action = row.action ?? row.run;
      if (action && !row.disabled) run.set(id, () => void action());
      return node(id, values);
    };
    node(0, new Map(), root);
    numbers = given;
    return { nodes, run, menus };
  };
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
  let revision = 1;
  const state = () => untrack(() => icon.spec.get());
  const menu = () => state().menu ?? null;
  const press = ([x, y]: readonly DBusValue[]) => {
    untrack(() => icon.handlers.get()).click?.(sample(Number(x), Number(y)));
    return undefined;
  };
  const readLayout = menuLayouts();
  const none = new Menu();
  let shown = untrack(() => readLayout(menu() ?? none));
  let watching: readonly (() => void)[] = [];
  let changes: "quiet" | "said" | "heard" = "heard";
  const layoutUpdated = () => {
    revision += 1;
    bus.emit(MENU_PATH, MENU, "LayoutUpdated", { signature: "ui", body: [revision, 0] });
  };
  /** One word for all that a turn changes. */
  const changed = () => {
    if (changes !== "heard") return;
    changes = "said";
    queueMicrotask(() => {
      changes = "heard";
      layoutUpdated();
    });
  };
  /** Reads the menu as it is now, and follows it and its submenus from here. */
  const readMenu = () => {
    shown = untrack(() => readLayout(menu() ?? none));
    for (const stop of watching) stop();
    watching = [...shown.menus.values()].map((each) => watchMenu(each, changed));
    return shown;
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
        call([row]) {
          const { nodes } = readMenu();
          return [revision, nodes.get(Number(row)) ?? nodes.get(0) ?? []];
        },
      },
      GetGroupProperties: { in: "aias", out: "a(ia{sv})", call: () => [[]] },
      // What fills itself as it opens does so now, and is read anew for it.
      AboutToShow: {
        in: "i",
        out: "b",
        call([row]) {
          const opened = shown.menus.get(Number(row));
          if (!opened || !menuHasOpenHandler(opened)) return [false];
          const before = changes;
          changes = "quiet";
          try {
            untrack(() => {
              menuOpening(opened);
            });
          } finally {
            changes = before;
          }
          readMenu();
          return [true];
        },
      },
      Event: {
        in: "isvu",
        out: "",
        call([row, kind]) {
          // (As it is now: it may have been disabled since the tray read it.)
          if (kind === "clicked") readMenu().run.get(Number(row))?.();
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
    readMenu();
    for (const signal of ["NewTitle", "NewIcon", "NewToolTip"]) bus.emit(ITEM_PATH, ITEM, signal);
    bus.emit(ITEM_PATH, ITEM, "NewStatus", {
      signature: "s",
      body: [spec.attention ? "NeedsAttention" : "Active"],
    });
    layoutUpdated();
  });
  const end = () => {
    stop();
    for (const unwatch of watching) unwatch();
    watching = [];
  };
  bus.onLost(end);
  return {
    ...bus,
    close() {
      end();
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
