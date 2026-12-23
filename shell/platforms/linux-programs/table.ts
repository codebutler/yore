// Programs of the Linux desktop's own that are packaged as apps are, and are
// no app of YoreOS: each folder here is one, by its id.
import type { AppManifest } from "../../../sdk/system/apps.ts";
import { manifest as filePicker } from "./file-picker/manifest.ts";
import { manifest as settingsSecrets } from "./settings-secrets/manifest.ts";
import { manifest as wallpaper } from "./wallpaper/manifest.ts";

export const LINUX_PROGRAMS: Readonly<Record<string, AppManifest>> = {
  "file-picker": filePicker,
  "settings-secrets": settingsSecrets,
  wallpaper,
};
