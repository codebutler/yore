// The answers xdg-desktop-portal keeps for the questions it asks by itself
// (its Access dialog), in the store it shares with Flatpak
// (`flatpak permissions` shows the same).
import type { PortalPermission, PortalPermissionsHost } from "../../portal-permissions.ts";
import { DBusError, type DBusConnection } from "./dbus/connection.ts";
import { list, text } from "./dbus/objects.ts";
import type { DBusValue } from "./dbus/wire.ts";

const STORE = "org.freedesktop.impl.portal.PermissionStore";
const AT = {
  destination: STORE,
  path: "/org/freedesktop/impl/portal/PermissionStore",
  interface: STORE,
} as const;

/** Where each is kept: a table, and its row. */
const KEPT: Readonly<Record<PortalPermission["what"], readonly [table: string, id: string]>> = {
  picture: ["screenshot", "screenshot"],
  camera: ["devices", "camera"],
};
const ANSWERS: Readonly<Record<string, PortalPermission["value"]>> = {
  yes: "always",
  no: "never",
};
/** Nothing was ever kept there, or the computer has no portal. */
const NONE: ReadonlySet<string> = new Set([
  "org.freedesktop.portal.Error.NotFound",
  "org.freedesktop.DBus.Error.ServiceUnknown",
]);

/** `nameOf`: a program's name by its id; "" is all without one. */
export function portalPermissionStore(
  open: () => Promise<Pick<DBusConnection, "call">>,
  nameOf: (app: string) => string,
): PortalPermissionsHost {
  const row = async (what: PortalPermission["what"]): Promise<PortalPermission[]> => {
    const bus = await open();
    let apps: DBusValue | undefined;
    try {
      [apps] = await bus.call({ ...AT, member: "Lookup", signature: "ss", body: KEPT[what] });
    } catch (error) {
      if (error instanceof DBusError && NONE.has(error.code)) return [];
      throw error;
    }
    if (!(apps instanceof Map)) return [];
    return [...apps].flatMap(([key, said]) => {
      const app = text(key);
      const value = ANSWERS[text(list(said)[0])];
      return value ? [{ app, name: nameOf(app), what, value }] : [];
    });
  };
  return {
    list: async () => (await Promise.all([row("picture"), row("camera")])).flat(),
    async set({ app, what }, value) {
      const [table, id] = KEPT[what];
      const bus = await open();
      await bus.call(
        value === "ask"
          ? { ...AT, member: "DeletePermission", signature: "sss", body: [table, id, app] }
          : {
              ...AT,
              member: "SetPermission",
              signature: "sbssas",
              body: [table, true, id, app, [value === "always" ? "yes" : "no"]],
            },
      );
    },
  };
}
