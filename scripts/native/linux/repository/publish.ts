// Builds the packages of the Linux desktop, signs them and publishes them to
// https://yore.computer/packages/arch/aarch64/, on the computer of whoever has
// the key. It is nowhere else, and nothing that was built elsewhere is ever
// signed (docs/linux-packages.md has the whole of it):
//
//   bun scripts/native/linux/repository/publish.ts [<commit of main>]
//   bun scripts/native/linux/repository/publish.ts --finish
//
// It takes a checkout of its own of the commit (the newest one of main), builds
// it in containers, fetches what is served now and checks that this is what it
// signed the last time, shows what would be published, and asks. Then it signs
// with GnuPG, which no container sees, and uploads the packages, and the
// database last. --finish goes on with an upload that broke off.
//
//   --key <fingerprint>        which subkey signs, when both are here
//   --first-release            nothing is served yet
//   --accept-served <sha256>   goes on although the yore.db that is served is not
//                              the last one that was signed on this computer
import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";
const SITE = "https://yore.computer/packages/arch/aarch64";
const BUCKET = "yore-pacman/arch/aarch64";
const KEYCHAIN = "yore-packages";
const KEYS = "yore-repository";
const DESKTOP = "yore-desktop";
/** The engines of some apps, which no other repository has for ARM. Each is
 *  packaging/arch/<name without yore->, changes with its own version and not
 *  with the desktop, and is on a computer whose user has asked for it. */
export const ENGINES = [
  "yore-champagne",
  "yore-executor",
  "yore-pumpkin",
  "yore-wine",
  "yore-wine-fex",
] as const;
/** What an engine does not install without, of those here. */
export const NEEDS: Readonly<Record<string, string>> = { "yore-wine": "yore-wine-fex" };
/** What the volume, images and containers of a build are called, with its commit. */
const NAME = "yore-release-";
const KEYRING = "usr/share/pacman/keyrings/yore.gpg";

export interface Publishing {
  /** The folder with the packages that were built, and nothing else. */
  readonly packages: string;
  /** Adds `files` of that folder to the database in `folder`: `yore.db.tar.gz` and
   *  `yore.files.tar.gz`, or none yet. */
  readonly add: (files: readonly string[], folder: string) => void;
  /** The public key (`yore.asc`) of the commit they were built from. */
  readonly publicKey: string;
  /** Where this computer keeps what it signed. */
  readonly state: string;
  readonly site: string;
  /** Puts `file` where the site serves it as `name`. */
  readonly put: (file: string, name: string, sha256: string) => void;
  readonly say: (line: string) => void;
  readonly ask: (question: string) => Promise<string>;
  readonly key?: string | undefined;
  readonly firstRelease?: boolean | undefined;
  readonly acceptServed?: string | undefined;
}

interface Signed {
  readonly release: number;
  readonly sha256: string;
}
interface Begun extends Signed {
  /** The database that was served when it was begun: its sha256, or null for none. */
  readonly over: string | null;
}
interface State {
  /** The last that was seen to be served. */
  readonly published: Signed | null;
  /** The one that was signed after it, until it is. */
  readonly begun: Begun | null;
}

/** Runs `command`; what it said. */
function run(command: string, args: readonly string[], options: SpawnSyncOptions = {}): Buffer {
  const ran: {
    readonly status: number | null;
    readonly stdout: string | Buffer | null;
    readonly stderr: string | Buffer | null;
    readonly error?: Error;
  } = spawnSync(command, args, { maxBuffer: 1 << 28, ...options });
  if (ran.error) throw new Error(`${command} could not be run: ${ran.error.message}`);
  if (ran.status !== 0)
    throw new Error(`${command}: ${String(ran.stderr ?? "").trim() || String(ran.status)}`);
  return Buffer.from(ran.stdout ?? "");
}
const sha256 = (content: Buffer) => createHash("sha256").update(content).digest("hex");
const sizeOf = (bytes: number) =>
  bytes < 1e6 ? `${String(Math.ceil(bytes / 1000))} kB` : `${(bytes / 1e6).toFixed(1)} MB`;

// ---- Keys ----

export interface Key {
  readonly fingerprint: string;
  readonly primary: string;
  /** It can sign, and has not been revoked. */
  readonly signs: boolean;
  /** Its end, in seconds; null for none. */
  readonly expires: number | null;
  /** Its secret part is here. */
  readonly secret: boolean;
}

/** The keys in what GnuPG lists with `--with-colons`. */
export function readKeys(listing: string): Key[] {
  const keys: Key[] = [];
  let primary = "";
  let next: Omit<Key, "fingerprint" | "primary"> | null = null;
  let isPrimary = false;
  for (const line of listing.split("\n")) {
    const fields = line.split(":");
    const [kind = "", validity = ""] = fields;
    if (["pub", "sub", "sec", "ssb"].includes(kind)) {
      isPrimary = kind === "pub" || kind === "sec";
      next = {
        signs: (fields[11] ?? "").includes("s") && validity !== "r",
        expires: fields[6] ? Number(fields[6]) : null,
        secret: (kind === "sec" || kind === "ssb") && fields[14] !== "#",
      };
    } else if (kind === "fpr" && next) {
      const fingerprint = fields[9] ?? "";
      if (isPrimary) primary = fingerprint;
      keys.push({ ...next, fingerprint, primary });
      next = null;
    }
  }
  return keys;
}

/** The keys in a file, for which no keyring is touched. */
const keysIn = (file: string) =>
  readKeys(run("gpg", ["--batch", "--with-colons", "--show-keys", file]).toString());

/** Which key of `keyring` (not armored) signed `file`; null for none. Whether
 *  that key is still good is not asked here. */
function signerOf(file: string, signature: string, keyring: string): string | null {
  const { status, stdout } = spawnSync(
    "gpgv",
    ["--status-fd", "1", "--keyring", keyring, signature, file],
    { encoding: "utf8" },
  );
  return status === 0 ? (/^\[GNUPG:\] VALIDSIG ([0-9A-F]+) /m.exec(stdout)?.[1] ?? null) : null;
}

/** The one subkey that is to sign. */
export function chooseSigner(
  known: readonly Key[],
  here: readonly Key[],
  asked: string | undefined,
  now: number,
): Key {
  const can = known.filter(
    ({ fingerprint, signs }) =>
      signs && here.some((each) => each.fingerprint === fingerprint && each.secret),
  );
  const wanted = asked?.replaceAll(" ", "").toUpperCase();
  const [one, ...more] = wanted ? can.filter(({ fingerprint }) => fingerprint === wanted) : can;
  if (!one)
    throw new Error(
      wanted
        ? `GnuPG here has no secret key ${wanted} that can sign and is in yore.asc`
        : "GnuPG here has no secret key that can sign and is in yore.asc",
    );
  if (more.length)
    throw new Error(
      `More than one key here can sign. Say which one, with --key:\n${can.map(({ fingerprint }) => `  ${fingerprint}`).join("\n")}`,
    );
  if (one.expires !== null && one.expires <= now)
    throw new Error(`${one.fingerprint} has expired: no computer would take what it signs`);
  return one;
}

// ---- What this computer keeps ----

const stateFile = (folder: string) => join(folder, "signed.json");
const releaseFolder = (folder: string) => join(folder, "release");

function readState(folder: string): State {
  const file = stateFile(folder);
  if (!existsSync(file)) return { published: null, begun: null };
  const value = JSON.parse(readFileSync(file, "utf8")) as Readonly<Record<string, unknown>>;
  const signed = (each: unknown): Begun | null => {
    if (each === null) return null;
    const { release, sha256: digest, over = null } = each as Readonly<Record<string, unknown>>;
    if (typeof release !== "number" || typeof digest !== "string")
      throw new Error(`${file} cannot be read`);
    return { release, sha256: digest, over: typeof over === "string" ? over : null };
  };
  return { published: signed(value["published"]), begun: signed(value["begun"]) };
}
function writeState(folder: string, state: State): void {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(`${stateFile(folder)}.new`, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(`${stateFile(folder)}.new`, stateFile(folder));
}

// ---- What is served ----

/** null when the site has no such file. */
async function fetched(site: string, name: string): Promise<Buffer | null> {
  const answer = await fetch(`${site}/${name}`, { cache: "no-store" });
  if (answer.status === 404) return null;
  if (answer.status !== 200) throw new Error(`${site}/${name} answers ${String(answer.status)}`);
  return Buffer.from(await answer.arrayBuffer());
}
async function needed(site: string, name: string): Promise<Buffer> {
  const content = await fetched(site, name);
  if (!content) throw new Error(`${site}/${name} is not there`);
  return content;
}

// ---- The database ----

/** `packed`, a gzip file, with the number of the release in the comment that gzip
 *  has a place for, and that pacman passes over. */
export function numbered(packed: Buffer, release: number): Buffer {
  const again = gzipSync(gunzipSync(packed));
  again[3] = 16;
  const comment = Buffer.from(`release ${String(release)}\0`);
  return Buffer.concat([again.subarray(0, 10), comment, again.subarray(10)]);
}
export function releaseOf(packed: Buffer): number {
  const comment = packed.toString("latin1", 10, packed.indexOf(0, 10));
  const [, release] = /^release (\d+)$/.exec(comment) ?? [];
  if (packed[3] !== 16 || !release) throw new Error("The database has no release number");
  return Number(release);
}

interface Entry {
  readonly name: string;
  readonly version: string;
  readonly file: string;
  readonly size: number;
  readonly sha256: string;
}
/** What a database of ours names. */
export function entriesOf(db: string): Entry[] {
  const listing = run("tar", ["-xzOf", db]).toString();
  return listing
    .split(/^(?=%FILENAME%$)/m)
    .filter(Boolean)
    .map((desc) => {
      const value = (field: string) => {
        const lines = desc.split("\n");
        const found = lines[lines.indexOf(`%${field}%`) + 1];
        if (!lines.includes(`%${field}%`) || !found) throw new Error(`${db} has no ${field}`);
        return found;
      };
      return {
        name: value("NAME"),
        version: value("VERSION"),
        file: value("FILENAME"),
        size: Number(value("CSIZE")),
        sha256: value("SHA256SUM"),
      };
    });
}

/** What a package may stand for, and may not be there beside. */
const STANDS_FOR: Readonly<Record<string, RegExp>> = { "yore-wine": /^wine(=[0-9][0-9a-z.]*)?$/ };

/** Refuses databases (yore.db and yore.files) in which a package is not ours, or
 *  an engine speaks for another package: `replaces` would have pacman offer it to
 *  every computer in that one's place. What is read here is what is signed,
 *  whatever the packages said and repo-add made of it. */
export function checkDatabases(files: readonly string[]): void {
  const [first = "", ...others] = files.map((file, at) => {
    const entries = run("tar", ["-xzOf", file])
      .toString()
      .split(/^(?=%FILENAME%$)/m);
    const descs = entries
      .map((entry) => {
        const [desc = "", ...listed] = entry.split(/^%FILES%$/m);
        // Only yore.files lists any, and pacman reads a field after them, too.
        if (listed.length && (at === 0 || listed.some((paths) => /^%/m.test(paths))))
          throw new Error("The database has a field that makes no sense: %FILES%");
        return desc.trim();
      })
      .filter(Boolean)
      .sort();
    const names = descs.map((desc) => {
      const fields = new Map<string, string[]>();
      for (const field of desc.split(/\n{2,}/)) {
        const [title = "", ...values] = field.split("\n");
        const reads = /^%[A-Z0-9]+%$/.test(title) && !values.some((value) => value.startsWith("%"));
        if (!reads || !values.length || fields.has(title))
          throw new Error(`The database has a field that makes no sense: ${title}`);
        fields.set(title, values);
      }
      const [name = "", ...more] = fields.get("%NAME%") ?? [];
      if (more.length || !isOurs(name)) throw new Error(`The database has ${name || "no name"}`);
      if (isEngine(name))
        for (const title of ["%REPLACES%", "%CONFLICTS%", "%PROVIDES%"])
          for (const value of fields.get(title) ?? [])
            if (title === "%REPLACES%" || !STANDS_FOR[name]?.test(value))
              throw new Error(`${name} is not to say ${title} ${value}`);
      return name;
    });
    if (new Set(names).size !== names.length) throw new Error("The database has a package twice");
    return descs.join("\n\n");
  });
  if (others.some((other) => other !== first))
    throw new Error("yore.db and yore.files do not say the same");
}

interface Served extends Signed {
  readonly entries: readonly Entry[];
  /** Why it may be a stranger's, though it was accepted: then it is only compared
   *  with, and nothing of it is taken over. */
  readonly doubt: string | null;
}

const isEngine = (name: string) => ENGINES.some((each) => each === name);
const isOurs = (name: string) => name === DESKTOP || name === KEYS || isEngine(name);

/** Why the database in `folder` may not be ours; null when it is. */
async function doubtOf(
  site: string,
  folder: string,
  keyring: string,
  known: readonly Key[],
  ours: boolean,
): Promise<string | null> {
  for (const name of ["yore.db", "yore.files"]) {
    const file = join(folder, `${name}.tar.gz`);
    const signature = join(folder, `${name}.sig`);
    const signed = await fetched(site, `${name}.sig`);
    if (!signed || !existsSync(file))
      return `${name}, as it is served, is not there with a signature`;
    writeFileSync(signature, signed);
    const signer = signerOf(file, signature, keyring);
    rmSync(signature);
    const key = known.find(({ fingerprint }) => fingerprint === signer);
    if (!key) return `${name}, as it is served, is not signed with a key of ours`;
    // One that is no good any more did sign the last release, before that.
    if (!key.signs && !ours)
      return `${name}, as it is served, is signed with ${key.fingerprint}, which has been revoked`;
  }
  const [db, files] = ["yore.db", "yore.files"].map((name) =>
    releaseOf(readFileSync(join(folder, `${name}.tar.gz`))),
  );
  if (db !== files) return "yore.db and yore.files, as they are served, are not of one release";
  const others = entriesOf(join(folder, "yore.db.tar.gz")).filter(({ name }) => !isOurs(name));
  return others.length ? "yore.db, as it is served, has packages that are not ours" : null;
}

/** Fetches the database that is served into `folder`, if it is the one that ought
 *  to be. */
async function fetchServed(
  publishing: Pick<Publishing, "site" | "state" | "firstRelease" | "acceptServed">,
  { published, begun }: State,
  folder: string,
  keyring: string,
  known: readonly Key[],
): Promise<Served | null> {
  const { site, state, firstRelease = false, acceptServed } = publishing;
  const db = await fetched(site, "yore.db");
  if (!db) {
    if (published)
      throw new Error(
        `Nothing is served, and release ${String(published.release)} was published from this computer. Whoever took it away may have done more: find that out first. ${stateFile(state)} is what says so.`,
      );
    if (!firstRelease)
      throw new Error("Nothing is served. If this is the first release, say --first-release");
    return null;
  }
  if (firstRelease) throw new Error("There is a repository already: this is no first release");
  const digest = sha256(db);
  const ours = [published, begun].some((each) => each?.sha256 === digest);
  const file = join(folder, "yore.db.tar.gz");
  writeFileSync(file, db);
  const files = await fetched(site, "yore.files");
  if (files) writeFileSync(join(folder, "yore.files.tar.gz"), files);
  const doubt = await doubtOf(site, folder, keyring, known, ours);
  if (doubt !== null) {
    if (acceptServed !== digest)
      throw new Error(
        `${doubt}.${begun ? " An upload from here broke off: --finish goes on with it." : ""} To publish over it, say --accept-served ${digest}: nothing of it is taken over ("Another key" in docs/linux-packages.md)`,
      );
    for (const name of readdirSync(folder)) rmSync(join(folder, name));
    return { sha256: digest, doubt, ...strangers(db, folder) };
  }
  const release = releaseOf(db);
  if (!ours && acceptServed !== digest) {
    const last = published
      ? `Release ${String(published.release)} was the last that was published from this computer`
      : "Nothing was published from this computer yet";
    throw new Error(
      `${last}, and release ${String(release)} is served${published && release <= published.release ? ", which is no later one" : ""}. If you know why, and that it is right, say --accept-served ${digest}`,
    );
  }
  return { release, sha256: digest, entries: entriesOf(file), doubt };
}

/** What can be read of a database that anybody may have made: 0 and nothing where
 *  it cannot be. */
function strangers(db: Buffer, folder: string): Pick<Served, "release" | "entries"> {
  const file = join(folder, "served");
  writeFileSync(file, db);
  let release = 0;
  let entries: readonly Entry[] = [];
  try {
    entries = entriesOf(file).filter(
      ({ name, version }) => isOurs(name) && /^[a-z0-9.]+-[0-9]+$/.test(version),
    );
    release = releaseOf(db);
  } catch {
    // It is said how much was read.
  }
  rmSync(file);
  return { release, entries };
}

/** Compares versions of a package of ours, which count up: below 0 when `a` is the
 *  older one. */
export function compareVersions(a: string, b: string): number {
  // The version and then the pkgrel: 12.0-2 is older than 12.0.1-1.
  const parts = (version: string) =>
    version
      .replace(/\.g[0-9a-f]+/, "")
      .split("-")
      .map((part) => [...part.matchAll(/\d+/g)].map(Number));
  const [left, right] = [parts(a), parts(b)];
  for (const part of [0, 1]) {
    const [one = [], other = []] = [left[part], right[part]];
    for (let at = 0; at < Math.max(one.length, other.length); at++) {
      const order = (one[at] ?? -1) - (other[at] ?? -1);
      if (order !== 0) return order;
    }
  }
  return 0;
}

/** The version that a PKGBUILD makes, or why it is not to be published. */
export function recipeOf(pkgbuild: string): { version: string } | { missing: string } {
  const field = (name: string) => new RegExp(`^${name}=(\\S+)$`, "m").exec(pkgbuild)?.[1] ?? "";
  if (field("_commit").startsWith("@")) return { missing: "its recipe names no commit yet" };
  const version = `${field("pkgver")}-${field("pkgrel")}`;
  return /^\d+(\.\d+)*-\d+$/.test(version)
    ? { version }
    : { missing: `${version} is no finished release` };
}

// ---- A release ----

/** The packages in `folder`: the desktop, the keys, at most one of each engine, and
 *  nothing else. */
export function packagesIn(folder: string): { name: string; version: string; file: string }[] {
  const files = readdirSync(folder).sort();
  const made = files.map((file) => {
    const [, name = "", version = ""] =
      /^(yore(?:-[a-z]+)+)-(\d[a-z0-9.]*-\d+)-aarch64\.pkg\.tar\.(?:zst|gz)$/.exec(file) ?? [];
    return { name, version, file };
  });
  const names = made.map(({ name }) => name);
  if (
    ![DESKTOP, KEYS].every((name) => names.includes(name)) ||
    !names.every(isOurs) ||
    new Set(names).size !== names.length
  )
    throw new Error(
      `${folder} is to have a ${DESKTOP}, a ${KEYS} and engines, one of each, and has: ${files.join()}`,
    );
  return made;
}

/** The keys in a `yore-repository`. */
function keysOf(file: string, work: string): Key[] {
  const keyring = join(work, "of-package.gpg");
  writeFileSync(keyring, run("tar", ["-xzOf", file, KEYRING]));
  return keysIn(keyring);
}

/** `fresh` without the engines that nobody could install: what they need is neither
 *  among them nor in the database, which has `there`. */
export function installable(
  fresh: readonly string[],
  there: readonly string[],
  say: (line: string) => void,
): string[] {
  return fresh.filter((name) => {
    const needs = NEEDS[name];
    if (needs === undefined || fresh.includes(needs) || there.includes(needs)) return true;
    say(`Left out: ${name}, which needs ${needs}, and that is left out`);
    return false;
  });
}
const listOf = (keys: readonly Key[]) =>
  keys
    .map(({ fingerprint, signs }) => `${fingerprint} ${String(signs)}`)
    .sort()
    .join();

/** The key that is to sign, and what is served now, in the folder `work`. Refuses
 *  what cannot be published: `versions` are those of the packages to come. */
async function look(
  publishing: Omit<Publishing, "packages" | "add">,
  versions: Readonly<Record<string, string>>,
  work: string,
) {
  const { site, say } = publishing;
  const state = readState(publishing.state);
  const keyring = join(work, "yore.gpg");
  run("gpg", ["--batch", "--output", keyring, "--dearmor", publishing.publicKey]);
  const known = keysIn(keyring);
  const here = readKeys(run("gpg", ["--batch", "--with-colons", "--list-secret-keys"]).toString());
  const signer = chooseSigner(known, here, publishing.key, Date.now() / 1000);
  const db = join(work, "db");
  mkdirSync(db);
  const served = await fetchServed(publishing, state, db, keyring, known);
  const fresh = Object.keys(versions);
  const found = { state, keyring, known, signer, db, served, fresh };
  if (!served) {
    found.fresh = installable(found.fresh, [], say);
    return found;
  }

  say(`Served now: release ${String(served.release)} (yore.db ${served.sha256})`);
  for (const { name, version } of served.entries) say(`  ${name} ${version}`);
  const compared = Object.entries(versions).map(([name, version]) => {
    const old = served.entries.find((each) => each.name === name);
    const order = old ? compareVersions(version, old.version) : 1;
    if (order < 0) throw new Error(`${name} ${version} is older than what is served`);
    return { name, order };
  });
  found.fresh = compared.filter(({ order }) => order > 0).map(({ name }) => name);
  if (served.doubt !== null) {
    if (!served.entries.length) say("  No version can be read in it, so there is none to compare.");
    say(`ACCEPTED, THOUGH ${served.doubt}.`);
    say("Nothing of it is taken over. The new database has only what is built here.");
    say(`Whether computers know ${signer.fingerprint} cannot be told from it.`);
    // A name is never used twice, and those that are served may be a stranger's.
    const same = compared.filter(({ order }) => order === 0).map(({ name }) => name);
    if (!same.every(isEngine))
      throw new Error(`Each package needs a higher version than the one served, ${KEYS} a pkgrel`);
    if (same.length)
      say(`Left out until their pkgrel is higher, and with that built again: ${same.join(", ")}`);
    found.fresh = installable(found.fresh, [], say);
    return found;
  }
  found.fresh = installable(
    found.fresh,
    served.entries.map(({ name }) => name),
    say,
  );
  if (!found.fresh.length) throw new Error("No package is new");
  const entry = served.entries.find(({ name }) => name === KEYS);
  if (!entry) throw new Error(`No ${KEYS} is served, so no computer knows any key`);
  const file = join(work, entry.file);
  writeFileSync(file, await needed(site, entry.file));
  if (sha256(readFileSync(file)) !== entry.sha256)
    throw new Error(`${entry.file}, as it is served, is not the one that was signed`);
  const theirs = keysOf(file, work);
  if (!theirs.some(({ fingerprint, signs }) => signs && fingerprint === signer.fingerprint))
    throw new Error(
      `Computers do not know ${signer.fingerprint} yet. Publish a ${KEYS} that has it first, signed with a key they know`,
    );
  if (versions[KEYS] === entry.version && listOf(theirs) !== listOf(known))
    throw new Error(`The keys have changed: ${KEYS} needs a higher pkgrel`);
  return found;
}

/** Says before hours of building what would be refused after them; the names of
 *  the packages that are new. */
export async function lookAhead(
  publishing: Omit<Publishing, "packages" | "add">,
  versions: Readonly<Record<string, string>>,
): Promise<readonly string[]> {
  const work = mkdtempSync(join(tmpdir(), "yore-publish-"));
  try {
    return (await look(publishing, versions, work)).fresh;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Whether the packages in the folder `out` are those that its database names. */
function compare(out: string, entries: readonly Entry[]): void {
  for (const file of readdirSync(out).filter((name) => /\.pkg\.tar\.(zst|gz)$/.test(name)))
    if (
      entries.find((each) => each.file === file)?.sha256 !== sha256(readFileSync(join(out, file)))
    )
      throw new Error(`${file} is not the one that was shown`);
}

/** Refuses to take back a release that was published since this one was begun. */
async function isStill(site: string, digests: readonly (string | null)[]): Promise<void> {
  const db = await fetched(site, "yore.db");
  if (!digests.includes(db && sha256(db)))
    throw new Error(
      "What is served has changed meanwhile: another release may have been published",
    );
}

/** Signs what is new and publishes it, once `ask` has agreed. */
export async function publish(publishing: Publishing): Promise<void> {
  const { packages, publicKey, state: folder, site, say, ask } = publishing;
  const work = mkdtempSync(join(tmpdir(), "yore-publish-"));
  try {
    const made = packagesIn(packages);
    const versions = Object.fromEntries(made.map(({ name, version }) => [name, version]));
    const found = await look(publishing, versions, work);
    const { state, keyring, known, signer, db, served, fresh } = found;
    const brought = made.find(({ name }) => name === KEYS);
    if (!brought || listOf(keysOf(join(packages, brought.file), work)) !== listOf(known))
      throw new Error(`The keys in the new ${KEYS} are not those of ${publicKey}`);

    // What is served already stays as it is.
    const servedOf = (name: string) => served?.entries.find((each) => each.name === name);
    const added = made.filter(({ name }) => fresh.includes(name));
    publishing.add(
      added.map(({ file }) => file),
      db,
    );
    checkDatabases(["yore.db", "yore.files"].map((name) => join(db, `${name}.tar.gz`)));
    const after = entriesOf(join(db, "yore.db.tar.gz"));
    const release =
      Math.max(served?.release ?? 0, state.published?.release ?? 0, state.begun?.release ?? 0) + 1;
    say(`\nRelease ${String(release)}, for ${site}`);
    if (!served) say("Nothing is served now.");
    for (const { name, version } of added) {
      const old = servedOf(name);
      const now = after.find((each) => each.name === name);
      if (now?.version !== version)
        throw new Error(`${name} ${version} did not get into the database`);
      say(`\n${name} ${old ? `${old.version} -> ` : ""}${version}`);
      say(`  ${old ? `${sizeOf(old.size)} -> ` : ""}${sizeOf(now.size)}, sha256 ${now.sha256}`);
    }
    say(`\nSigned with ${signer.fingerprint}`);
    if (signer.expires !== null)
      say(
        `This key ends on ${new Date(signer.expires * 1000).toISOString().slice(0, 10)}: from then on no computer that has the repository updates anything.`,
      );
    say(
      `Every computer that has the repository will install ${DESKTOP} and ${KEYS}, as root, and those of the others that its user has asked for.`,
    );
    const answer = await ask(`To sign and publish it, type its number (${String(release)}): `);
    if (answer.trim() !== String(release)) {
      say("Nothing was signed.");
      return;
    }

    const out = releaseFolder(folder);
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true, mode: 0o700 });
    for (const { file } of added) copyFileSync(join(packages, file), join(out, file));
    compare(out, after);
    for (const name of ["yore.db", "yore.files"])
      writeFileSync(join(out, name), numbered(readFileSync(join(db, `${name}.tar.gz`)), release));
    for (const name of readdirSync(out)) {
      const file = join(out, name);
      const options = ["--local-user", `${signer.fingerprint}!`, "--output", `${file}.sig`];
      // It may ask for the passphrase in this terminal.
      const env = { ...process.env, GPG_TTY: terminal() };
      run("gpg", [...options, "--detach-sign", file], { stdio: "inherit", env });
      if (signerOf(file, `${file}.sig`, keyring) !== signer.fingerprint)
        throw new Error(`The signature of ${name} is wrong`);
    }
    // Its agent would know the passphrase for some minutes more.
    run("gpgconf", ["--reload", "gpg-agent"]);
    const over = served?.sha256 ?? null;
    await isStill(site, [over]);
    // What is served was the last until now, unless nobody knows whose it is.
    const published = served?.doubt === null ? served : state.published;
    const last = published && { release: published.release, sha256: published.sha256 };
    const begun = { release, sha256: sha256(readFileSync(join(out, "yore.db"))), over };
    writeState(folder, { published: last, begun });
    await finish(publishing);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Where GnuPG asks for the passphrase. */
const terminal = () =>
  process.stdin.isTTY
    ? run("tty", [], { stdio: ["inherit", "pipe", "ignore"] })
        .toString()
        .trim()
    : "";

/** Uploads what was signed: the packages, and last the database that names them.
 *  What is there already is there again. */
export async function finish({
  state: folder,
  site,
  put,
  say,
}: Pick<Publishing, "state" | "site" | "put" | "say">): Promise<void> {
  const { begun } = readState(folder);
  const out = releaseFolder(folder);
  if (!begun || !existsSync(join(out, "yore.db")))
    throw new Error("No upload from this computer has broken off");
  if (sha256(readFileSync(join(out, "yore.db"))) !== begun.sha256)
    throw new Error(`${out} is not release ${String(begun.release)} as it was signed`);
  compare(out, entriesOf(join(out, "yore.db")));
  await isStill(site, [begun.over, begun.sha256]);
  // pacman reads yore.db and its signature one right after the other: they
  // change together.
  const last = ["yore.files", "yore.files.sig", "yore.db.sig", "yore.db"];
  const names = readdirSync(out).filter((name) => !last.includes(name));
  for (const name of [...names, ...last]) {
    const file = join(out, name);
    say(`${name} (${sizeOf(statSync(file).size)})`);
    put(file, name, sha256(readFileSync(file)));
  }
  for (const name of [...names, ...last]) {
    if (!(await needed(site, name)).equals(readFileSync(join(out, name))))
      throw new Error(`${site}/${name} is not what was uploaded. --finish tries it again`);
  }
  writeState(folder, {
    published: { release: begun.release, sha256: begun.sha256 },
    begun: null,
  });
  for (const name of readdirSync(folder))
    if (name === "release" || name.startsWith("packages-"))
      rmSync(join(folder, name), { recursive: true, force: true });
  say(`Release ${String(begun.release)} is published.`);
}

// ---- The command ----

/** Does `work` while no other run does: they would take away each other's files. */
export async function alone(folder: string, work: () => Promise<void>): Promise<void> {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const lock = join(folder, "lock");
  if (existsSync(lock)) {
    const pid = readFileSync(lock, "utf8").trim();
    if (spawnSync("ps", ["-p", pid]).status === 0)
      throw new Error(
        `Process ${pid} is publishing already. If it is another program, remove ${lock}`,
      );
    rmSync(lock);
  }
  writeFileSync(lock, String(process.pid), { flag: "wx" });
  try {
    await work();
  } finally {
    rmSync(lock);
  }
}

const HERE = resolve(import.meta.dirname, "../../../..");

/** Uploads with the keys of the repository's own bucket, out of the Keychain. */
function uploader(): Publishing["put"] {
  const secret = (account: string) => {
    try {
      return run("security", ["find-generic-password", "-s", KEYCHAIN, "-a", account, "-w"])
        .toString()
        .trim();
    } catch (error) {
      throw new Error(
        `The Keychain has no ${account} of ${KEYCHAIN} (docs/linux-packages.md): ${String(error)}`,
      );
    }
  };
  const user = `${secret("access-key-id")}:${secret("secret-access-key")}`;
  if (!/^\w+:\w+$/.test(user)) throw new Error(`The keys of ${KEYCHAIN} in the Keychain are odd`);
  const account = process.env["CLOUDFLARE_ACCOUNT_ID"] ?? "ec6b5e4bde396067f6d7982330fc9252";
  return (file, name, digest) => {
    // The keys go in by its input: anybody may read a command.
    const config = [
      `user = "${user}"`,
      `url = "https://${account}.r2.cloudflarestorage.com/${BUCKET}/${name}"`,
    ];
    const args = ["--fail", "--show-error", "--silent", "--aws-sigv4", "aws:amz:auto:s3"];
    const header = ["Content-Type: application/octet-stream", `x-amz-content-sha256: ${digest}`];
    run(
      "curl",
      [...args, ...header.flatMap((each) => ["-H", each]), "--upload-file", file, "--config", "-"],
      { input: config.join("\n") },
    );
  };
}

// ---- The build ----

const git = (...args: string[]) =>
  run("git", ["-C", HERE, ...args])
    .toString()
    .trim();
const inherit = { stdio: "inherit" } as const;

/** Refuses to go on when this file is not as it is in `main`. It is all of the
 *  program: it imports nothing of the repository. */
function isOf(main: string): void {
  const path = "scripts/native/linux/repository/publish.ts";
  if (!run("git", ["-C", HERE, "show", `${main}:${path}`]).equals(readFileSync(join(HERE, path))))
    throw new Error(`${join(HERE, path)} is not the one of main (${main}). Start that one`);
}

/** Ends what a build that was broken off may have left running. */
function endBuilds(): void {
  const list = run("docker", ["ps", "--all", "--quiet", "--filter", `name=${NAME}`]).toString();
  for (const container of list.split("\n").filter(Boolean))
    run("docker", ["rm", "--force", container]);
}

/** A checkout of `commit` at `folder` that nobody has worked in. */
function checkOut(commit: string, folder: string): void {
  run("git", ["clone", "--quiet", "--shared", "--no-checkout", HERE, folder]);
  run("git", ["-C", folder, "checkout", "--quiet", "--detach", commit]);
}

/** Moves `file` from the folder that an engine was built into, and nothing else that is
 *  there. */
export function takePackage(from: string, file: string, to: string): void {
  if (!lstatSync(join(from, file), { throwIfNoEntry: false })?.isFile())
    throw new Error(`${file} was not built, but: ${readdirSync(from).join()}`);
  renameSync(join(from, file), join(to, file));
}

/** Builds the packages of the checkout `source` into `packages`, and `engines` with
 *  them, with nothing that another build has left: the volumes and the images are
 *  this commit's own. They stay when it fails, so that the next try goes on from
 *  there. */
function build(
  source: string,
  commit: string,
  packages: string,
  engines: readonly { readonly name: string; readonly version: string }[],
): void {
  const own = `${NAME}${commit.slice(0, 12)}`;
  const env = {
    ...process.env,
    YORE_LINUX_VOLUME: own,
    YORE_LINUX_CONTAINER: own,
    YORE_LINUX_IMAGE: `${own}:build`,
    YORE_LINUX_BASE: `${own}:base`,
    // Would build something else than what the recipe names.
    EMULATOR_SOURCE: "",
    JIT: "0",
  };
  const making = `${packages}.new`;
  rmSync(making, { recursive: true, force: true });
  // No script of a package runs on this computer.
  run("bun", ["install", "--frozen-lockfile", "--ignore-scripts"], { cwd: source, ...inherit });
  run(join(source, "scripts/native/linux/build.sh"), [], { env, ...inherit });
  run(join(source, "scripts/native/linux/make-package.sh"), [making], { env, ...inherit });
  // What builds an engine is other people's code: each has a volume and a folder of its
  // own, and of what it leaves there only its one package is taken.
  const apart = `${making}-engine`;
  const volumeOf = (name: string) => `${own}-${name}`;
  for (const { name, version } of engines) {
    const recipe = name.slice("yore-".length);
    const script = recipe.startsWith("wine") ? "build-wine.sh" : "build-emulators.sh";
    const volume = volumeOf(name);
    const its = { ...env, YORE_WINE_VOLUME: volume, YORE_EMULATOR_VOLUME: volume };
    rmSync(apart, { recursive: true, force: true });
    mkdirSync(apart);
    run(join(source, "scripts/native/linux", script), [apart, recipe], { env: its, ...inherit });
    takePackage(apart, `${name}-${version}-aarch64.pkg.tar.zst`, making);
  }
  rmSync(apart, { recursive: true, force: true });
  rmSync(packages, { recursive: true, force: true });
  renameSync(making, packages);
  run("docker", ["volume", "rm", own, ...engines.map(({ name }) => volumeOf(name))]);
  run("docker", ["image", "rm", `${own}:build`]);
}

/** Has repo-add write the database, in a container without a network. */
function adder(source: string, commit: string, packages: string): Publishing["add"] {
  const own = `${NAME}${commit.slice(0, 12)}`;
  const base = `${own}:base`;
  return (files, folder) => {
    const env = { ...process.env, YORE_LINUX_BASE: base };
    run(join(source, "scripts/native/linux/base-image.sh"), [], { env, ...inherit });
    const mounts = [`${source}:/src:ro`, `${packages}:/packages:ro`, `${folder}:/db`];
    const options = [
      "--rm",
      "--name",
      own,
      "--network",
      "none",
      ...mounts.flatMap((each) => ["-v", each]),
    ];
    const script = "/src/scripts/native/linux/repository/add-packages.sh";
    run("docker", ["run", ...options, base, "bash", script, ...files], inherit);
    run("docker", ["image", "rm", base]);
  };
}

async function main(): Promise<void> {
  const state = join(
    process.env["XDG_STATE_HOME"] ?? join(homedir(), ".local/state"),
    "yore-packages",
  );
  await alone(state, () => release(state));
}

async function release(state: string): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      finish: { type: "boolean" },
      key: { type: "string" },
      "first-release": { type: "boolean" },
      "accept-served": { type: "string" },
    },
  });
  if (positionals.length > (values.finish ? 0 : 1))
    throw new Error("Say one commit of main or none, or --finish");
  git("fetch", "--quiet", "origin", "main");
  const main = git("rev-parse", "FETCH_HEAD");
  isOf(main);
  const say = (line: string) => {
    console.log(line);
  };
  // Asked for before hours of building: the keys may not be there.
  const common = { state, site: SITE, say, put: uploader() };
  if (values.finish) return finish(common);

  const commit = git("rev-parse", "--verify", `${positionals[0] ?? main}^{commit}`);
  if (git("merge-base", commit, main) !== commit) throw new Error(`${commit} is not on main`);
  say(`This program is as in main, ${main}. It publishes:`);
  say(git("log", "-1", "--format=%H, %ci%n%s", commit));

  const source = join(state, "source");
  const packages = join(state, `packages-${commit}`);
  endBuilds();
  rmSync(source, { recursive: true, force: true });
  try {
    checkOut(commit, source);
    const publicKey = join(source, "packaging/arch/repository/yore.asc");
    if (!existsSync(publicKey)) throw new Error(`${commit} has no public key (yore.asc)`);
    const publishing = {
      ...common,
      publicKey,
      async ask(question: string) {
        // Closed again before GnuPG asks for a passphrase in the same terminal.
        const input = createInterface({ input: process.stdin, output: process.stdout });
        try {
          return await input.question(question);
        } finally {
          input.close();
        }
      },
      key: values.key,
      firstRelease: values["first-release"],
      acceptServed: values["accept-served"],
    };
    // As make-package.sh and the PKGBUILDs name them.
    const count = git("rev-list", "--count", commit);
    const versions: Record<string, string> = {
      [DESKTOP]: `0.1.0.r${count}.g${git("rev-parse", "--short", commit)}-1`,
    };
    for (const name of [KEYS, ...ENGINES]) {
      const folder = name.slice("yore-".length);
      const recipe = recipeOf(
        readFileSync(join(source, "packaging/arch", folder, "PKGBUILD"), "utf8"),
      );
      if ("version" in recipe) versions[name] = recipe.version;
      else if (name === KEYS) throw new Error(`${name}: ${recipe.missing}`);
      else say(`Not published: ${name}, as ${recipe.missing}`);
    }
    // An engine that is served already in this version is not built again.
    const engines = (await lookAhead(publishing, versions)).filter(isEngine);
    const there = existsSync(packages) ? packagesIn(packages).map(({ name }) => name) : [];
    if (there.length && engines.every((name) => there.includes(name)))
      say(`Its packages are built already: ${packages}`);
    else
      build(
        source,
        commit,
        packages,
        engines.map((name) => ({ name, version: versions[name] ?? "" })),
      );
    await publish({ ...publishing, packages, add: adder(source, commit, packages) });
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
}

if (import.meta.main)
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
