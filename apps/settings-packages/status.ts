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

/** The rows known without the package hosts, before those have answered:
 *  what they said before still holds for a package whose state here is the
 *  same, and the others are being looked up (`checking`). */
export interface ListedPackage extends PackageInfo {
  readonly checking?: boolean;
}

export function whileAsking(
  known: readonly PackageInfo[],
  before: readonly ListedPackage[],
): ListedPackage[] {
  const said = new Map(before.map((pkg) => [pkg.id, pkg]));
  return known.map((pkg) => {
    const was = said.get(pkg.id);
    const same =
      was !== undefined &&
      was.installedVersion === pkg.installedVersion &&
      // (Only the host knows of an update.)
      (was.state === pkg.state || (was.state === "stale" && pkg.state === "current"));
    return same ? { ...was, running: pkg.running } : { ...pkg, checking: true };
  });
}

export function packageRowStatus(
  pkg: Pick<
    PackageInfo,
    "kind" | "state" | "published" | "bytes" | "ownerTitle" | "installedVersion"
  > & { readonly checking?: boolean },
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
                ? pkg.checking
                  ? "Checking…"
                  : "Can't reach the package host"
                : "Not installed";
  // Show the INSTALLED version when present (the recorded pkgVersion) so the
  // currently-downloaded build is visible — the linux channel especially.
  const installed = pkg.installedVersion ? `v${fmtVersion(pkg.installedVersion)}` : "";
  // (A package no app owns has a dash for a name.)
  const owner = pkg.ownerTitle === "—" ? "" : pkg.ownerTitle;
  const line = [owner, unpublished ? "" : fmtSize(pkg.bytes), status, installed]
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
