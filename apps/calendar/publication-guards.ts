export function safeSubscriptionFolderName(name: string): string {
  const clean = [...name.replace(/[/\\:*?"<>|]+/g, " ")]
    .map((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127 ? " " : character;
    })
    .join("")
    .trim();
  return clean && clean !== "." && clean !== ".." ? clean : "Subscribed Calendar";
}

export async function forgetPublication<T>(
  id: string,
  settings: Record<string, T & { path: string }>,
  remove: (path: string) => Promise<unknown>,
  save: () => void,
): Promise<void> {
  if (!settings[id]) return;
  try {
    await remove(settings[id].path);
  } catch (error) {
    if ((error as { code?: string } | null)?.code !== "ENOENT" && !/\bENOENT\b/.test(String(error)))
      throw error;
  }
  delete settings[id];
  save();
}

export async function reportCalendarAction(
  action: () => Promise<unknown>,
  report: (message: string) => Promise<unknown> | void,
): Promise<void> {
  try {
    await action();
  } catch (error) {
    try {
      await report(error instanceof Error ? error.message : String(error));
    } catch (reportError) {
      console.error("[calendar] could not report action failure", error, reportError);
    }
  }
}

export function stalePublicationIds(
  settings: Record<string, unknown>,
  folders: readonly { id: string; pending?: boolean }[],
): string[] {
  if (folders.some((folder) => folder.pending)) return [];
  const present = new Set(folders.map((folder) => folder.id));
  return Object.keys(settings).filter((id) => !present.has(id));
}
