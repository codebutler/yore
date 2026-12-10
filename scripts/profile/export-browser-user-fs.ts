import { inventoryBrowserHome } from "../../sdk/system/files/internal/browser-file-operations.ts";
import { exportUserFsTransfer } from "../../sdk/system/files/internal/user-fs-transfer.ts";

type ByteWriter = {
  write(bytes: Uint8Array): Promise<void>;
};

/** Keep the browser filesystem idle while exporting. The caller supplies a
 * file-backed writer so the complete VFS never becomes one in-memory Blob.
 * Automatically inventories the active OPFS Home or IndexedDB fallback. */
export async function writeBrowserUserFsTransfer(writer: ByteWriter): Promise<void> {
  const inventory = await inventoryBrowserHome();
  for await (const chunk of exportUserFsTransfer(inventory)) await writer.write(chunk);
}

type SaveHandle = {
  createWritable(): Promise<ByteWriter & { close(): Promise<void>; abort(): Promise<void> }>;
};

/** Call from a user click: the save picker needs transient user activation.
 * A browser without file-backed save support must refuse rather than allocate
 * the full profile export in memory. */
export async function saveBrowserUserFsTransfer(): Promise<void> {
  const host = globalThis as {
    showSaveFilePicker?: (options: unknown) => Promise<SaveHandle>;
  };
  if (!host.showSaveFilePicker)
    throw new Error("This browser cannot stream a profile export to a file");
  const handle = await host.showSaveFilePicker({
    suggestedName: "yore-user-fs.ndjson",
    types: [
      { description: "Yore user filesystem", accept: { "application/x-ndjson": [".ndjson"] } },
    ],
  });
  const writer = await handle.createWritable();
  try {
    await writeBrowserUserFsTransfer(writer);
    await writer.close();
  } catch (error) {
    try {
      await writer.abort();
    } catch (abortError) {
      throw new AggregateError([error, abortError], "VFS export and cleanup both failed", {
        cause: error,
      });
    }
    throw error;
  }
}
