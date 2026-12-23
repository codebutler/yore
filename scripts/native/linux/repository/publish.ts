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
//   --accept-served <sha256>   the yore.db that is served is right, though it is
//                              not the last one that was signed on this computer
import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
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
interface State {
  /** The last that was seen to be served. */
  readonly published: Signed | null;
  /** The one that was signed after it, until it is. */
  readonly begun: Signed | null;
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
  const signed = (each: unknown): Signed | null => {
    if (each === null) return null;
    const { release, sha256: digest } = each as Readonly<Record<string, unknown>>;
    if (typeof release !== "number" || typeof digest !== "string")
      throw new Error(`${file} cannot be read`);
    return { release, sha256: digest };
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

/** Fetches the database that is served into `folder`, if it is the one that ought
 *  to be. */
async function fetchServed(
  publishing: Pick<Publishing, "site" | "state" | "firstRelease" | "acceptServed">,
  { published, begun }: State,
  folder: string,
  keyring: string,
  known: readonly Key[],
): Promise<Signed | null> {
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
  const ours = [published, begun].find((each) => each?.sha256 === digest);
  const files = await needed(site, "yore.files");
  for (const [name, content] of [
    ["yore.db", db],
    ["yore.files", files],
  ] as const) {
    const file = join(folder, `${name}.tar.gz`);
    const signature = join(folder, `${name}.sig`);
    writeFileSync(file, content);
    writeFileSync(signature, await needed(site, `${name}.sig`));
    const signer = signerOf(file, signature, keyring);
    // One that is no good any more did sign the last release, before that.
    if (!known.some((key) => key.fingerprint === signer && (key.signs || ours)))
      throw new Error(
        `${name}, as it is served, is not signed with a key of ours.${begun ? " An upload from here broke off: --finish goes on with it." : ""}`,
      );
    rmSync(signature);
  }
  const release = releaseOf(db);
  if (releaseOf(files) !== release)
    throw new Error("yore.db and yore.files, as they are served, are not of one release");
  if (!ours && acceptServed !== digest) {
    const last = published
      ? `Release ${String(published.release)} was the last that was published from this computer`
      : "Nothing was published from this computer yet";
    throw new Error(
      `${last}, and release ${String(release)} is served${published && release <= published.release ? ", which is no later one" : ""}. If you know why, and that it is right, say --accept-served ${digest}`,
    );
  }
  return { release, sha256: digest };
}

// ---- A release ----

/** The packages in `folder`: one of each name there is, and nothing else. */
export function packagesIn(folder: string): { name: string; version: string; file: string }[] {
  const files = readdirSync(folder).sort();
  const made = files.map((file) => {
    const [, name = "", version = ""] =
      /^(yore-desktop|yore-repository)-([a-z0-9.]+-[0-9]+)-aarch64\.pkg\.tar\.(zst|gz)$/.exec(
        file,
      ) ?? [];
    return { name, version, file };
  });
  if (made.map(({ name }) => name).join() !== `yore-desktop,${KEYS}`)
    throw new Error(`${folder} is to have a yore-desktop and a ${KEYS}, and has: ${files.join()}`);
  return made;
}

/** The keys in a `yore-repository`. */
function keysOf(file: string, work: string): Key[] {
  const keyring = join(work, "of-package.gpg");
  writeFileSync(keyring, run("tar", ["-xzOf", file, KEYRING]));
  return keysIn(keyring);
}
const listOf = (keys: readonly Key[]) =>
  keys
    .map(({ fingerprint, signs }) => `${fingerprint} ${String(signs)}`)
    .sort()
    .join();

/** The key that is to sign, and what is served now, in the folder `work`. */
async function look(publishing: Omit<Publishing, "packages" | "add">, work: string) {
  const state = readState(publishing.state);
  const keyring = join(work, "yore.gpg");
  run("gpg", ["--batch", "--output", keyring, "--dearmor", publishing.publicKey]);
  const known = keysIn(keyring);
  const here = readKeys(run("gpg", ["--batch", "--with-colons", "--list-secret-keys"]).toString());
  const signer = chooseSigner(known, here, publishing.key, Date.now() / 1000);
  const db = join(work, "db");
  mkdirSync(db);
  const served = await fetchServed(publishing, state, db, keyring, known);
  const before = served ? entriesOf(join(db, "yore.db.tar.gz")) : [];
  return { state, keyring, known, signer, db, served, before };
}

/** Says before hours of building what would be refused after them. `version` is
 *  that of the yore-desktop to come, without its pkgrel. */
export async function lookAhead(
  publishing: Omit<Publishing, "packages" | "add">,
  version: string,
): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), "yore-publish-"));
  try {
    const { before } = await look(publishing, work);
    if (before.some((each) => each.version.startsWith(`${version}-`)))
      throw new Error(`No package is new: ${version} is served`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Signs what is new and publishes it, once `ask` has agreed. */
export async function publish(publishing: Publishing): Promise<void> {
  const { packages, publicKey, state: folder, site, say, ask } = publishing;
  const work = mkdtempSync(join(tmpdir(), "yore-publish-"));
  try {
    const found = await look(publishing, work);
    const { state, keyring, known, signer, db, served, before } = found;
    const made = packagesIn(packages);

    // The keys that computers get, and those they have by now.
    const brought = made.find(({ name }) => name === KEYS);
    if (!brought || listOf(keysOf(join(packages, brought.file), work)) !== listOf(known))
      throw new Error(`The keys in the new ${KEYS} are not those of ${publicKey}`);
    if (served) {
      const entry = before.find(({ name }) => name === KEYS);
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
      if (brought.version === entry.version && listOf(theirs) !== listOf(known))
        throw new Error(`The keys have changed: ${KEYS} needs a higher pkgrel`);
    }

    // What is served already stays as it is.
    const servedOf = (name: string) => before.find((each) => each.name === name);
    const added = made.filter(({ name, version }) => servedOf(name)?.version !== version);
    if (!added.length) throw new Error("No package is new");
    publishing.add(
      added.map(({ file }) => file),
      db,
    );
    const after = entriesOf(join(db, "yore.db.tar.gz"));
    const release =
      Math.max(served?.release ?? 0, state.published?.release ?? 0, state.begun?.release ?? 0) + 1;
    say(`\nRelease ${String(release)}, for ${site}`);
    say(
      served
        ? `Served now: release ${String(served.release)} (yore.db ${served.sha256})`
        : "Nothing is served now.",
    );
    for (const { name, version } of added) {
      const old = servedOf(name);
      const now = after.find((each) => each.name === name);
      if (now?.version !== version)
        throw new Error(`${name} ${version} is older than what is served`);
      say(`\n${name} ${old ? `${old.version} -> ` : ""}${version}`);
      say(`  ${old ? `${sizeOf(old.size)} -> ` : ""}${sizeOf(now.size)}`);
    }
    say(`\nSigned with ${signer.fingerprint}`);
    if (signer.expires !== null)
      say(
        `This key ends on ${new Date(signer.expires * 1000).toISOString().slice(0, 10)}: from then on no computer that has the repository updates anything.`,
      );
    say("Every computer that has the repository will install this, as root.");
    const answer = await ask(`To sign and publish it, type its number (${String(release)}): `);
    if (answer.trim() !== String(release)) {
      say("Nothing was signed.");
      return;
    }

    const out = releaseFolder(folder);
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true, mode: 0o700 });
    for (const { file } of added) copyFileSync(join(packages, file), join(out, file));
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
    // What is served was the last until now, however it was found to be right.
    const begun = { release, sha256: sha256(readFileSync(join(out, "yore.db"))) };
    writeState(folder, { published: served, begun });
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
  writeState(folder, { published: begun, begun: null });
  for (const name of readdirSync(folder))
    if (name === "release" || name.startsWith("packages-"))
      rmSync(join(folder, name), { recursive: true, force: true });
  say(`Release ${String(begun.release)} is published.`);
}

// ---- The command ----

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

/** A checkout of `commit` at `folder` that nobody has worked in. */
function checkOut(commit: string, folder: string): void {
  run("git", ["clone", "--quiet", "--shared", "--no-checkout", HERE, folder]);
  run("git", ["-C", folder, "checkout", "--quiet", "--detach", commit]);
}

/** Builds the packages of the checkout `source` into `packages`, with nothing that
 *  another build has left: the volume and the images are this commit's own. They
 *  stay when it fails, so that the next try goes on from there. */
function build(source: string, commit: string, packages: string): void {
  const own = `yore-release-${commit.slice(0, 12)}`;
  const env = {
    ...process.env,
    YORE_LINUX_VOLUME: own,
    YORE_LINUX_IMAGE: `${own}:build`,
    YORE_LINUX_BASE: `${own}:base`,
    JIT: "0",
  };
  const making = `${packages}.new`;
  rmSync(making, { recursive: true, force: true });
  // No script of a package runs on this computer.
  run("bun", ["install", "--frozen-lockfile", "--ignore-scripts"], { cwd: source, ...inherit });
  run(join(source, "scripts/native/linux/build.sh"), [], { env, ...inherit });
  run(join(source, "scripts/native/linux/make-package.sh"), [making], { env, ...inherit });
  renameSync(making, packages);
  run("docker", ["volume", "rm", own]);
  run("docker", ["image", "rm", `${own}:build`]);
}

/** Has repo-add write the database, in a container without a network. */
function adder(source: string, commit: string, packages: string): Publishing["add"] {
  const base = `yore-release-${commit.slice(0, 12)}:base`;
  return (files, folder) => {
    const env = { ...process.env, YORE_LINUX_BASE: base };
    run(join(source, "scripts/native/linux/base-image.sh"), [], { env, ...inherit });
    const mounts = [`${source}:/src:ro`, `${packages}:/packages:ro`, `${folder}:/db`];
    const options = ["--rm", "--network", "none", ...mounts.flatMap((each) => ["-v", each])];
    const script = "/src/scripts/native/linux/repository/add-packages.sh";
    run("docker", ["run", ...options, base, "bash", script, ...files], inherit);
    run("docker", ["image", "rm", base]);
  };
}

async function main(): Promise<void> {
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
  const state = join(
    process.env["XDG_STATE_HOME"] ?? join(homedir(), ".local/state"),
    "yore-packages",
  );
  const say = (line: string) => {
    console.log(line);
  };
  // Asked for before hours of building: the keys may not be there.
  const common = { state, site: SITE, say, put: uploader() };
  if (values.finish) return finish(common);

  git("fetch", "--quiet", "origin", "main");
  const main = git("rev-parse", "FETCH_HEAD");
  const commit = git("rev-parse", "--verify", `${positionals[0] ?? main}^{commit}`);
  if (git("merge-base", commit, main) !== commit) throw new Error(`${commit} is not on main`);
  say(git("log", "-1", "--format=%H, %ci%n%s", commit));

  const source = join(state, "source");
  const packages = join(state, `packages-${commit}`);
  rmSync(source, { recursive: true, force: true });
  mkdirSync(state, { recursive: true, mode: 0o700 });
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
    // As make-package.sh names it.
    const version = `0.1.0.r${git("rev-list", "--count", commit)}.g${git("rev-parse", "--short", commit)}`;
    await lookAhead(publishing, version);
    if (existsSync(packages)) say(`Its packages are built already: ${packages}`);
    else build(source, commit, packages);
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
