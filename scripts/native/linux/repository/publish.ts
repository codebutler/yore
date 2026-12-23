// Signs the packages of the Linux desktop and publishes them to
// https://yore.computer/packages/arch/aarch64/, on the computer of whoever has
// the key. It is nowhere else (docs/linux-packages.md has the whole of it):
//
//   bun scripts/native/linux/repository/publish.ts <run of the workflow>
//   bun scripts/native/linux/repository/publish.ts --packages <folder>
//   bun scripts/native/linux/repository/publish.ts --finish
//
// It fetches what the workflow has built (or takes what make-package.sh made
// here), looks at it, fetches what is served now and checks that this is what it
// signed the last time, shows what would change, and asks. Then it writes the
// database, signs with GnuPG, uploads the packages, and the database last.
// --finish goes on with an upload that broke off.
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
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import {
  compareVersions,
  entryOf,
  readDatabase,
  readDesc,
  writeDatabase,
  type Database,
  type Entry,
} from "./database.ts";
import { KEYRING, readPackage, type PackageFile } from "./package-file.ts";

const SITE = "https://yore.computer/packages/arch/aarch64";
const BUCKET = "yore-pacman/arch/aarch64";
const WORKFLOW = "Linux packages";
const KEYCHAIN = "yore-packages";
const KEYS = "yore-repository";

/** The packages there are, and the script in the sources that each has. A build
 *  brings no others, and none with a script nobody has read. */
const PACKAGES: Readonly<Record<string, string | null>> = {
  "yore-desktop": null,
  [KEYS]: "packaging/arch/repository/yore-repository.install",
};

export interface Publishing {
  /** The folder with the packages. */
  readonly packages: string;
  /** A file as it is in the sources they were built from. */
  readonly source: (path: string) => string;
  /** The public key (`yore.asc`). */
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

const sha256 = (content: Uint8Array) => createHash("sha256").update(content).digest("hex");
const megabytes = (size: number) => `${(size / 1e6).toFixed(1)} MB`;

function run(command: string, args: readonly string[], options: SpawnSyncOptions = {}): Buffer {
  // What goes to the terminal is not here.
  const ran: {
    readonly status: number | null;
    readonly stdout: string | Buffer | null;
    readonly stderr: string | Buffer | null;
    readonly error?: Error;
  } = spawnSync(command, args, { maxBuffer: 1 << 28, ...options });
  const { status, stdout, stderr, error } = ran;
  if (error) throw new Error(`${command} could not be run: ${error.message}`);
  if (status !== 0) throw new Error(`${command}: ${String(stderr ?? "").trim() || String(status)}`);
  return Buffer.from(stdout ?? "");
}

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

/** The database that is served, if it is the one that ought to be. */
async function servedDatabase(
  publishing: Publishing,
  { published, begun }: State,
  work: string,
  keyring: string,
  known: readonly Key[],
): Promise<(Database & { readonly sha256: string }) | null> {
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
    writeFileSync(join(work, name), content);
    writeFileSync(join(work, `${name}.sig`), await needed(site, `${name}.sig`));
    const signer = signerOf(join(work, name), join(work, `${name}.sig`), keyring);
    // One that is no good any more did sign the last release, before that.
    const good = known.some((key) => key.fingerprint === signer && (key.signs || ours));
    if (!good)
      throw new Error(
        `${name}, as it is served, is not signed with a key of ours.${begun ? " An upload from here broke off: --finish goes on with it." : ""}`,
      );
  }
  const database = await readDatabase(db, files);
  if (!ours && acceptServed !== digest) {
    const last = published
      ? `Release ${String(published.release)} was the last that was published from this computer`
      : "Nothing was published from this computer yet";
    throw new Error(
      `${last}, and release ${String(database.release)} is served${published && database.release <= published.release ? ", which is no later one" : ""}. If you know why, and that it is right, say --accept-served ${digest}`,
    );
  }
  return { ...database, sha256: digest };
}

// ---- What is new ----

/** The packages in `folder`, each looked at. */
async function readPackages({ packages: folder, source }: Publishing): Promise<PackageFile[]> {
  const made: PackageFile[] = [];
  for (const name of readdirSync(folder).sort()) {
    if (!/\.pkg\.tar\.[a-z]+$/.test(name)) continue;
    if (!/^[A-Za-z0-9._-]+\.(zst|gz)$/.test(name)) throw new Error(`What is ${name}?`);
    const one = await readPackage(join(folder, name));
    const script = PACKAGES[one.name];
    if (script === undefined) throw new Error(`${name} is no package of ours`);
    if (made.some((each) => each.name === one.name)) throw new Error(`${one.name} is there twice`);
    if (one.install !== (script === null ? null : source(script)))
      throw new Error(`${name} has a script to run as root that is not the one in the sources`);
    if (one.info.get("arch")?.join() !== "aarch64") throw new Error(`${name} is not for aarch64`);
    made.push(one);
  }
  if (!made.length) throw new Error(`There is no package in ${folder}`);
  return made;
}

/** What a package's next version changes, for whoever is to agree to it. */
export function changesOf(before: Entry | null, after: Entry): string[] {
  const lines: string[] = [];
  const was = before ? readDesc(before.desc) : new Map<string, readonly string[]>();
  const is = readDesc(after.desc);
  for (const [field, words] of [
    ["DEPENDS", "needs"],
    ["PROVIDES", "provides"],
    ["CONFLICTS", "conflicts with"],
    ["REPLACES", "takes the place of"],
  ] as const) {
    const old = was.get(field) ?? [];
    const now = is.get(field) ?? [];
    const more = now.filter((each) => !old.includes(each));
    const less = old.filter((each) => !now.includes(each));
    if (more.length) lines.push(`${words} ${more.join(", ")}`);
    if (less.length) lines.push(`no longer ${words} ${less.join(", ")}`);
  }
  const paths = (entry: Entry | null) => entry?.files.split("\n").slice(1).filter(Boolean) ?? [];
  const old = new Set(paths(before));
  const now = new Set(paths(after));
  const more = [...now].filter((path) => !old.has(path));
  const less = [...old].filter((path) => !now.has(path));
  if (!before) lines.push(`${String(now.size)} files`);
  else if (more.length || less.length)
    lines.push(`${String(more.length)} files more, ${String(less.length)} less`);
  // What others than Yore read: units, rules, hooks.
  const outside = more.filter((path) => !path.startsWith("usr/lib/yore/") && !path.endsWith("/"));
  const shown = outside.slice(0, 30);
  lines.push(...shown.map((path) => `new: /${path}`));
  if (outside.length > shown.length)
    lines.push(`and ${String(outside.length - shown.length)} more outside /usr/lib/yore`);
  return lines;
}

/** Fingerprints of the keys in the keyring of a `yore-repository`. */
function keysOf(made: PackageFile, work: string): Key[] {
  if (!made.keyring) throw new Error(`${made.file} has no ${KEYRING}`);
  const file = join(work, `${made.name}-${made.version}.gpg`);
  writeFileSync(file, made.keyring);
  return keysIn(file);
}
const listOf = (keys: readonly Key[]) =>
  keys
    .map(({ fingerprint, signs }) => `${fingerprint}${signs ? "" : " (does not sign)"}`)
    .sort()
    .join("\n");

/** Signs what is new and publishes it, once `ask` has agreed. */
export async function publish(publishing: Publishing): Promise<void> {
  const { publicKey, state: folder, site, say, ask, key } = publishing;
  if (!existsSync(publicKey)) throw new Error(`There is no public key at ${publicKey}`);
  const work = mkdtempSync(join(tmpdir(), "yore-publish-"));
  try {
    const state = readState(folder);
    const keyring = join(work, "yore.gpg");
    run("gpg", ["--batch", "--yes", "--output", keyring, "--dearmor", publicKey]);
    const known = keysIn(keyring);
    const now = Date.now() / 1000;
    const here = readKeys(
      run("gpg", ["--batch", "--with-colons", "--list-secret-keys"]).toString(),
    );
    const signer = chooseSigner(known, here, key, now);

    const packages = await readPackages(publishing);
    const served = await servedDatabase(publishing, state, work, keyring, known);

    // The keys that computers have by now, and those they get.
    const brought = packages.find(({ name }) => name === KEYS);
    if (brought && listOf(keysOf(brought, work)) !== listOf(known))
      throw new Error(`The keys in ${basename(brought.file)} are not those of ${publicKey}`);
    if (served) {
      const entry = served.entries.find(({ name }) => name === KEYS);
      if (!entry) throw new Error(`No ${KEYS} is served, so no computer knows any key`);
      const file = join(work, entry.filename);
      writeFileSync(file, await needed(site, entry.filename));
      const current = await readPackage(file);
      if (current.sha256 !== entry.sha256)
        throw new Error(`${entry.filename}, as it is served, is not the one that was signed`);
      const theirs = keysOf(current, work);
      if (!theirs.some(({ fingerprint, signs }) => signs && fingerprint === signer.fingerprint))
        throw new Error(
          `Computers do not know ${signer.fingerprint} yet. Publish a ${KEYS} that has it first, signed with a key they know`,
        );
      if (brought?.version === entry.version && listOf(theirs) !== listOf(known))
        throw new Error(`The keys have changed: ${KEYS} needs a higher pkgrel`);
    } else if (!brought)
      throw new Error(`The first release needs a ${KEYS}: without it no computer knows the key`);

    // What is served stays as it is, and what is new takes the place of its own.
    const added: { made: PackageFile; entry: Entry; before: Entry | null }[] = [];
    for (const made of packages) {
      const entry = entryOf(made);
      const before = served?.entries.find(({ name }) => name === made.name) ?? null;
      const order = before ? compareVersions(made.version, before.version) : 1;
      if (order < 0) throw new Error(`${made.name} ${made.version} is older than what is served`);
      if (order === 0) say(`${made.name} ${made.version} is served already, and stays as it is.`);
      else added.push({ made, entry, before });
    }
    if (!added.length) throw new Error("No package is new");
    const release =
      Math.max(served?.release ?? 0, state.published?.release ?? 0, state.begun?.release ?? 0) + 1;
    const entries = [
      ...(served?.entries.filter(({ name }) => !added.some(({ made }) => made.name === name)) ??
        []),
      ...added.map(({ entry }) => entry),
    ].sort((a, b) => (a.name < b.name ? -1 : 1));

    say(`\nRelease ${String(release)}, for ${site}`);
    say(
      served
        ? `Served now: release ${String(served.release)} (yore.db ${served.sha256})`
        : "Nothing is served now.",
    );
    for (const { made, entry, before } of added) {
      say(`\n${made.name} ${before ? `${before.version} -> ` : ""}${made.version}`);
      say(`  ${megabytes(made.size)}, sha256 ${made.sha256}`);
      for (const line of changesOf(before, entry)) say(`  ${line}`);
      for (const path of made.privileged) say(`  RUNS AS ANOTHER USER: /${path}`);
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
    for (const { made } of added) {
      const file = join(out, basename(made.file));
      copyFileSync(made.file, file);
      // What was looked at is what is signed.
      if ((await readPackage(file)).sha256 !== made.sha256)
        throw new Error(`${made.file} has changed meanwhile`);
    }
    const { db, files } = writeDatabase({ release, entries });
    writeFileSync(join(out, "yore.db"), db);
    writeFileSync(join(out, "yore.files"), files);
    for (const name of readdirSync(out)) {
      const file = join(out, name);
      run(
        "gpg",
        [
          "--local-user",
          `${signer.fingerprint}!`,
          "--output",
          `${file}.sig`,
          "--detach-sign",
          file,
        ],
        // It may ask for the passphrase in this terminal.
        { stdio: "inherit", env: { ...process.env, GPG_TTY: terminal() } },
      );
      if (signerOf(file, `${file}.sig`, keyring) !== signer.fingerprint)
        throw new Error(`The signature of ${name} is wrong`);
    }
    const signed: Signed = { release, sha256: sha256(db) };
    // What is served was the last until now, however it was found to be right.
    const published = served && { release: served.release, sha256: served.sha256 };
    writeState(folder, { published, begun: signed });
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
    say(`${name} (${megabytes(statSync(file).size)})`);
    put(file, name, sha256(readFileSync(file)));
  }
  for (const name of [...names, ...last]) {
    if (!(await needed(site, name)).equals(readFileSync(join(out, name))))
      throw new Error(`${site}/${name} is not what was uploaded. --finish tries it again`);
  }
  writeState(folder, { published: begun, begun: null });
  rmSync(out, { recursive: true, force: true });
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

/** Fetches what run `id` of the workflow has built from main; its commit. */
function download(id: string, folder: string): string {
  const said = run("gh", [
    "run",
    "view",
    id,
    "--json",
    "headSha,headBranch,conclusion,workflowName,url",
  ]);
  const build = JSON.parse(said.toString()) as Readonly<Record<string, string>>;
  const { headSha = "", headBranch, conclusion, workflowName, url = "" } = build;
  if (workflowName !== WORKFLOW || headBranch !== "main" || conclusion !== "success")
    throw new Error(
      `Run ${id} is ${String(workflowName)} on ${String(headBranch)}: ${String(conclusion)}`,
    );
  run("gh", ["run", "download", id, "--name", "linux-packages", "--dir", folder]);
  const listed = readFileSync(join(folder, "SHA256SUMS"), "utf8").trim().split("\n").sort();
  const there = readdirSync(folder)
    .filter((name) => name !== "SHA256SUMS")
    .map((name) => `${sha256(readFileSync(join(folder, name)))}  ${name}`)
    .sort();
  if (listed.join("\n") !== there.join("\n"))
    throw new Error("What was fetched is not what the build has listed");
  console.log(`Built from ${headSha} by ${url}`);
  return headSha;
}

/** The commit that yore-desktop in `folder` says it was built from. */
function commitOf(folder: string): string {
  const [, commit] =
    /^yore-desktop-0\.1\.0\.r\d+\.g([0-9a-f]+)-/m.exec(readdirSync(folder).join("\n")) ?? [];
  if (!commit) throw new Error(`There is no yore-desktop in ${folder}`);
  return git("rev-parse", `${commit}^{commit}`).trim();
}
const git = (...args: string[]) => run("git", ["-C", HERE, ...args]).toString();

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      packages: { type: "string" },
      finish: { type: "boolean" },
      key: { type: "string" },
      "first-release": { type: "boolean" },
      "accept-served": { type: "string" },
    },
  });
  const [id, ...more] = positionals;
  if (more.length || [id, values.packages, values.finish].filter(Boolean).length !== 1)
    throw new Error("Say one of: <run of the workflow>, --packages <folder>, --finish");
  const state = join(
    process.env["XDG_STATE_HOME"] ?? join(homedir(), ".local/state"),
    "yore-packages",
  );
  const say = (line: string) => {
    console.log(line);
  };
  const common = { state, site: SITE, say };
  if (values.finish) return finish({ ...common, put: uploader() });

  const fetchedTo = mkdtempSync(join(tmpdir(), "yore-packages-"));
  try {
    const folder = values.packages ? resolve(values.packages) : fetchedTo;
    const commit = id ? download(id, folder) : commitOf(folder);
    if (id && commitOf(folder) !== commit)
      throw new Error("yore-desktop says that it was built from another commit");
    git("fetch", "--quiet", "origin", "main");
    git("merge-base", "--is-ancestor", commit, "FETCH_HEAD");
    console.log(`Commit ${git("log", "-1", "--format=%h, %ci: %s", commit).trim()}`);
    await publish({
      ...common,
      packages: folder,
      source: (path) => git("show", `${commit}:${path}`),
      publicKey: join(HERE, "packaging/arch/repository/yore.asc"),
      put: uploader(),
      async ask(question) {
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
    });
  } finally {
    rmSync(fetchedTo, { recursive: true, force: true });
  }
}

if (import.meta.main)
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
