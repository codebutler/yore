// Single-file atomic browser profile transfer entry point (#2706).
// Prefer Settings ▸ Security ▸ Profile Transfer in the desktop UI so your
// passphrase never enters the browser console.
export {
  inspectBrowserProfileStatus,
  saveBrowserProfileBundle,
  writeBrowserProfileBundle,
} from "../../sdk/system/profile-migration/internal/browser-exporter.ts";
