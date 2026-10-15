/** Collect a picked YoreFS folder without exposing its host paths to Gecko. */
export interface DirectoryEntry {
  readonly name?: string;
  readonly path?: string | null;
  readonly type?: string;
}

export interface DirectoryUploadFile {
  readonly path: string;
  readonly base64: string;
}

function safeSegment(name: string): boolean {
  return (
    !!name &&
    name !== "." &&
    name !== ".." &&
    !/[\\/]/.test(name) &&
    ![...name].some((char) => {
      const code = char.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

export async function collectDirectoryUpload(
  rootPath: string,
  listEntries: (path: string) => Promise<DirectoryEntry[]>,
  readFile: (entry: DirectoryEntry, signal: AbortSignal) => Promise<string>,
  signal: AbortSignal,
): Promise<DirectoryUploadFile[]> {
  const files: DirectoryUploadFile[] = [];
  async function visit(folder: string, relative: string): Promise<void> {
    if (signal.aborted) throw signal.reason;
    for (const entry of await listEntries(folder)) {
      if (signal.aborted) throw signal.reason;
      const name = entry.name;
      const entryPath = entry.path;
      if (!name || !safeSegment(name) || !entryPath)
        throw new Error(`Invalid file entry: ${entry.name || "unnamed"}`);
      const path = relative ? `${relative}/${name}` : name;
      if (entry.type === "folder") await visit(entryPath, path);
      else files.push({ path, base64: await readFile(entry, signal) });
    }
  }
  await visit(rootPath, "");
  return files;
}
