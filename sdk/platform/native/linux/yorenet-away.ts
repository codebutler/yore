// Whether the synced folders and the web site go on once the user has logged
// out: systemd runs `yore-netd` a second way then (yore-netd-away.service), and
// logind keeps the user's services for it (`linger`).
import type { YoreNetAway } from "../../yorenet-service.ts";
import { DBusError, type DBusConnection } from "./dbus/connection.ts";
import { readProperties, text } from "./dbus/objects.ts";
import type { DBusValue } from "./dbus/wire.ts";

const UNIT = "yore-netd-away.service";
const SYSTEMD = "org.freedesktop.systemd1";
const LOGIN = "org.freedesktop.login1";

type SystemdCall = (
  member: string,
  signature: string,
  body: readonly DBusValue[],
) => Promise<readonly DBusValue[]>;

/** Asks the user's own systemd, on the session bus. */
const systemd =
  (session: () => Promise<DBusConnection>): SystemdCall =>
  async (member, signature, body) =>
    (await session()).call({
      destination: SYSTEMD,
      path: "/org/freedesktop/systemd1",
      interface: `${SYSTEMD}.Manager`,
      member,
      signature,
      body,
    });

const isEnabled = async (services: SystemdCall) =>
  text((await services("GetUnitFileState", "s", [UNIT]))[0]) === "enabled";

/** Whether the user has them go on; false when nobody says so. */
export const goesOnAway = (session: DBusConnection): Promise<boolean> =>
  isEnabled(systemd(() => Promise.resolve(session))).catch(() => false);

export function yoreNetAway(options: {
  /** The user's services are on the session bus, logind on the system's. */
  readonly session: () => Promise<DBusConnection>;
  readonly system: () => Promise<DBusConnection>;
  readonly uid: number;
  /** Remembers that the user's services were kept for this alone. */
  readonly kept: { get(): boolean; set(on: boolean): void };
}): YoreNetAway {
  const { uid, kept } = options;
  const services = systemd(options.session);
  const lingers = async () => {
    const user = `/org/freedesktop/login1/user/_${String(uid)}`;
    const now = await readProperties(await options.system(), LOGIN, user, `${LOGIN}.User`);
    return now["Linger"] === true;
  };
  const linger = async (on: boolean) => {
    try {
      await (
        await options.system()
      ).call({
        destination: LOGIN,
        path: "/org/freedesktop/login1",
        interface: `${LOGIN}.Manager`,
        member: "SetUserLinger",
        signature: "ubb",
        body: [uid, on, true],
        interactive: true,
        // Where an administrator has to allow it, one is asked meanwhile.
        timeout: 0,
      });
    } catch (error) {
      if (
        error instanceof DBusError &&
        /AccessDenied|InteractiveAuthorizationRequired|NotAuthorized/.test(error.code)
      )
        throw new Error("Nothing changed. An administrator has to allow this.", { cause: error });
      throw error;
    }
  };
  /** Only what was kept for this is let go. */
  const letGo = async () => {
    if (!kept.get()) return;
    await linger(false);
    kept.set(false);
  };
  return {
    read: async () => (await isEnabled(services)) && (await lingers()),
    async set(on) {
      if (!on) {
        await services("DisableUnitFiles", "asb", [[UNIT], false]);
        await services("Reload", "", []);
        // One that runs, as under another desktop, which is not Yore's.
        await services("StopUnit", "ss", [UNIT, "replace"]).catch((error: unknown) => {
          if (!(error instanceof DBusError && error.code.endsWith(".NoSuchUnit"))) throw error;
        });
        await letGo();
        return;
      }
      if (!(await lingers())) {
        // Noted first: what ends in between must not leave it on for good.
        kept.set(true);
        try {
          await linger(true);
        } catch (error) {
          kept.set(false);
          throw error;
        }
      }
      try {
        await services("EnableUnitFiles", "asbb", [[UNIT], false, false]);
        await services("Reload", "", []);
      } catch (error) {
        await letGo();
        throw error;
      }
    },
  };
}
