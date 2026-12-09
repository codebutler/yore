// Native desktop ProfileMigrationHost: surfaces pending imported browser
// folder grants (`yore-host-mounts`) and mounts them once explicitly
// reauthorized by the user (#2706).

import type { HostDirectoryGrant } from "../../../platform/host-directory.ts";
import { mountHostFolder } from "../../files/internal/host-mount.ts";
import type {
  AuthorizedHostMountInfo,
  PendingHostMountGrant,
  ProfileMigrationHost,
  ProfileMigrationStatus,
} from "../../profile-migration.ts";

export interface NativeHostDirectoryReauthorizer {
  pendingReauthorizations(): Promise<readonly PendingHostMountGrant[]>;
  authorizedMounts(): Promise<readonly AuthorizedHostMountInfo[]>;
  reauthorizePending(key: string): Promise<HostDirectoryGrant | null>;
  dismissPending(key: string): Promise<void>;
}

export function createNativeProfileMigrationHost(
  hostDirectory: NativeHostDirectoryReauthorizer,
  options?: {
    readonly mountGrant?: typeof mountHostFolder;
  },
): ProfileMigrationHost {
  const mount = options?.mountGrant ?? mountHostFolder;
  return {
    canExport: false,
    canReauthorizeHostMounts: true,
    async inspectStatus(): Promise<ProfileMigrationStatus> {
      const [pendingHostMounts, authorizedHostMounts] = await Promise.all([
        hostDirectory.pendingReauthorizations(),
        hostDirectory.authorizedMounts(),
      ]);
      return {
        canExport: false,
        canReauthorizeHostMounts: true,
        homeBackend: "sqlite",
        owners: [],
        unknownOwners: [],
        redownloadableCaches: [],
        localSettingCount: 0,
        browserHostMounts: [],
        pendingHostMounts,
        authorizedHostMounts,
      };
    },
    async reauthorizeHostMount(key: string) {
      const grant = await hostDirectory.reauthorizePending(key);
      if (!grant) return null;
      const mountedPath = await mount({ grant });
      return { mountedPath };
    },
    async dismissHostMount(key: string) {
      await hostDirectory.dismissPending(key);
    },
  };
}
