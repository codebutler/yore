// The computer's battery (UPower) and its screen's brightness (the kernel's
// backlight, set through logind, which lets the user at the screen).
import { readdirSync, readFileSync } from "node:fs";
import type { DBusConnection } from "./dbus/connection.ts";
import { number, readProperties, type Properties } from "./dbus/objects.ts";

const UPOWER = "org.freedesktop.UPower";
/** What UPower shows for all of the computer's batteries as one. */
const DISPLAY = `/org/freedesktop/UPower/devices/DisplayDevice`;

export interface Battery {
  /** 0 to 100. */
  readonly level: number;
  readonly charging: boolean;
  /** Minutes until it is empty, or full; null while that is not known. */
  readonly minutes: number | null;
}

/** Null on a computer that has no battery. */
export function readBattery(device: Properties): Battery | null {
  if (device["IsPresent"] !== true) return null;
  const state = number(device["State"]);
  // 1: charging; 4: full; 5: waiting to charge.
  const charging = state === 1 || state === 4 || state === 5;
  const seconds = number(device[charging ? "TimeToFull" : "TimeToEmpty"]);
  return {
    level: Math.round(number(device["Percentage"])),
    charging,
    minutes: seconds ? Math.round(seconds / 60) : null,
  };
}

/** Hears whether the computer runs on its battery, now and at each change:
 *  only when UPower says so, for one that is plugged in would be put to
 *  sleep. */
export function followOnBattery(
  bus: DBusConnection,
  changed: (onBattery: boolean) => void,
): () => void {
  let stopped = false;
  const path = "/org/freedesktop/UPower";
  const read = () => {
    readProperties(bus, UPOWER, path, UPOWER)
      .then((all) => all["OnBattery"] === true)
      .catch(() => false)
      .then((is) => {
        if (!stopped) changed(is);
      })
      .catch((error: unknown) => {
        console.warn("[linux] on battery:", String(error));
      });
  };
  const stop = bus.subscribe(
    { sender: UPOWER, path, interface: "org.freedesktop.DBus.Properties" },
    read,
  );
  read();
  return () => {
    stopped = true;
    stop();
  };
}

/** Hears the battery now and each time it changes; null for none. */
export function followBattery(
  bus: DBusConnection,
  changed: (battery: Battery | null) => void,
): () => void {
  let stopped = false;
  const read = () => {
    readProperties(bus, UPOWER, DISPLAY, `${UPOWER}.Device`)
      .then((device) => {
        if (!stopped) changed(readBattery(device));
      })
      .catch(() => {
        // No UPower here.
        if (!stopped) changed(null);
      });
  };
  const stop = bus.subscribe(
    { sender: UPOWER, path: DISPLAY, interface: "org.freedesktop.DBus.Properties" },
    read,
  );
  read();
  return () => {
    stopped = true;
    stop();
  };
}

/** Brightens or dims the built-in screen by `by` (-1 to 1); resolves with
 *  how bright it is (0 to 1), or null where the computer cannot. */
export async function changeBrightness(
  bus: DBusConnection,
  by: number,
  root = "/sys/class/backlight",
): Promise<number | null> {
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return null;
  }
  const [name] = names;
  if (name === undefined) return null;
  const read = (file: string) => Number(readFileSync(`${root}/${name}/${file}`, "utf8"));
  const most = read("max_brightness");
  // Never all the way: a dark screen cannot be found again.
  const next = Math.min(1, Math.max(0.02, read("brightness") / most + by));
  await bus.call({
    destination: "org.freedesktop.login1",
    path: "/org/freedesktop/login1/session/auto",
    interface: "org.freedesktop.login1.Session",
    member: "SetBrightness",
    signature: "ssu",
    body: ["backlight", name, Math.round(next * most)],
  });
  return next;
}
