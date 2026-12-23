// Wine Demos store — install-state scanning, downloads, and launch plumbing.
// No widgets here (views-are-UI-only): the view consumes these functions and
// the per-demo install layout is decided here so the Wine app's generic
// "siblings become C:\" import maps every program correctly.
//
// Layout: each demo installs to <Wine data folder>/Programs/<label>/ —
//   exe / dlls / bare data files → <dir>/<basename>   (guest: c:\<basename>)
//   {url, vfsPath} data files    → <dir>/<relpath>    (guest: c:\<relpath>)
// which is exactly the mapping apps/berrrywine/index.ts gatherSiblings applies.

import {
  stat,
  list,
  move,
  mkdir,
  write,
  moveToTrash,
  appDataFolder,
  folder,
} from "../../sdk/system/files.ts";
import { contentDigest } from "../../sdk/system/emulated.ts";
import { WINE_DEMOS, type WineDemo } from "./catalog.ts";
import { WINE_LOCAL_DEMOS } from "./catalog-local.ts";
import type { WineLaunchSetup, WineMount } from "./worker/protocol.ts";
import { DEMO_COMPANION_REMOTES } from "./companions.ts";
import { readLocalStorage } from "../../sdk/system/prefs/storage.ts";

// The upstream demo site sends neither CORS nor CORP headers, so the page
// (COEP require-corp) can't fetch it directly — the Yore preview Worker proxies
// it with both stamped on (infra/preview-worker). Overridable for tests/dev.
export const DEFAULT_BASE = "https://pc-previews.eric-c6b.workers.dev/wine-assembly/";
const BASE_OVERRIDE_KEY = "yore.berrrywineDemos.base";

const CATALOG: readonly WineDemo[] = [...WINE_LOCAL_DEMOS, ...WINE_DEMOS];

/** Where the demos install: Berrrywine's data folder. */
export function demosDir(): string {
  return `${appDataFolder("berrrywine")}/Programs`;
}

/** The file operations moving the old data folder needs. */
export interface LegacyFolderFs {
  stat(path: string): Promise<{ type?: string } | null>;
  list(path: string): Promise<readonly { name?: string; path?: string | null; type?: string }[]>;
  move(from: string, to: string): Promise<unknown>;
}

function isFolder(entry: { type?: string }): boolean {
  return entry.type === "folder";
}

/**
 * Moves everything under `from` into `to`. When `to` does not exist yet the
 * folder moves whole; otherwise each entry `to` lacks moves in, a folder both
 * have is merged the same way, and a file both have stays where it is.
 * Returns how many entries moved.
 */
export async function moveLegacyFolder(
  fs: LegacyFolderFs,
  from: string,
  to: string,
): Promise<number> {
  if (!(await fs.stat(from).catch(() => null))) return 0;
  if (!(await fs.stat(to).catch(() => null))) {
    await fs.move(from, to);
    return 1;
  }
  let moved = 0;
  for (const entry of await fs.list(from)) {
    const name = entry.name ?? entry.path?.slice(entry.path.lastIndexOf("/") + 1);
    if (!name) continue;
    const there = await fs.stat(`${to}/${name}`).catch(() => null);
    if (!there) {
      await fs.move(`${from}/${name}`, `${to}/${name}`);
      moved++;
    } else if (entry.type === "folder" && isFolder(there)) {
      moved += await moveLegacyFolder(fs, `${from}/${name}`, `${to}/${name}`);
    }
  }
  return moved;
}

// The app was "Wine" (id `wine`) until it took upstream's name, and its data
// folder came with the id. Programs installed before the rename move across
// once, the first time anything asks where the programs are.
let legacyMove: Promise<void> | null = null;

/** Moves programs installed under the app's old id into its data folder, once. */
export function adoptLegacyData(): Promise<void> {
  return (legacyMove ||= moveLegacyFolder(
    { stat, list, move },
    appDataFolder("wine"),
    appDataFolder("berrrywine"),
  ).then(
    () => undefined,
    (error: unknown) => {
      console.warn("[berrrywine] couldn't move the old Wine data folder:", error);
    },
  ));
}

export function demoBaseUrl(): string {
  return readLocalStorage(BASE_OVERRIDE_KEY) || DEFAULT_BASE;
}

function basename(p: string): string {
  return p.slice(p.lastIndexOf("/") + 1);
}

// A label is a display string ("Paint (NT/MFC)") — make it a safe folder name.
function folderName(demo: { label: string }): string {
  return demo.label.replace(/[/\\:]/g, "-").trim();
}

export function demoDir(demo: { label: string }): string {
  return `${demosDir()}/${folderName(demo)}`;
}

export function exePath(demo: WineDemo): string {
  return `${demoDir(demo)}/${basename(demo.exe)}`;
}

export interface DemoFilePlan {
  /** Path on the asset host, relative to its root. */
  remote: string;
  /** Path under demoDir() — mirrors the guest C:\ layout. */
  rel: string;
  /** Every guest path the file appears at (the first is `rel`'s). */
  guestPaths: string[];
  /** The engine decodes this image when it mounts it (screen-saver scenes). */
  decodeImage?: boolean;
}

/** "c:\\Program Files\\X\\a.dat" → "Program Files/X/a.dat". */
function guestRel(guestPath: string): string {
  return guestPath.replace(/^[a-z]:[\\/]*/i, "").replace(/\\/g, "/");
}

export function planFiles(demo: WineDemo): DemoFilePlan[] {
  const plans: DemoFilePlan[] = [];
  const add = (plan: DemoFilePlan): void => {
    const key = plan.rel.toLowerCase();
    const prior = plans.find((p) => p.rel.toLowerCase() === key);
    if (!prior) {
      plans.push(plan);
      return;
    }
    // One installed file, several declarations: keep every alias.
    for (const g of plan.guestPaths) if (!prior.guestPaths.includes(g)) prior.guestPaths.push(g);
    if (plan.decodeImage) prior.decodeImage = true;
  };
  const flat = (remote: string): DemoFilePlan => {
    const rel = basename(remote);
    return { remote, rel, guestPaths: ["c:\\" + rel] };
  };
  add(flat(demo.exe));
  for (const d of demo.dlls ?? []) add(flat(d));
  for (const f of demo.files ?? []) {
    if (typeof f === "string") {
      add(flat(f));
      continue;
    }
    const declared = f.vfsPaths?.length ? f.vfsPaths : f.vfsPath ? [f.vfsPath] : [];
    const guestPaths = declared.map((p) => "c:\\" + guestRel(p).replace(/\//g, "\\"));
    const rel = declared[0] ? guestRel(declared[0]) : basename(f.url);
    if (!guestPaths.length) guestPaths.push("c:\\" + rel);
    add({ remote: f.url, rel, guestPaths, decodeImage: f.decodeImage });
  }
  for (const remote of DEMO_COMPANION_REMOTES[demo.id] ?? []) add(flat(remote));
  return plans;
}

/** What the engine mounts beyond each file's own place: aliases and images. */
export function demoMounts(demo: WineDemo): WineMount[] {
  return planFiles(demo)
    .filter((p) => p.guestPaths.length > 1 || p.decodeImage)
    .map((p) => ({ rel: p.rel, guestPaths: p.guestPaths, decodeImage: p.decodeImage }));
}

/** Whether a folder is a catalog program's, or in one. */
export function isCatalogFolder(dir: string): boolean {
  return CATALOG.some((demo) => `${dir}/`.startsWith(`${demoDir(demo)}/`));
}

/** Whether these are the bytes of a program or library of the catalog. */
export async function isCatalogCode(bytes: Uint8Array): Promise<boolean> {
  const { WINE_CATALOG_CODE } = await import("./catalog-code.ts");
  const digest = await contentDigest([bytes]);
  return Object.values(WINE_CATALOG_CODE).some((known) => known?.includes(digest));
}

/**
 * Whether `dir` is where a catalog program was installed and every file of
 * code in it is one the program came with. A file placed there, or one that
 * was changed, makes it a program the catalog does not know.
 */
export async function isCatalogProgram(
  dir: string,
  code: readonly Uint8Array[],
  digests?: Readonly<Partial<Record<string, readonly string[]>>>,
): Promise<boolean> {
  const all = digests ?? (await import("./catalog-code.ts")).WINE_CATALOG_CODE;
  const known = new Set(
    CATALOG.filter((demo) => demoDir(demo) === dir).flatMap((demo) => all[demo.id] ?? []),
  );
  if (known.size === 0) return false;
  for (const bytes of code) if (!known.has(await contentDigest([bytes]))) return false;
  return true;
}

export async function isInstalled(demo: WineDemo): Promise<boolean> {
  await adoptLegacyData();
  return !!(await stat(exePath(demo)).catch(() => null));
}

async function ensureDirs(path: string): Promise<void> {
  const parts = path.split("/").filter(Boolean);
  const home = folder("home");
  let cur = "";
  for (const p of parts) {
    cur += "/" + p;
    if (cur === home) continue;
    await mkdir(cur).catch(() => {
      /* exists */
    });
  }
}

export interface InstallProgress {
  done: number;
  total: number;
  label: string;
}

// Download every file of `demo` into its folder (skipping ones already
// present). Throws when a required-files demo loses a data file; a plain
// demo tolerates stragglers (mirrors upstream loadFiles semantics).
function installBase(demo: WineDemo): string {
  // Local/vendored demos (catalog-local.ts) ship beside the app — fetch
  // same-origin instead of through the berrry-wine CORP proxy.
  if (demo.localBase) return demo.localBase;
  return demoBaseUrl();
}

// How the asset host publishes a file: a path with spaces under its
// space-free name ("CnC-Red Alert Demo-SW" → "CnC-Red_Alert_Demo-SW"), and a
// file over 10 MB as name.part000, name.part001, … Fetch it either way.
export function assetNames(remote: string): string[] {
  const names = remote.includes(" ") ? [remote, remote.replace(/ /g, "_")] : [remote];
  return names.map((name) => name.split("/").map(encodeURIComponent).join("/"));
}

async function fetchParts(base: string, name: string): Promise<Blob | null> {
  const parts: Blob[] = [];
  for (let i = 0; ; i++) {
    const resp = await fetch(`${base}${name}.part${String(i).padStart(3, "0")}`);
    if (resp.status === 404) break;
    if (!resp.ok) throw new Error(`HTTP ${String(resp.status)}`);
    parts.push(await resp.blob());
  }
  return parts.length ? new Blob(parts) : null;
}

export async function fetchAssetBlob(base: string, remote: string): Promise<Blob> {
  // A file the desktop serves itself (catalog-local's extra files) names its
  // whole URL; it is fetched as is, not from the program's asset host.
  if (/^[a-z][a-z0-9+.-]*:/i.test(remote)) {
    const resp = await fetch(remote);
    if (!resp.ok) throw new Error(`HTTP ${String(resp.status)}`);
    return resp.blob();
  }
  for (const name of assetNames(remote)) {
    const resp = await fetch(base + name);
    if (resp.ok) return resp.blob();
    if (resp.status !== 404) throw new Error(`HTTP ${String(resp.status)}`);
    const joined = await fetchParts(base, name);
    if (joined) return joined;
  }
  throw new Error("HTTP 404");
}

export async function installDemo(
  demo: WineDemo,
  onProgress?: (p: InstallProgress) => void,
): Promise<void> {
  await adoptLegacyData();
  const base = installBase(demo);
  const dir = demoDir(demo);
  const plans = planFiles(demo);
  const dirs = new Set<string>([dir]);
  for (const p of plans) {
    const slash = p.rel.lastIndexOf("/");
    if (slash > 0) dirs.add(`${dir}/${p.rel.slice(0, slash)}`);
  }
  for (const d of dirs) await ensureDirs(d);

  let done = 0;
  let failed = 0;
  const queue = [...plans];
  const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
    for (;;) {
      const plan = queue.shift();
      if (!plan) return;
      const local = `${dir}/${plan.rel}`;
      try {
        if (!(await stat(local).catch(() => null))) {
          const blob = await fetchAssetBlob(base, plan.remote);
          await write(local, {
            type: "file",
            blob,
            mime: "application/octet-stream",
            size: blob.size,
          });
        }
      } catch (err) {
        failed++;
        console.warn(`[wine-demos] failed ${plan.remote}:`, err);
        // The exe itself is always required.
        if (plan.remote === demo.exe || demo.requiredFiles) {
          throw new Error(`download failed: ${basename(plan.remote)}`);
        }
      } finally {
        done++;
        onProgress?.({ done, total: plans.length, label: basename(plan.remote) });
      }
    }
  });
  await Promise.all(workers);
  if (failed && demo.requiredFiles) throw new Error(`${String(failed)} file(s) failed to download`);
}

export async function removeDemo(demo: WineDemo): Promise<void> {
  await moveToTrash(demoDir(demo));
}

// DLL basenames a demo declares (the local runner detects the rest from the
// import table, but the catalog's explicit list covers ones an import scan
// can miss).
export function demoDlls(demo: WineDemo): string[] {
  return (demo.dlls ?? []).map(basename);
}

/** The installer state and engine mounts a catalog program launches with. */
export function demoSetup(demo: WineDemo): WineLaunchSetup {
  const setup: WineLaunchSetup = {};
  const mounts = demoMounts(demo);
  if (mounts.length) setup.mounts = mounts;
  if (demo.registry?.length) setup.registry = demo.registry;
  if (demo.registryStore) setup.registryStore = demo.registryStore;
  if (demo.ini?.length) setup.ini = demo.ini;
  if (demo.environment) setup.environment = demo.environment;
  if (demo.win16Modules?.length) setup.win16Modules = demo.win16Modules;
  if (demo.desktopColorDepth) setup.desktopColorDepth = demo.desktopColorDepth;
  if (demo.ansiCodePage) setup.ansiCodePage = demo.ansiCodePage;
  // berrry-wine's own programs follow its DLL rule; the desktop's own
  // (catalog-local.ts, served from vendor/wine-demos/) predate it.
  if (!demo.localBase) setup.registryDlls = true;
  return setup;
}
