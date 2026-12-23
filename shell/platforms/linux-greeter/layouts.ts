// The keyboard layouts the computer has (xkeyboard-config's list), and the one
// it is set to.
import { readFile } from "node:fs/promises";
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { readProperties, text } from "../../../sdk/platform/native/linux/dbus/objects.ts";

export interface KeyboardLayout {
  /** xkb's names (`de`, `nodeadkeys`; no variant is ""). */
  readonly layout: string;
  readonly variant: string;
  readonly name: string;
}

const LIST = "/usr/share/X11/xkb/rules/evdev.lst";

export function parseLayouts(rules: string): readonly KeyboardLayout[] {
  const found: KeyboardLayout[] = [];
  let section = "";
  for (const line of rules.split("\n")) {
    const heading = /^!\s*(\w+)/.exec(line);
    if (heading) section = heading[1] ?? "";
    const [, id = "", rest = ""] = /^\s+(\S+)\s+(.+?)\s*$/.exec(line) ?? [];
    if (!id) continue;
    if (section === "layout") found.push({ layout: id, variant: "", name: rest });
    const variant = section === "variant" ? /^([\w-]+):\s*(.+)$/.exec(rest) : null;
    if (variant?.[1] && variant[2])
      found.push({ layout: variant[1], variant: id, name: variant[2] });
  }
  return found
    .filter((each) => each.layout !== "custom")
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function listLayouts(file = LIST): Promise<readonly KeyboardLayout[]> {
  return parseLayouts(await readFile(file, "utf8").catch(() => ""));
}

/** What `localectl` set for the whole computer; null where nothing is. */
export async function systemLayout(
  bus: DBusConnection,
): Promise<{ readonly layout: string; readonly variant: string } | null> {
  const locale = await readProperties(
    bus,
    "org.freedesktop.locale1",
    "/org/freedesktop/locale1",
    "org.freedesktop.locale1",
  );
  const layout = text(locale["X11Layout"]);
  return layout ? { layout, variant: text(locale["X11Variant"]) } : null;
}
