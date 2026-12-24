// The packages of Yore kept to go back to, and which version is installed.
// Anybody may read them; only the update service (root) changes them.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { PACMAN_ENVIRONMENT } from "./pacman.ts";

/** Yore's own package. */
export const YORE_PACKAGE = "yore-desktop";
/** Where the packages are kept. pacman's own cache may be emptied any time. */
export const KEPT_FOLDER = "/var/cache/yore/packages";
/** The version that was gone back from, in {@link KEPT_FOLDER}: an update does
 *  not bring it again. */
const PASSED_OVER = "passed-over";
/** The version that was installed when the last update began, there too. It is
 *  the way back, even if nobody was there to tidy up at the end. */
const REPLACED = "replaced";

const VERSION = /^[^-/\s]+-[^-/\s]+$/;

/** The version of Yore's package file `name`, null for any other file. */
export function packageVersion(name: string): string | null {
  const match = /^(.+)-([^-]+-[^-]+)-[^-]+\.pkg\.tar(?:\.[a-z0-9]+)?$/.exec(name);
  return match?.[1] === YORE_PACKAGE && match[2] ? match[2] : null;
}

const names = (folder: string): string[] => {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
};

/** The version of Yore pacman has installed, null for none (a tree that was
 *  copied here). `database` is its `DBPath`. */
export function installedVersion(database: string): string | null {
  for (const name of names(join(database, "local"))) {
    const version = name.startsWith(`${YORE_PACKAGE}-`) ? name.slice(YORE_PACKAGE.length + 1) : "";
    if (VERSION.test(version)) return version;
  }
  return null;
}

function versionIn(file: string): string | null {
  try {
    const version = readFileSync(file, "utf8").trim();
    return VERSION.test(version) ? version : null;
  } catch {
    return null;
  }
}

/** Whether version `a` comes after `b`, as pacman orders them. */
export function newerVersion(a: string, b: string): boolean {
  return Number(spawnSync("vercmp", [a, b], { encoding: "utf8" }).stdout) > 0;
}

/** The version that was gone back from, when `installed` is there now. Whoever
 *  went back by hand (`pacman -U`) wrote nothing down, but a kept package newer
 *  than what is installed has been installed, and was left. */
export function passedOver(
  installed: string | null,
  folder = KEPT_FOLDER,
  newer: (a: string, b: string) => boolean = newerVersion,
): string | null {
  const said = versionIn(join(folder, PASSED_OVER));
  if (said) return said === installed ? null : said;
  if (!installed) return null;
  for (const name of names(folder)) {
    const version = packageVersion(name);
    if (version && version !== installed && newer(version, installed)) return version;
  }
  return null;
}

/** The kept package that can be gone back to, when `installed` is there now: the
 *  one the last update replaced, or the newest where that is not kept. */
export function previousPackage(
  installed: string | null,
  folder = KEPT_FOLDER,
  newer: (a: string, b: string) => boolean = newerVersion,
  replaced = versionIn(join(folder, REPLACED)),
): { readonly version: string; readonly file: string } | null {
  const past = passedOver(installed, folder, newer);
  let other: { version: string; file: string } | null = null;
  for (const name of names(folder)) {
    const version = packageVersion(name);
    if (!version || version === installed || version === past) continue;
    const found = { version, file: join(folder, name) };
    if (version === replaced) return found;
    if (!other || newer(version, other.version)) other = found;
  }
  return other;
}

/** Whether the package of `version` is in one of `folders`. */
export function hasPackage(version: string, folders: readonly string[]): boolean {
  return folders.some((folder) => names(folder).some((name) => packageVersion(name) === version));
}

/** How `pacman -S --print` writes the package that `offeredPackage` reads. */
export const OFFER_FORMAT = "%n %v %l";

/** The Yore that the repository has now, by `pacman -Sdd --print` in
 *  {@link OFFER_FORMAT}. */
export function offeredPackage(
  printed: string,
): { readonly version: string; readonly address: string } | null {
  for (const line of printed.split("\n")) {
    const [name, version, address] = line.trim().split(" ");
    if (name === YORE_PACKAGE && version && address) return { version, address };
  }
  return null;
}

/** Where the package of `version` is, if the repository still has it: beside
 *  the one it offers now, as no package's file is ever taken away there. Null
 *  when that one is not called as packages are. */
export function earlierAddress(
  version: string,
  offered: { readonly version: string; readonly address: string },
): string | null {
  const at = offered.address.lastIndexOf("/") + 1;
  const file = offered.address.slice(at);
  if (packageVersion(file) !== offered.version) return null;
  return offered.address.slice(0, at) + file.replace(`-${offered.version}-`, `-${version}-`);
}

/** How long pacman may take to read a package: it may look for a key on a
 *  server. */
const READ_MS = 15_000;

/** The package in `file`, by what pacman reads in it (`name version`). */
const packageIn = (file: string): string =>
  spawnSync("pacman", ["-Qp", file], {
    env: { ...PACMAN_ENVIRONMENT },
    encoding: "utf8",
    timeout: READ_MS,
  }).stdout.trim();

/** Whether pacman downloaded the package of `version` into `folder` with its
 *  signature. One from an address is judged by pacman's general settings, which
 *  may ask for none, and not by those of Yore's repository; and a file's name
 *  does not say what is in it. */
export function hasSigned(
  version: string,
  folder: string,
  read: (file: string) => string = packageIn,
): boolean {
  const there = names(folder);
  const file = there.find((name) => packageVersion(name) === version);
  return (
    file !== undefined &&
    there.includes(`${file}.sig`) &&
    read(join(folder, file)) === `${YORE_PACKAGE} ${version}`
  );
}

/** Keeps the package of `version` out of one of pacman's `caches`, with its
 *  signature; false when none of them has it. */
export function keepPackage(version: string, caches: readonly string[], folder = KEPT_FOLDER) {
  mkdirSync(folder, { recursive: true, mode: 0o755 });
  if (hasPackage(version, [folder])) return true;
  for (const cache of caches)
    for (const name of names(cache)) {
      if (packageVersion(name) !== version || !lstatSync(join(cache, name)).isFile()) continue;
      for (const file of [`${name}.sig`, name]) {
        const from = join(cache, file);
        const to = join(folder, `.${file}.new`);
        rmSync(to, { force: true });
        try {
          // The same file twice takes no more room.
          linkSync(from, to);
        } catch (error) {
          const { code } = error as { code?: string };
          if (code === "ENOENT" && file !== name) continue;
          copyFileSync(from, to);
        }
        renameSync(to, join(folder, file));
      }
      return true;
    }
  return false;
}

/** What an update from `before` to `after` leaves: the two, or everything where
 *  there is no `before` to go back to, but maybe one from before it. */
export function keepAfterUpdate(
  before: string | null,
  after: string,
  folder = KEPT_FOLDER,
  newer?: (a: string, b: string) => boolean,
): void {
  if (before && previousPackage(after, folder, newer)?.version === before)
    keepOnly([before, after], folder);
}

/** Drops every kept package but those of `versions`. */
export function keepOnly(versions: readonly (string | null)[], folder = KEPT_FOLDER): void {
  // (A download that broke off left a folder.)
  drop((version) => version === null || !versions.includes(version), folder);
}

/** Drops the kept package of `version`: it was gone back from, and is no way
 *  back from a newer one. */
export function dropPackage(version: string, folder = KEPT_FOLDER): void {
  drop((each) => each === version, folder);
}

function drop(goes: (version: string | null) => boolean, folder: string): void {
  for (const name of names(folder)) {
    if (name === PASSED_OVER || name === REPLACED) continue;
    if (goes(packageVersion(name.replace(/\.sig$/, ""))))
      rmSync(join(folder, name), { recursive: true, force: true });
  }
}

function writeVersion(folder: string, name: string, version: string): void {
  mkdirSync(folder, { recursive: true, mode: 0o755 });
  writeFileSync(join(folder, name), `${version}\n`, { mode: 0o644 });
}

/** Says which version was gone back from; null once there is a newer one. */
export function setPassedOver(version: string | null, folder = KEPT_FOLDER): void {
  if (version === null) rmSync(join(folder, PASSED_OVER), { force: true });
  else writeVersion(folder, PASSED_OVER, version);
}

/** Says which version an update that begins now takes the place of. */
export function setReplaced(version: string, folder = KEPT_FOLDER): void {
  writeVersion(folder, REPLACED, version);
}
