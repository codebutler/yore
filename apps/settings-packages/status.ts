// apps/settings-packages/status.ts
// What one package's row says and offers, from its PackageInfo. Pure, so it
// runs under bun test; view.ts draws it.

import type { PackageInfo } from "../../sdk/system/packages.ts";

export function fmtSize(bytes?: number): string {
  if (!bytes) return "";
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  return bytes < 1e6
    ? `${String(Math.round(bytes / 1e3))} KB`
    : `${String(Math.round(bytes / 1e6))} MB`;
}

// Channel versions are small ints for in-repo discs and a 64-hex content hash
// for the linux image; truncate long hashes so the row stays readable.
export function fmtVersion(v: number | string | undefined | null): string {
  if (v === undefined || v === null || v === "") return "";
  const s = String(v);
  return s.length > 16 ? `${s.slice(0, 12)}…` : s;
}

export type PackageAction = "Install" | "Update" | "Remove";

/** A row's status line and buttons. */
export interface PackageRowStatus {
  /** "Atlas · 2.2 GB · Not installed" — empty parts left out. */
  line: string;
  actions: PackageAction[];
}

export function packageRowStatus(
  pkg: Pick<PackageInfo, "state" | "published" | "bytes" | "ownerTitle" | "installedVersion">,
): PackageRowStatus {
  const { state } = pkg;
  const unpublished = state === "missing" && !pkg.published;
  const status =
    state === "current"
      ? "Installed"
      : state === "stale"
        ? "Update available"
        : state === "unavailable"
          ? "Not available on this computer"
          : unpublished
            ? "Not published yet"
            : "Not installed";
  // Show the INSTALLED version when present (the recorded pkgVersion) so the
  // currently-downloaded build is visible — the linux channel especially.
  const installed = pkg.installedVersion ? `v${fmtVersion(pkg.installedVersion)}` : "";
  const line = [pkg.ownerTitle, unpublished ? "" : fmtSize(pkg.bytes), status, installed]
    .filter(Boolean)
    .join(" · ");
  // An unavailable package offers no button (its status line says why on
  // hover); an unpublished one has nothing to install.
  const actions: PackageAction[] =
    state === "unavailable" || unpublished
      ? []
      : state === "missing"
        ? ["Install"]
        : state === "stale"
          ? ["Update", "Remove"]
          : ["Remove"];
  return { line, actions };
}
