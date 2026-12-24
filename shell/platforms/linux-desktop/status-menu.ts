// A program's menu (com.canonical.dbusmenu) as one of Yore's, for as long as
// the program shows it: each layout it sends changes the same menu, so one
// that is open follows, its open submenus with it.
import { list, number, properties, text } from "../../../sdk/platform/native/linux/dbus/objects.ts";
import { Variant, type DBusValue } from "../../../sdk/platform/native/linux/dbus/wire.ts";
import { Menu } from "../../../sdk/gui/toolkit.ts";

/** What of a row is shown. */
interface Row {
  readonly id: number;
  readonly label: string;
  readonly kind: "row" | "separator" | "header" | "submenu";
  readonly enabled: boolean;
  readonly icon: string;
  readonly toggle: "check" | "radio" | null;
  readonly on: boolean;
}

/** A menu or a submenu, and the rows it shows. */
interface Level {
  readonly menu: Menu;
  drawn: string;
}

export interface StatusMenuOptions {
  /** The user picked the row. */
  activate(id: number): void;
  /** The menu (0) or the submenu of this row is about to be shown. */
  opening?(id: number): void;
}

export interface StatusMenu {
  readonly menu: Menu;
  /** Shows a layout `(ia{sv}av)`. */
  show(layout: DBusValue | undefined): void;
}

export function statusMenu(options: StatusMenuOptions): StatusMenu {
  const newLevel = (id: number): Level => ({
    menu: new Menu().onOpen(() => options.opening?.(id)),
    drawn: "[]",
  });
  const root = newLevel(0);
  let submenus = new Map<number, Level>();

  const itemOf = (row: Row, submenu: Level | undefined): Menu => {
    if (row.kind === "separator") return new Menu().separator();
    const item = (submenu?.menu ?? new Menu())
      .text(row.label)
      .icon(row.icon || null)
      .enabled(row.enabled);
    if (row.kind === "header") return item.header();
    if (submenu) return item;
    if (row.toggle) item.indicator(row.toggle).checked(row.on);
    return item.onClick(() => {
      options.activate(row.id);
    });
  };

  const fill = (level: Level, children: DBusValue | undefined, kept: Map<number, Level>) => {
    const rows: Row[] = [];
    for (const child of list(children)) {
      // Each is a variant holding the same structure.
      const [id, values, below] = list(child instanceof Variant ? child.value : child);
      const row = rowOf(number(id), properties(values));
      if (!row) continue;
      rows.push(row);
      if (row.kind !== "submenu") continue;
      const submenu = submenus.get(row.id) ?? newLevel(row.id);
      kept.set(row.id, submenu);
      fill(submenu, below, kept);
    }
    // One that is open is not drawn again for nothing.
    const drawn = JSON.stringify(rows);
    if (drawn === level.drawn) return;
    level.drawn = drawn;
    level.menu.replaceItems(
      rows.map((row) => itemOf(row, row.kind === "submenu" ? kept.get(row.id) : undefined)),
    );
  };

  return {
    menu: root.menu,
    show(layout) {
      const kept = new Map<number, Level>();
      fill(root, list(layout)[2], kept);
      submenus = kept;
    },
  };
}

function rowOf(id: number, values: ReturnType<typeof properties>): Row | null {
  if (values["visible"] === false) return null;
  const toggle = text(values["toggle-type"]);
  const kind = () => {
    if (values["type"] === "separator") return "separator";
    if (values["children-display"] === "submenu") return "submenu";
    return values["x-yore-header"] === true ? "header" : "row";
  };
  return {
    id,
    // One underscore marks an access key; two are an underscore.
    label: text(values["label"]).replace(/__|_/g, (mark) => (mark === "__" ? "_" : "")),
    kind: kind(),
    enabled: values["enabled"] !== false,
    // Yore's own glyphs, which follow the theme.
    icon: text(values["x-yore-icon"]),
    toggle: toggle ? (toggle === "radio" ? "radio" : "check") : null,
    on: values["toggle-state"] === 1,
  };
}
