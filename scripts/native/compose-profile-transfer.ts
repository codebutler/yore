import { promiseFrom } from "../../sdk/std/promise.ts";
import {
  lstat,
  mkdir,
  mkdtemp,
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
  type BrowserProfileInventory,
} from "../profile/inspect-browser-profile.ts";
import {
  validateBrowserHostMountInventory,
  type BrowserHostMountInventory,
} from "../profile/browser-host-mounts-transfer.ts";
import { promoteNewProfile } from "./exclusive-profile-rename.ts";
import { stageDiskJournalTransfer } from "./stage-disk-journal-transfer.ts";
import { stageIdentityTransfer } from "./stage-identity-transfer.ts";
import { stageLocalMediaTransfer } from "./stage-local-media-transfer.ts";
import { stageNdkCacheTransfer } from "./stage-ndk-cache-transfer.ts";
import { stageProfileStorage } from "./stage-profile-storage.ts";
import { stageUserFsTransfer } from "./stage-user-fs-transfer.ts";
import { createNativeServiceStorage } from "./desktop.ts";

export interface ProfileTransferSources {
  readonly inventory: BrowserProfileInventory;
  readonly hostMounts?: BrowserHostMountInventory;
  readonly storage: string;
  readonly userFs: string;
  readonly identity: string;
  /** Keep this in memory; never put it in argv, environment or a receipt. */
  readonly identityPassphrase: string;
  readonly diskJournal: string;
  readonly localMedia: string;
  readonly ndkCache: string;
}

type Section = "storage" | "user-fs" | "identity" | "linux-disk" | "local-media" | "ndk-cache";
const SECTIONS: readonly Section[] = [
  "storage",
  "user-fs",
  "identity",
  "linux-disk",
  "local-media",
  "ndk-cache",
];
const RECEIPTS: Record<Section, readonly [string, string]> = {
  storage: ["storage-import-receipt.json", "preferences-and-services"],
  "user-fs": ["vfs-import-receipt.json", "user-fs"],
  identity: ["identity-import-receipt.json", "identity"],
  "linux-disk": ["linux-disk-import-receipt.json", "linux-disk"],
  "local-media": ["local-media-import-receipt.json", "local-media"],
  "ndk-cache": ["ndk-cache-import-receipt.json", "ndk-cache"],
};
const SECTION_CONTENT: Record<Section, readonly string[]> = {
  storage: ["yore-preferences.sqlite3", "yore-service-storage.sqlite3"],
  "user-fs": ["yore-user-fs.sqlite3"],
  identity: ["yore-identity.sqlite3"],
  "linux-disk": ["linux-disk"],
  "local-media": ["local-media"],
  "ndk-cache": ["yore-ndk-cache.sqlite3"],
};
const SQLITE_SUFFIXES = ["", "-wal", "-shm", "-journal"];

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Invalid profile transfer manifest or receipt");
  return value as Record<string, unknown>;
}

/** Recompute classifications, rather than trusting labels in an edited JSON
 * inventory. Unknown owners and nonempty browser folder grants prevent a
 * complete transfer. */
export async function validateTransferInventory(
  value: unknown,
  hostMounts?: unknown,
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
    if (grants.length)
      throw new Error(
        `Browser folder grants need native reauthorization: ${grants.map((grant) => grant.name ?? grant.key).join(", ")}`,
      );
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
  for (const name of ["indexeddb:yore-vfs", "indexeddb:yore-identity"])
    if (!names.has(name)) throw new Error(`Browser profile is missing required owner: ${name}`);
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
  const inventory = await validateTransferInventory(sources.inventory, sources.hostMounts);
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
    const receipts = Object.fromEntries(
      await Promise.all(
        SECTIONS.map(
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
    for (const section of SECTIONS) await moveSection(temporary, profile, section);
    await writeFile(
      join(profile, "profile-import-receipt.json"),
      JSON.stringify({
        schema: 1,
        sections: Object.fromEntries(
          SECTIONS.map((section) => [section, record(receipts[section]).sha256]),
        ),
        owners: inventory.owners,
        localSettingCount: inventory.localSettingCount,
        browserHostMounts: inventory.owners.some(
          (owner) => owner.kind === "indexeddb" && owner.name === "yore-host-mounts",
        )
          ? "verified-empty"
          : "absent",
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

if (import.meta.main) {
  const [manifestFile, destination] = process.argv.slice(2);
  if (!manifestFile || !destination || process.argv.length !== 4)
    throw new Error(
      "Usage: <password-source> | bun scripts/native/compose-profile-transfer.ts <manifest.json> <new-profile-directory>",
    );
  const manifestPath = resolve(manifestFile);
  const manifest = record(JSON.parse(await readFile(manifestPath, "utf8")));
  if (manifest.schema !== 1) throw new TypeError("Unsupported profile transfer manifest");
  const sourcePath = (key: string) => {
    const value = manifest[key];
    if (typeof value !== "string" || !value) throw new TypeError(`Missing ${key} transfer file`);
    return resolve(dirname(manifestPath), value);
  };
  const identityPassphrase = await passphraseFromStdin();
  await composeNativeProfileTransfer(
    {
      inventory: manifest.inventory as BrowserProfileInventory,
      hostMounts: manifest.hostMounts as BrowserHostMountInventory | undefined,
      storage: sourcePath("storage"),
      userFs: sourcePath("userFs"),
      identity: sourcePath("identity"),
      identityPassphrase,
      diskJournal: sourcePath("diskJournal"),
      localMedia: sourcePath("localMedia"),
      ndkCache: sourcePath("ndkCache"),
    },
    destination,
  );
  console.log(`Created new native profile at ${resolve(destination)}`);
}
