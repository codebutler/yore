// apps/settings-packages/status.ts
// What one package's row says and offers, from its PackageInfo. Pure, so it
// runs under bun test; view.ts draws it.

import { byteSize } from "../../sdk/std/number-format.ts";
import type { PackageInfo } from "../../sdk/system/packages.ts";

/** A package's size as the Setup wizard and every catalog say it ("491 MB"); "" when unknown. */
export function fmtSize(bytes?: number): string {
  return bytes ? byteSize(bytes) : "";
}

// Channel versions are small ints for in-repo discs and a 64-hex content hash
// for the linux image; truncate long hashes so the row stays readable.
export function fmtVersion(v: number | string | undefined | null): string {
  if (v === undefined || v === null || v === "") return "";
  const s = String(v);
  return s.length > 16 ? `${s.slice(0, 12)}…` : s;
}

export type PackageAction = "Install" | "Update" | "Remove" | "Make available offline";

/** A row's status line and buttons. */
export interface PackageRowStatus {
  /** "Atlas · 2.2 GB · Not installed" — empty parts left out. */
  line: string;
  actions: PackageAction[];
}

export function packageRowStatus(
  pkg: Pick<
    PackageInfo,
    "kind" | "state" | "published" | "bytes" | "ownerTitle" | "installedVersion"
  >,
): PackageRowStatus {
  const { state } = pkg;
  // Only a missing package can be unpublished or unknown: an installed one
  // is published as far as this desktop is concerned.
  const unpublished = state === "missing" && pkg.published === false;
  const unreachable = state === "missing" && pkg.published === null;
  const status =
    state === "current"
      ? "Installed"
      : state === "partial"
        ? "Partially downloaded"
        : state === "stale"
          ? "Update available"
          : state === "unavailable"
            ? "Not available on this computer"
            : unpublished
              ? "Not published yet"
              : unreachable
                ? "Can't reach the package host"
                : "Not installed";
  // Show the INSTALLED version when present (the recorded pkgVersion) so the
  // currently-downloaded build is visible — the linux channel especially.
  const installed = pkg.installedVersion ? `v${fmtVersion(pkg.installedVersion)}` : "";
  const line = [pkg.ownerTitle, unpublished ? "" : fmtSize(pkg.bytes), status, installed]
    .filter(Boolean)
    .join(" · ");
  // An unavailable package offers no button (its status line says why on
  // hover); an unpublished one has nothing to install, and one whose host
  // cannot be reached could not be downloaded.
  const actions: PackageAction[] =
    state === "unavailable" || unpublished || unreachable
      ? []
      : pkg.kind === "remote-image" && state !== "current"
        ? state === "missing"
          ? ["Make available offline"]
          : ["Make available offline", "Remove"]
        : state === "missing"
          ? ["Install"]
          : state === "stale"
            ? ["Update", "Remove"]
            : ["Remove"];
  return { line, actions };
}

export function removalMessage(pkg: PackageInfo): string {
  return pkg.removalNote
    ? `Remove ${pkg.title}? ${pkg.removalNote}${pkg.running ? ` ${pkg.ownerTitle} will shut down.` : ""}`
    : pkg.running
      ? `${pkg.ownerTitle} is currently running and using ${pkg.title}. Shut down ${pkg.ownerTitle} and remove the package?`
      : pkg.kind === "files"
        ? `Remove ${pkg.title}? Its ${fmtSize(pkg.bytes)} of downloaded files will be deleted.`
        : `Remove ${pkg.title}? Its ${fmtSize(pkg.bytes)} disc image will be moved to the Trash.`;
}
