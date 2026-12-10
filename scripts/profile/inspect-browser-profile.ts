/** Read-only preflight for browser-to-native profile migration. It lists
 * storage owners, not rows or values. An unrecognized owner must be resolved
 * before the caller can claim the transfer covered the whole profile. */
import { inspectBrowserProfileOwners } from "../../sdk/platform/profile-bundle.ts";

export {
  classifyBrowserProfileOwner,
  inspectBrowserProfileOwners,
  type BrowserProfileInventory,
  type BrowserProfileOwner,
  type BrowserStorageCatalog,
  type ProfileOwnerState,
} from "../../sdk/platform/profile-bundle.ts";

/** Save the names-only preflight for the native compositor. The browser asks
 * where to write it before any owner is enumerated. */
export async function saveBrowserProfileOwnerInventory(): Promise<void> {
  const host = globalThis as typeof globalThis & {
    showSaveFilePicker?: (options: {
      suggestedName: string;
      types: { description: string; accept: Record<string, string[]> }[];
    }) => Promise<{
      createWritable(): Promise<{
        write(data: string): Promise<void>;
        close(): Promise<void>;
        abort(): Promise<void>;
      }>;
    }>;
  };
  if (!host.showSaveFilePicker)
    throw new Error("This browser cannot save a profile owner inventory");
  const handle = await host.showSaveFilePicker({
    suggestedName: "yore-profile-owners.json",
    types: [
      { description: "Yore profile owner inventory", accept: { "application/json": [".json"] } },
    ],
  });
  const writer = await handle.createWritable();
  try {
    await writer.write(JSON.stringify(await inspectBrowserProfileOwners()) + "\n");
    await writer.close();
  } catch (error) {
    try {
      await writer.abort();
    } catch {
      // Keep the enumeration or write error.
    }
    throw error;
  }
}
