// Install/uninstall orchestration for the Packages panel and Wren's
// Packages API (hoisted from the panel's store): the row model comes from
// ./status.ts, and these operations drive the shared package seams
// (ensurePackage / eject / trash / removeFiles) plus the #401
// remove-while-running policy. The panel owns the confirm dialog and the
// busy/status signals; this owns everything model-shaped in between.

import { ensurePackage, CancelError } from "./install.ts";
import { removeFiles } from "./files-install.ts";
import { requirePackageFileStore } from "./file-store.ts";
import type { Pkg, DiscRec } from "./status.ts";
import {
  appPackages,
  ownerOfPackage,
  APPS,
  listRunningProcesses,
  listActiveServices,
  serviceUsesPackage,
  quitApp,
} from "../../apps.ts";
import { moveToTrash, stat } from "../../files.ts";
import { ejectBySourceId } from "../../files/internal/iso-mount.ts";
import { discPath } from "./discs.ts";

const APP_LABELS = APPS as Record<string, { label?: string } | undefined>;

/** Human label of the app that declares `pkgId`, or "—" if none. */
export function ownerLabel(pkgId: string): string {
  const owner = ownerOfPackage(pkgId);
  return owner ? APP_LABELS[owner]?.label || owner : "—";
}

// Poll `pred` until true or `ms` elapses (quitApp's teardown is deferred, so
// "did the owner stop?" can't be read synchronously right after it resolves).
async function waitFor(pred: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return pred();
}

// Remove-while-running guard (#401): is the app that declares this package
// currently running? Covers window/tray-kept apps (linux's resident kernel is
// tray-kept) via the process roster, and window-less background services via
// the service roster (linux registers its service under its app id).
export function runningOwner(pkgId: string): string | null {
  const owner = ownerOfPackage(pkgId);
  if (!owner) return null;
  const running =
    listRunningProcesses().some((p: { id: string }) => p.id === owner) ||
    listActiveServices().some((s: { id: string }) => s.id === owner);
  if (!running) return null;
  if (serviceUsesPackage(owner, pkgId) === false) return null;
  return owner;
}

/** Quit the package's running owner (if any) and wait — bounded — for it to
 *  actually stop. Returns true once nothing owns the package's app anymore.
 *  A false result means the owner is still running (its quit was vetoed by a
 *  close prompt, or the teardown timer hasn't fired), so removal must abort. */
export async function stopRunningOwner(pkgId: string): Promise<boolean> {
  const owner = runningOwner(pkgId);
  if (!owner) return true;
  await quitApp(owner);
  // quitApp resolves before its deferred teardown runs (a windowless app tears
  // down on a SHOW_HIDE_MS timer), and can be vetoed outright by a close
  // prompt — so poll the roster rather than trusting the resolve.
  return waitFor(() => !runningOwner(pkgId), 3000);
}

/** Install or update a package via the shared Setup wizard. Resolves with
 *  `cancelled: true` when the user backs out (an expected CancelError); any
 *  other failure rejects for the caller to surface. */
export async function installPackage(pkg: Pkg): Promise<{ cancelled: boolean }> {
  try {
    await ensurePackage(pkg.pkgId);
    return { cancelled: false };
  } catch (err) {
    if (err instanceof CancelError) return { cancelled: true };
    throw err;
  }
}

/** Perform the actual removal: for a "files" package, drop the cached files;
 *  for a disc, eject the mounted volume, trash the .iso, and trash any sidecar
 *  paths the row declares (#401). Assumes the running-owner guard already ran. */
async function removePackageFiles(pkg: Pkg, rec: DiscRec | null): Promise<void> {
  if (pkg.kind === "remote-image") return pkg.remove();
  if (pkg.kind === "files" && pkg.manifest) {
    await removeFiles(pkg, (await pkg.manifest()).default, requirePackageFileStore());
    return;
  }
  if (rec?.id) ejectBySourceId(rec.id); // drop the mounted volume first
  await moveToTrash(discPath(String(pkg.isoName)));
  // Extra-file cleanup (#401): trash any paths the package declares (linux's
  // alternate image + offline channel sidecars). Best-effort — skip missing
  // paths, and eject an extra disc before moving its backing file.
  for (const name of pkg.removeAlso || []) {
    const p = discPath(name);
    const extra = await stat(p);
    if (!extra) continue;
    if (extra.id) ejectBySourceId(extra.id);
    await moveToTrash(p);
  }
}

export async function performUninstall(pkg: Pkg, rec: DiscRec | null): Promise<void> {
  const id = pkg.pkgId;
  const owner = ownerOfPackage(id);
  const cleanup = owner ? appPackages(owner).find((spec) => spec.id === id)?.onRemove : undefined;
  await removePackageFiles(pkg, rec);
  try {
    await cleanup?.(id);
  } catch (err) {
    // The package has already been removed. Don't report the uninstall as failed.
    console.warn(`packages: could not clear derived data for ${id}`, err);
  }
}
