// A movie this app plays keeps the screen on, asked for as any program does
// (`org.freedesktop.ScreenSaver`), on Yore's desktop or another.
import { errorText } from "../../../../sdk/std/errors.ts";
import {
  sessionBusAddress,
  type DBusConnection,
} from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { bindScreenAwakeHost } from "../../../../sdk/platform/screen-awake.ts";
import { bindSeam } from "../../seams.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { lazyBus } from "./bus.ts";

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
  const bus = lazyBus(sessionBusAddress);
  const unbind = bindSeam("bindScreenAwakeHost", () =>
    bindScreenAwakeHost({
      hold: screenHold(() => bus.open(), app.manifest.label),
    }),
  );
  return () => {
    unbind();
    bus.close();
  };
};
export default bindAwake;
