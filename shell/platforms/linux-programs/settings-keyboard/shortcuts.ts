// The desktop's own keys, as the panel lists them. A window's are read from
// its commands (WINDOW_COMMAND_CHORDS); the others are where they are named.
import { formatShortcut } from "../../../../sdk/gui/shortcuts.ts";
import {
  TILE_REGIONS,
  WINDOW_COMMAND_CHORDS,
} from "../../../../sdk/system/windows/internal/window-commands.ts";

export interface ShortcutRow {
  readonly keys: string;
  readonly does: string;
}
export interface ShortcutGroup {
  readonly label: string;
  readonly rows: readonly ShortcutRow[];
}

const windowRow = (id: string, does: string): ShortcutRow => {
  const chord = WINDOW_COMMAND_CHORDS[id];
  if (!chord) throw new Error(`No key for ${id}`);
  return { keys: formatShortcut(chord), does };
};

export const shortcutGroups = (): readonly ShortcutGroup[] => [
  {
    label: "Desktop",
    rows: [
      // shell/meta-tracker.ts, shell/run-key.ts, sdk/system/desktops.ts
      { keys: "Super", does: "Start menu" },
      { keys: "Alt+F2", does: "Run a program" },
      // linux-desktop/lock.ts
      { keys: "Super+L", does: "Lock the screen" },
      { keys: "Ctrl+Alt+Left / Right", does: "Desktop before or after" },
      // linux-desktop/typing.ts and scale-keys.ts
      { keys: "Ctrl+Alt+Space", does: "Next keyboard layout" },
      { keys: "Ctrl+Alt+Plus / Minus", does: "Larger or smaller picture" },
      // linux-desktop/screen.ts
      { keys: "Super+Alt+S", does: "Screen reader on or off" },
    ],
  },
  {
    label: "Windows",
    rows: [
      // shell/window-switcher-model.ts, command-palette.ts
      { keys: "Alt+Tab or Ctrl+`", does: "Switch windows" },
      { keys: formatShortcut("mod+shift+p"), does: "Find a command" },
      windowRow("window.minimize", "Minimize"),
      windowRow("window.maximize", "Maximize or restore"),
      windowRow("window.roll-up", "Roll up"),
      ...TILE_REGIONS.filter(({ region }) => WINDOW_COMMAND_CHORDS[`window.tile-${region}`]).map(
        ({ region, label }) =>
          windowRow(`window.tile-${region}`, `Fill the ${label.toLowerCase()} half`),
      ),
      windowRow("window.close", "Close"),
    ],
  },
  {
    label: "Pictures of the screen",
    rows: [
      // scripts/native/linux/desktop.ts, createPrintKeys
      { keys: "Print", does: "The whole screen" },
      { keys: "Shift+Print", does: "A part of it" },
      { keys: "Alt+Print", does: "The window" },
    ],
  },
];
