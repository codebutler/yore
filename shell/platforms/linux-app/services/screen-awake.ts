// A film this app plays keeps the screen on, asked for as any program does
// (`org.freedesktop.ScreenSaver`), on Yore's desktop or another.
import { errorText } from "../../../../sdk/std/errors.ts";
import {
  connectDBus,
  sessionBusAddress,
  type DBusConnection,
} from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { bindScreenAwakeHost } from "../../../../sdk/platform/screen-awake.ts";
import { bindSeam } from "../../seams.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";

const SAVER = {
  destination: "org.freedesktop.ScreenSaver",
  path: "/org/freedesktop/ScreenSaver",
  interface: "org.freedesktop.ScreenSaver",
};

/** Holds over `bus`, as `label`. */
export function screenHold(
  bus: () => Promise<Pick<DBusConnection, "call">>,
  label: string,
): (why: string) => () => void {
  return (why) => {
    const asked = bus().then(async (made) => {
      const [cookie] = await made.call({
        ...SAVER,
        member: "Inhibit",
        signature: "ss",
        body: [label, why],
      });
      return { made, cookie };
    });
    asked.catch((error: unknown) => {
      console.warn("[screen] it may go off:", errorText(error));
    });
    return () => {
      asked
        .then(({ made, cookie }) =>
          cookie === undefined
            ? undefined
            : made.call({ ...SAVER, member: "UnInhibit", signature: "u", body: [cookie] }),
        )
        .catch(() => {
          // It was never held, or ended with the desktop.
        });
    };
  };
}

const bindAwake: SingleAppBinding = ({ app }) => {
  let bus: Promise<DBusConnection> | null = null;
  const unbind = bindSeam("bindScreenAwakeHost", () =>
    bindScreenAwakeHost({
      hold: screenHold(() => (bus ??= connectDBus(sessionBusAddress())), app.manifest.label),
    }),
  );
  return () => {
    unbind();
    bus?.then(
      (made) => {
        made.close();
      },
      () => {},
    );
  };
};
export default bindAwake;
