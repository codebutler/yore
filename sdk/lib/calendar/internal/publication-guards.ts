export function safeSubscriptionFolderName(name: string): string {
  const clean = Array.from(name.replace(/[/\\:*?"<>|]+/g, " "))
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
  settings: Partial<Record<string, T & { path: string }>>,
  remove: (path: string) => Promise<unknown>,
  save: () => void,
): Promise<void> {
  if (!settings[id]) return;
  try {
    await remove(settings[id].path);
  } catch (error) {
    const code =
      error !== null &&
      (typeof error === "object" || typeof error === "function") &&
      "code" in error
        ? error.code
        : undefined;
    if (code !== "ENOENT" && !/\bENOENT\b/.test(String(error))) throw error;
  }
  if (!Reflect.deleteProperty(settings, id)) {
    throw new TypeError("Cannot remove calendar publication settings");
  }
  save();
}

export async function reportCalendarAction(
  action: () => Promise<unknown>,
  report: (message: string) => unknown,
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
