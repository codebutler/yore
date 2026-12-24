// Programs of the Linux desktop's own that are packaged as apps are: each
// folder here is one, by its id. Most are no app of YoreOS. One with an app's
// id is what that app is on Linux: an app whose engine is WebAssembly
// elsewhere, and here a program of the system's.
import type { AppManifest } from "../../../sdk/system/apps.ts";
import { manifest as berrrywine } from "./berrrywine/manifest.ts";
import { manifest as berrrywineClassic } from "./berrrywine-classic/manifest.ts";
import { manifest as champagne } from "./champagne/manifest.ts";
import { manifest as chooser } from "./chooser/manifest.ts";
import { manifest as dosbox } from "./dosbox/manifest.ts";
import { manifest as executor } from "./executor/manifest.ts";
import { manifest as filePicker } from "./file-picker/manifest.ts";
import { manifest as printDialog } from "./print-dialog/manifest.ts";
import { manifest as printing } from "./printing/manifest.ts";
import { manifest as pumpkin } from "./pumpkin/manifest.ts";
import { manifest as scummvm } from "./scummvm/manifest.ts";
import { manifest as settingsClock } from "./settings-clock/manifest.ts";
import { manifest as settingsDisplays } from "./settings-displays/manifest.ts";
import { manifest as settingsKeyboard } from "./settings-keyboard/manifest.ts";
import { manifest as settingsLanguage } from "./settings-language/manifest.ts";
import { manifest as settingsMouse } from "./settings-mouse/manifest.ts";
import { manifest as settingsNotifications } from "./settings-notifications/manifest.ts";
import { manifest as settingsPower } from "./settings-power/manifest.ts";
import { manifest as settingsSecrets } from "./settings-secrets/manifest.ts";
import { manifest as settingsSound } from "./settings-sound/manifest.ts";
import { manifest as settingsUsers } from "./settings-users/manifest.ts";
import { manifest as softwareUpdate } from "./software-update/manifest.ts";
import { manifest as wallpaper } from "./wallpaper/manifest.ts";

export const LINUX_PROGRAMS: Readonly<Record<string, AppManifest>> = {
  berrrywine,
  "berrrywine-classic": berrrywineClassic,
  champagne,
  chooser,
  dosbox,
  executor,
  "file-picker": filePicker,
  "print-dialog": printDialog,
  printing,
  pumpkin,
  scummvm,
  "settings-clock": settingsClock,
  "settings-displays": settingsDisplays,
  "settings-keyboard": settingsKeyboard,
  "settings-language": settingsLanguage,
  "settings-mouse": settingsMouse,
  "settings-notifications": settingsNotifications,
  "settings-power": settingsPower,
  "settings-secrets": settingsSecrets,
  "settings-sound": settingsSound,
  "settings-users": settingsUsers,
  "software-update": softwareUpdate,
  wallpaper,
};
