/** Collect a picked YoreFS folder without exposing its host paths to Gecko. */
export interface DirectoryEntry {
  readonly name?: string;
  readonly path?: string | null;
  readonly type?: string;
  /** Where a symbolic link leads. */
  readonly linkTarget?: unknown;
}

export interface DirectoryUploadFile {
  readonly path: string;
  readonly source:
    | Blob
    | {
        readonly size: number;
        read(offset: number, length: number): Promise<Uint8Array>;
        close(): Promise<void>;
      };
}

export async function closePickerSources(
  sources: readonly DirectoryUploadFile["source"][],
): Promise<void> {
  await Promise.all(
    sources.map((source) =>
      source instanceof Blob ? Promise.resolve() : source.close().catch(() => {}),
    ),
  );
}

function safeSegment(name: string): boolean {
  return (
    !!name &&
    name !== "." &&
    name !== ".." &&
    !/[\\/]/.test(name) &&
    !Array.from(name).some((char) => {
      const code = char.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

export async function collectDirectoryUpload(
  rootPath: string,
  listEntries: (path: string) => Promise<DirectoryEntry[]>,
  readFile: (entry: DirectoryEntry, signal: AbortSignal) => Promise<DirectoryUploadFile["source"]>,
  signal: AbortSignal,
): Promise<DirectoryUploadFile[]> {
  const files: DirectoryUploadFile[] = [];
  async function visit(folder: string, relative: string): Promise<void> {
    signal.throwIfAborted();
    for (const entry of await listEntries(folder)) {
      signal.throwIfAborted();
      const name = entry.name;
      const entryPath = entry.path;
      if (!name || !safeSegment(name) || !entryPath)
        throw new Error(`Invalid file entry: ${entry.name || "unnamed"}`);
      const path = relative ? `${relative}/${name}` : name;
      // What a link leads to was not picked, and may hold this folder.
      if (entry.linkTarget) continue;
      if (entry.type === "folder") await visit(entryPath, path);
      else {
        files.push({ path, source: await readFile(entry, signal) });
        signal.throwIfAborted();
      }
    }
  }
  try {
    await visit(rootPath, "");
    return files;
  } catch (error) {
    await closePickerSources(files.map((file) => file.source));
    throw error;
  }
}
