// The computer's clock and time zone, by systemd-timedated. It asks polkit
// before it changes anything, and polkit the user.
import type { SystemClock, SystemClockHost } from "../../system-clock.ts";
import { callAllowed } from "./dbus/allowed.ts";
import type { DBusConnection } from "./dbus/connection.ts";
import { list, readProperties, text, type Properties } from "./dbus/objects.ts";
import type { DBusValue } from "./dbus/wire.ts";

const TIMEDATE = "org.freedesktop.timedate1";
const AT = {
  destination: TIMEDATE,
  path: "/org/freedesktop/timedate1",
  interface: TIMEDATE,
} as const;
/** It says nothing when the clock was set right. */
const LOOK_MS = 10_000;

export const readClock = (from: Properties): SystemClock => ({
  zone: text(from["Timezone"]) || "UTC",
  network: from["CanNTP"] === true ? from["NTP"] === true : null,
  synchronized: from["NTPSynchronized"] === true,
});

export function followClock(
  bus: DBusConnection,
  changed: (clock: SystemClock | null) => void,
  every = LOOK_MS,
): () => void {
  let stopped = false;
  let told = "";
  const read = () => {
    readProperties(bus, TIMEDATE, AT.path, TIMEDATE)
      .then(readClock, () => null)
      .then((now) => {
        const said = JSON.stringify(now);
        if (stopped || said === told) return;
        told = said;
        changed(now);
      })
      .catch((error: unknown) => {
        console.warn("[clock]", String(error));
      });
  };
  // It ends when nobody asks it anything, so its name comes and goes.
  const stop = bus.subscribe(
    { path: AT.path, interface: "org.freedesktop.DBus.Properties", member: "PropertiesChanged" },
    read,
  );
  const timer = every ? setInterval(read, every) : null;
  read();
  return () => {
    stopped = true;
    stop();
    if (timer) clearInterval(timer);
  };
}

export function systemClock(open: () => Promise<DBusConnection>): SystemClockHost {
  const set = async (member: string, signature: string, ...body: readonly DBusValue[]) =>
    callAllowed(await open(), { ...AT, member, signature, body: [...body, true] });
  return {
    follow(changed) {
      let stop = () => {};
      let stopped = false;
      open().then(
        (bus) => {
          if (!stopped) stop = followClock(bus, changed);
        },
        () => {
          if (!stopped) changed(null);
        },
      );
      return () => {
        stopped = true;
        stop();
      };
    },
    async zones() {
      const [all] = await (await open()).call({ ...AT, member: "ListTimezones" });
      return list(all).map(text).filter(Boolean);
    },
    setZone: (zone) => set("SetTimezone", "sb", zone),
    setNetwork: (on) => set("SetNTP", "bb", on),
    // Microseconds since 1970, and that they are no difference to now.
    setTime: (time) => set("SetTime", "xbb", BigInt(time.getTime()) * 1000n, false),
  };
}
