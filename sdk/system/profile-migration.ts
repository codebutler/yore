// System service for browser-to-native profile migration (#2706).
// Browser hosts provide unified atomic single-file profile export; native
// desktop hosts provide reauthorization and management of imported browser
// folder grants (`yore-host-mounts`). Yore on Linux, whose files are the
// user's own, brings what an archive holds to them (`profileImporter`).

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

/** Who an archive's keys belong to, once its passphrase has opened them. */
export interface ProfileArchiveIdentity {
  readonly screenName: string | null;
  readonly pubkey: string;
  /** Whether this computer's user is that one already. */
  readonly isOurs: boolean;
}

/** What an archive holds that can be brought. */
export interface ProfileArchiveContents {
  readonly exportedAt: number;
  /** The site it was exported from. */
  readonly origin: string;
  readonly documents: {
    readonly files: number;
    readonly bytes: number;
    readonly versions: number;
  };
  readonly apps: { readonly files: number; readonly bytes: number };
  readonly settings: number;
  /** Whom it calls buddies, as they are shown. */
  readonly buddies: readonly string[];
  /** Who signed that all of it is as it was exported: this computer's user,
   *  somebody else, or nobody, as in an archive of an older Yore. */
  readonly signed: "user" | "other" | "nobody";
}

export interface ProfileImportChoices {
  /** The passphrase of the archive's keys, to become who they belong to. What
   *  speaks for other people (letters, contacts, chats) comes from an archive
   *  that was signed by who the user is here, or becomes, or see `letters`. */
  readonly passphrase: string | null;
  /** Be who its keys belong to, on this computer. */
  readonly become: boolean;
  /** Take its letters, contacts, calendars, chats and posts though nobody signed
   *  it: the user is, or becomes, who its keys belong to, was told that nothing
   *  proves it unchanged, and said so. An archive somebody else signed ignores it. */
  readonly letters: boolean;
  /** Take its buddies though nothing shows that it is the user's: they were
   *  shown the names, and said so. */
  readonly buddies: boolean;
  readonly documents: boolean;
  /** What apps keep, and the settings. */
  readonly apps: boolean;
  /** Whose data an app goes on with where there is another file of the same
   *  name here. The other one is kept beside. */
  readonly prefer: "archive" | "computer";
}

/** What became of it, in sentences. */
export interface ProfileImportReport {
  readonly brought: readonly string[];
  /** What there were two of. */
  readonly beside: readonly string[];
  /** What was not brought, and what to do about it. */
  readonly left: readonly string[];
  /** The user is somebody else now: programs that run do not know yet. */
  readonly needsRestart: boolean;
}

/** An archive that was read through, and is whole. */
export interface ProfileArchive {
  readonly contents: ProfileArchiveContents;
  /** Opens its keys, to show whose they are. Rejects when the passphrase is
   *  another. */
  identity(passphrase: string): Promise<ProfileArchiveIdentity>;
  bring(
    choices: ProfileImportChoices,
    onProgress?: (progress: ProfileExportProgress) => void,
  ): Promise<ProfileImportReport>;
}

/** Somebody this computer's user was before an archive's keys took over. */
export interface EarlierIdentity {
  readonly screenName: string | null;
  readonly pubkey: string;
}

/** Brings what a browser's archive holds to this computer. */
export interface ProfileImporter {
  /** Reads the archive at `path` through, changing nothing. */
  open(
    path: string,
    onProgress?: (progress: ProfileExportProgress) => void,
  ): Promise<ProfileArchive>;
  earlierIdentities(): Promise<readonly EarlierIdentity[]>;
  /** Makes the user one of those again, and the present one one of them. */
  useIdentity(pubkey: string): Promise<void>;
  /** Starts Yore again, so that every program knows who the user is. */
  restart(): Promise<void>;
}

export interface ProfileMigrationHost {
  readonly importer?: ProfileImporter;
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

/** What brings a browser's profile to this computer, or null where nothing
 *  does. */
export function profileImporter(): ProfileImporter | null {
  return current?.importer ?? null;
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
