// Brings a browser's profile archive to this computer, for the panel that asks
// what of it (Settings, Security, Profile Transfer).
import { homedir } from "node:os";
import { join } from "node:path";
import { askDesktop } from "../../../../sdk/platform/native/linux/desktop-bus.ts";
import {
  connectDBus,
  sessionBusAddress,
} from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { xdgFolders } from "../../../../sdk/platform/native/linux/xdg.ts";
import { privateFolder } from "../../../../sdk/platform/native/private-folder.ts";
import { realFileOperations } from "../../../../sdk/platform/real-files.ts";
import { remoteAppsHost } from "../../../../sdk/platform/remote-apps.ts";
import { serviceStorageHost } from "../../../../sdk/platform/service-storage-host.ts";
import { storageHost } from "../../../../sdk/platform/storage-host.ts";
import { propertyAt } from "../../../../sdk/std/record.ts";
import { APPS, eligibleSaverIds } from "../../../../sdk/system/apps.ts";
import { appDataFolder, folder, stat } from "../../../../sdk/system/files.ts";
import { bringVersion } from "../../../../sdk/system/files/internal/real-file-versions.ts";
import { identityPersistence } from "../../../../sdk/system/identity/internal/identity-persistence.ts";
import {
  bindProfileMigrationHost,
  type ProfileImporter,
} from "../../../../sdk/system/profile-migration.ts";
import { createNativeStorage } from "../../../../scripts/native/storage.ts";
import { broughtSettingsFolder } from "../../macos-app/brought-settings.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { bindSeam } from "../../seams.ts";
import { linuxYoreFolders } from "../folders.ts";
import { openProfileArchive } from "../profile-import/import.ts";
import type { RealPlaces } from "../profile-import/places.ts";

/** Where things of the browser's Home have their places here. */
function places(now: Date): RealPlaces {
  const two = (part: number) => String(part).padStart(2, "0");
  const day = `${String(now.getFullYear())}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  return {
    home: folder("home"),
    folders: {
      Desktop: folder("desktop"),
      Documents: folder("documents"),
      Music: folder("music"),
      Movies: folder("movies"),
      Pictures: folder("pictures"),
      Games: folder("games"),
      Shared: folder("shared"),
      Site: folder("site"),
      Sync: folder("sync"),
    },
    appData: appDataFolder,
    beside: join(folder("documents"), `Yore Profile ${day}`),
  };
}

const importer: ProfileImporter = {
  open: (path, onProgress) =>
    openProfileArchive(
      path,
      {
        files: realFileOperations(),
        identity: identityPersistence(),
        services: serviceStorageHost(),
        settings: storageHost().local,
        savers: eligibleSaverIds,
        appSettings() {
          const at = broughtSettingsFolder(
            linuxYoreFolders(xdgFolders(process.env, homedir())).appData,
          );
          privateFolder(at);
          const store = createNativeStorage(at);
          return {
            get: (key) => store.local.get(key),
            set: (key, value) => {
              store.local.set(key, value);
            },
            close: () => {
              store.dispose();
            },
          };
        },
        places: places(new Date()),
        async keepVersion(file, version) {
          const entry = await stat(file);
          return typeof entry?.id === "string" && (await bringVersion(entry.id, version));
        },
        async running(apps) {
          const running = await remoteAppsHost()?.running(apps);
          return [...(running ?? [])].map((id) => propertyAt(APPS, id)?.label ?? id);
        },
      },
      onProgress,
    ),
  async earlierIdentities() {
    const earlier = await identityPersistence().earlierIdentities?.();
    return (earlier ?? []).map(({ nostrPubkey, screenName }) => ({
      pubkey: nostrPubkey,
      screenName,
    }));
  },
  async useIdentity(pubkey) {
    const store = identityPersistence();
    const again = (await store.earlierIdentities?.())?.find((one) => one.nostrPubkey === pubkey);
    if (!again || !store.replaceIdentity) throw new Error("That identity is not kept here.");
    await store.replaceIdentity(again);
  },
  async restart() {
    const bus = await connectDBus(sessionBusAddress());
    try {
      await askDesktop(bus, "Restart");
    } finally {
      bus.close();
    }
  },
};

const bindProfileMigration: SingleAppBinding = () =>
  bindSeam("bindProfileMigrationHost", () =>
    bindProfileMigrationHost({
      importer,
      canExport: false,
      canReauthorizeHostMounts: false,
      inspectStatus: () =>
        Promise.resolve({
          canExport: false,
          canReauthorizeHostMounts: false,
          homeBackend: "sqlite",
          owners: [],
          unknownOwners: [],
          redownloadableCaches: [],
          localSettingCount: 0,
          browserHostMounts: [],
          pendingHostMounts: [],
          authorizedHostMounts: [],
        }),
    }),
  );
export default bindProfileMigration;
