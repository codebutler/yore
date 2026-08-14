// Wine Demos store — install-state scanning, downloads, and launch plumbing.
// No widgets here (views-are-UI-only): the view consumes these functions and
// the per-demo install layout is decided here so the Wine app's generic
// "siblings become C:\" import maps every program correctly.
//
// Layout: each demo installs to /Home/Library/Wine/Programs/<label>/ —
//   exe / dlls / bare data files → <dir>/<basename>   (guest: c:\<basename>)
//   {url, vfsPath} data files    → <dir>/<relpath>    (guest: c:\<relpath>)
// which is exactly the mapping js/apps/wine/index.ts gatherSiblings applies.

import { stat, mkdir, write, moveToTrash } from "../../vfs/index.ts";
import type { WineDemo } from "./catalog.ts";
import { DEMO_COMPANION_REMOTES } from "./companions.ts";

// The upstream demo site sends neither CORS nor CORP headers, so the page
// (COEP require-corp) can't fetch it directly — the Yore preview Worker proxies
// it with both stamped on (infra/preview-worker). Overridable for tests/dev.
const DEFAULT_BASE = "https://pc-previews.eric-c6b.workers.dev/wine-assembly/";
const BASE_OVERRIDE_KEY = "yore.wineDemos.base";

export const DEMOS_DIR = "/Home/Library/Wine/Programs";

export function demoBaseUrl(): string {
  const ls = (globalThis as { localStorage?: { getItem(k: string): string | null } }).localStorage;
  try {
    return ls?.getItem(BASE_OVERRIDE_KEY) || DEFAULT_BASE;
  } catch {
    return DEFAULT_BASE;
  }
}

function basename(p: string): string {
  return p.slice(p.lastIndexOf("/") + 1);
}

// A label is a display string ("Paint (NT/MFC)") — make it a safe folder name.
function folderName(demo: WineDemo): string {
  return demo.label.replace(/[/\\:]/g, "-").trim();
}

export function demoDir(demo: WineDemo): string {
  return `${DEMOS_DIR}/${folderName(demo)}`;
}

export function exePath(demo: WineDemo): string {
  return `${demoDir(demo)}/${basename(demo.exe)}`;
}

export interface DemoFilePlan {
  /** Path on the demo site, relative to its root. */
  remote: string;
  /** Path under demoDir() — mirrors the guest C:\ layout. */
  rel: string;
}

export function planFiles(demo: WineDemo): DemoFilePlan[] {
  const plans: DemoFilePlan[] = [{ remote: demo.exe, rel: basename(demo.exe) }];
  for (const d of demo.dlls ?? []) plans.push({ remote: d, rel: basename(d) });
  for (const f of demo.files ?? []) {
    if (typeof f === "string") plans.push({ remote: f, rel: basename(f) });
    else {
      plans.push({
        remote: f.url,
        rel: f.vfsPath.replace(/^c:\\/i, "").replace(/\\/g, "/"),
      });
    }
  }
  for (const remote of DEMO_COMPANION_REMOTES[demo.id] ?? []) {
    const rel = basename(remote);
    if (!plans.some((p) => p.rel.toLowerCase() === rel.toLowerCase())) {
      plans.push({ remote, rel });
    }
  }
  return plans;
}

export async function isInstalled(demo: WineDemo): Promise<boolean> {
  return !!(await stat(exePath(demo)).catch(() => null));
}

async function ensureDirs(path: string): Promise<void> {
  const parts = path.split("/").filter(Boolean);
  let cur = "";
  for (const p of parts) {
    cur += "/" + p;
    if (cur === "/Home") continue;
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
  // same-origin instead of through the wine-assembly CORP proxy.
  if (demo.localBase) return demo.localBase;
  return demoBaseUrl();
}

export async function installDemo(
  demo: WineDemo,
  onProgress?: (p: InstallProgress) => void,
): Promise<void> {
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
          const resp = await fetch(base + plan.remote);
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const blob = await resp.blob();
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
  if (failed && demo.requiredFiles) throw new Error(`${failed} file(s) failed to download`);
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
