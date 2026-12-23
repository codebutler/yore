// Publishing, against a site of its own, with GnuPG and keys that are thrown away.
import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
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
import { join } from "node:path";
import { gzipSync, zstdCompressSync } from "node:zlib";
import { compareVersions, readDatabase, readDesc, writeDatabase } from "./database.ts";
import { KEYRING, readPackage, readPackageInfo } from "./package-file.ts";
import { finish, publish, readKeys, type Publishing } from "./publish.ts";
import { readArchive, writeArchive } from "./tar.ts";

setDefaultTimeout(60_000);

/** Why `work` was refused; "" when it was not. */
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => "",
    (error: unknown) => String(error),
  );

const pack = (file: string, entries: (readonly [string, string])[]) => {
  const tar = writeArchive("", entries);
  writeFileSync(file, file.endsWith(".zst") ? zstdCompressSync(tar) : gzipSync(tar));
};
const info = (name: string, version: string, more = "") =>
  `# Generated\npkgname = ${name}\npkgbase = ${name}\npkgver = ${version}\npkgdesc = What  it is\nurl = https://yore.computer/\nbuilddate = 1700000000\npackager = Nobody\nsize = 12\narch = aarch64\n${more}`;

test("versions are ordered as pacman orders them", () => {
  const inOrder = [
    ["1-1", "1-2"],
    ["0.1.0.r9.gfff-1", "0.1.0.r10.gaaa-1"],
    ["1.0a-1", "1.0-1"],
    ["1.0-1", "1.0.1-1"],
    ["9-1", "1:1-1"],
  ] as const;
  for (const [older, newer] of inOrder) {
    expect(compareVersions(older, newer)).toBeLessThan(0);
    expect(compareVersions(newer, older)).toBeGreaterThan(0);
  }
  expect(compareVersions("1-1", "1-1")).toBe(0);
});

test("an archive that is not whole, or not one, is refused", async () => {
  const whole = writeArchive("a", [["x", "content"]]);
  const none = () => null;
  expect(await readArchive([whole.subarray(0, 700), whole.subarray(700)], none)).toBe("a");
  expect(await refusal(readArchive([whole.subarray(0, 1024)], none))).toContain("in the middle");
  const changed = Buffer.from(whole);
  changed[1024] = 66;
  expect(await refusal(readArchive([changed], none))).toContain("no tar archive");
});

test("a database that says a thing twice, or of another, is refused", async () => {
  const desc = "%FILENAME%\na-1-1-any.pkg.tar.zst\n\n%NAME%\na\n\n%VERSION%\n1-1\n\n";
  const entry = {
    name: "a",
    version: "1-1",
    filename: "a-1-1-any.pkg.tar.zst",
    sha256: "00",
    desc: `${desc}%SHA256SUM%\n00\n\n`,
    files: "%FILES%\nusr/\n",
  };
  const { db, files } = writeDatabase({ release: 3, entries: [entry] });
  expect(await readDatabase(db, files)).toEqual({ release: 3, entries: [entry] });
  const other = writeDatabase({ release: 4, entries: [entry] });
  expect(await refusal(readDatabase(db, other.files))).toContain("not of one release");
  const read = (one: typeof entry) => {
    const made = writeDatabase({ release: 3, entries: [one] });
    return readDatabase(made.db, made.files);
  };
  expect(await refusal(read({ ...entry, name: "b" }))).toContain("is of a 1-1");
  expect(await refusal(read({ ...entry, desc: `${entry.desc}%NAME%\nglibc\n\n` }))).toContain(
    "%NAME%",
  );
  expect(
    await refusal(read({ ...entry, desc: entry.desc.replace("1-1\n\n%SHA", "1-1\n2\n\n%SHA") })),
  ).toContain("not one VERSION");
  const twice = writeDatabase({ release: 3, entries: [entry, entry] });
  expect(await refusal(readDatabase(twice.db, twice.files))).toContain(
    "The database has a-1-1/desc",
  );
});

test("a .PKGINFO has one name", () => {
  expect(readPackageInfo("pkgname = a\ndepend = b\ndepend = c\n").get("depend")).toEqual([
    "b",
    "c",
  ]);
  expect(() => readPackageInfo("pkgname = a\npkgname = b\n")).toThrow("twice");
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
  spawnSync("gpg", ["--version"]).status === 0 && spawnSync("gpgv", ["--version"]).status === 0;
const signing = test.skipIf(!gnupg);
const work = mkdtempSync(join(tmpdir(), "yp-"));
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
    pack(join(to, `yore-desktop-${desktop}-aarch64.pkg.tar.zst`), [
      [".PKGINFO", info("yore-desktop", desktop, `depend = glibc\n${more}`)],
      ["usr/", ""],
      ["usr/bin-of", desktop],
    ]);
  if (keys) {
    // Archives of text, and a keyring is none: as the entry's content.
    const tar = writeArchive("", [
      [".PKGINFO", info("yore-repository", keys)],
      [".INSTALL", SCRIPT],
    ]);
    const keyring = readFileSync(join(work, "yore.gpg"));
    const [header] = [writeArchive("", [[KEYRING, "x".repeat(keyring.length)]])];
    const at = header.indexOf("xxxx");
    keyring.copy(header, at);
    writeFileSync(
      join(to, `yore-repository-${keys}-aarch64.pkg.tar.gz`),
      gzipSync(Buffer.concat([tar.subarray(0, -1024), header])),
    );
  }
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
const releaseServed = async () =>
  (await readDatabase(readFileSync(join(www, "yore.db")), readFileSync(join(www, "yore.files"))))
    .release;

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
  const db = await readDatabase(
    readFileSync(join(www, "yore.db")),
    readFileSync(join(www, "yore.files")),
  );
  expect(db.release).toBe(2);
  expect(db.entries.map(({ name, version }) => `${name} ${version}`)).toEqual([
    "yore-desktop 2-1",
    "yore-repository 1-1",
  ]);
  const { size, sha256 } = await readPackage(join(www, "yore-desktop-2-1-aarch64.pkg.tar.zst"));
  const desc = readDesc(db.entries[0]?.desc ?? "");
  expect(desc.get("CSIZE")).toEqual([String(size)]);
  expect(desc.get("SHA256SUM")).toEqual([sha256]);
  expect(desc.get("DESC")).toEqual(["What it is"]);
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
    expect(await releaseServed()).toBe(3);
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
  const other = writeDatabase({ release: 9, entries: [] });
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
  expect(await releaseServed()).toBe(2);
  expect(await refusal(finish(all))).toContain("No upload");
  await publishing(built("3-1", null)).run();
  expect(await releaseServed()).toBe(3);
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
  pack(join(foreign, "glibc-9-1-aarch64.pkg.tar.zst"), [[".PKGINFO", info("glibc", "9-1")]]);
  expect(await refusal(publishing(foreign).run())).toContain("no package of ours");
  const named = built(null, null);
  pack(join(named, "yore-desktop-3-1-aarch64.pkg.tar.zst"), [[".PKGINFO", info("glibc", "9-1")]]);
  expect(await refusal(publishing(named).run())).toContain("says that it is glibc-9-1-aarch64");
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
