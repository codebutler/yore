// "files"-kind packages (issue: Butler's LLM model discs). Unlike an iso
// package — one big image mirrored on our R2 — a files package is a
// MANIFEST of individual files downloaded straight from their upstream
// host (Butler: the mlc-ai Hugging Face repos + the binary-mlc-llm-libs
// wasm host), each sha256-verified, and stored in the browser **Cache
// API** rather than the VFS.
//
// Why the Cache API and not the discs folder: WebLLM's loader always
// reads artifacts through its own Cache API store (scopes webllm/model,
// webllm/wasm, webllm/config — cache-first, network only on a miss), and
// copies anything it fetches into it. Installing weights into the VFS
// would therefore permanently DOUBLE multi-GB models. Instead the
// installer populates WebLLM's own scopes directly, keyed by the exact
// URLs WebLLM requests at runtime (each manifest row's `key`) — so a
// model load after install is 100% cache hits and never touches the
// network, while the bytes exist exactly once. The download source is a
// separate commit-pinned URL (`url`) so an upstream push can't change
// what we fetch.
//
// Install state is a small receipt (the installed version) in a pc-owned
// cache scope; "installed" = receipt version matches AND every key is
// present. A cache populated by the pre-package Butler (same keys, no
// receipt) is ADOPTED silently — the receipt is written without a
// re-download.
//
// Pure orchestration with injected deps (store/ui/fetch/verify), same
// pattern as install.js's installCore — unit-tests headless under
// `bun test`. The real Cache API store lives in ./file-store.js; wiring
// is in install.js's ensurePackage().

import { CancelError, downloadStream } from "./install.ts";
import type { PackageEntry } from "./registry.ts";

function isReceipt(value: unknown): value is { version: number | string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "version" in value &&
    (typeof value.version === "number" || typeof value.version === "string")
  );
}

/**
 * @typedef {{ key: string, url: string, scope: string, bytes: number, sha256: string }} FileSpec
 * @typedef {{ pkgId: string, modelId?: string, revision?: string, totalBytes: number, files: FileSpec[] }} FilesManifest
 *
 * @typedef {{
 *   has: (scope: string, key: string) => Promise<boolean>,
 *   put: (scope: string, key: string, blob: Blob) => Promise<void>,
 *   read: (scope: string, key: string) => Promise<Blob|null>,
 *   delete: (scope: string, key: string) => Promise<boolean>,
 * }} FileStore
 *
 * @typedef {{
 *   store: FileStore,
 *   verify: (blob: Blob, sha: string) => Promise<boolean>,
 *   ui: FilesInstallerUI,
 *   fetchImpl?: typeof fetch,
 * }} FilesInstallDeps
 */

// The subset of apps/installer/index.js's installerUI() controller this
// module drives (no Choose Components page — a files package is a single
// implicit component). Injected so this module unit-tests headless.
export interface FilesInstallerUI {
  begin(opts: {
    title: string;
    totalBytes: number;
    isUpdate?: boolean;
  }): Promise<{ signal: AbortSignal }>;
  progress(loaded: number): void;
  /** Post-download install phase (indeterminate bar). Optional for fakes. */
  beginInstalling?(): void;
  fail(message: string): Promise<unknown>;
  finish(opts?: { isUpdate?: boolean }): Promise<void>;
}

/** Where a "files" package's files go: into the browser's cache, under the
 *  addresses WebLLM asks for, or into a folder, under their own names, where
 *  a program can open them. */
export type FilesStoreKind = "cache" | "folder";

export interface FileSpec {
  key: string;
  url: string;
  scope: string;
  bytes: number;
  sha256: string;
}

export interface FilesManifest {
  pkgId: string;
  modelId?: string;
  revision?: string;
  totalBytes: number;
  files: FileSpec[];
}

export interface FileStore {
  has: (scope: string, key: string) => Promise<boolean>;
  put: (scope: string, key: string, blob: Blob) => Promise<void>;
  read: (scope: string, key: string) => Promise<Blob | null>;
  delete: (scope: string, key: string) => Promise<boolean>;
  /** Fetches a file straight into the store, checking it as it comes, so one
   *  larger than the memory can be kept. Without it the file is fetched
   *  first, then checked, then `put`. */
  fetchInto?: (
    file: FileSpec,
    options: {
      readonly fetchImpl: typeof fetch;
      readonly signal: AbortSignal;
      readonly onProgress: (loaded: number) => void;
    },
  ) => Promise<void>;
}

export interface FilesInstallDeps {
  store: FileStore;
  verify: (blob: Blob, sha: string) => Promise<boolean>;
  ui: FilesInstallerUI;
  fetchImpl?: typeof fetch;
}

// Receipts live in a pc-owned scope, keyed by a synthetic URL per pkgId
// (Cache API keys must be URLs). Deleting a package removes its receipt.
export const RECEIPT_SCOPE = "pc/package-receipts";

/** @param {string} pkgId */
export function receiptKey(pkgId: string) {
  return `https://packages.pc.internal/${pkgId}/receipt.json`;
}

/**
 * @param {FileStore} store
 * @param {string} pkgId
 * @returns {Promise<{ version: number|string }|null>}
 */
export async function readReceipt(
  store: FileStore,
  pkgId: string,
): Promise<{ version: number | string } | null> {
  const blob = await store.read(RECEIPT_SCOPE, receiptKey(pkgId));
  if (!blob) return null;
  try {
    const receipt: unknown = JSON.parse(await blob.text());
    return isReceipt(receipt) ? receipt : null;
  } catch {
    return null;
  }
}

/**
 * @param {FileStore} store
 * @param {string} pkgId
 * @param {{ version: number|string }} receipt
 */
async function writeReceipt(
  store: FileStore,
  pkgId: string,
  receipt: { version: number | string },
) {
  await store.put(
    RECEIPT_SCOPE,
    receiptKey(pkgId),
    new Blob([JSON.stringify(receipt)], { type: "application/json" }),
  );
}

/**
 * @param {FilesManifest} manifest
 * @param {FileStore} store
 */
async function allKeysPresent(manifest: FilesManifest, store: FileStore) {
  for (const f of manifest.files) {
    if (!(await store.has(f.scope, f.key))) return false;
  }
  return true;
}

/**
 * Install state for a files package — the analogue of iso-install's
 * stat/pkgVersion check. `missing` = never installed (or keys partially
 * gone), `current` = everything present at the registry version, `stale`
 * = a receipt from an older version.
 * @param {PackageEntry} entry
 * @param {FilesManifest} manifest
 * @param {FileStore} store
 * @returns {Promise<{ state: 'missing'|'current'|'stale', receipt: { version: number|string }|null }>}
 */
export async function filesStatus(
  entry: Pick<PackageEntry, "pkgId"> & Partial<Pick<PackageEntry, "version">>,
  manifest: FilesManifest,
  store: FileStore,
): Promise<{
  state: "missing" | "current" | "stale";
  receipt: { version: number | string } | null;
}> {
  const receipt = await readReceipt(store, entry.pkgId);
  const complete = await allKeysPresent(manifest, store);
  if (complete && (!receipt || receipt.version === entry.version)) {
    return { state: "current", receipt };
  }
  if (receipt) return { state: "stale", receipt };
  return { state: "missing", receipt: null };
}

// The per-file fetch → verify → store loop, driving the shared Setup
// wizard. No Welcome/Finish chrome (same contract as install.js's
// runInstall): begin() shows Welcome on its first call, the caller owns
// finish(). On a fresh install already-present keys are skipped (resumes
// an interrupted install); on an update every file is re-fetched, since
// an upstream republish changes bytes under the SAME runtime keys.
/**
 * @param {PackageEntry} entry
 * @param {FilesManifest} manifest
 * @param {FilesInstallDeps} deps
 * @param {boolean} isUpdate
 */
async function runInstallFiles(
  entry: PackageEntry,
  manifest: FilesManifest,
  deps: FilesInstallDeps,
  isUpdate: boolean,
) {
  const { store, verify, ui, fetchImpl = fetch } = deps;
  const { signal } = await ui.begin({
    title: entry.title,
    totalBytes: manifest.totalBytes,
    isUpdate,
  });
  try {
    let done = 0;
    for (const f of manifest.files) {
      if (!isUpdate && (await store.has(f.scope, f.key))) {
        done += f.bytes;
        ui.progress(done);
        continue;
      }
      const before = done;
      const onProgress = (loaded: number) => {
        ui.progress(before + loaded);
      };
      if (store.fetchInto) {
        await store.fetchInto(f, { fetchImpl, signal, onProgress });
        done += f.bytes;
        ui.progress(done);
        continue;
      }
      const blob = await downloadStream(fetchImpl, f.url, { signal, onProgress });
      // Last file's verify/put is the post-download stall (overall 100%) —
      // flip to indeterminate "Installing". Mid-file verifies keep the
      // determinate bar so later downloads can resume it via progress().
      const lastFile = done + f.bytes >= manifest.totalBytes;
      if (lastFile) ui.beginInstalling?.();
      if (!(await verify(blob, f.sha256))) {
        throw new Error(`Checksum mismatch: ${String(f.key.split("/").pop())}`);
      }
      await store.put(f.scope, f.key, blob);
      done += f.bytes;
      if (!lastFile) ui.progress(done);
    }
    await writeReceipt(store, entry.pkgId, { version: entry.version });
  } catch (err) {
    const e = err as { name?: string; message?: string } | null;
    if (e && e.name === "AbortError") throw new CancelError(entry.pkgId);
    await ui.fail(String((e && e.message) || err));
    throw new CancelError(entry.pkgId);
  }
}

/**
 * Install (or silently adopt) one files package, driving the full
 * Welcome → progress → Finish wizard when a download is needed. The
 * files-kind analogue of install.js's installCore.
 * @param {PackageEntry} entry
 * @param {FilesManifest} manifest
 * @param {FilesInstallDeps} deps
 */
export async function installFilesCore(
  entry: PackageEntry,
  manifest: FilesManifest,
  deps: FilesInstallDeps,
) {
  const { store, ui } = deps;
  const status = await filesStatus(entry, manifest, store);
  if (status.state === "current") {
    // Adopt a pre-package cache (all keys present, no receipt yet).
    if (!status.receipt) await writeReceipt(store, entry.pkgId, { version: entry.version });
    return;
  }
  const isUpdate = status.state === "stale";
  await runInstallFiles(entry, manifest, deps, isUpdate);
  await ui.finish({ isUpdate });
}

/**
 * Uninstall: drop every manifest key + the receipt. The files-kind
 * analogue of eject + trash for an iso package.
 * @param {PackageEntry} entry
 * @param {FilesManifest} manifest
 * @param {FileStore} store
 */
export async function removeFiles(
  entry: Pick<PackageEntry, "pkgId">,
  manifest: FilesManifest,
  store: FileStore,
) {
  for (const f of manifest.files) {
    await store.delete(f.scope, f.key);
  }
  await store.delete(RECEIPT_SCOPE, receiptKey(entry.pkgId));
}
