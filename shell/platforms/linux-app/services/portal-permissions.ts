// What the portal remembers of other programs, for the panel that lists it.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { sessionBusAddress } from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { parseDesktopEntry } from "../../../../sdk/platform/native/linux/desktop-entry.ts";
import { plainText } from "../../../../sdk/platform/native/linux/plain-text.ts";
import { portalPermissionStore } from "../../../../sdk/platform/native/linux/portal-permissions.ts";
import { xdgFolders } from "../../../../sdk/platform/native/linux/xdg.ts";
import { bindPortalPermissionsHost } from "../../../../sdk/platform/portal-permissions.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { bindSeam } from "../../seams.ts";
import { lazyBus } from "./bus.ts";

/** A program's name, by the id of its entry; the id itself for one that is no
 *  longer installed. */
function nameOf(app: string): string {
  if (!app) return "Programs without a name of their own";
  // (An id is no path, whatever was kept.)
  if (app.includes("/")) return plainText(app, 80);
  const { data, dataDirs } = xdgFolders(process.env, homedir());
  const file = [data, ...dataDirs]
    .map((folder) => join(folder, "applications", `${app}.desktop`))
    .find((path) => existsSync(path));
  const locale = process.env["LC_ALL"] || process.env["LC_MESSAGES"] || process.env["LANG"] || "";
  const entry = file ? parseDesktopEntry(app, readFileSync(file, "utf8"), locale) : null;
  return plainText(entry?.name ?? app, 80);
}

const bindPortalPermissions: SingleAppBinding = () => {
  const bus = lazyBus(sessionBusAddress);
  const unbind = bindSeam("bindPortalPermissionsHost", () =>
    bindPortalPermissionsHost(portalPermissionStore(() => bus.open(), nameOf)),
  );
  return () => {
    unbind();
    bus.close();
  };
};
export default bindPortalPermissions;
