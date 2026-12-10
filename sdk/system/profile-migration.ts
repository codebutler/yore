// System service for browser-to-native profile migration (#2706).
// Browser hosts provide unified atomic single-file profile export; native
// desktop hosts provide reauthorization and management of imported browser
// folder grants (`yore-host-mounts`).

import type {
  BrowserHomeBackend,
  BrowserHostMountGrant,
  BrowserProfileOwner,
  ProfileBundleSection,
  ProfileBundleSectionSummary,
} from "../platform/profile-bundle.ts";

export type ProfileHomeBackend = BrowserHomeBackend | "sqlite";

export type ProfileOwnerSummary = BrowserProfileOwner;
export type ProfileHostMountGrantLabel = BrowserHostMountGrant;

export interface PendingHostMountGrant {
  readonly key: string;
  readonly name: string;
  readonly importedAt: number;
}

export interface AuthorizedHostMountInfo {
  readonly key: string;
  readonly name: string;
  readonly path: string;
  readonly authorizedAt: number;
}

export interface ProfileMigrationStatus {
  readonly canExport: boolean;
  readonly canReauthorizeHostMounts: boolean;
  readonly homeBackend: ProfileHomeBackend;
  readonly owners: readonly ProfileOwnerSummary[];
  readonly unknownOwners: readonly ProfileOwnerSummary[];
  readonly redownloadableCaches: readonly ProfileOwnerSummary[];
  readonly localSettingCount: number;
  readonly browserHostMounts: readonly ProfileHostMountGrantLabel[];
  readonly pendingHostMounts: readonly PendingHostMountGrant[];
  readonly authorizedHostMounts: readonly AuthorizedHostMountInfo[];
}

export interface ProfileExportProgress {
  readonly step: string;
  readonly fraction: number;
}

export interface ProfileExportReceipt {
  readonly bundleId: string;
  readonly filename: string;
  readonly homeBackend: BrowserHomeBackend;
  readonly totalBytes: number;
  readonly sha256: string;
  readonly ownerCount: number;
  readonly localSettingCount: number;
  readonly hostMountGrants: readonly ProfileHostMountGrantLabel[];
  readonly sections: Readonly<Record<ProfileBundleSection, ProfileBundleSectionSummary>>;
}

export interface ProfileMigrationHost {
  readonly canExport: boolean;
  readonly canReauthorizeHostMounts: boolean;
  inspectStatus(): Promise<ProfileMigrationStatus>;
  exportBrowserProfile?(
    passphrase: string,
    options?: {
      readonly onProgress?: (progress: ProfileExportProgress) => void;
    },
  ): Promise<ProfileExportReceipt | null>;
  reauthorizeHostMount?(key: string): Promise<{ readonly mountedPath: string | null } | null>;
  dismissHostMount?(key: string): Promise<void>;
}

let current: ProfileMigrationHost | null = null;

export function bindProfileMigrationHost(host: ProfileMigrationHost): () => void {
  if (current) throw new Error("Profile migration host is already bound");
  current = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === host) current = null;
  };
}

export function profileMigrationSupported(): boolean {
  return current !== null;
}

export function canExportBrowserProfile(): boolean {
  return current?.canExport ?? false;
}

export async function inspectProfileMigrationStatus(): Promise<ProfileMigrationStatus> {
  if (!current) {
    return {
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
    };
  }
  return current.inspectStatus();
}

export async function exportBrowserProfileArchive(
  passphrase: string,
  options?: {
    readonly onProgress?: (progress: ProfileExportProgress) => void;
  },
): Promise<ProfileExportReceipt | null> {
  if (!current?.canExport || !current.exportBrowserProfile)
    throw new Error("Browser profile export is unavailable on this host");
  return current.exportBrowserProfile(passphrase, options);
}

export async function reauthorizeImportedHostMount(
  key: string,
): Promise<{ readonly mountedPath: string | null } | null> {
  if (!current?.canReauthorizeHostMounts || !current.reauthorizeHostMount)
    throw new Error("Host folder reauthorization is unavailable on this host");
  return current.reauthorizeHostMount(key);
}

export async function dismissImportedHostMount(key: string): Promise<void> {
  if (!current?.canReauthorizeHostMounts || !current.dismissHostMount)
    throw new Error("Host folder reauthorization is unavailable on this host");
  return current.dismissHostMount(key);
}

export async function listPendingHostMountReauthorizations(): Promise<
  readonly PendingHostMountGrant[]
> {
  if (!current) return [];
  const status = await current.inspectStatus();
  return status.pendingHostMounts;
}
