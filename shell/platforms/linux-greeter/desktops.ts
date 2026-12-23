// The desktops installed on this computer that a login can start: the
// Wayland sessions (`wayland-sessions/*.desktop`). Those of X11 need a server
// started for them, which is not done here.
import { accessSync, constants, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  launchCommands,
  parseDesktopEntry,
  type DesktopEntry,
} from "../../../sdk/platform/native/linux/desktop-entry.ts";
import type { SessionStart } from "./login.ts";

export interface LoginDesktop {
  readonly id: string;
  readonly name: string;
  readonly command: readonly string[];
  /** What it calls itself to its programs (`XDG_CURRENT_DESKTOP`). */
  readonly names: readonly string[];
}

/** Yore's own, there even when no file names a desktop: a login must lead
 *  somewhere. */
export const YORE: LoginDesktop = {
  id: "yore",
  name: "Yore",
  command: ["yore-session"],
  names: ["Yore"],
};

function runs(program: string, path: string): boolean {
  const files = program.includes("/")
    ? [program]
    : path
        .split(":")
        .filter(Boolean)
        .map((folder) => join(folder, program));
  return files.some((file) => {
    try {
      accessSync(file, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

/** The desktops in `folders`' `wayland-sessions`, the first of an id
 *  standing for it. */
export function listDesktops(
  folders: readonly string[],
  options: { readonly locale?: string; readonly path?: string } = {},
): readonly LoginDesktop[] {
  const { locale = "", path = "/usr/local/bin:/usr/bin:/bin" } = options;
  const found = new Map<string, DesktopEntry | null>();
  for (const folder of folders) {
    const sessions = join(folder, "wayland-sessions");
    let files: string[];
    try {
      files = readdirSync(sessions);
    } catch {
      continue;
    }
    for (const file of files) {
      const id = file.replace(/\.desktop$/, "");
      if (id === file || found.has(id)) continue;
      try {
        // One that is hidden here hides those further on.
        found.set(id, parseDesktopEntry(id, readFileSync(join(sessions, file), "utf8"), locale));
      } catch {
        // One that cannot be read is no desktop.
      }
    }
  }
  const desktops = [...found].flatMap(([id, entry]): LoginDesktop[] => {
    if (!entry || entry.noDisplay) return [];
    const [command] = launchCommands(entry);
    if (!command?.[0] || !runs(entry.tryExec ?? command[0], path)) return [];
    return [{ id, name: entry.name, command, names: entry.desktopNames ?? [] }];
  });
  if (!desktops.some((each) => each.id === YORE.id)) desktops.push(YORE);
  return desktops.sort(
    (a, b) => Number(b.id === YORE.id) - Number(a.id === YORE.id) || a.name.localeCompare(b.name),
  );
}

/** greetd puts the arguments together again and gives them to a shell. */
const forShell = (argument: string) =>
  /^[\w@%+=:,./-]+$/.test(argument) ? argument : `'${argument.replaceAll("'", `'\\''`)}'`;

/** What greetd is to start for `desktop`, with the keyboard as it was used to
 *  type the password. */
export function sessionStart(
  desktop: LoginDesktop,
  keyboard: {
    readonly layout: string;
    readonly variant: string;
    /** The computer's own, which go with any layout: what kind of keyboard it
     *  is, and Caps Lock as Ctrl. */
    readonly model?: string;
    readonly options?: string;
  } | null,
): SessionStart {
  return {
    command: desktop.command.map(forShell),
    environment: [
      "XDG_SESSION_TYPE=wayland",
      `XDG_SESSION_DESKTOP=${desktop.names[0]?.toLowerCase() ?? desktop.id}`,
      ...(desktop.names.length ? [`XDG_CURRENT_DESKTOP=${desktop.names.join(":")}`] : []),
      ...(keyboard?.layout
        ? [
            `XKB_DEFAULT_LAYOUT=${keyboard.layout}`,
            `XKB_DEFAULT_VARIANT=${keyboard.variant}`,
            ...(keyboard.model ? [`XKB_DEFAULT_MODEL=${keyboard.model}`] : []),
            ...(keyboard.options ? [`XKB_DEFAULT_OPTIONS=${keyboard.options}`] : []),
          ]
        : []),
    ],
  };
}
