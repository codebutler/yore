// Programs that start with the session: the `.desktop` files in the
// `autostart` folder of each configuration folder (the freedesktop.org
// Desktop Application Autostart Specification).
import { join } from "node:path";
import { shownIn, type DesktopEntry } from "../../../sdk/platform/native/linux/desktop-entry.ts";
import { DESKTOP_NAMES, readDesktopEntries, type LinuxPrograms } from "./programs.ts";
import { findExecutable } from "../../../sdk/platform/native/linux/scopes.ts";

/** Those that start here: neither hidden, another desktop's, nor of a program
 *  that is gone. */
export function autostarted(
  entries: readonly DesktopEntry[],
  exists: (program: string) => boolean,
): DesktopEntry[] {
  return entries.filter(
    (entry) =>
      shownIn({ ...entry, noDisplay: false }, DESKTOP_NAMES) &&
      entry.extra["X-GNOME-Autostart-enabled"] !== "false" &&
      // systemd starts these itself.
      entry.extra["X-systemd-skip"] !== "true" &&
      (!entry.tryExec || exists(entry.tryExec)),
  );
}

export async function startAutostart(
  programs: Pick<LinuxPrograms, "run">,
  configFolders: readonly string[],
  say: (name: string) => void,
): Promise<void> {
  const entries = readDesktopEntries(configFolders.map((folder) => join(folder, "autostart")));
  const path = process.env["PATH"] ?? "/usr/bin";
  for (const entry of autostarted(entries, (name) => findExecutable(name, path) !== null)) {
    say(entry.name);
    // (Most of what starts with a session shows no window.)
    await programs.run(entry, {}, { quiet: true }).catch((error: unknown) => {
      console.warn(`[linux-desktop] ${entry.id} did not start:`, String(error));
    });
  }
}
