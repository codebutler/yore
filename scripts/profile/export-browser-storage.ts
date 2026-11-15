// Run in the already booted browser desktop:
// await (await import('/scripts/profile/export-browser-storage.ts')).downloadStorageSection()
// This is only the preferences/service section of a future full profile
// migration. It does not claim to move files, media or engine journals.
import { exportProfileStorage } from "../../sdk/platform/profile-transfer.ts";
import { serviceStorageHost } from "../../sdk/platform/service-storage-host.ts";
import { storageHost } from "../../sdk/platform/storage-host.ts";

export async function downloadStorageSection(): Promise<void> {
  const snapshot = await exportProfileStorage(storageHost(), serviceStorageHost());
  const blob = new Blob([JSON.stringify(snapshot)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = "yore-storage-section-v1.json";
    link.click();
  } finally {
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 0);
  }
}
