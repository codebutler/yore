import { createNativeServiceStorage, createNativeStorage } from "./desktop.ts";
import { bindServiceStorageHost } from "../../sdk/platform/service-storage-host.ts";
import { bindStorageHost } from "../../sdk/platform/storage-host.ts";
import { recordUpload, listUploads } from "../../sdk/system/nostr/internal/audit.ts";
import { kvGet, kvSet, kvVersions } from "../../sdk/system/web/storage.ts";

const [profile, mode] = Bun.argv.slice(2);
if (!profile || !mode) throw new TypeError("profile and mode required");
const storage = createNativeServiceStorage(profile);
const release = bindServiceStorageHost(storage);
const settings = createNativeStorage(profile);
const releaseSettings = bindStorageHost(settings);
try {
  const config = await import("../../sdk/system/web/config.ts");
  if (mode === "write") {
    config.setServingEnabled(false);
    await recordUpload({
      sha256: "aa".repeat(32),
      url: "https://example.invalid/upload",
      server: "https://example.invalid",
      mime: "image/png",
      size: 5,
      uploadedAt: 100,
      sourceApp: "fixture",
    });
    await kvSet("fixture", { count: 1, nested: ["a", null] });
    await kvSet("fixture", { count: 2, nested: ["a", null] });
  } else if (mode === "read") {
    const rows = await listUploads();
    const value = await kvGet("fixture");
    const versions = await kvVersions("fixture");
    console.log(JSON.stringify({ rows, value, versions, serving: config.getServingEnabledSync() }));
  } else throw new TypeError("invalid mode");
} finally {
  release();
  await storage.dispose();
  releaseSettings();
  settings.dispose();
}
