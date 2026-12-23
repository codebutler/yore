import { promiseFrom } from "../../sdk/std/promise.ts";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  inspectBrowserProfileOwners,
  parseProfileBundle,
  type ProfileBundleEvent,
  type BrowserHostMountInventory,
  type BrowserProfileInventory,
  type ProfileBundleHeader,
  type ProfileBundleSection,
  validateBrowserHostMountInventory,
} from "../../sdk/platform/profile-bundle.ts";
import { openIdentityTransfer } from "../../sdk/system/identity/internal/identity-transfer.ts";
import { profileBundleSigner } from "../../sdk/system/profile-migration/internal/bundle-signature.ts";
import { NATIVE_HOST_MOUNTS_FILE } from "./host-directory.ts";
import { promoteNewProfile } from "./exclusive-profile-rename.ts";
import { stageDiskJournalTransfer } from "./stage-disk-journal-transfer.ts";
import {
  stageHostMountGrants,
  type HostMountReauthorizationDecision,
  type HostMountReauthorizationPolicy,
} from "./stage-host-mounts.ts";
import { stageIdentityTransfer } from "./stage-identity-transfer.ts";
import { stageLocalMediaTransfer } from "./stage-local-media-transfer.ts";
import { stageNdkCacheTransfer } from "./stage-ndk-cache-transfer.ts";
import { stageProfileStorage } from "./stage-profile-storage.ts";
import { stageUserFsTransfer } from "./stage-user-fs-transfer.ts";
import { createNativeServiceStorage } from "./desktop.ts";

export type { HostMountReauthorizationDecision, HostMountReauthorizationPolicy };

export interface ProfileTransferSources {
  readonly inventory: BrowserProfileInventory;
  readonly hostMounts?: BrowserHostMountInventory;
  readonly hostMountReauthorizations?: HostMountReauthorizationPolicy;
  readonly storage: string;
  readonly userFs: string;
  readonly identity: string;
  /** Keep this in memory; never put it in argv, environment or a receipt. */
  readonly identityPassphrase: string;
  readonly diskJournal: string;
  readonly localMedia: string;
  readonly ndkCache: string;
  readonly bundleMeta?: {
    readonly bundleId: string;
    readonly bundleSha256: string;
    readonly homeBackend: "opfs" | "indexeddb";
    readonly exportedAt: number;
    /** Null: the archive is not signed. */
    readonly signedBy: string | null;
  };
}

export interface ComposeBundleOptions {
  /** Keep this in memory; never put it in argv, environment or a receipt. */
  readonly identityPassphrase: string;
  readonly hostMountReauthorizations?: HostMountReauthorizationPolicy;
}

type Section =
  | "storage"
  | "user-fs"
  | "identity"
  | "linux-disk"
  | "local-media"
  | "ndk-cache"
  | "host-mounts";
const DATA_SECTIONS: readonly Exclude<Section, "host-mounts">[] = [
  "storage",
  "user-fs",
  "identity",
  "linux-disk",
  "local-media",
  "ndk-cache",
];
const ALL_SECTIONS: readonly Section[] = [...DATA_SECTIONS, "host-mounts"];
const RECEIPTS: Record<Section, readonly [string, string]> = {
  storage: ["storage-import-receipt.json", "preferences-and-services"],
  "user-fs": ["vfs-import-receipt.json", "user-fs"],
  identity: ["identity-import-receipt.json", "identity"],
  "linux-disk": ["linux-disk-import-receipt.json", "linux-disk"],
  "local-media": ["local-media-import-receipt.json", "local-media"],
  "ndk-cache": ["ndk-cache-import-receipt.json", "ndk-cache"],
  "host-mounts": ["host-mounts-import-receipt.json", "host-mounts"],
};
const SECTION_CONTENT: Record<Section, readonly string[]> = {
  storage: ["yore-preferences.sqlite3", "yore-service-storage.sqlite3"],
  "user-fs": ["yore-user-fs.sqlite3"],
  identity: ["yore-identity.sqlite3"],
  "linux-disk": ["linux-disk"],
  "local-media": ["local-media"],
  "ndk-cache": ["yore-ndk-cache.sqlite3"],
  "host-mounts": [NATIVE_HOST_MOUNTS_FILE],
};
const SQLITE_SUFFIXES = ["", "-wal", "-shm", "-journal"];
const BUNDLE_SECTION_FILES: Record<ProfileBundleSection, string> = {
  storage: "storage.json",
  "user-fs": "user-fs.ndjson",
  identity: "identity.json",
  "linux-disk": "linux-disk.ndjson",
  "local-media": "local-media.ndjson",
  "ndk-cache": "ndk-cache.ndjson",
};

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Invalid profile transfer manifest or receipt");
  return value as Record<string, unknown>;
}

/** Recompute classifications, rather than trusting labels in an edited JSON
 * inventory. Unknown owners prevent a complete transfer. Nonempty browser
 * folder grants require explicit reauthorization, deferral, or dismissal. */
export async function validateTransferInventory(
  value: unknown,
  hostMounts?: unknown,
  hostMountReauthorizations?: HostMountReauthorizationPolicy,
): Promise<BrowserProfileInventory> {
  const inventory = record(value);
  if (
    !Array.isArray(inventory.owners) ||
    !Number.isSafeInteger(inventory.localSettingCount) ||
    (inventory.localSettingCount as number) < 0 ||
    inventory.owners.length > 4096
  )
    throw new TypeError("Invalid browser profile inventory");
  const owners = inventory.owners.map((value) => {
    const owner = record(value);
    if (
      (owner.kind !== "indexeddb" && owner.kind !== "cache") ||
      typeof owner.name !== "string" ||
      !owner.name
    )
      throw new TypeError("Invalid browser storage owner");
    return { kind: owner.kind, name: owner.name };
  });
  const keys = owners.map((owner) => `${owner.kind}:${owner.name}`);
  if (new Set(keys).size !== keys.length) throw new TypeError("Duplicate browser storage owner");
  const expected = await inspectBrowserProfileOwners({
    indexedDB: { databases: () => promiseFrom(() => owners.filter((o) => o.kind === "indexeddb")) },
    caches: {
      keys: () => promiseFrom(() => owners.filter((o) => o.kind === "cache").map((o) => o.name)),
    },
    localStorage: { length: inventory.localSettingCount as number },
  });
  if (!isDeepStrictEqual(expected, inventory))
    throw new TypeError("Browser profile inventory classification differs from its owners");
  const hasMountOwner = expected.owners.some(
    (owner) => owner.kind === "indexeddb" && owner.name === "yore-host-mounts",
  );
  if (hasMountOwner) {
    if (hostMounts === undefined)
      throw new Error("Browser folder grants need a read-only grant inventory");
    const grants = validateBrowserHostMountInventory(hostMounts).grants;
    if (grants.length) {
      const unresolved = grants.filter((grant) => {
        if (hostMountReauthorizations === "defer-all") return false;
        return !hostMountReauthorizations || !(grant.key in hostMountReauthorizations);
      });
      if (unresolved.length)
        throw new Error(
          `Browser folder grants need native reauthorization: ${unresolved.map((grant) => grant.name ?? grant.key).join(", ")}`,
        );
    }
  } else if (hostMounts !== undefined) {
    const grants = validateBrowserHostMountInventory(hostMounts).grants;
    if (grants.length) throw new Error("Browser folder grants changed after the owner inventory");
  }
  for (const owner of expected.uncovered) {
    if (owner.state === "unknown") throw new Error(`Unknown browser storage owner: ${owner.name}`);
    if (owner.state === "reauthorization-required" && owner.name !== "yore-host-mounts")
      throw new Error(`Browser folder grant needs native reauthorization: ${owner.name}`);
  }
  const names = new Set(expected.owners.map((owner) => `${owner.kind}:${owner.name}`));
  if (!names.has("indexeddb:yore-vfs") && !names.has("indexeddb:yore-files"))
    throw new Error(
      "Browser profile is missing required Home owner: indexeddb:yore-files or indexeddb:yore-vfs",
    );
  if (!names.has("indexeddb:yore-identity"))
    throw new Error("Browser profile is missing required owner: indexeddb:yore-identity");
  return expected;
}

async function receipt(root: string, section: Section): Promise<Record<string, unknown>> {
  const [file, name] = RECEIPTS[section];
  const value = record(JSON.parse(await readFile(join(root, file), "utf8")));
  if (
    value.schema !== 1 ||
    value.section !== name ||
    typeof value.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(value.sha256)
  )
    throw new TypeError(`Invalid ${section} import receipt`);
  return value;
}

async function assertRegularTree(path: string): Promise<void> {
  const stat = await lstat(path);
  if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory()))
    throw new TypeError("A staged profile contains a link or special file");
  if (stat.isDirectory())
    for (const child of await readdir(path)) {
      if (child.endsWith(".writing")) throw new Error("An unfinished staged write remains");
      await assertRegularTree(join(path, child));
    }
}

async function moveSection(root: string, profile: string, section: Section): Promise<void> {
  const source = join(root, section);
  const allowed = new Set<string>([RECEIPTS[section][0]]);
  for (const name of SECTION_CONTENT[section]) {
    if (name.endsWith(".sqlite3")) for (const suffix of SQLITE_SUFFIXES) allowed.add(name + suffix);
    else allowed.add(name);
  }
  const entries = await readdir(source);
  if (entries.some((entry) => !allowed.has(entry)))
    throw new Error(`Unexpected file in the ${section} stage`);
  for (const name of SECTION_CONTENT[section]) {
    if (name.endsWith(".sqlite3") && !entries.includes(name))
      throw new Error(`Missing ${name} from the ${section} stage`);
  }
  for (const entry of entries) {
    const path = join(source, entry);
    await assertRegularTree(path);
    await rename(path, join(profile, entry));
  }
}

async function verifyCrossSectionReferences(
  root: string,
  inventory: BrowserProfileInventory,
  receipts: Record<string, unknown>,
): Promise<void> {
  const ownerNames = new Set(inventory.owners.map((owner) => `${owner.kind}:${owner.name}`));
  const mediaReceipt = record(receipts["local-media"]);
  const mediaRows = mediaReceipt.entries;
  if (!Array.isArray(mediaRows)) throw new TypeError("Local media receipt has no entries");
  if (mediaRows.length && !ownerNames.has("cache:yore-media-local-v1"))
    throw new Error("Local media changed after the browser owner inventory");
  const ndkReceipt = record(receipts["ndk-cache"]);
  if (ndkReceipt.present !== ownerNames.has("indexeddb:yore-ndk-cache"))
    throw new Error("NDK cache presence changed after the browser owner inventory");
  const mediaUrls = new Set(mediaRows.map((row) => record(row).url));
  const storage = createNativeServiceStorage(join(root, "storage"));
  try {
    const uploads = await storage.transaction("nostr", ["uploads"], "readonly", (tx) =>
      tx.entries("uploads"),
    );
    for (const [, value] of uploads) {
      const row = record(value);
      if (
        typeof row.server === "string" &&
        row.server.endsWith(" (local)") &&
        (typeof row.url !== "string" || !mediaUrls.has(row.url))
      )
        throw new Error("A locally uploaded media record has no transferred bytes");
    }
  } finally {
    await storage.dispose();
  }
  const diskRoot = join(root, "linux-disk", "linux-disk");
  let modes: string[];
  try {
    modes = await readdir(diskRoot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    modes = [];
  }
  for (const mode of modes)
    if (!ownerNames.has(`indexeddb:yore-linux-disk-${mode}`))
      throw new Error(`Linux disk mode changed after the browser owner inventory: ${mode}`);
}

/** Build a fresh, complete profile at a path that does not exist. A failed
 * import cleans up only its own private staging root; renamex_np(RENAME_EXCL)
 * prevents replacing an existing profile even if it appears at the last
 * instant. This never opens or changes a running native profile. */
export async function composeNativeProfileTransfer(
  sources: ProfileTransferSources,
  destination: string,
): Promise<void> {
  const inventory = await validateTransferInventory(
    sources.inventory,
    sources.hostMounts,
    sources.hostMountReauthorizations,
  );
  const requested = resolve(destination);
  if (requested === dirname(requested))
    throw new TypeError("Profile destination must name a new directory");
  const parent = await realpath(dirname(requested));
  const target = join(parent, basename(requested));
  const parentInfo = await lstat(parent);
  if (!parentInfo.isDirectory()) throw new TypeError("Profile parent must be a real directory");
  try {
    await lstat(target);
    throw new Error("Profile destination exists");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const temporary = await mkdtemp(join(parent, ".yore-profile-import-"));
  let promoted = false;
  let failed = false;
  let failure: unknown;
  try {
    const hasMountOwner = inventory.owners.some(
      (owner) => owner.kind === "indexeddb" && owner.name === "yore-host-mounts",
    );
    await stageProfileStorage(
      JSON.parse(await readFile(sources.storage, "utf8")),
      join(temporary, "storage"),
    );
    await stageUserFsTransfer(sources.userFs, join(temporary, "user-fs"));
    await stageIdentityTransfer(
      sources.identity,
      sources.identityPassphrase,
      join(temporary, "identity"),
    );
    await stageDiskJournalTransfer(sources.diskJournal, join(temporary, "linux-disk"));
    await stageLocalMediaTransfer(sources.localMedia, join(temporary, "local-media"));
    await stageNdkCacheTransfer(sources.ndkCache, join(temporary, "ndk-cache"));
    const hostMountReceipt = await stageHostMountGrants(
      hasMountOwner,
      sources.hostMounts,
      join(temporary, "host-mounts"),
      sources.hostMountReauthorizations,
    );
    const receipts = Object.fromEntries(
      await Promise.all(
        ALL_SECTIONS.map(
          async (section) => [section, await receipt(join(temporary, section), section)] as const,
        ),
      ),
    );
    const settings = record(receipts.storage).settings;
    if (settings !== inventory.localSettingCount)
      throw new Error("Browser settings changed between inventory and export");
    await verifyCrossSectionReferences(temporary, inventory, receipts);
    const profile = join(temporary, "profile");
    await mkdir(profile, { mode: 0o700 });
    for (const section of ALL_SECTIONS) await moveSection(temporary, profile, section);
    const redownloadableCaches = inventory.owners
      .filter((owner) => owner.state === "redownloadable-cache")
      .map((owner) => owner.name);
    await writeFile(
      join(profile, "profile-import-receipt.json"),
      JSON.stringify({
        schema: 1,
        ...(sources.bundleMeta ? { bundle: sources.bundleMeta } : {}),
        sections: Object.fromEntries(
          DATA_SECTIONS.map((section) => [section, record(receipts[section]).sha256]),
        ),
        owners: inventory.owners,
        localSettingCount: inventory.localSettingCount,
        browserHostMounts: hostMountReceipt.status,
        ...(hostMountReceipt.grants.length ? { hostMountGrants: hostMountReceipt.grants } : {}),
        ...(redownloadableCaches.length
          ? { skippedRedownloadableCaches: redownloadableCaches }
          : {}),
      }) + "\n",
    );
    promoteNewProfile(profile, target);
    promoted = true;
  } catch (error) {
    failed = true;
    failure = error;
  }
  try {
    await rm(temporary, { recursive: true, force: true });
  } catch (error) {
    if (failed) throw new AggregateError([failure, error], "Profile import and cleanup failed");
    if (promoted)
      throw new Error(`Profile was published at ${target}, but staging cleanup failed`, {
        cause: error,
      });
    throw error;
  }
  if (failed) throw failure;
}

/** Stream-unpack a unified single-file `.yoreprofile` archive into a private
 * temporary directory, verify its hashes and its signature, and
 * atomically compose a new native profile directory. */
export async function composeNativeProfileBundle(
  bundleFile: string,
  destination: string,
  options: ComposeBundleOptions,
): Promise<void> {
  const sourcePath = resolve(bundleFile);
  const source = Bun.file(sourcePath);
  if (!(await source.exists())) throw new Error(`Profile bundle does not exist: ${sourcePath}`);
  const requested = resolve(destination);
  if (requested === dirname(requested))
    throw new TypeError("Profile destination must name a new directory");
  const parent = await realpath(dirname(requested));
  const unpackDir = await mkdtemp(join(parent, ".yore-profile-unpack-"));
  let currentHandle: Awaited<ReturnType<typeof open>> | null = null;
  let failure: unknown;
  let failed = false;
  try {
    let header: ProfileBundleHeader | null = null;
    let bundleEnd: Extract<ProfileBundleEvent, { kind: "end" }> | null = null;
    for await (const event of parseProfileBundle(source.stream())) {
      if (event.kind === "head") {
        header = event.header;
      } else if (event.kind === "section-start") {
        currentHandle = await open(
          join(unpackDir, BUNDLE_SECTION_FILES[event.section]),
          "wx",
          0o600,
        );
      } else if (event.kind === "section-chunk") {
        if (!currentHandle) throw new Error("Bundle chunk arrived without an open section file");
        await currentHandle.write(event.bytes);
      } else if (event.kind === "section-end") {
        if (currentHandle) {
          await currentHandle.close();
          currentHandle = null;
        }
      } else {
        bundleEnd = event;
      }
    }
    if (!header || !bundleEnd) throw new TypeError("Profile bundle is incomplete");
    const signer = await profileBundleSigner(bundleEnd);
    if (signer) {
      const envelope = await readFile(join(unpackDir, BUNDLE_SECTION_FILES.identity), "utf8");
      const { identity } = await openIdentityTransfer(envelope, options.identityPassphrase);
      if (signer !== identity.nostrPubkey)
        throw new Error("This profile archive is signed by somebody else than the identity in it.");
    } else {
      console.warn(
        "This profile archive is not signed, as one from an older Yore: nothing shows that what is in it is as it was exported. Go on only with an archive you kept yourself, or export the profile again.",
      );
    }
    await composeNativeProfileTransfer(
      {
        inventory: header.inventory,
        hostMounts: header.hostMounts,
        hostMountReauthorizations: options.hostMountReauthorizations,
        storage: join(unpackDir, BUNDLE_SECTION_FILES.storage),
        userFs: join(unpackDir, BUNDLE_SECTION_FILES["user-fs"]),
        identity: join(unpackDir, BUNDLE_SECTION_FILES.identity),
        identityPassphrase: options.identityPassphrase,
        diskJournal: join(unpackDir, BUNDLE_SECTION_FILES["linux-disk"]),
        localMedia: join(unpackDir, BUNDLE_SECTION_FILES["local-media"]),
        ndkCache: join(unpackDir, BUNDLE_SECTION_FILES["ndk-cache"]),
        bundleMeta: {
          bundleId: bundleEnd.bundleId,
          bundleSha256: bundleEnd.sha256,
          homeBackend: header.homeBackend,
          exportedAt: header.exportedAt,
          signedBy: signer,
        },
      },
      destination,
    );
  } catch (error) {
    failed = true;
    failure = error;
  } finally {
    if (currentHandle) {
      await currentHandle.close().catch(() => {});
      currentHandle = null;
    }
  }
  try {
    await rm(unpackDir, { recursive: true, force: true });
  } catch (error) {
    if (failed)
      throw new AggregateError([failure, error], "Profile bundle import and cleanup failed");
    throw error;
  }
  if (failed) throw failure;
}

async function passphraseFromStdin(): Promise<string> {
  if (process.stdin.isTTY)
    throw new Error(
      "Pipe the identity passphrase on stdin; it must not appear in argv or an environment variable",
    );
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const value: unknown = chunk;
    if (typeof value !== "string" && !(value instanceof Uint8Array))
      throw new TypeError("Identity passphrase input is not text or bytes");
    const bytes = Buffer.from(value);
    size += bytes.length;
    if (size > 4096) throw new TypeError("Identity passphrase input is too large");
    chunks.push(bytes);
  }
  const passphrase = Buffer.concat(chunks)
    .toString("utf8")
    .replace(/\r?\n$/, "");
  if (!passphrase) throw new TypeError("Identity passphrase input is empty");
  return passphrase;
}

function parseCliArgs(argv: readonly string[]): {
  input: string;
  destination: string;
  hostMountReauthorizations?: HostMountReauthorizationPolicy;
} {
  const positional: string[] = [];
  let deferAll = false;
  const decisions: Record<string, HostMountReauthorizationDecision> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === "--defer-host-mounts") {
      deferAll = true;
    } else if (arg === "--reauthorize-mount") {
      const value = argv[++i];
      if (!value) throw new Error("--reauthorize-mount requires <key>=<directory>");
      const eq = value.indexOf("=");
      if (eq <= 0 || eq === value.length - 1)
        throw new Error("--reauthorize-mount requires <key>=<directory>");
      const key = value.slice(0, eq);
      const dir = value.slice(eq + 1);
      decisions[key] = { action: "reauthorize", path: dir };
    } else if (arg === "--dismiss-mount") {
      const key = argv[++i];
      if (!key) throw new Error("--dismiss-mount requires <key>");
      decisions[key] = { action: "dismiss" };
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  const [input, destination] = positional;
  if (!input || !destination || positional.length !== 2)
    throw new Error(
      "Usage: <password-source> | bun scripts/native/compose-profile-transfer.ts [--defer-host-mounts | --reauthorize-mount <key>=<dir> | --dismiss-mount <key>] <profile.yoreprofile | manifest.json> <new-profile-directory>",
    );
  const hasExplicit = Object.keys(decisions).length > 0;
  if (deferAll && hasExplicit)
    throw new Error("Do not combine --defer-host-mounts with per-grant flags");
  return {
    input,
    destination,
    hostMountReauthorizations: deferAll ? "defer-all" : hasExplicit ? decisions : undefined,
  };
}

async function isBundleFile(filePath: string): Promise<boolean> {
  const handle = await open(filePath, "r");
  try {
    const buf = Buffer.alloc(64);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    const head = buf.subarray(0, bytesRead).toString("utf8").trimStart();
    return head.startsWith('["bundle-head",');
  } finally {
    await handle.close();
  }
}

if (import.meta.main) {
  const parsed = parseCliArgs(process.argv.slice(2));
  const inputPath = resolve(parsed.input);
  const identityPassphrase = await passphraseFromStdin();
  if (await isBundleFile(inputPath)) {
    await composeNativeProfileBundle(inputPath, parsed.destination, {
      identityPassphrase,
      hostMountReauthorizations: parsed.hostMountReauthorizations,
    });
  } else {
    const manifest = record(JSON.parse(await readFile(inputPath, "utf8")));
    if (manifest.schema !== 1) throw new TypeError("Unsupported profile transfer manifest");
    const sourcePath = (key: string) => {
      const value = manifest[key];
      if (typeof value !== "string" || !value) throw new TypeError(`Missing ${key} transfer file`);
      return resolve(dirname(inputPath), value);
    };
    await composeNativeProfileTransfer(
      {
        inventory: manifest.inventory as BrowserProfileInventory,
        hostMounts: manifest.hostMounts as BrowserHostMountInventory | undefined,
        hostMountReauthorizations: parsed.hostMountReauthorizations,
        storage: sourcePath("storage"),
        userFs: sourcePath("userFs"),
        identity: sourcePath("identity"),
        identityPassphrase,
        diskJournal: sourcePath("diskJournal"),
        localMedia: sourcePath("localMedia"),
        ndkCache: sourcePath("ndkCache"),
      },
      parsed.destination,
    );
  }
  console.log(`Created new native profile at ${resolve(parsed.destination)}`);
}
