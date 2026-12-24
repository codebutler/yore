// Install/uninstall orchestration for the Packages panel and Wren's
// Packages API (hoisted from the panel's store): the row model comes from
// ./status.ts, and these operations drive the shared package seams
// (ensurePackage / eject / trash / removeFiles) plus the #401
// remove-while-running policy: what runs out of a package is looked at when it
// is removed, and it is only shut down when the user was told of it.

import { ensurePackage, CancelError } from "./install.ts";
import { removeFiles } from "./files-install.ts";
import { requirePackageFileStore } from "./file-store.ts";
import { loadPackageRows, type Pkg, type DiscRec, type Row } from "./status.ts";
import type { PackageUse, RemovalQuestion, RemovalTold } from "./removal.ts";
import {
  appPackages,
  ownerOfPackage,
  APPS,
  listRunningProcesses,
  listActiveServices,
  serviceUsesPackage,
  serviceRuns,
  stopServiceRuns,
  quitApp,
} from "../../apps.ts";
import { moveToTrash, stat } from "../../files.ts";
import { ejectBySourceId } from "../../files/internal/iso-mount.ts";
import { discPath } from "./discs.ts";

/** Human label of the app that declares `pkgId`, or "—" if none. */
export function ownerLabel(pkgId: string): string {
  const owner = ownerOfPackage(pkgId);
  return owner ? APPS[owner]?.label || owner : "—";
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

/** What uses the package now; null when nothing does. */
export function packageUse(pkgId: string): PackageUse | null {
  const owner = runningOwner(pkgId);
  return owner && { owner, title: ownerLabel(pkgId), runs: serviceRuns(owner, pkgId) };
}

/** Whether the user, told of `told`, knows all that `use` would shut down (two
 *  may have one name). */
function covers(told: PackageUse | null, use: PackageUse): boolean {
  if (told?.owner !== use.owner) return false;
  if (!use.runs.length) return !told.runs.length;
  const known = [...told.runs];
  return use.runs.every((name) => {
    const at = known.indexOf(name);
    return at >= 0 && known.splice(at, 1).length > 0;
  });
}

/** Stop what uses the package (the way its app shuts it down, else by quitting
 *  the app) and wait — bounded — for it to actually stop. Returns true once
 *  nothing uses it anymore. False means it goes on running (its quit was vetoed
 *  by a close prompt, or the teardown timer hasn't fired), so removal must
 *  abort. */
async function stopRunningOwner(pkgId: string): Promise<boolean> {
  const owner = runningOwner(pkgId);
  if (!owner) return true;
  const stopping = stopServiceRuns(owner, pkgId);
  if (stopping) return stopping;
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

async function performUninstall(pkg: Pkg, rec: DiscRec | null): Promise<void> {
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

/** Removes the package, and shuts down what uses it when the user was `told` of
 *  that. The question to ask first when they were not: something started since,
 *  or (`told` null) they are still to be asked. False when what uses it goes on
 *  running. */
export async function removeTold(
  { pkg, rec }: Row,
  told: RemovalTold | null,
): Promise<boolean | RemovalQuestion> {
  const ask = (use: PackageUse | null): RemovalQuestion => ({
    title: pkg.title,
    kind: pkg.kind ?? "disc",
    bytes: pkg.bytes ?? 0,
    ...(pkg.kind === "remote-image" ? { note: pkg.removalNote } : {}),
    use,
  });
  const use = packageUse(pkg.pkgId);
  if (!told) return ask(use);
  if (use) {
    if (!covers(told.use, use)) return ask(use);
    if (!(await stopRunningOwner(pkg.pkgId))) return false;
    // (It took a while: something else may have started.)
    const now = packageUse(pkg.pkgId);
    if (now) return ask(now);
  }
  await performUninstall(pkg, rec);
  return true;
}

/** `removeTold` for the package `id`; false as well when it is not installed. */
export async function removeById(
  id: string,
  told: RemovalTold | null,
): Promise<boolean | RemovalQuestion> {
  const row = (await loadPackageRows()).find((r) => r.pkg.pkgId === id);
  return !!row && row.state !== "missing" && removeTold(row, told);
}
