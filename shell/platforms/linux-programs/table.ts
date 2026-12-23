// Programs of the Linux desktop's own that are packaged as apps are, and are
// no app of YoreOS: each folder here is one, by its id.
import type { AppManifest } from "../../../sdk/system/apps.ts";
import { manifest as chooser } from "./chooser/manifest.ts";
import { manifest as filePicker } from "./file-picker/manifest.ts";
import { manifest as settingsDisplays } from "./settings-displays/manifest.ts";
import { manifest as settingsPower } from "./settings-power/manifest.ts";
import { manifest as wallpaper } from "./wallpaper/manifest.ts";

export const LINUX_PROGRAMS: Readonly<Record<string, AppManifest>> = {
  chooser,
  "file-picker": filePicker,
  "settings-displays": settingsDisplays,
  "settings-power": settingsPower,
  wallpaper,
};
