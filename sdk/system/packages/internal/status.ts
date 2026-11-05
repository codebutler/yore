// status.ts — resolve each catalog package's install state (missing/current/
// stale) across both package kinds ("files" Cache-API installs and disc/
// channel .iso installs), plus channel resolution (omnia, linux) to their
// live version/size from latest.json. Used by the Packages
// control panel (apps/settings-packages/); pure aside from the injected
// VFS/registry reads, so it's headless-importable per the bun-test rule.

import { listPackages } from "./registry.ts";
import { resolvePackageEntry } from "./channel.ts";
import { filesStatus, removeFiles, readReceipt } from "./files-install.ts";
import { NO_FILE_STORE, packageFileStore } from "./file-store.ts";
import { stat } from "../../files.ts";

const DISCS_DIR = "/Home/Library/Discs";

// Registry/VFS are inferred-typed .js modules — widen once at the boundary.
export interface Pkg {
  pkgId: string;
  title: string;
  isoName?: string;
  bytes?: number;
  version?: number | string;
  channel?: boolean;
  icon?: string;
  kind?: "files";
  manifest?: () => Promise<{ default: FilesManifest }>;
  minEngine?: number;
  preflight?: (entry: Pkg) => Promise<void>;
  removeAlso?: string[];
}
type FilesManifest = Parameters<typeof removeFiles>[1];
// files-install's PackageEntry param is the registry's jsdoc type; Pkg is
// its structural subset, so widen through it at the two call boundaries.
export type PkgEntry = Parameters<typeof filesStatus>[0];
export interface DiscRec {
  id?: string;
  pkgVersion?: number | string;
}
export type PkgState = "missing" | "current" | "stale" | "unavailable";
export interface Row {
  pkg: Pkg;
  state: PkgState;
  rec: DiscRec | null;
  /** Why an "unavailable" package cannot be installed here. */
  reason?: string;
}

export async function pkgStatus(
  pkg: Pkg,
): Promise<{ state: PkgState; rec: DiscRec | null; reason?: string }> {
  if (pkg.kind === "files" && pkg.manifest) {
    const store = packageFileStore();
    if (!store) return { state: "unavailable", rec: null, reason: NO_FILE_STORE };
    const manifest = (await pkg.manifest()).default;
    const st = await filesStatus(pkg as PkgEntry, manifest, store);
    // Surface the installed version like an iso's recorded pkgVersion.
    const receipt = st.state === "missing" ? null : await readReceipt(store, pkg.pkgId);
    return { state: st.state, rec: receipt ? { pkgVersion: receipt.version } : null };
  }
  const rec = (await stat(`${DISCS_DIR}/${pkg.isoName}`)) as DiscRec | null;
  if (!rec) return { state: "missing", rec: null };
  return { state: rec.pkgVersion === pkg.version ? "current" : "stale", rec };
}

/** Resolve every catalog package to its display row: channel packages
 * (omnia, linux) resolve to their live version/size from latest.json so
 * "Update available" + size are accurate (#297); offline falls back to the
 * installed/seed row. Then each row's install state is resolved. */
export async function loadPackageRows(): Promise<Row[]> {
  const pkgs = (await Promise.all(
    (listPackages() as Pkg[]).map((p) => (p.channel ? resolvePackageEntry(p.pkgId, { stat }) : p)),
  )) as Pkg[];
  const statuses = await Promise.all(pkgs.map(pkgStatus));
  return pkgs.map((pkg, i) => {
    const status = statuses[i];
    if (!status) throw new Error(`Package status missing for ${pkg.pkgId}`);
    return { pkg, ...status };
  });
}
