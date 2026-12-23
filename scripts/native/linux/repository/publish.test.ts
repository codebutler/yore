// Publishing, against a site of its own, with GnuPG and keys that are thrown away.
import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync, zstdCompressSync } from "node:zlib";
import {
  compareVersions,
  readDatabase,
  readPackage,
  readPackageInfo,
  valuesOf,
  writeDatabase,
} from "./packages.ts";
import { finish, publish, readKeys, type Publishing } from "./publish.ts";

setDefaultTimeout(60_000);

/** Why `work` was refused; "" when it was not. */
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => "",
    (error: unknown) => String(error),
  );

const KEYRING = "usr/share/pacman/keyrings/yore.gpg";
const BSDTAR = "/usr/bin/bsdtar";
const work = mkdtempSync(join(tmpdir(), "yp-"));
/** Packs `files` as makepkg does; `more` are options of bsdtar. */
const pack = (file: string, files: Record<string, string | Buffer>, ...more: string[]) => {
  const from = mkdtempSync(join(work, "f-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(from, path)), { recursive: true });
    writeFileSync(join(from, path), content);
    if (path.endsWith("setuid")) chmodSync(join(from, path), 0o4755);
  }
  const owner = ["--uid", "0", "--gid", "0", "--uname", "root", "--gname", "root"];
  const bare = ["--no-xattrs", "--no-acls", "--no-fflags", "--no-mac-metadata"];
  const { status, stdout, stderr } = spawnSync(
    BSDTAR,
    [...owner, ...bare, "-cf", "-", ...more, "-C", from, ...readdirSync(from).sort()],
    { env: { PATH: process.env["PATH"], LC_ALL: "C" } },
  );
  if (status !== 0) throw new Error(stderr.toString());
  writeFileSync(file, file.endsWith(".zst") ? zstdCompressSync(stdout) : gzipSync(stdout));
  return file;
};
const info = (name: string, version: string, more = "") =>
  `# Generated\npkgname = ${name}\npkgbase = ${name}\npkgver = ${version}\npkgdesc = What  it is\nurl = https://yore.computer/\nbuilddate = 1700000000\npackager = Nobody\nsize = 12\narch = aarch64\n${more}`;

test("versions are ordered as pacman orders them", () => {
  for (const [older, newer] of [
    ["1-1", "1-2"],
    ["0.1.0.r9.gfff-1", "0.1.0.r10.gaaa-1"],
    ["1.0-1", "1.0.1-1"],
  ] as const) {
    expect(compareVersions(older, newer)).toBeLessThan(0);
    expect(compareVersions(newer, older)).toBeGreaterThan(0);
  }
  expect(compareVersions("1-1", "1-1")).toBe(0);
});

const unpacking = test.skipIf(!existsSync(BSDTAR));

unpacking(
  "a package is read as it is, and one that makepkg does not write is refused",
  async () => {
    const name = "yore-desktop-1-1-aarch64.pkg.tar.gz";
    const files = {
      ".PKGINFO": info("yore-desktop", "1-1"),
      "usr/bin/setuid": "x",
      [`usr/share/${"long-".repeat(30)}/file`]: "y",
      "usr/share/x.hook": "Exec = /usr/bin/true\n",
    };
    const read = (more: Record<string, string>, ...options: string[]) =>
      readPackage(pack(join(work, name), { ...files, ...more }, ...options), work);

    const made = await read({});
    expect(made.files).toContain("usr/bin/setuid");
    expect(made.privileged).toEqual(["./usr/bin/setuid mode=4755 gid=0 uid=0 type=file"]);
    expect([...made.scripts]).toEqual([["usr/share/x.hook", "Exec = /usr/bin/true\n"]]);

    expect(await refusal(read({ "usr/a\u001Bb": "" }))).toContain("a file called usr/a\\033b");
    expect(await refusal(read({}, "-s", "|usr/bin|usr/../bin|"))).toContain("called usr/../bin");
    expect(await refusal(read({}, "-s", "|x.hook|setuid|", "-s", "|usr/share|usr/bin|"))).toContain(
      "twice",
    );
    expect(await refusal(read({}, "--format=gnutar"))).toContain("not as makepkg writes it");
    expect(await refusal(read({ ".PKGINFO": info("glibc", "9-1") }))).toContain("it is glibc 9-1");
    expect(await refusal(read({ ".PKGINFO": files[".PKGINFO"] + "pkgname = b\n" }))).toContain(
      "not one pkgname",
    );
    // Something behind the end, which pacman does not look at and others may.
    const tar = gunzipSync(readFileSync(pack(join(work, name), files)));
    writeFileSync(join(work, name), gzipSync(Buffer.concat([tar, tar])));
    expect(await refusal(readPackage(join(work, name), work))).toContain(
      "not as makepkg writes it",
    );
  },
);

unpacking("a database is read as it was written, and only with its own list of files", () => {
  const desc = "%FILENAME%\na-1-1-any.pkg.tar.zst\n\n%NAME%\na\n\n%DEPENDS%\nb\nc\n\n";
  const entry = { name: "a", version: "1-1", desc, files: "%FILES%\nusr/\n" };
  const { db, files } = writeDatabase({ release: 3, entries: [entry] }, work);
  expect(readDatabase(db, files, work)).toEqual({ release: 3, entries: [entry] });
  expect(valuesOf(entry, "DEPENDS")).toEqual(["b", "c"]);
  expect(valuesOf(entry, "GROUPS")).toEqual([]);
  const other = writeDatabase({ release: 4, entries: [entry] }, work);
  expect(() => readDatabase(db, other.files, work)).toThrow("not of one release");
});

test("a value in .PKGINFO stays one", () => {
  expect(readPackageInfo("pkgname = a\ndepend = b\ndepend = c\n").get("depend")).toEqual([
    "b",
    "c",
  ]);
  for (const value of ["a\u001B[2J", "%NAME%", "\u202Eb"])
    expect(() => readPackageInfo(`pkgdesc = ${value}\n`)).toThrow("has the line");
});

test("revoked keys and those whose secret is elsewhere are told apart", () => {
  const listing = [
    "sec:u:255:22:1:1:::u:::cSC:::#:::23::0:",
    "fpr:::::::::AA:",
    "ssb:u:255:22:2:1:99:::::s:::+:::23:",
    "fpr:::::::::BB:",
    "ssb:r:255:22:3:1::::::s:::#:::23:",
    "fpr:::::::::CC:",
  ].join("\n");
  expect(readKeys(listing)).toEqual([
    { fingerprint: "AA", primary: "AA", signs: false, expires: null, secret: false },
    { fingerprint: "BB", primary: "AA", signs: true, expires: 99, secret: true },
    { fingerprint: "CC", primary: "AA", signs: false, expires: null, secret: false },
  ]);
});

// ---- With GnuPG ----

const gnupg =
  spawnSync("gpg", ["--version"]).status === 0 &&
  spawnSync("gpgv", ["--version"]).status === 0 &&
  existsSync(BSDTAR);
const signing = test.skipIf(!gnupg);
const home = join(work, "g");
const SCRIPT = "post_install() { :; }\n";
let first = "";
let second = "";
const gpg = (...args: string[]) => {
  const { status, stdout, stderr } = spawnSync(
    "gpg",
    [
      "--homedir",
      home,
      "--batch",
      "--quiet",
      "--pinentry-mode",
      "loopback",
      "--passphrase",
      "",
      ...args,
    ],
    { encoding: "utf8" },
  );
  if (status !== 0) throw new Error(stderr);
  return stdout;
};

let site: ReturnType<typeof Bun.serve> | undefined;
let www = "";
let made = 0;
let folder = "";
const before = process.env["GNUPGHOME"];
beforeAll(() => {
  if (!gnupg) return;
  mkdirSync(home, { mode: 0o700 });
  gpg("--quick-gen-key", "Test Key <test@example.invalid>", "ed25519", "cert", "never");
  const [primary] = readKeys(gpg("--list-keys", "--with-colons"));
  for (let each = 0; each < 2; each++)
    gpg("--quick-add-key", primary?.fingerprint ?? "", "ed25519", "sign", "never");
  [, first = "", second = ""] = readKeys(gpg("--list-keys", "--with-colons")).map(
    ({ fingerprint }) => fingerprint,
  );
  writeFileSync(join(work, "yore.asc"), gpg("--armor", "--export"));
  spawnSync("gpg", ["--homedir", home, "--batch", "--output", join(work, "yore.gpg"), "--export"]);
  process.env["GNUPGHOME"] = home;
  site = Bun.serve({
    port: 0,
    fetch(request) {
      const file = join(www, new URL(request.url).pathname);
      return existsSync(file)
        ? new Response(readFileSync(file))
        : new Response("", { status: 404 });
    },
  });
});
afterAll(() => {
  if (before === undefined) delete process.env["GNUPGHOME"];
  else process.env["GNUPGHOME"] = before;
  if (gnupg) spawnSync("gpgconf", ["--homedir", home, "--kill", "all"]);
  void site?.stop(true);
  rmSync(work, { recursive: true, force: true });
});
beforeEach(() => {
  folder = join(work, String(++made));
  www = join(folder, "www");
  mkdirSync(www, { recursive: true });
});

/** A folder with these packages: a version of yore-desktop, and of yore-repository. */
function built(desktop: string | null, keys: string | null, more = ""): string {
  const to = mkdtempSync(join(folder, "b-"));
  if (desktop)
    pack(join(to, `yore-desktop-${desktop}-aarch64.pkg.tar.zst`), {
      ".PKGINFO": info("yore-desktop", desktop, `depend = glibc\n${more}`),
      "usr/bin/yore": desktop,
    });
  if (keys)
    pack(join(to, `yore-repository-${keys}-aarch64.pkg.tar.gz`), {
      ".PKGINFO": info("yore-repository", keys),
      ".INSTALL": SCRIPT,
      [KEYRING]: readFileSync(join(work, "yore.gpg")),
    });
  return to;
}

function publishing(packages: string, options: Partial<Publishing> = {}) {
  const said: string[] = [];
  const uploaded: string[] = [];
  const all: Publishing = {
    packages,
    source: () => SCRIPT,
    publicKey: join(work, "yore.asc"),
    state: join(folder, "state"),
    site: String(site?.url).replace(/\/$/, ""),
    put(file, name) {
      uploaded.push(name);
      copyFileSync(file, join(www, name));
    },
    say: (line) => said.push(line),
    ask: (question) => Promise.resolve(/\((\d+)\)/.exec(question)?.[1] ?? ""),
    key: first,
    ...options,
  };
  return { said, uploaded, all, run: () => publish(all) };
}
const readServed = () =>
  readDatabase(readFileSync(join(www, "yore.db")), readFileSync(join(www, "yore.files")), work);

signing("a first release, and the next with the other key", async () => {
  const one = publishing(built("1-1", "1-1"), { firstRelease: true });
  await one.run();
  expect(one.uploaded.at(-1)).toBe("yore.db");
  expect(one.uploaded).toContain("yore-desktop-1-1-aarch64.pkg.tar.zst.sig");
  expect(readdirSync(join(folder, "state"))).toEqual(["signed.json"]);

  const two = publishing(built("2-1", "1-1", "depend = qux\nreplaces = glibc\n"), { key: second });
  await two.run();
  expect(two.uploaded).not.toContain("yore-repository-1-1-aarch64.pkg.tar.gz");
  expect(two.said).toContain("  needs qux");
  expect(two.said).toContain("  takes the place of glibc");
  const db = readServed();
  expect(db.release).toBe(2);
  expect(db.entries.map(({ name, version }) => `${name} ${version}`)).toEqual([
    "yore-desktop 2-1",
    "yore-repository 1-1",
  ]);
  const file = "yore-desktop-2-1-aarch64.pkg.tar.zst";
  const { size, sha256 } = await readPackage(join(www, file), work);
  const [desktop = null] = db.entries;
  expect(valuesOf(desktop, "FILENAME")).toEqual([file]);
  expect(valuesOf(desktop, "CSIZE")).toEqual([String(size)]);
  expect(valuesOf(desktop, "SHA256SUM")).toEqual([sha256]);
  expect(valuesOf(desktop, "DESC")).toEqual(["What it is"]);
});

signing("without its number nothing is signed", async () => {
  const one = publishing(built("1-1", "1-1"), {
    firstRelease: true,
    ask: () => Promise.resolve("yes"),
  });
  await one.run();
  expect(one.said).toContain("Nothing was signed.");
  expect(one.uploaded).toEqual([]);
  expect(existsSync(join(folder, "state"))).toBe(false);
});

signing(
  "an earlier release that is served again is refused, unless it is said to be right",
  async () => {
    await publishing(built("1-1", "1-1"), { firstRelease: true }).run();
    const old = new Map(readdirSync(www).map((name) => [name, readFileSync(join(www, name))]));
    await publishing(built("2-1", null)).run();
    for (const [name, content] of old) writeFileSync(join(www, name), content);

    const next = built("3-1", null);
    const refused = publishing(next).run();
    expect(await refusal(refused)).toContain("Release 2 was the last");
    const digest = await refused.catch(
      (error: unknown) => /accept-served (\w+)/.exec(String(error))?.[1],
    );
    await publishing(next, { acceptServed: String(digest) }).run();
    // Not a second release 2.
    expect(readServed().release).toBe(3);
  },
);

signing("another computer has to be told what is served", async () => {
  await publishing(built("1-1", "1-1"), { firstRelease: true }).run();
  const elsewhere = { state: join(folder, "elsewhere") };
  expect(await refusal(publishing(built("2-1", null), elsewhere).run())).toContain(
    "Nothing was published",
  );
});

signing("a repository that is gone is no first release", async () => {
  await publishing(built("1-1", "1-1"), { firstRelease: true }).run();
  expect(await refusal(publishing(built("2-1", "1-1"), { firstRelease: true }).run())).toContain(
    "no first release",
  );
  rmSync(join(www, "yore.db"));
  expect(await refusal(publishing(built("2-1", "1-1"), { firstRelease: true }).run())).toContain(
    "Nothing is served, and release 1",
  );
});

signing("a database that is not signed by us, or not whole, is refused", async () => {
  await publishing(built("1-1", "1-1"), { firstRelease: true }).run();
  const other = writeDatabase({ release: 9, entries: readServed().entries }, work);
  writeFileSync(join(www, "yore.db"), other.db);
  expect(await refusal(publishing(built("2-1", null)).run())).toContain(
    "not signed with a key of ours",
  );
});

signing("an upload that broke off goes on", async () => {
  await publishing(built("1-1", "1-1"), { firstRelease: true }).run();
  const { all } = publishing("");
  const broken = publishing(built("2-1", null), {
    put(file, name, digest) {
      if (name === "yore.db") throw new Error("the line is dead");
      all.put(file, name, digest);
    },
  });
  expect(await refusal(broken.run())).toContain("the line is dead");
  // Its signature is of another now: nobody else can go on.
  expect(await refusal(publishing(built("3-1", null)).run())).toContain("--finish");
  await finish(all);
  expect(readServed().release).toBe(2);
  expect(await refusal(finish(all))).toContain("No upload");
  await publishing(built("3-1", null)).run();
  expect(readServed().release).toBe(3);
});

signing("a build brings no package, script or older version that is not ours", async () => {
  await publishing(built("2-1", "1-1"), { firstRelease: true }).run();
  expect(await refusal(publishing(built("1-1", null)).run())).toContain(
    "older than what is served",
  );
  expect(await refusal(publishing(built("2-1", null)).run())).toContain("No package is new");
  expect(await refusal(publishing(built(null, "1-2"), { source: () => "" }).run())).toContain(
    "not the one in the sources",
  );
  const foreign = built(null, null);
  pack(join(foreign, "glibc-9-1-aarch64.pkg.tar.zst"), { ".PKGINFO": info("glibc", "9-1") });
  expect(await refusal(publishing(foreign).run())).toContain("no package of ours");
});

signing("a key that computers do not know signs nothing", async () => {
  await publishing(built("1-1", "1-1"), { firstRelease: true }).run();
  expect(await refusal(publishing(built("2-1", null), { key: "00".repeat(20) }).run())).toContain(
    "GnuPG here has no secret key",
  );
  expect(await refusal(publishing(built("2-1", null), { key: undefined }).run())).toContain(
    "Say which one",
  );
});
