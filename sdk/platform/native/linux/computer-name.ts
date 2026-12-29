// The computer's name is the system's host name; systemd's hostname service
// changes it, asking for an administrator's permission.
import { hostname } from "node:os";
import type { ComputerNameHost } from "../../computer-name.ts";
import type { DBusConnection } from "./dbus/connection.ts";

/** `name` as a host name: letters, digits and dashes, a dot between parts. */
export function asHostname(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, "-")
    .split(".")
    .map((part) => part.replace(/^-+|-+$/g, "").slice(0, 63))
    .filter(Boolean)
    .join(".")
    .slice(0, 64);
}

export function linuxComputerName(bus: () => Promise<DBusConnection>): ComputerNameHost {
  return {
    read: () => hostname(),
    async write(name) {
      const taken = asHostname(name);
      if (!taken) throw new Error("A computer's name needs a letter or a digit.");
      const system = await bus();
      const set = (member: string, value: string) =>
        system.call({
          destination: "org.freedesktop.hostname1",
          path: "/org/freedesktop/hostname1",
          interface: "org.freedesktop.hostname1",
          member,
          signature: "sb",
          body: [value, true],
          // It waits for the password.
          timeout: 180_000,
        });
      await set("SetStaticHostname", taken);
      return taken;
    },
  };
}
