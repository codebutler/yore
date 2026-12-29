// The Start menu over a Linux system's programs: the folders Yore's own menu
// has, then the user's places and Settings.
import type { StartMenuItem } from "../../taskbar/start-menu-instance.ts";
import { openApp } from "../../../sdk/system/apps.ts";
import { glyphForApp } from "../../../sdk/system/icons.ts";
import type { GlyphIcon } from "../../../sdk/platform/renderer/glyph-contract.ts";
import type { LinuxPrograms } from "./programs.ts";

const FOLDERS: readonly (readonly [category: string, label: string, icon: GlyphIcon])[] = [
  ["accessories", "Accessories", "px-toolcase"],
  ["development", "Development", "px-code"],
  ["game", "Games", "px-gamepad"],
  ["internet", "Internet", "px-cloud"],
  ["legacy", "Legacy", "px-save"],
  ["media", "Media", "px-image"],
  ["personal", "Personal", "px-avatar-square"],
  ["reference", "Reference", "px-library-2"],
  ["studio", "Studio", "px-easel"],
  ["system", "System", "px-cpu"],
  ["desk", "Work", "px-briefcase"],
];

export function linuxStartMenuItems(programs: LinuxPrograms, home: string): StartMenuItem[] {
  const menu = programs.menu();
  const program = ({ id, entry }: { id: string; entry: { name: string } }): StartMenuItem => ({
    label: entry.name,
    icon: glyphForApp(id),
    appId: id,
    activate: () => openApp(id),
  });
  const folder = (label: string, icon: GlyphIcon, category: string): StartMenuItem[] => {
    const items = menu.get(category);
    return items?.length
      ? [
          {
            label,
            icon: { base: "px-folder", inside: icon },
            submenuItems: () => items.map(program),
          },
        ]
      : [];
  };
  const known = new Set([...FOLDERS.map(([category]) => category), "setting"]);
  return [
    ...FOLDERS.flatMap(([category, label, icon]) => folder(label, icon, category)),
    // A program of a folder with no name of its own is on the menu itself.
    ...[...menu]
      .filter(([category]) => !known.has(category))
      .flatMap(([, list]) => list.map(program)),
    { separator: true },
    {
      label: "Home",
      icon: "px-home",
      activate: () => programs.start("filer", { files: [home] }),
    },
    {
      label: "Computer",
      icon: "px-computer",
      activate: () => programs.start("filer", { files: ["/"] }),
    },
    ...folder("Settings", "px-settings-cog", "setting"),
  ];
}
