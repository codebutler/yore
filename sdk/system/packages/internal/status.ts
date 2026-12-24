// status.ts — resolve each catalog package's install state (missing/current/
// stale) across both package kinds ("files" Cache-API installs and disc/
// channel .iso installs), plus channel resolution (omnia, linux) to their
// live version/size from latest.json. Used by the Packages
// control panel (apps/settings-packages/); pure aside from the injected
// VFS/registry reads, so it's headless-importable per the bun-test rule.

import { type PackageKind, listPackages } from "./registry.ts";
import { askNobody, withinLimit } from "./ask-host.ts";
import { resolvePackageEntry, type ResolvedPackageEntry } from "./channel.ts";
import { filesStatus, readReceipt, removeFiles, type FilesStoreKind } from "./files-install.ts";
import { NO_FILE_STORE, packageFileStore } from "./file-store.ts";
import { stat } from "../../files.ts";
import { discPath } from "./discs.ts";

// The row contract stays partial for display consumers, while preflight keeps
// the resolved channel entry it receives at install time.
export type Pkg = PackageKind & {
  pkgId: string;
  title: string;
  isoName?: string;
  bytes?: number;
  version?: number | string;
  channel?: boolean;
  alone?: boolean;
  icon?: string;
  manifest?: () => Promise<{ default: Parameters<typeof removeFiles>[1] }>;
  keptIn?: FilesStoreKind;
  minEngine?: number;
  /** A channel package with nothing published yet (channel.ts). */
  unpublished?: boolean;
  /** A channel package whose pointer could not be read (channel.ts). */
  unreachable?: boolean;
  preflight?: (entry: ResolvedPackageEntry) => Promise<void>;
  removeAlso?: string[];
};
export interface DiscRec {
  id?: string;
  pkgVersion?: number | string;
}
export type PkgState = "missing" | "current" | "stale" | "partial" | "unavailable";
export interface Row {
  pkg: Pkg;
  state: PkgState;
  rec: DiscRec | null;
  /** Why an "unavailable" package cannot be installed here. */
  reason?: string;
}

/** Whether a row's package is published (`PackageInfo.published`): true
 *  once installed or when the catalog knows it is; false only when its host
 *  answered that nothing is published (channel.ts `unpublished`); null when
 *  the host could not be read and nothing is installed (`unreachable`). */
export function publishedOf(state: PkgState, pkg: Pick<Pkg, "unpublished" | "unreachable">) {
  if (state !== "missing") return true;
  if (pkg.unpublished) return false;
  return pkg.unreachable ? null : true;
}

/** Whether the catalog lists a package here: one that no installed app uses is
 *  left out, unless it is here itself (and so can be removed). */
export function listedHere(row: Pick<Row, "state"> & { pkg: Pick<Pkg, "alone"> }, owned: boolean) {
  return (
    owned || row.pkg.alone === true || (row.state !== "missing" && row.state !== "unavailable")
  );
}

/** Whether a package is one for this computer: a "files" package is made for
 *  one kind of store. Where there is none, the browser's are listed, as not
 *  available. */
export function isForStore(
  pkg: { readonly kind?: string; readonly keptIn?: FilesStoreKind },
  store: { readonly keeps?: FilesStoreKind } | null,
): boolean {
  return pkg.kind !== "files" || (pkg.keptIn ?? "cache") === (store?.keeps ?? "cache");
}

export type PackageStatus = Omit<Row, "pkg">;

export async function pkgStatus(pkg: Pkg, fetchImpl?: typeof fetch): Promise<PackageStatus> {
  if (pkg.kind === "remote-image") return pkg.status(pkg.version, withinLimit(fetchImpl));
  if (pkg.kind === "files" && pkg.manifest) {
    const store = packageFileStore();
    if (!store) return { state: "unavailable", rec: null, reason: NO_FILE_STORE };
    const manifest = (await pkg.manifest()).default;
    const st = await filesStatus(pkg, manifest, store);
    // Surface the installed version like an iso's recorded pkgVersion.
    const receipt = st.state === "missing" ? null : await readReceipt(store, pkg.pkgId);
    return { state: st.state, rec: receipt ? { pkgVersion: receipt.version } : null };
  }
  const rec = (await stat(discPath(String(pkg.isoName)))) as DiscRec | null;
  if (!rec) return { state: "missing", rec: null };
  return { state: rec.pkgVersion === pkg.version ? "current" : "stale", rec };
}

/** Resolve every catalog package to its display row: channel packages
 * (omnia, linux) resolve to their live version/size from latest.json so
 * "Update available" + size are accurate (#297); offline falls back to the
 * installed/seed row. Then each row's install state is resolved. With
 * `offline` no host is asked: what is installed is known at once, and a
 * channel package that is not here is `unreachable`. */
export async function loadPackageRows({ offline = false } = {}): Promise<Row[]> {
  const asked = offline ? { fetchImpl: askNobody } : {};
  const store = packageFileStore();
  const pkgs = await Promise.all(
    listPackages()
      .filter((p) => isForStore(p, store))
      .map(async (p) =>
        p.channel || p.kind === "remote-image"
          ? resolvePackageEntry(p.pkgId, { stat, ...asked })
          : p,
      ),
  );
  const statuses = await Promise.all(pkgs.map((pkg) => pkgStatus(pkg, asked.fetchImpl)));
  return pkgs.map((pkg, i) => {
    const status = statuses[i];
    if (!status) throw new Error(`Package status missing for ${pkg.pkgId}`);
    return { pkg, ...status };
  });
}
