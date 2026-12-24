// Disc and file packages, as a program uses them: the catalog with what is
// installed, the seams an app calls to make sure its content is there
// (ensureDisc / ensurePackage / ensureApp), and installing or removing one.
// The installer (fetch → verify → persist → mount, the Setup wizard) is
// packages/internal/install.ts; the remove-while-running policy
// packages/internal/manage.ts. Settings ▸ Packages is the panel
// over the same calls; Wren's Packages is generated from this file. A
// package an app reads as raw bytes (a VM's disk image) goes through the
// TypeScript-only packages/blob.ts, and a cancelled install's CancelError
// is packages/cancel.ts.

/**
 * Packages: the heavy content apps fetch on demand — encyclopedias, maps, guest systems, language models.
 *
 * A package is a disc image mounted read-only under `/Discs`, or a set of
 * files kept in the browser's cache. Installing one runs the Setup wizard
 * (the user sees what downloads and may cancel); it then works offline.
 * Installing and removing download or delete a lot, so a program is asked
 * once whether it may; reading the catalog is free.
 *
 * @example
 * ```wren
 * import "system/packages" for Packages
 * for (p in Packages.packages()) System.print("%(p.title): %(p.state)")
 * //> Omnia Reference: current
 * //> Linux: missing
 * ```
 *
 * @example
 * ```ts
 * import { ensureDisc } from "../../sdk/system/packages.ts";
 * const root = await ensureDisc("omnia"); // "/Discs/Omnia Reference"
 * ```
 *
 * @wren-service
 */

import type { Program } from "./program/internal/program.ts";
import { packagesWorkerTransport } from "./packages/internal/transport.ts";
import { checkProgramMay } from "./scripting/internal/permissions.ts";
import {
  ensureApp as ensureAppCore,
  ensureDisc as ensureDiscCore,
  ensurePackage as ensurePackageCore,
} from "./packages/internal/install.ts";
import { listedHere, loadPackageRows, publishedOf } from "./packages/internal/status.ts";
import {
  installPackage,
  ownerLabel,
  removeById,
  runningElsewhere,
  runningOwner,
} from "./packages/internal/manage.ts";
import { removalText, type RemovalTold } from "./packages/internal/removal.ts";
import { ownerOfPackage } from "./apps.ts";
import { confirmDialog } from "./dialog.ts";
import type { Window } from "../gui/toolkit.ts";

/** Who is asking (the caller supplies it). */
export interface PackageOptions {
  /** The program asking; it is asked once whether it may install and remove packages. */
  readonly program?: Program;
}

/** A package the desktop offers, and whether it is installed. */
export interface PackageInfo {
  /** Its id (what `install`, `remove` and `ensureDisc` take). */
  readonly id: string;
  /** Its name. */
  readonly title: string;
  /** Its glyph (a `px-` icon name). */
  readonly icon: string;
  /** "disc" (a mounted image), "files" (cached files) or "remote-image" (a
   *  system image read in place from its host, cached as it is read). */
  readonly kind: string;
  /** How much it downloads, in bytes (0 when unknown). */
  readonly bytes: number;
  /** The version the catalog offers. */
  readonly version: string;
  /** "missing", "current", "stale" (an update is available), "partial" (some
   *  of a remote image is cached here, not all of it) or "unavailable" (this
   *  desktop cannot install it; `unavailableReason` says why). */
  readonly state: string;
  /** Why an "unavailable" package cannot be installed here, else null. */
  readonly unavailableReason: string | null;
  /** Whether it is published. False when there is nothing to install: a
   *  channel package whose host answered that it has no latest.json, with no
   *  disc installed here and an empty registry seed (the "not yet published"
   *  row). Null when that is not known: the host could not be reached and no
   *  disc is installed. True otherwise (always true once installed). */
  readonly published: boolean | null;
  /** The version installed, or null when none is. */
  readonly installedVersion: string | null;
  /** The app that uses it (an app id), or null. */
  readonly owner: string | null;
  /** That app's name ("—" when none). */
  readonly ownerTitle: string;
  /** Whether that app is running now (removing the package shuts it down first). */
  readonly running: boolean;
  /** Package-specific consequences to show before removal, when provided. */
  readonly removalNote?: string;
}

/** How the packages are listed. */
export interface PackageListOptions {
  /** Answer at once from what is on this computer, without asking the package
   *  hosts (off by default). `published` is then null for a package that is
   *  not installed and whose host would have to be asked. */
  readonly offline?: boolean;
}

/**
 * Every package the desktop offers, with what is installed (a channel package's live version when online).
 *
 * It asks the package hosts, which can take some seconds. To show a list at
 * once, ask with `offline` first.
 */
export async function packages(options: PackageListOptions = {}): Promise<PackageInfo[]> {
  const remote = packagesWorkerTransport();
  const offline = options.offline === true;
  if (remote) return remote.packages({ offline });
  const rows = (await loadPackageRows({ offline })).filter((row) =>
    listedHere(row, Boolean(ownerOfPackage(row.pkg.pkgId))),
  );
  // Removing one asks again, and does not go on without an answer.
  const elsewhere = await runningElsewhere(rows.map(({ pkg }) => pkg.pkgId)).catch(
    (error: unknown) => {
      console.warn("[packages] which other programs run is not known:", error);
      return new Set<string>();
    },
  );
  return rows.map(({ pkg, state, rec, reason }) => ({
    id: pkg.pkgId,
    title: pkg.title,
    icon: pkg.icon || "px-cd",
    kind: pkg.kind ?? "disc",
    bytes: pkg.bytes ?? 0,
    version: String(pkg.version ?? ""),
    ...(pkg.kind === "remote-image" ? { removalNote: pkg.removalNote } : {}),
    state,
    unavailableReason: reason ?? null,
    published: publishedOf(state, pkg),
    installedVersion:
      state !== "missing" && rec?.pkgVersion != null ? String(rec.pkgVersion) : null,
    owner: ownerOfPackage(pkg.pkgId) ?? null,
    ownerTitle: ownerLabel(pkg.pkgId),
    running: elsewhere.has(pkg.pkgId) || runningOwner(pkg.pkgId) !== null,
  }));
}

/**
 * Installs or updates the package `id` through the Setup wizard; false when the user cancels it.
 *
 * A program is asked once whether it may install and remove packages.
 */
export async function install(id: string, options: PackageOptions = {}): Promise<boolean> {
  const remote = packagesWorkerTransport();
  if (remote) {
    // The program is checked here: it does not cross to the main thread.
    await checkProgramMay(options.program, "packages");
    return remote.install(id, options);
  }
  await checkProgramMay(options.program, "packages");
  const rows = await loadPackageRows();
  const row = rows.find((r) => r.pkg.pkgId === id);
  if (!row) throw new Error(`Packages.install: no package "${id}".`);
  return !(await installPackage(row.pkg)).cancelled;
}

/** How a package is removed. */
export interface RemovePackageOptions extends PackageOptions {
  /** Ask before removing it even when nothing uses it (off by default). */
  readonly confirm?: boolean;
  /** The window the question is a sheet on (the caller supplies it). */
  readonly parent?: Window | null;
}

/**
 * Removes the package `id` (its disc to the Trash, or its cached files); false when it stays or was not installed.
 *
 * When an app uses it, the user is asked first, with what would be shut down;
 * the package stays when they cancel, or cancel what the app itself asks.
 * A program is asked once whether it may install and remove packages.
 */
export async function remove(id: string, options: RemovePackageOptions = {}): Promise<boolean> {
  // The program is checked here: it does not cross to the main thread.
  await checkProgramMay(options.program, "packages");
  const remote = packagesWorkerTransport();
  let told: RemovalTold | null = options.confirm ? null : { use: null };
  for (;;) {
    const result = await (remote ? remote.remove(id, told) : removeById(id, told));
    if (typeof result === "boolean") return result;
    const { message, okLabel } = removalText(result);
    const ok = await confirmDialog(message, {
      title: "Remove Package",
      okLabel,
      cancelLabel: "Cancel",
      destructive: result.destroys === true,
      ...(options.parent ? { parent: options.parent } : {}),
    });
    if (!ok) return false;
    told = { use: result.use };
  }
}

/**
 * Makes sure the disc `id` is installed and mounted (the Setup wizard runs only when it must fetch); answers its `/Discs` path.
 *
 * Throws `CANCELLED` when the user cancels (TypeScript: a `CancelError`, from packages/cancel.ts). A program is asked once
 * whether it may install packages.
 */
export async function ensureDisc(id: string, options: PackageOptions = {}): Promise<string> {
  const remote = packagesWorkerTransport();
  if (remote) {
    // The program is checked here: it does not cross to the main thread.
    await checkProgramMay(options.program, "packages");
    return remote.ensureDisc(id, options);
  }
  await checkProgramMay(options.program, "packages");
  return ensureDiscCore(id);
}

/**
 * Makes sure the package `id` of either kind is installed; answers a disc's `/Discs` path, or null for cached files.
 *
 * Throws `CANCELLED` when the user cancels (TypeScript: a `CancelError`, from packages/cancel.ts). A program is asked once
 * whether it may install packages.
 */
export async function ensurePackage(
  id: string,
  options: PackageOptions = {},
): Promise<string | null> {
  const remote = packagesWorkerTransport();
  if (remote) {
    // The program is checked here: it does not cross to the main thread.
    await checkProgramMay(options.program, "packages");
    return remote.ensurePackage(id, options);
  }
  await checkProgramMay(options.program, "packages");
  return (await ensurePackageCore(id)) ?? null;
}

/**
 * Makes sure every package the app `appId` declares is installed (a checklist when it has optional ones); answers each disc's path by package id.
 *
 * Throws `CANCELLED` when the user cancels (TypeScript: a `CancelError`, from packages/cancel.ts). A program is asked once
 * whether it may install packages.
 */
export async function ensureApp(
  appId: string,
  options: PackageOptions = {},
): Promise<{ [id: string]: string }> {
  const remote = packagesWorkerTransport();
  if (remote) {
    // The program is checked here: it does not cross to the main thread.
    await checkProgramMay(options.program, "packages");
    return remote.ensureApp(appId, options);
  }
  await checkProgramMay(options.program, "packages");
  return ensureAppCore(appId);
}
