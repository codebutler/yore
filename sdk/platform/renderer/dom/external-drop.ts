import type { ExternalDropFile } from "../file-transfer-contract.ts";

async function snapshot(entry: FileSystemEntry): Promise<ExternalDropFile> {
  if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    const children: ExternalDropFile[] = [];
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
        reader.readEntries(resolve, reject);
      });
      if (!batch.length) break;
      for (const child of batch) children.push(await snapshot(child));
    }
    return { name: entry.name, children };
  }
  const file = await new Promise<File>((resolve, reject) => {
    (entry as FileSystemFileEntry).file(resolve, reject);
  });
  return snapshotFile(file);
}
async function snapshotFile(file: File): Promise<ExternalDropFile> {
  return {
    name: file.name,
    mime: file.type || "application/octet-stream",
    bytes: new Uint8Array(await file.arrayBuffer()),
  };
}

// Capture entries synchronously while the browser's drop data store is readable.
// A failed child rejects the whole snapshot; no partially read tree is delivered.
export function snapshotExternalDrop(data: DataTransfer | null): Promise<ExternalDropFile[]> {
  const items = Array.from(data?.items ?? []).filter((item) => item.kind === "file");
  const reads = items.length
    ? items.map((item) => {
        const entrySource: Partial<Pick<DataTransferItem, "webkitGetAsEntry">> = item;
        const entry = entrySource.webkitGetAsEntry?.();
        if (entry) return snapshot(entry);
        const file = item.getAsFile();
        if (!file) return Promise.reject(new Error("Could not read dropped item"));
        return snapshotFile(file);
      })
    : Array.from(data?.files ?? []).map(snapshotFile);
  return Promise.allSettled(reads).then((results) => {
    const failures = results.flatMap((result): unknown[] =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (failures.length) throw new AggregateError(failures, "Could not read dropped files");
    return results.map((result) => (result as PromiseFulfilledResult<ExternalDropFile>).value);
  });
}
