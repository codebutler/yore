// How dates and times are written by a program on Linux: in the language the
// login has for them (`LC_TIME`), and in the computer's time zone, which may
// become another while the program runs.
import { intlLocale, useFormatLocale } from "../../format-locale.ts";
import { onLocalStorageKeyChange, readLocalStorage, writeLocalStorage } from "../../storage.ts";
import { systemPreference } from "../../system-preferences.ts";
import type { DBusConnection } from "./dbus/connection.ts";
import { followClock } from "./time-date.ts";

/** The zone, where the desktop tells every program of a new one. */
const ZONE = systemPreference("yore.time.zone");

type Environment = Readonly<Record<string, string | undefined>>;

/** What a login writes dates and times in. */
export const timeLocale = (env: Environment): string | undefined =>
  intlLocale(env["LC_ALL"] || env["LC_TIME"] || env["LANG"] || "");

const zoneNow = () => new Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The zone this program was started with for itself, which stays. */
const OWN_ZONE = process.env["TZ"];

/** Goes on in the computer's zone, which is `zone` now. */
function useTimeZone(zone: string): void {
  if (OWN_ZONE !== undefined || !zone || zoneNow() === zone) return;
  // Bun reads the zone again at either; without the name, the programs that
  // this one starts find the computer's for themselves.
  process.env["TZ"] = zone;
  delete process.env["TZ"];
  if (zoneNow() !== zone) process.env["TZ"] = zone;
}

/** Writes them as the login does, in the zone the desktop tells of. */
export function useComputerFormats(): () => void {
  const release = useFormatLocale(timeLocale(process.env));
  const stop = onLocalStorageKeyChange(ZONE, () => {
    useTimeZone(readLocalStorage(ZONE) ?? "");
  });
  return () => {
    stop();
    release();
  };
}

/** The desktop's part: tells every program the computer's zone when it
 *  becomes another. */
export function tellTimeZone(bus: DBusConnection): () => void {
  return followClock(
    bus,
    (clock) => {
      if (clock && clock.zone !== readLocalStorage(ZONE)) writeLocalStorage(ZONE, clock.zone);
    },
    0,
  );
}
