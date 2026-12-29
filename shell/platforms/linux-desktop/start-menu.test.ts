import { expect, test } from "bun:test";
import { iconAsset } from "../../../sdk/platform/icon-assets.ts";
import { bindAppRuntime } from "../../../sdk/system/apps.ts";
import type { StartMenuItem } from "../../taskbar/start-menu-instance.ts";
import type { LinuxPrograms } from "./programs.ts";
import { linuxStartMenuItems } from "./start-menu.ts";

test("every icon of the Start menu's own rows and folders is one there is", () => {
  const unbind = bindAppRuntime({ APPS: {} } as unknown as Parameters<typeof bindAppRuntime>[0]);
  try {
    // Every category has a program.
    const some = [{ id: "calc", entry: { name: "Calc" } }];
    const menu = { size: 1, get: () => some, [Symbol.iterator]: () => [].values() };
    const items = linuxStartMenuItems({ menu: () => menu } as unknown as LinuxPrograms, "/home/a");
    const folders = items.filter((item) => item.submenuItems);
    expect(folders.length).toBeGreaterThan(10);
    const names = (icon: StartMenuItem["icon"]): string[] =>
      typeof icon === "string"
        ? [icon]
        : icon && "base" in icon
          ? [icon.base, icon.inside].filter((name) => typeof name === "string")
          : [];
    const unknown = items.flatMap((item) => names(item.icon)).filter((name) => !iconAsset(name));
    expect(unknown).toEqual([]);
  } finally {
    unbind();
  }
});
