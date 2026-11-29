/** Open an installed app or VFS file from agent-browser without navigating menus.
 * Import this module through `agent-browser eval` after the desktop has booted. */
export type AgentOpenTarget =
  | { readonly app: string }
  | { readonly file: string; readonly with?: string };

export async function agentOpen(target: AgentOpenTarget): Promise<string> {
  const { APPS, openApp } = await import("../../sdk/system/apps.ts");
  if ("app" in target) {
    if (!Object.hasOwn(APPS, target.app)) throw new Error(`App is not installed: ${target.app}`);
    await openApp(target.app);
    return `Opened app ${target.app}`;
  }

  if (!target.file.startsWith("/")) throw new Error("File path must be absolute");
  const { stat } = await import("../../sdk/system/files.ts");
  const entry = await stat(target.file);
  if (!entry) throw new Error(`File does not exist: ${target.file}`);
  const { openEntry, openEntryWith } =
    await import("../../sdk/system/files/internal/file-opener.ts");
  if (target.with) {
    if (!Object.hasOwn(APPS, target.with)) throw new Error(`App is not installed: ${target.with}`);
    await openEntryWith(target.with, entry);
  } else {
    await openEntry(entry);
  }
  return `Opened file ${target.file}${target.with ? ` with ${target.with}` : ""}`;
}
