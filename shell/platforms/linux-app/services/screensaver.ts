// The screen saver, for an app that sets it up: its settings are kept in the
// store every app shares, which the desktop follows, and the desktop is asked
// to play one.
import { errorText } from "../../../../sdk/std/errors.ts";
import {
  connectDBus,
  sessionBusAddress,
  type DBusConnection,
} from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { askDesktop } from "../../../../sdk/platform/native/linux/desktop-bus.ts";
import { screenLockHost } from "../../../../sdk/platform/screen-lock.ts";
import { writeLocalStorage } from "../../../../sdk/platform/storage.ts";
import { notify } from "../../../../sdk/system/notify.ts";
import {
  readSaverConfig,
  SAVER_KEY,
  setScreensaverWorkerTransport,
} from "../../../../sdk/system/screensaver/internal/policy.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";

const bindSaver: SingleAppBinding = () => {
  let bus: Promise<DBusConnection> | null = null;
  const play = (id: string, preview: boolean) => {
    (bus ??= connectDBus(sessionBusAddress()))
      .then((made) => askDesktop(made, "PlaySaver", "sb", [id, preview]))
      .catch((error: unknown) => {
        notify(`The screen saver could not be shown: ${errorText(error)}`);
      });
  };
  const unset = setScreensaverWorkerTransport({
    getConfig: readSaverConfig,
    setConfig(partial) {
      const now = readSaverConfig();
      writeLocalStorage(
        SAVER_KEY,
        JSON.stringify({
          ...now,
          ...partial,
          enabled: { ...now.enabled, ...partial.enabled },
        }),
      );
    },
    previewSaver(id) {
      play(id, true);
      return true;
    },
    activateSaver(id) {
      play(id, false);
    },
    // The desktop offers only Yore's own savers (linux-desktop/programs.ts):
    // none of them is a file to ask about.
    allowSaver: () => Promise.resolve(true),
    lockScreen: () => screenLockHost()?.lock(),
  });
  return () => {
    unset();
    bus?.then(
      (made) => {
        made.close();
      },
      () => {},
    );
  };
};
export default bindSaver;
