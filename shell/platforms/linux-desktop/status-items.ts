// The tray icons of other programs (StatusNotifierItem, and com.canonical
// .dbusmenu for their menus), as icons in Yore's tray.
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import {
  list,
  number,
  properties,
  readProperties,
  text,
  type Properties,
} from "../../../sdk/platform/native/linux/dbus/objects.ts";
import { Variant, type DBusValue } from "../../../sdk/platform/native/linux/dbus/wire.ts";
import { pngDataUrlFromRgba } from "../../../sdk/platform/pixels-png.ts";
import { Menu, type CanvasPixels } from "../../../sdk/gui/toolkit.ts";
import {
  iconById,
  patchIcon,
  putIcon,
  removeIcon,
  setHandler,
} from "../../../sdk/system/tray/internal/model.ts";
import { checkSvg, MOST_SIDE, pictureOf } from "./pictures.ts";

const WATCHER = "org.kde.StatusNotifierWatcher";
const WATCHER_PATH = "/StatusNotifierWatcher";
const ITEM = "org.kde.StatusNotifierItem";
const MENU = "com.canonical.dbusmenu";
/** The size a tray glyph is drawn from. */
const GLYPH = 32;
/** One sent larger than this is made smaller. */
const MOST_SHOWN = 128;
/** The changes a program says in one go are read together. */
const MENU_MS = 50;

/** The picture of an `a(iiay)` (big-endian ARGB) nearest above the glyph's
 *  size, else the largest. */
export function pickPixmap(value: DBusValue | undefined): CanvasPixels | null {
  let best: { width: number; height: number; argb: Uint8Array } | null = null;
  for (const each of list(value)) {
    const [w, h, argb] = list(each);
    const [width, height] = [number(w), number(h)];
    if (!(argb instanceof Uint8Array) || width <= 0 || height <= 0) continue;
    if (width > MOST_SIDE || height > MOST_SIDE) continue;
    if (argb.length !== width * height * 4) continue;
    const nearer =
      !best || (best.width < GLYPH ? width > best.width : width >= GLYPH && width < best.width);
    if (nearer) best = { width, height, argb };
  }
  if (!best) return null;
  const { width, height, argb: data } = best;
  return pictureOf(
    { width, height, data, row: width * 4, each: 4, red: 1, green: 2, blue: 3, alpha: 0 },
    MOST_SHOWN,
  );
}

/** A menu layout `(ia{sv}av)` as Yore's menu; `activate` is told the row. */
export function menuOfLayout(layout: DBusValue | undefined, activate: (id: number) => void): Menu {
  const [, , children] = list(layout);
  const root = new Menu();
  for (const child of list(children)) {
    // Each is a variant holding the same structure.
    const held = child instanceof Variant ? child.value : child;
    const [id, values] = list(held);
    const row = properties(values);
    if (row["visible"] === false) continue;
    // One underscore marks an access key; two are an underscore.
    const label = text(row["label"]).replace(/__|_/g, (mark) => (mark === "__" ? "_" : ""));
    const submenu = row["children-display"] === "submenu";
    const item = submenu ? menuOfLayout(held, activate) : new Menu();
    item.text(label).enabled(row["enabled"] !== false);
    if (row["type"] === "separator") item.separator();
    const toggle = text(row["toggle-type"]);
    if (toggle)
      item.indicator(toggle === "radio" ? "radio" : "check").checked(row["toggle-state"] === 1);
    if (!submenu && row["type"] !== "separator")
      item.onClick(() => {
        activate(number(id));
      });
    root.add(item);
  }
  return root;
}

/** Where a registered item is: some give their name, some only a path. */
export function itemAddress(service: string, sender: string): { name: string; path: string } {
  if (service.startsWith("/")) return { name: sender, path: service };
  const slash = service.indexOf("/");
  if (slash > 0) return { name: service.slice(0, slash), path: service.slice(slash) };
  return { name: service, path: "/StatusNotifierItem" };
}

/** An item's picture: one in its own colours, or the shape of one that takes
 *  the tray's. */
export type StatusPicture = { readonly pixels: CanvasPixels } | { readonly mask: string };

/** An icon theme's file as a picture. One named `-symbolic` is drawn in a
 *  single colour that stands for the text's around it. */
export async function themePicture(
  file: string,
  bytes: Uint8Array,
  decode: (bytes: Uint8Array) => Promise<CanvasPixels>,
): Promise<StatusPicture> {
  const type = /-symbolic(?:-ltr|-rtl)?\.(svg|png)$/.exec(file)?.[1];
  if (type === "svg") {
    checkSvg(bytes);
    return { mask: `data:image/svg+xml;base64,${Buffer.from(bytes).toString("base64")}` };
  }
  const pixels = await decode(bytes);
  // The desktop reads a mask itself, so it is given one of its own making.
  return type ? { mask: pngDataUrlFromRgba(pixels.width, pixels.height, pixels.data) } : { pixels };
}

const drawnAs = (picture: StatusPicture | null) => ({
  pixels: picture && "pixels" in picture ? picture.pixels : null,
  mask: picture && "mask" in picture ? picture.mask : null,
});

export interface StatusItemsOptions {
  /** The picture of an icon theme's icon, or null where there is none.
   *  `program`: who names it, by its address on the bus. */
  icon(name: string, folder: string, program: string): Promise<StatusPicture | null>;
  /** `program` has no icon here any more. */
  gone?(program: string): void;
}

/** How long an icon waits for its picture before it shows without. */
const PICTURE_MS = 150;

export async function serveStatusItems(
  bus: DBusConnection,
  options: StatusItemsOptions,
): Promise<() => void> {
  const items = new Map<string, { owner: string; stop(): void }>();

  const add = (address: { name: string; path: string }, sender: string) => {
    const key = `${address.name}${address.path}`;
    if (items.has(key)) return;
    const id = `status:${key}`;
    let menuPath = "";
    let refreshing = 0;
    const call = (member: string, signature = "", body: readonly DBusValue[] = []) => {
      bus
        .call({
          destination: address.name,
          path: address.path,
          interface: ITEM,
          member,
          signature,
          body,
        })
        .catch((error: unknown) => {
          console.warn(`[tray] ${key} did not take ${member}:`, String(error));
        });
    };
    /** The same one for as long as the icon is there: it may be open. */
    const menu = new Menu().onOpen(() => {
      aboutToShow()
        .then((changed) => {
          if (changed) menuAgain();
        })
        .catch(() => {});
    });
    let drawn = "";
    const callMenu = (member: string, signature: string, body: readonly DBusValue[]) =>
      bus.call({
        destination: address.name,
        path: menuPath,
        interface: MENU,
        member,
        signature,
        body,
      });
    /** Some fill the menu only when it is about to be shown. Whether it
     *  changed for that. */
    const aboutToShow = async () => {
      const [changed] = await callMenu("AboutToShow", "i", [0]);
      return changed === true;
    };
    const activate = (row: number) => {
      callMenu("Event", "isvu", [
        row,
        "clicked",
        new Variant("i", 0),
        Math.floor(Date.now() / 1000) >>> 0,
      ]).catch((error: unknown) => {
        console.warn(`[tray] ${key}'s menu did not answer:`, String(error));
      });
    };
    const readMenu = async () => {
      const path = menuPath;
      if (!path) return;
      const [, layout] = await callMenu("GetLayout", "iias", [0, -1, []]);
      const icon = iconById(id);
      if (!items.has(key) || !icon || path !== menuPath) return;
      const now = JSON.stringify(layout, (_key, value: unknown) =>
        value instanceof Map ? [...value] : typeof value === "bigint" ? String(value) : value,
      );
      // One that is open is not drawn again for nothing.
      if (now !== drawn) menu.replaceItems(menuOfLayout(layout, activate).items().slice());
      drawn = now;
      if (icon.spec.get().menu !== menu) patchIcon(id, { menu });
    };
    let stale = false;
    let reading: Promise<void> | null = null;
    /** Reads it after a change. Never tells the program that it is about to be
     *  shown: one that changes it for that would be asked again without end. */
    const menuAgain = () => {
      stale = true;
      reading ??= (async () => {
        while (stale && items.has(key)) {
          await new Promise((resolve) => setTimeout(resolve, MENU_MS));
          stale = false;
          await readMenu().catch(() => {});
        }
        reading = null;
      })();
    };
    const picture = async (item: Properties): Promise<StatusPicture | null> => {
      const urgent = item["Status"] === "NeedsAttention";
      const name = (urgent && text(item["AttentionIconName"])) || text(item["IconName"]);
      const drawn =
        (urgent && pickPixmap(item["AttentionIconPixmap"])) || pickPixmap(item["IconPixmap"]);
      // A name is a sharper picture where the theme has it.
      const themed = name ? await options.icon(name, text(item["IconThemePath"]), sender) : null;
      return themed ?? (drawn && { pixels: drawn });
    };
    let last: Promise<unknown> = Promise.resolve();
    /** An icon's pictures are read one after the other, and of those that wait
     *  only the newest: a program that changes it fast still ends with its last. */
    const pictureInTurn = (item: Properties, isCurrent: () => boolean) => {
      const mine = last.then(() => (isCurrent() ? picture(item) : null));
      last = mine.catch(() => {});
      return mine;
    };
    const refresh = async () => {
      const mine = ++refreshing;
      const item = await readProperties(bus, address.name, address.path, ITEM);
      const isCurrent = () => mine === refreshing && items.has(key);
      const drawing = item["YoreIcon"] ? Promise.resolve(null) : pictureInTurn(item, isCurrent);
      const shown = await Promise.race([
        drawing,
        new Promise<"later">((resolve) => setTimeout(resolve, PICTURE_MS, "later")),
      ]);
      if (!isCurrent()) return;
      if (item["Status"] === "Passive") {
        removeIcon(id);
        return;
      }
      const [, , title] = list(item["ToolTip"]);
      const fresh = !iconById(id);
      const look = {
        label: plain(text(title)) || text(item["Title"]) || text(item["Id"]),
        icon: text(item["YoreIcon"]) || "px-app",
        // Until its picture is there: the one it had, or the glyph.
        ...(shown === "later" ? {} : drawnAs(shown)),
        attention: item["Status"] === "NeedsAttention",
      };
      if (fresh) putIcon({ id, ...look });
      else patchIcon(id, look);
      if (shown === "later")
        drawing.then(
          (late) => {
            if (isCurrent() && iconById(id)) patchIcon(id, drawnAs(late));
          },
          (error: unknown) => {
            console.warn(`[tray] ${key}'s picture cannot be shown:`, String(error));
          },
        );
      const menuOnly = item["ItemIsMenu"] === true;
      const path = text(item["Menu"]);
      const menuMoved = path !== menuPath;
      menuPath = path === "/" || path === "/NO_DBUSMENU" ? "" : path;
      // One that is only a menu opens it on a click too.
      setHandler(
        id,
        "click",
        menuOnly && menuPath
          ? null
          : (at) => {
              call(at.button === 1 ? "SecondaryActivate" : "Activate", "ii", [at.x | 0, at.y | 0]);
            },
      );
      if (menuPath) {
        if (fresh || menuMoved) {
          await aboutToShow().catch(() => false);
          await readMenu();
        }
      } else
        setHandler(id, "contextMenu", (at) => {
          call("ContextMenu", "ii", [at.x | 0, at.y | 0]);
        });
    };
    // A program says each thing that changed; they are read together.
    let soon: ReturnType<typeof setTimeout> | null = null;
    const again = () => {
      soon ??= setTimeout(() => {
        soon = null;
        refresh().catch((error: unknown) => {
          if (items.has(key)) console.warn(`[tray] ${key} could not be read:`, String(error));
        });
      }, 20);
    };
    const stops = [
      bus.subscribe({ sender: address.name, path: address.path, interface: ITEM }, again),
      bus.subscribe({ sender: address.name, interface: MENU }, ({ path }) => {
        if (path === menuPath) menuAgain();
      }),
    ];
    items.set(key, {
      owner: sender,
      stop() {
        if (soon) clearTimeout(soon);
        for (const stop of stops) stop();
        removeIcon(id);
      },
    });
    bus.emit(WATCHER_PATH, WATCHER, "StatusNotifierItemRegistered", {
      signature: "s",
      body: [key],
    });
    again();
  };
  const drop = (key: string) => {
    const item = items.get(key);
    if (!item) return;
    items.delete(key);
    item.stop();
    if (![...items.values()].some(({ owner }) => owner === item.owner)) options.gone?.(item.owner);
    bus.emit(WATCHER_PATH, WATCHER, "StatusNotifierItemUnregistered", {
      signature: "s",
      body: [key],
    });
  };

  const stops = [
    bus.serve(WATCHER_PATH, [
      {
        name: WATCHER,
        methods: {
          RegisterStatusNotifierItem: {
            in: "s",
            out: "",
            call([service], message) {
              const sender = message.sender ?? "";
              add(itemAddress(text(service), sender), sender);
              return undefined;
            },
          },
          RegisterStatusNotifierHost: { in: "s", out: "", call: () => undefined },
        },
        properties: {
          RegisteredStatusNotifierItems: { signature: "as", read: () => [...items.keys()] },
          IsStatusNotifierHostRegistered: { signature: "b", read: () => true },
          ProtocolVersion: { signature: "i", read: () => 0 },
        },
        signals: {
          StatusNotifierItemRegistered: "s",
          StatusNotifierItemUnregistered: "s",
          StatusNotifierHostRegistered: "",
        },
      },
    ]),
    bus.subscribe(
      {
        sender: "org.freedesktop.DBus",
        interface: "org.freedesktop.DBus",
        member: "NameOwnerChanged",
      },
      ({ body = [] }) => {
        if (body[2] !== "") return;
        for (const [key, item] of items)
          if (item.owner === body[0] || key.startsWith(`${text(body[0])}/`)) drop(key);
      },
    ),
  ];
  if (!(await bus.own(WATCHER))) {
    for (const stop of stops) stop();
    throw new Error("Another program keeps the tray here");
  }
  bus.emit(WATCHER_PATH, WATCHER, "StatusNotifierHostRegistered");
  return () => {
    bus.disown(WATCHER);
    for (const stop of stops) stop();
    for (const key of items.keys()) drop(key);
  };
}

function plain(markup: string): string {
  return markup.replace(/<[^>]*>/g, "").trim();
}
