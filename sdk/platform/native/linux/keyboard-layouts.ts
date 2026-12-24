// The keyboard layouts the computer has (xkeyboard-config's list).
import { readFile } from "node:fs/promises";
import type { KeyboardLayout } from "../../input-devices.ts";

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
