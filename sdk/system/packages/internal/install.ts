// Disc package installer. ensureDisc(pkgId) is the only seam apps call:
// it resolves the registry entry, and if the .iso isn't already in
// the packages data folder (discs.ts) it runs the Setup wizard (fetch → verify → write →
// mount), otherwise it re-mounts instantly. The pure orchestration lives
// in installCore() with injected deps so it unit-tests headless; ensureDisc
// wires the real VFS / iso-mount / installer-app deps via dynamic import.

import { promiseFrom } from "../../../std/promise.ts";
import { readLocalStorage } from "../../../platform/storage.ts";
import type * as VfsModule from "../../files.ts";
import type { PackageEntry } from "./registry.ts";

import { downloadToPart, type DiscPartFiles } from "./disc-part.ts";
import type { PieceSource } from "./verify.ts";
import type { AdoptDisc, StageDisc, VerifiedStage } from "./staged-disc.ts";
import { hasRealFiles } from "../../../platform/real-files.ts";
import { persisted } from "../../storage.ts";
import { CancelError } from "../cancel.ts";
import { discPath, discsDir } from "./discs.ts";
export { CancelError } from "../cancel.ts";

// Coalesce the streamed chunks into a Blob every ~64 MB so the pending JS-heap
// buffer stays bounded; the Blob parts themselves are disk-backed.
const COALESCE_BYTES = 64 * 1024 * 1024;

/**
 * Stream a download into a **Blob**, NOT a single Uint8Array. A disc package can
 * be several GB, and a contiguous `new Uint8Array(total)` over ~2 GB throws
 * "RangeError: Array buffer allocation failed" (it exceeds the engine's max
 * ArrayBuffer length) — which broke installing/updating any disc > 2 GB. A Blob
 * is disk-backed and has no such cap, and the rest of the pipeline (sha256
 * verify, VFS store, iso mount) all work slice-by-slice off it, so the whole
 * file is never held in memory at once.
 * @param {typeof fetch} fetchImpl
 * @param {string} url
 * @param {{ signal?: AbortSignal, onProgress?: (loaded:number, total:number)=>void }} [opts]
 * @returns {Promise<Blob>}
 */
export async function downloadStream(
  fetchImpl: typeof fetch,
  url: string,
  {
    signal,
    onProgress,
  }: { signal?: AbortSignal; onProgress?: (loaded: number, total: number) => void } = {},
): Promise<Blob> {
  const resp = await fetchImpl(url, { signal });
  if (!resp.ok) throw new Error(`HTTP ${String(resp.status)}`);
  if (!resp.body) throw new Error("Response has no body");
  const total = Number(resp.headers.get("content-length")) || 0;
  const reader = resp.body.getReader();
  /** @type {Blob[]} */
  const parts: Blob[] = []; // disk-backed Blob segments — cheap to hold
  /** @type {Uint8Array[]} */
  let pending: Uint8Array<ArrayBuffer>[] = []; // chunks since the last coalesce
  let pendingBytes = 0;
  let loaded = 0;
  const flush = () => {
    if (pending.length) {
      parts.push(new Blob(pending));
      pending = [];
      pendingBytes = 0;
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    pending.push(value);
    pendingBytes += value.length;
    loaded += value.length;
    if (pendingBytes >= COALESCE_BYTES) flush();
    onProgress?.(loaded, total);
  }
  flush();
  return new Blob(parts);
}

// ---------------------------------------------------------------- debug
// `localStorage["yore.packages.installDebug"] = "1"` traces every install as
// `[packages-install]` lines: each phase with its time, the download every
// 32 MB, and at each step the page's JS heap and the origin's storage use,
// quota and persistence. Built after a live report of a page that went blank
// a few clicks after a 491 MB install, with the disc gone on reopening; the
// lines say whether the install held memory, ran out of quota, or finished
// and something else lost the storage.

const DEBUG_KEY = "yore.packages.installDebug";
const DEBUG_PROGRESS_STEP = 32 * 1024 * 1024;

/** Whether install tracing is on (headless, with no localStorage, it is off). */
function installDebugOn(): boolean {
  return readLocalStorage(DEBUG_KEY) === "1";
}

/** The browser's storage manager, read without the DOM types (a debug read only). */
interface OriginStorage {
  estimate?: () => Promise<{ usage?: number; quota?: number }>;
}

const MB = (n: number | undefined): string => (n === undefined ? "?" : `${(n / 1e6).toFixed(1)}MB`);

/** The page's JS heap and the origin's storage, as one trace suffix. */
async function resourceNote(): Promise<string> {
  const parts: string[] = [];
  const mem = (
    globalThis.performance as
      | { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }
      | undefined
  )?.memory;
  if (mem) parts.push(`heap ${MB(mem.usedJSHeapSize)}/${MB(mem.jsHeapSizeLimit)}`);
  const storage = (globalThis.navigator as { storage?: OriginStorage } | undefined)?.storage;
  try {
    if (storage?.estimate) {
      const est = await storage.estimate();
      parts.push(`storage ${MB(est.usage)}/${MB(est.quota)}`);
    }
  } catch (err) {
    parts.push(`storage ? (${err instanceof Error ? err.message : String(err)})`);
  }
  parts.push(`persisted ${String(await persisted())}`);
  return parts.join(" · ");
}

/** One trace line, with the clock since `t0` and the resource note. */
function dbg(pkgId: string, t0: number, what: string): void {
  if (!installDebugOn()) return;
  const ms = Math.round(performance.now() - t0);
  void resourceNote().then((note) => {
    console.debug(
      `[packages-install] ${pkgId} +${String(ms)}ms ${what}${note ? ` · ${note}` : ""}`,
    );
  });
}

// A VFS record for an installed disc's .iso — only the fields this module
// actually reads/writes (the real userFS record carries many more; a stat/
// write dependency only needs to satisfy this shape structurally).
export interface DiscRecord {
  id: string;
  path: string;
  pkgVersion?: number | string;
  size?: number;
  sha256?: string;
  adoptAttempt?: string;
  origName?: string;
  name?: string;
}

// The record shape `write()` is called with to persist a downloaded disc.
export interface DiscWriteRecord {
  type: "file";
  blob: Blob;
  mime: string;
  size: number;
  kind: string;
  origName?: string;
  icon: string;
  pkgVersion: number | string;
  /** The digest the downloaded bytes were verified against. */
  sha256?: string;
  versioning: boolean;
}

// One row of the NSIS-style "Choose Components" tree.
export interface ComponentSpec {
  pkgId: string;
  title: string;
  optional: boolean;
  state: "missing" | "current" | "stale";
  totalBytes: number;
  /** The row's text (the title by default): the manifest's `label`. */
  label?: string;
  /** The folder it sits in: the manifest's `group`. */
  group?: string;
  /** The description box's text: the manifest's `description`. */
  description?: string;
  /** The package asked for by name (a disc an app requested): starts checked. */
  selected?: boolean;
  /** Why it cannot be installed now; the wizard never checks it. */
  unavailable?: string;
}

/** What the Choose Components page shows. */
export interface ChooseComponentsOptions {
  appTitle: string;
  /** The app's own glyph for the page's header (a disc otherwise). */
  appIcon?: string;
  /** List the app itself first, greyed and checked. */
  includeApp?: boolean;
  components: ComponentSpec[];
}

// The controller apps/installer/index.js's installerUI() returns — drives
// the Setup wizard's Welcome/Components/progress/Finish pages. Injected so
// this module unit-tests headless with a fake.
export interface InstallerUI {
  begin(opts: {
    title: string;
    totalBytes: number;
    isUpdate?: boolean;
  }): Promise<{ signal: AbortSignal; beginPublishing?: () => void }>;
  progress(loaded: number): void;
  /** Switch the progress page into the post-download install phase
   *  (indeterminate bar while verify/write/mount run). Optional so older
   *  fakes / callers without a UI still type-check. */
  beginInstalling?(): void;
  fail(message: string): Promise<unknown>;
  chooseComponents(opts: ChooseComponentsOptions): Promise<string[] | null>;
  finish(opts?: { isUpdate?: boolean }): Promise<void>;
  close?(): void;
}

interface PartFiles extends DiscPartFiles {
  patch: (path: string, record: Omit<DiscWriteRecord, "blob">) => Promise<unknown>;
}

export interface InstallDeps {
  stat: (p: string) => Promise<DiscRecord | null>;
  mkdirp: (p: string) => Promise<void>;
  write: (p: string, rec: DiscWriteRecord) => Promise<DiscRecord>;
  mountIso: (rec: DiscRecord, opts: { base: string }) => Promise<string>;
  verify: (content: Blob | PieceSource, sha: string) => Promise<boolean>;
  ui: InstallerUI;
  fetchImpl?: typeof fetch;
  stageDisc?: StageDisc;
  adoptDisc?: AdoptDisc;
  /** Where the files are the computer's own: the download goes straight to
   *  the disk (disc-part.ts), and `patch` then records what it is. */
  partFiles?: PartFiles;
  unmountExisting?: (id: string) => unknown;
}

// The fetch → verify → write → mount sequence for one package. On failure it
// shows the error page and cancels (no Retry). No Welcome/Finish chrome —
// begin() shows Welcome only on its first call (the controller's `welcomed`
// latch), and the caller owns the
// single Finish, so this is reused for both a single install and each
// component of a multi-package install.
/**
 * @param {PackageEntry} entry
 * @param {InstallDeps} deps
 * @returns {Promise<string>}
 */
async function runInstall(
  entry: PackageEntry,
  deps: InstallDeps,
  existing?: DiscRecord | null,
): Promise<string> {
  const isUpdate = Boolean(existing);
  const { mkdirp, write, mountIso, verify, ui, fetchImpl = fetch } = deps;
  const isoPath = discPath(String(entry.isoName));
  const { signal, beginPublishing } = await ui.begin({
    title: entry.title,
    totalBytes: entry.bytes,
    isUpdate,
  });
  const t0 = performance.now();
  const trace = (what: string): void => {
    dbg(entry.pkgId, t0, what);
  };
  try {
    if (entry.url === undefined)
      throw new Error(`Disc package has no download URL: ${entry.pkgId}`);
    trace(
      `${isUpdate ? "update" : "install"} v${String(entry.version)} ${MB(entry.bytes)} from ${entry.url}`,
    );
    const { url, bytes, sha256 } = entry;
    if (!sha256) throw new Error(`Disc package has no checksum: ${entry.pkgId}`);
    let traced = 0;
    const progress = (loaded: number) => {
      ui.progress(loaded);
      if (loaded - traced >= DEBUG_PROGRESS_STEP) {
        traced = loaded;
        trace(`download ${MB(loaded)}/${MB(bytes)}`);
      }
    };
    const matchesReceipt = (record: DiscRecord | null) =>
      record?.pkgVersion === entry.version && record.sha256 === sha256 && record.size === bytes;
    const installed = async () => {
      const record = await deps.stat(isoPath);
      if (matchesReceipt(record)) return record;
      // Setup may have waited for another installer. Even two releases with
      // identical bytes can have different versions.
      if (
        record?.id !== existing?.id ||
        record?.pkgVersion !== existing?.pkgVersion ||
        record?.sha256 !== existing?.sha256
      )
        throw new Error("The installed disc changed. Reopen Setup to update it.");
      return null;
    };
    const recordOf = (size: number): Omit<DiscWriteRecord, "blob"> => ({
      type: "file",
      mime: "application/x-iso9660-image",
      size,
      kind: "disc",
      origName: entry.isoName,
      icon: "px-cd",
      pkgVersion: entry.version,
      sha256,
      versioning: false,
    });
    const publish = async (blob: Blob, stage?: VerifiedStage) => {
      await mkdirp(discsDir());
      signal.throwIfAborted();
      // The VFS transaction is the commit boundary. Until it succeeds an
      // update retains the prior file, metadata and session mount.
      beginPublishing?.();
      const record = recordOf(blob.size);
      if (stage && deps.adoptDisc && (!existing || existing.sha256)) {
        try {
          const adopted = await deps.adoptDisc(isoPath, {
            ...stage,
            bytes,
            record,
            replaces: existing?.sha256 ?? null,
          });
          if (adopted) return adopted;
        } catch (error) {
          // A lost reply can follow a successful commit. Reconcile under the
          // package lock before reporting failure. The source may have moved.
          const committed = await deps.stat(isoPath);
          if (committed?.adoptAttempt === stage.attempt && matchesReceipt(committed))
            return committed;
          throw error;
        }
      }
      return write(isoPath, { ...record, blob });
    };
    let rec: DiscRecord | null = null;
    if (!entry.bufferedInstall && deps.stageDisc && bytes > 0) {
      rec = await deps.stageDisc(
        { url, bytes, sha256, pkgId: entry.pkgId },
        signal,
        (loaded) => {
          progress(loaded);
          if (loaded === bytes) ui.beginInstalling?.();
        },
        publish,
        installed,
      );
    }
    const { partFiles } = deps;
    if (!rec && partFiles) {
      await mkdirp(discsDir());
      const part = await downloadToPart(partFiles, {
        url,
        path: isoPath,
        folder: discsDir(),
        bytes,
        fetchImpl,
        signal,
        progress,
        now: Date.now(),
      });
      try {
        trace(`downloaded ${MB(part.content.size)}`);
        ui.beginInstalling?.();
        if (!(await verify(part.content, sha256))) throw new Error("Checksum mismatch");
        trace("verified");
        signal.throwIfAborted();
        beginPublishing?.();
        await part.keep();
      } finally {
        await part.discard();
      }
      await partFiles.patch(isoPath, recordOf(part.content.size));
      rec = await deps.stat(isoPath);
      if (!rec) throw new Error("The disc was removed while it was installed");
    }
    if (!rec) {
      const blob = await downloadStream(fetchImpl, url, { signal, onProgress: progress });
      trace(`downloaded ${MB(blob.size)}`);
      ui.beginInstalling?.();
      if (!(await verify(blob, sha256))) throw new Error("Checksum mismatch");
      trace("verified");
      rec = await publish(blob);
    }
    if (existing) await deps.unmountExisting?.(existing.id);
    trace(`stored ${isoPath} (record ${rec.id}, ${MB(rec.size)})`);
    const mounted = await mountIso(rec, { base: "/Discs" });
    trace(`mounted at ${mounted}`);
    return mounted;
  } catch (err) {
    const e = err as { name?: string; message?: string } | null;
    trace(`failed: ${String(e?.name)}: ${String((e && e.message) || err)}`);
    if (e && e.name === "AbortError") {
      ui.close?.();
      throw new CancelError(entry.pkgId);
    }
    // fail() shows the error page and resolves once the user dismisses it
    // (Cancel) — there is no Retry, so a failure always ends the install.
    await ui.fail(String((e && e.message) || err));
    throw new CancelError(entry.pkgId);
  }
}

/**
 * Install (or re-mount) a single package, driving the Choose Components →
 * progress → Finish wizard. Re-mounts instantly if the current version is
 * already present; a stale version goes straight to the update flow.
 * @param {PackageEntry} entry
 * @param {InstallDeps} deps
 * @returns {Promise<string>}
 */
export async function installCore(entry: PackageEntry, deps: InstallDeps): Promise<string> {
  const { stat, mountIso, ui } = deps;
  const isoPath = discPath(String(entry.isoName));

  // Generic pre-install hook (#401): a registry row may veto the install
  // before any wizard/fetch (linux: the engine-ABI guard). Throws propagate
  // to the caller (ensureDisc / the Add/Remove panel) with the hook's error.
  if (entry.preflight) await entry.preflight(entry);

  // Whether this run replaces an already-installed older version — drives
  // the wizard's Install→Update wording throughout.
  let isUpdate = false;

  const existing = await stat(isoPath);
  if (existing) {
    if (existing.pkgVersion === entry.version) {
      return mountIso(existing, { base: "/Discs" });
    }
    // Stale version: go straight to the update flow. No separate Update/Keep
    // confirmation screen — the Choose Components page below shows the disc as
    // "Update available" and Next starts the download.
    isUpdate = true;
  }

  // Always show the Choose Components page, even for this lone disc — the
  // install should be a deliberate, confirmed choice. The single component is
  // required, so the wizard renders it pre-checked and locked (it can't be
  // unchecked); the user proceeds with Next or backs out with Cancel.
  // chooseComponents also latches the wizard's Welcome page, so runInstall's
  // begin() goes straight to the progress page.
  const selected = await ui.chooseComponents({
    appTitle: entry.title,
    components: [
      {
        pkgId: entry.pkgId,
        title: entry.title,
        optional: false,
        state: isUpdate ? "stale" : "missing",
        totalBytes: entry.bytes,
      },
    ],
  });
  if (!selected || !selected.includes(entry.pkgId)) throw new CancelError(entry.pkgId);

  // Mount happens inside runInstall before finish() so the Finish screen
  // truthfully reflects a mounted disc (finish() may block on the click).
  const mountPath = await runInstall(entry, deps, existing);
  await ui.finish({ isUpdate });
  return mountPath;
}

/** How an app's manifest places a package on the component tree. */
export interface ComponentPlacement {
  optional?: boolean;
  label?: string;
  group?: string;
  description?: string;
}

export type ComponentPlan = {
  entry: PackageEntry;
  optional: boolean;
  placement?: ComponentPlacement;
} & ({ state: "missing"; existing: null } | { state: "current" | "stale"; existing: DiscRecord });

// Per-package install state for an app's declared components: missing (no
// .iso), current (installed at the registry version), or stale (older).
/**
 * @param {ComponentPlan['entry'][]} entries  resolved package entries
 * @param {{ optional?: boolean }[]} flags     parallel optional flags
 * @param {(p:string)=>Promise<DiscRecord|null>} stat
 * @returns {Promise<ComponentPlan[]>}
 */
export async function planComponents(
  entries: ComponentPlan["entry"][],
  flags: ComponentPlacement[],
  stat: (p: string) => Promise<DiscRecord | null>,
): Promise<ComponentPlan[]> {
  const out: ComponentPlan[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) throw new RangeError(`Missing package entry at index ${String(i)}`);
    const existing = await stat(discPath(String(entry.isoName)));
    const placement = flags[i];
    const optional = !!placement?.optional;
    out.push(
      existing
        ? {
            entry,
            optional,
            placement,
            state: existing.pkgVersion === entry.version ? "current" : "stale",
            existing,
          }
        : { entry, optional, placement, state: "missing", existing: null },
    );
  }
  return out;
}

/** Why a package cannot be installed now, or undefined when it can: a
 *  channel package nothing is published for yet (channel.ts `unpublished`)
 *  and that is not installed here. */
export function unavailableReason(c: ComponentPlan): string | undefined {
  return c.state === "missing" && (c.entry as { unpublished?: boolean }).unpublished
    ? "Not published yet"
    : undefined;
}

/** The page's row for a planned component. */
function componentSpec(c: ComponentPlan, preselect: string | undefined): ComponentSpec {
  const unavailable = unavailableReason(c);
  return {
    pkgId: c.entry.pkgId,
    title: c.entry.title,
    optional: c.optional,
    state: c.state,
    totalBytes: c.entry.bytes,
    ...(c.placement?.label !== undefined ? { label: c.placement.label } : {}),
    ...(c.placement?.group !== undefined ? { group: c.placement.group } : {}),
    ...(c.placement?.description !== undefined ? { description: c.placement.description } : {}),
    ...(c.entry.pkgId === preselect ? { selected: true } : {}),
    ...(unavailable !== undefined ? { unavailable } : {}),
  };
}

/**
 * Drive the multi-package "Choose Components" wizard for one app: show the
 * component tree (the app itself first, then its packages in manifest order,
 * grouped as the manifest groups them), then install each selected-and-needed
 * component sequentially, with a single Finish at the end. Returns a map of
 * pkgId → mounted /Discs path for every component that ends up mounted.
 *
 * Required and already-current components are checked and greyed; installed
 * ones start checked, and so does `preselect` (a disc the app asked for).
 * A package with nothing published is shown greyed and never installed.
 */
export async function installAppCore(
  plan: {
    appTitle: string;
    appId: string;
    appIcon?: string;
    preselect?: string;
    components: ComponentPlan[];
  },
  deps: InstallDeps,
): Promise<Record<string, string>> {
  const { mountIso, ui } = deps;
  const { appTitle, appId, components, preselect } = plan;

  const selected = await ui.chooseComponents({
    appTitle,
    ...(plan.appIcon !== undefined ? { appIcon: plan.appIcon } : {}),
    includeApp: true,
    components: components.map((c) => componentSpec(c, preselect)),
  });
  if (!selected || !selected.length) throw new CancelError(appId);
  const picked = new Set(
    selected.filter((id) => {
      const c = components.find((p) => p.entry.pkgId === id);
      return c !== undefined && unavailableReason(c) === undefined;
    }),
  );

  // Generic pre-install hook (#401): veto BEFORE any component downloads so
  // a multi-component install never half-completes past a failed guard.
  for (const c of components) {
    if (picked.has(c.entry.pkgId) && c.state !== "current" && c.entry.preflight) {
      await c.entry.preflight(c.entry);
    }
  }

  /** @type {Record<string, string>} */
  const out: Record<string, string> = {};
  let installedAny = false;
  for (const c of components) {
    if (!picked.has(c.entry.pkgId)) continue;
    if (c.state === "current") {
      // Already installed at the right version — just (re)mount it. state is
      // only ever "current" when planComponents found a real stat() record.
      // A tree opened for one disc mounts only what was asked for.
      if (preselect !== undefined && c.entry.pkgId !== preselect) continue;
      out[c.entry.pkgId] = await mountIso(c.existing, { base: "/Discs" });
      continue;
    }
    out[c.entry.pkgId] = await runInstall(c.entry, deps, c.state === "stale" ? c.existing : null);
    installedAny = true;
  }
  // Only show the Finish page when something was actually fetched; an
  // all-already-current selection just closes.
  if (installedAny) await ui.finish({});
  else ui.close?.();
  return out;
}

/** @type {Map<string, Promise<string>>} */
const inflight: Map<string, Promise<string>> = new Map();

/** Recursive mkdir over the VFS, ignoring already-existing segments. */
function makeMkdirp(vfs: typeof VfsModule) {
  return async (dir: string) => {
    const parts = dir.split("/").filter(Boolean);
    let cur = "";
    for (const p of parts) {
      cur += "/" + p;
      if (!(await vfs.stat(cur))) {
        await vfs.mkdir(cur, cur === dir ? { icon: { base: "px-folder" } } : undefined);
      }
    }
  };
}

/**
 * Ensure the disc for `pkgId` is installed and mounted; returns its
 * /Discs/<volume> path. Runs the Setup wizard only when a fetch is needed.
 * Concurrent calls for the same pkgId share one in-flight promise.
 * @param {string} pkgId
 * @returns {Promise<string>}
 */
export function ensureDisc(pkgId: string): Promise<string> {
  if (inflight.has(pkgId)) return inflight.get(pkgId) as Promise<string>;
  const work = (async () => {
    const { resolvePackageEntry } = await import("./channel.ts");
    const { deps } = await wireDeps(await installerOwner(pkgId));
    // Channel packages (omnia) resolve their live version/digest from
    // latest.json on R2; non-channel rows pass through unchanged (#297).
    const entry = await resolvePackageEntry(pkgId, { stat: deps.stat });
    if (entry.kind === "remote-image") throw new Error("A remote image has no disc to mount");
    // A disc that must be fetched, of an app that groups its packages into a
    // component tree, opens that app's whole tree with the disc checked: the
    // user sees everything the app offers at the one moment they install.
    // An installed, current disc still mounts at once below.
    const owner = await groupingOwner(pkgId);
    if (owner) {
      const existing = await deps.stat(discPath(String(entry.isoName)));
      if (existing?.pkgVersion !== entry.version) {
        const paths = await installApp(owner, deps, pkgId);
        const path = paths[pkgId];
        if (path === undefined) throw new CancelError(pkgId, Object.keys(paths));
        return path;
      }
    }
    return installCore(entry, deps);
  })();
  inflight.set(pkgId, work);
  return work.finally(() => inflight.delete(pkgId));
}

/** @type {Map<string, Promise<string|undefined>>} */
const inflightFiles: Map<string, Promise<string | undefined>> = new Map();

/**
 * Ensure a package of ANY kind is installed. Dispatches on the registry
 * row's `kind`: iso packages go through {@link ensureDisc} (install +
 * mount, resolving to the /Discs path); "files" packages (Butler's LLM
 * models) run the per-file installer into the Cache API and resolve to
 * nothing — after it resolves, the consumer's own loader (WebLLM) finds
 * every artifact already cached. Concurrent calls per pkgId share one
 * in-flight promise.
 * @param {string} pkgId
 * @returns {Promise<string|undefined>}
 */
export function ensurePackage(pkgId: string): Promise<string | undefined> {
  if (inflightFiles.has(pkgId)) return inflightFiles.get(pkgId) as Promise<string | undefined>;
  const work = (async () => {
    const { getPackage } = await import("./registry.ts");
    const entry = getPackage(pkgId);
    if (entry.kind === "remote-image") {
      await entry.makeOffline();
      return undefined;
    }
    if (entry.kind !== "files") return ensureDisc(pkgId);
    if (!entry.manifest) throw new Error(`files package without manifest: ${pkgId}`);
    const manifest = (await entry.manifest()).default;
    const { installFilesCore } = await import("./files-install.ts");
    const { verifyBlob } = await import("./verify.ts");
    const { requirePackageFileStore } = await import("./file-store.ts");
    const store = requirePackageFileStore();
    const { loadAppModule } = await import("../../apps.ts");
    const installer = await loadAppModule("installer");
    await installFilesCore(entry, manifest, {
      store,
      verify: verifyBlob,
      ui: (installer as unknown as InstallerApp).installerUI(await installerOwner(pkgId)),
    });
    return undefined;
  })();
  inflightFiles.set(pkgId, work);
  return work.finally(() => inflightFiles.delete(pkgId));
}

// Build the real (VFS / iso-mount / installer-app) deps for installCore /
// installAppCore. Kept lazy so install.js stays importable headless — the
// unit tests inject fakes and never reach this.
async function wireDeps(owner: InstallerOwner) {
  const { verifyBlob } = await import("./verify.ts");
  const vfs = await import("../../files.ts");
  const { openReadSource } = await import("../../files/internal/open-read-source.ts");
  const { mountIso, ejectBySourceId } = await import("../../files/internal/iso-mount.ts");
  const { loadAppModule } = await import("../../apps.ts");
  const installer = await loadAppModule("installer");
  const { packageFileStore } = await import("./file-store.ts");
  const store = packageFileStore();
  const deps: InstallDeps = {
    stageDisc: store?.stageDisc,
    adoptDisc: store?.adoptDisc,
    ...(hasRealFiles()
      ? { partFiles: { ...vfs, openReadSource, patch: vfs.patch as PartFiles["patch"] } }
      : {}),
    // The vfs module's stat/write return the optional-field FileEntry;
    // installed-disc records satisfy DiscRecord's required fields.
    stat: vfs.stat as InstallDeps["stat"],
    // Preserve the await turn while making the synchronous factory explicit.
    mkdirp: await Promise.resolve(makeMkdirp(vfs)),
    write: vfs.write as InstallDeps["write"],
    mountIso,
    verify: verifyBlob,
    ui: (installer as unknown as InstallerApp).installerUI(owner),
    unmountExisting: ejectBySourceId,
  };
  return { deps };
}

/** Who an install is for: the Setup wizard opens one window per app and
 *  refuses a second install for an app while its first is still open. */
export interface InstallerOwner {
  id: string;
  label: string;
}

/** The installer app's published instance surface. */
interface InstallerApp {
  installerUI: (owner?: InstallerOwner) => InstallDeps["ui"];
}

/** The owner of `pkgId`'s install: the app that declares it, else the
 *  package itself. */
async function installerOwner(pkgId: string): Promise<InstallerOwner> {
  const { ownerOfPackage } = await import("../../apps.ts");
  const owner = ownerOfPackage(pkgId);
  if (owner) return appOwner(owner);
  const { getPackage } = await import("./registry.ts");
  return { id: pkgId, label: getPackage(pkgId).title };
}

async function appOwner(id: string): Promise<InstallerOwner> {
  const { APPS } = await import("../../apps.ts");
  const app = (APPS as Record<string, { label?: string }>)[id];
  return { id, label: app?.label || id };
}

/** The app that declares `pkgId` when it places its packages in groups, so
 *  its discs install from its component tree; null otherwise. */
async function groupingOwner(pkgId: string): Promise<string | null> {
  const { appPackages, ownerOfPackage } = await import("../../apps.ts");
  const owner = ownerOfPackage(pkgId);
  return owner && appPackages(owner).some((p) => p.group !== undefined) ? owner : null;
}

/** Plan and run an app's component tree (`preselect`: a disc it asked for). */
async function installApp(
  appId: string,
  deps: InstallDeps,
  preselect?: string,
): Promise<Record<string, string>> {
  const { resolvePackageEntry } = await import("./channel.ts");
  const { appPackages, APPS } = await import("../../apps.ts");
  const { getPackage } = await import("./registry.ts");
  const specs = appPackages(appId).filter((s) => getPackage(s.id).kind !== "remote-image");
  const entries = await Promise.all(
    specs.map((s) => resolvePackageEntry(s.id, { stat: deps.stat })),
  );
  const components = await planComponents(entries, specs, deps.stat);
  const app = (APPS as Record<string, { label?: string; icon?: string }>)[appId];
  return installAppCore(
    {
      appTitle: app?.label || appId,
      appId,
      ...(app?.icon !== undefined ? { appIcon: app.icon } : {}),
      ...(preselect !== undefined ? { preselect } : {}),
      components,
    },
    deps,
  );
}

/** @type {Map<string, Promise<Record<string, string>>>} */
const inflightApps: Map<string, Promise<Record<string, string>>> = new Map();

/**
 * Ensure every disc an app declares (via its `packages` manifest field) is
 * installed and mounted. A single required component delegates to the plain
 * single-package wizard (no Choose-Components detour — the Omnia path);
 * otherwise the NSIS-style component checklist runs. Returns pkgId → path.
 * @param {string} appId
 * @returns {Promise<Record<string, string>>}
 */
export function ensureApp(appId: string): Promise<Record<string, string>> {
  if (inflightApps.has(appId)) {
    return inflightApps.get(appId) as Promise<Record<string, string>>;
  }
  const work = (async () => {
    const { appPackages } = await import("../../apps.ts");
    const specs = appPackages(appId);
    if (!specs.length) return {};

    // Fast path: one required component behaves exactly like ensureDisc, which
    // now shows a single-row Choose Components page of its own (installCore) —
    // so this still surfaces the component checklist, just built for one disc.
    const onlySpec = specs[0];
    if (specs.length === 1 && onlySpec && !onlySpec.optional) {
      const path = await ensureDisc(onlySpec.id);
      return { [onlySpec.id]: path };
    }

    const { deps } = await wireDeps(await appOwner(appId));
    return installApp(appId, deps);
  })();
  inflightApps.set(appId, work);
  return work.finally(() => inflightApps.delete(appId));
}

/** @type {Map<string, Promise<Blob>>} */
const inflightBlob: Map<string, Promise<Blob>> = new Map();

/**
 * Like {@link ensureDisc}, but for a package an app consumes DIRECTLY rather than
 * mounting as a /Discs volume: it runs the same Setup-wizard flow (fetch → verify
 * → persist in the discs folder, with the version/update check + offline
 * re-use), then returns the installed file as a **Blob**. The disc is never
 * mounted — an identity "mount" (overriding wireDeps' mountIso) hands back the
 * persisted path, which we read.
 *
 * Returns the disk-backed Blob, NOT one contiguous ArrayBuffer: a package can be
 * several GB, and `blob.arrayBuffer()` over ~2 GB throws "RangeError: Array
 * buffer allocation failed" (it exceeds the engine's max ArrayBuffer length) —
 * the same wall #396 eliminated for the mount path (#398). The caller reads
 * slice-by-slice via `Blob.slice(...).arrayBuffer()`, mirroring how the iso-fs
 * backend serves bytes lazily, so the whole file is never held in memory at once.
 *
 * Used by the Linux app for its base-system squashfs: the guest kernel mounts the
 * raw image off a virtio-blk device, so pc only needs the bytes, not a VFS mount.
 * Concurrent calls for the same pkgId share one in-flight promise.
 * @param {string} pkgId
 * @returns {Promise<Blob>}
 */
export function ensurePackageBlob(pkgId: string): Promise<Blob> {
  if (inflightBlob.has(pkgId)) return inflightBlob.get(pkgId) as Promise<Blob>;
  const work = (async () => {
    const { resolvePackageEntry } = await import("./channel.ts");
    const vfs = await import("../../files.ts");
    const { deps } = await wireDeps(await installerOwner(pkgId));
    const entry = await resolvePackageEntry(pkgId, { stat: deps.stat });
    const path = discPath(String(entry.isoName));
    // Identity "mount": no /Discs volume — return the persisted path so
    // installCore resolves; we then read the bytes for the guest's virtio-blk.
    await installCore(entry, { ...deps, mountIso: () => promiseFrom(() => path) });
    return await vfs.readBlob(path);
  })();
  inflightBlob.set(pkgId, work);
  return work.finally(() => inflightBlob.delete(pkgId));
}
