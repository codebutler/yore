// Publishing, against a site of its own, with GnuPG and keys that are thrown away.
import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { OPTIONAL_PACKAGES } from "../../../../sdk/platform/optional-packages.ts";
import {
  alone,
  checkDatabases,
  compareVersions,
  ENGINES,
  entriesOf,
  finish,
  installable,
  lookAhead,
  NEEDS,
  numbered,
  packagesIn,
  publish,
  readKeys,
  recipeOf,
  releaseOf,
  takePackage,
  type Publishing,
} from "./publish.ts";

setDefaultTimeout(60_000);

/** Why `work` was refused; "" when it was not. */
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => "",
    (error: unknown) => String(error),
  );

const KEYRING = "usr/share/pacman/keyrings/yore.gpg";
const work = mkdtempSync(join(tmpdir(), "yp-"));
/** Packs `files`. */
const pack = (file: string, files: Record<string, string | Buffer>) => {
  const from = mkdtempSync(join(work, "f-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(from, path)), { recursive: true });
    writeFileSync(join(from, path), content);
  }
  const { status, stderr } = spawnSync("tar", ["-czf", file, "-C", from, ...readdirSync(from)]);
  if (status !== 0) throw new Error(stderr.toString());
};
const digestOf = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

test("the number of a release is in the comment of the gzip file", () => {
  const packed = numbered(gzipSync("content"), 12);
  expect(gunzipSync(packed).toString()).toBe("content");
  expect(releaseOf(packed)).toBe(12);
  expect(releaseOf(numbered(packed, 13))).toBe(13);
  expect(() => releaseOf(gzipSync("content"))).toThrow("no release number");
});

test("versions count up", () => {
  const of = (count: number, hash: string) => `0.1.0.r${String(count)}.g${hash}-1`;
  expect(compareVersions(of(999, "9999999"), of(1000, "0a"))).toBeLessThan(0);
  expect(compareVersions(of(1000, "1e"), of(999, "f"))).toBeGreaterThan(0);
  expect(compareVersions(of(5, "a1b"), of(5, "a1b"))).toBe(0);
  expect(compareVersions("1-2", "1-10")).toBeLessThan(0);
  expect(compareVersions("12.0-1", "12.0.1-1")).toBeLessThan(0);
  expect(compareVersions("12.0-2", "12.0.1-1")).toBeLessThan(0);
  expect(compareVersions("2612.1-1", "2611.9-3")).toBeGreaterThan(0);
});

test("every engine an app offers is one that is published, and has a recipe", () => {
  const offered = Object.keys(OPTIONAL_PACKAGES).filter((name) => name.startsWith("yore-"));
  expect(offered.sort()).toEqual([...ENGINES].sort());
  for (const name of ENGINES) {
    const folder = join(import.meta.dirname, "../../../../packaging/arch", name.slice(5));
    const recipe = readFileSync(join(folder, "PKGBUILD"), "utf8");
    expect(recipe).toContain(`pkgname=${name}\n`);
    // Its version stands there as it is, or it could never be published.
    expect(JSON.stringify(recipeOf(recipe))).not.toContain("$");
  }
});

test("only a finished release of an engine is published", () => {
  expect(recipeOf("pkgver=12.0\npkgrel=2\n")).toEqual({ version: "12.0-2" });
  expect(recipeOf("pkgver=12.0rc3\npkgrel=1\n")).toEqual({
    missing: "12.0rc3-1 is no finished release",
  });
  expect(recipeOf("pkgver=1\npkgrel=1\n_commit=@COMMIT@\n")).toEqual({
    missing: "its recipe names no commit yet",
  });
});

test("an engine is published with what it needs, or not at all", () => {
  for (const name of ENGINES) {
    const folder = join(import.meta.dirname, "../../../../packaging/arch", name.slice(5));
    const recipe = readFileSync(join(folder, "PKGBUILD"), "utf8");
    const depends = /^depends=\(([^)]*)\)/m.exec(recipe)?.[1] ?? "";
    expect(depends.match(/yore(-[a-z]+)+/g) ?? []).toEqual(NEEDS[name] ? [NEEDS[name]] : []);
  }
  const said: string[] = [];
  const say = (line: string) => {
    said.push(line);
  };
  const both = ["yore-desktop", "yore-wine", "yore-wine-fex"];
  expect(installable(both, [], say)).toEqual(both);
  expect(installable(["yore-wine"], ["yore-wine-fex"], say)).toEqual(["yore-wine"]);
  expect(said).toEqual([]);
  expect(installable(["yore-desktop", "yore-wine"], [], say)).toEqual(["yore-desktop"]);
  expect(said.join()).toContain("yore-wine, which needs yore-wine-fex");
});

test("of what an engine's build leaves only its one package is taken", () => {
  const from = mkdtempSync(join(work, "e-"));
  const to = mkdtempSync(join(work, "e-"));
  const file = "yore-wine-12.0-1-aarch64.pkg.tar.zst";
  const other = "yore-desktop-9-1-aarch64.pkg.tar.zst";
  const take = () => {
    takePackage(from, file, to);
  };
  writeFileSync(join(from, other), "");
  expect(take).toThrow("was not built");
  symlinkSync(other, join(from, file));
  expect(take).toThrow("was not built");
  rmSync(join(from, file));
  writeFileSync(join(from, file), "");
  take();
  expect(readdirSync(to)).toEqual([file]);
});

/** What makepkg writes, with `lines` after it. */
const pkginfo = (name: string, ...lines: string[]) =>
  [
    "# Generated by makepkg 7.0.0",
    `pkgname = ${name}`,
    `pkgbase = ${name}`,
    "xdata = pkgtype=pkg",
    "pkgver = 2.1rc3-1",
    "pkgdesc = Runs programs: of others, on ARM",
    "size = 12",
    "arch = aarch64",
    "depend = glibc",
    ...lines,
    "",
  ].join("\n");

test("an engine's package says only of itself what is known here", () => {
  const file = join(mkdtempSync(join(work, "says-")), "PKGINFO");
  const passes = (name: string, text: string) => {
    writeFileSync(file, text);
    return (
      spawnSync("bash", [join(import.meta.dirname, "engine-says.sh"), name, file]).status === 0
    );
  };
  const says = (...lines: string[]) => passes("yore-wine", pkginfo("yore-wine", ...lines));
  expect(says()).toBe(true);
  expect(says("conflict = wine", "provides = wine=2.1rc3")).toBe(true);
  // Only Wine stands for another.
  expect(passes("yore-pumpkin", pkginfo("yore-pumpkin"))).toBe(true);
  expect(passes("yore-pumpkin", pkginfo("yore-pumpkin", "conflict = wine"))).toBe(false);
  expect(passes("yore-pumpkin", pkginfo("yore-wine"))).toBe(false);
  for (const line of [
    "replaces = yore-desktop",
    "provides = yore-desktop",
    "conflict = yore-desktop",
    "provides = wine=1 yore-desktop",
    // As pacman and repo-add read them, too.
    "replaces=yore-desktop",
    "replaces\t=\tyore-desktop",
    "\treplaces = yore-desktop",
    " replaces = yore-desktop",
    "replaces  =  yore-desktop",
    "replaces = yore-desktop\r",
    // A variable of repo-add's own.
    "_replaces = yore-desktop",
    "PATH = /tmp",
    // Said twice, the last is the one that counts.
    "pkgname = yore-desktop",
    "pkgname = yore-wine",
    "pkgver = ../../x-1",
    "install = x",
    "backup = etc/passwd",
    "group = base",
    "depend = %REPLACES%",
    "depend",
    "",
  ])
    expect([line, says(line)]).toEqual([line, false]);
  expect(says("depend = glibc\0")).toBe(false);
  expect(passes("yore-wine", "")).toBe(false);
});

test("in the database that is signed no engine speaks for another package", () => {
  const folder = mkdtempSync(join(work, "dbs-"));
  const [db, files] = [join(folder, "yore.db.tar.gz"), join(folder, "yore.files.tar.gz")];
  const desc = (name: string, more = "") =>
    `%FILENAME%\n${name}-1-1-aarch64.pkg.tar.zst\n\n%NAME%\n${name}\n\n%VERSION%\n1-1\n\n${more}`;
  const refusal = (entries: Record<string, string>, listed = entries, after = "") => {
    pack(db, entries);
    const all = Object.entries(listed);
    pack(files, {
      ...listed,
      ...Object.fromEntries(
        all.map(([at]) => [at.replace("desc", "files"), `%FILES%\nusr/\nusr/bin/x\n${after}`]),
      ),
    });
    try {
      checkDatabases([db, files]);
      return "";
    } catch (error) {
      return (error as Error).message;
    }
  };
  const desktop = { "yore-desktop-1-1/desc": desc("yore-desktop", "%PROVIDES%\na\nb\n\n") };
  const wine = (more = "") => ({ ...desktop, "yore-wine-1-1/desc": desc("yore-wine", more) });
  expect(refusal(wine("%CONFLICTS%\nwine\n\n%PROVIDES%\nwine=12.0rc3\n\n"))).toBe("");
  expect(refusal(wine("%REPLACES%\nyore-desktop\n\n"))).toContain("is not to say %REPLACES%");
  expect(refusal(wine("%PROVIDES%\nwine=1\nyore-desktop\n\n"))).toContain("yore-desktop");
  expect(refusal(wine("%NAME%\nyore-desktop\n\n"))).toContain("makes no sense");
  // pacman reads one line of a name, and a title after it is a title.
  const hidden = desc("yore-wine").replace("yore-wine\n\n", "yore-wine\n%REPLACES%\na\n\n");
  expect(refusal({ ...desktop, "x-1-1/desc": hidden })).toContain("makes no sense");
  expect(refusal({ ...desktop, "x-1-1/desc": desc("bash") })).toContain("bash");
  expect(refusal({ ...desktop, "x-1-1/desc": desc("yore-desktop") })).toContain("twice");
  const other = { ...desktop, "yore-wine-1-1/desc": desc("yore-wine", "%REPLACES%\na\n\n") };
  expect(refusal(wine(), other)).not.toBe("");
  expect(refusal(wine(), desktop)).toContain("do not say the same");
  // What stands behind a list of files is read as well.
  const behind = "%FILES%\nusr/\n\n%REPLACES%\nyore-desktop\n\n";
  expect(refusal(wine("%FILES%\nusr/\n\n"))).toContain("%FILES%");
  expect(refusal(wine(behind))).toContain("%FILES%");
  expect(refusal(wine(), wine(behind))).toContain("%FILES%");
  expect(refusal(wine(), wine(), "\n%REPLACES%\nyore-desktop\n")).toContain("%FILES%");
});

test("a build has one package of each name, and nothing else", () => {
  const folder = mkdtempSync(join(work, "p-"));
  const desktop = "yore-desktop-0.1.0.r9.gabc-1-aarch64.pkg.tar.zst";
  writeFileSync(join(folder, desktop), "");
  expect(() => packagesIn(folder)).toThrow("is to have");
  writeFileSync(join(folder, "yore-repository-1-2-aarch64.pkg.tar.gz"), "");
  expect(packagesIn(folder)).toEqual([
    { name: "yore-desktop", version: "0.1.0.r9.gabc-1", file: desktop },
    {
      name: "yore-repository",
      version: "1-2",
      file: "yore-repository-1-2-aarch64.pkg.tar.gz",
    },
  ]);
  for (const more of [
    "glibc-9-1-aarch64.pkg.tar.zst",
    "yore-other-9-1-aarch64.pkg.tar.zst",
    "yore-desktop-2-1-aarch64.pkg.tar.zst",
  ]) {
    writeFileSync(join(folder, more), "");
    expect(() => packagesIn(folder)).toThrow("is to have");
    rmSync(join(folder, more));
  }
  for (const engine of ["yore-wine-12.0-1", "yore-wine-fex-2612.1-1"])
    writeFileSync(join(folder, `${engine}-aarch64.pkg.tar.zst`), "");
  expect(packagesIn(folder).map(({ name, version }) => `${name} ${version}`)).toEqual([
    "yore-desktop 0.1.0.r9.gabc-1",
    "yore-repository 1-2",
    "yore-wine 12.0-1",
    "yore-wine-fex 2612.1-1",
  ]);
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
const home = join(work, "g");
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

/** A folder with these versions of yore-desktop and yore-repository. */
function built(desktop: string, keys = "1-1", keyring = "yore.gpg"): string {
  const to = mkdtempSync(join(folder, "b-"));
  writeFileSync(join(to, `yore-desktop-${desktop}-aarch64.pkg.tar.zst`), desktop);
  pack(join(to, `yore-repository-${keys}-aarch64.pkg.tar.gz`), {
    [KEYRING]: readFileSync(join(work, keyring)),
  });
  return to;
}

/** What add-packages.sh has repo-add do, as far as it matters here. */
const adding = (packages: string): Publishing["add"] => {
  return (files, folder) => {
    const db = join(folder, "yore.db.tar.gz");
    const entries = new Map(
      (existsSync(db) ? entriesOf(db) : []).map((entry) => [entry.name, entry]),
    );
    for (const file of files) {
      const [, name = "", version = ""] = /^([a-z-]+)-(\d.*)-aarch64/.exec(file) ?? [];
      const path = join(packages, file);
      if ((entries.get(name)?.version ?? "") > version) continue;
      const size = readFileSync(path).length;
      entries.set(name, { name, version, file, size, sha256: digestOf(path) });
    }
    const descs = [...entries.values()].map((entry) => [
      `${entry.name}-${entry.version}/desc`,
      `%FILENAME%\n${entry.file}\n\n%NAME%\n${entry.name}\n\n%VERSION%\n${entry.version}\n\n%CSIZE%\n${String(entry.size)}\n\n%SHA256SUM%\n${entry.sha256}\n\n`,
    ]);
    pack(db, Object.fromEntries(descs) as Record<string, string>);
    copyFileSync(db, join(folder, "yore.files.tar.gz"));
  };
};

function publishing(packages: string, options: Partial<Publishing> = {}) {
  const said: string[] = [];
  const uploaded: string[] = [];
  const all: Publishing = {
    packages,
    add: adding(packages),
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
const servedRelease = () => releaseOf(readFileSync(join(www, "yore.db")));

signing("a first release, and the next with the other key", async () => {
  const one = publishing(built("1-1"), { firstRelease: true });
  await one.run();
  expect(one.uploaded.at(-1)).toBe("yore.db");
  expect(one.uploaded).toContain("yore-desktop-1-1-aarch64.pkg.tar.zst.sig");
  expect(readdirSync(join(folder, "state"))).toEqual(["signed.json"]);

  const two = publishing(built("2-1"), { key: second });
  await two.run();
  expect(two.uploaded).not.toContain("yore-repository-1-1-aarch64.pkg.tar.gz");
  expect(two.said).toContain("\nyore-desktop 1-1 -> 2-1");
  expect(servedRelease()).toBe(2);
  const file = "yore-desktop-2-1-aarch64.pkg.tar.zst";
  const [desktop, keys] = entriesOf(join(www, "yore.db"));
  expect(desktop).toEqual({
    name: "yore-desktop",
    version: "2-1",
    file,
    size: 3,
    sha256: digestOf(join(www, file)),
  });
  expect(keys?.version).toBe("1-1");
});

/** `folder`, with an engine beside what is in it. */
function withEngine(folder: string, name: string, version: string): string {
  writeFileSync(join(folder, `${name}-${version}-aarch64.pkg.tar.zst`), `${name} ${version}`);
  return folder;
}

signing("an engine is published once for each of its versions", async () => {
  await publishing(withEngine(built("1-1"), "yore-pumpkin", "2026.12-1"), {
    firstRelease: true,
  }).run();
  const { all } = publishing("");
  const versions = { "yore-desktop": "2-1", "yore-repository": "1-1" };
  expect(await lookAhead(all, { ...versions, "yore-pumpkin": "2026.12-1" })).toEqual([
    "yore-desktop",
  ]);
  expect(await lookAhead(all, { ...versions, "yore-pumpkin": "2026.12-2" })).toEqual([
    "yore-desktop",
    "yore-pumpkin",
  ]);
  // Without it, the one that is served stays.
  const one = publishing(built("2-1"));
  await one.run();
  expect(one.uploaded.filter((name) => name.includes("pumpkin"))).toEqual([]);
  const engine = () =>
    entriesOf(join(www, "yore.db")).find(({ name }) => name === "yore-pumpkin")?.version;
  expect(engine()).toBe("2026.12-1");

  // Over a database that may be a stranger's it is left out, until it is another.
  gpg("--yes", "--local-user", `${first}!`, "--detach-sign", join(work, "yore.asc"));
  copyFileSync(join(work, "yore.asc.sig"), join(www, "yore.db.sig"));
  const accepting = { acceptServed: digestOf(join(www, "yore.db")) };
  const again = withEngine(built("3-1", "1-2"), "yore-pumpkin", "2026.12-1");
  const over = publishing(again, accepting);
  await over.run();
  expect(over.said.join("\n")).toContain("built again: yore-pumpkin");
  expect(engine()).toBeUndefined();
  await publishing(withEngine(built("4-1", "1-2"), "yore-pumpkin", "2026.12-2")).run();
  expect(engine()).toBe("2026.12-2");
});

signing("without its number nothing is signed", async () => {
  const one = publishing(built("1-1"), {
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
    await publishing(built("1-1"), { firstRelease: true }).run();
    const old = new Map(readdirSync(www).map((name) => [name, readFileSync(join(www, name))]));
    await publishing(built("2-1")).run();
    for (const [name, content] of old) writeFileSync(join(www, name), content);

    const next = built("3-1");
    const refused = publishing(next).run();
    expect(await refusal(refused)).toContain("Release 2 was the last");
    const digest = await refused.catch(
      (error: unknown) => /accept-served (\w+)/.exec(String(error))?.[1],
    );
    await publishing(next, { acceptServed: String(digest) }).run();
    // Not a second release 2.
    expect(servedRelease()).toBe(3);
  },
);

signing("another computer has to be told what is served", async () => {
  await publishing(built("1-1"), { firstRelease: true }).run();
  const elsewhere = { state: join(folder, "elsewhere") };
  expect(await refusal(publishing(built("2-1"), elsewhere).run())).toContain(
    "Nothing was published",
  );
});

signing("a repository that is gone is no first release", async () => {
  await publishing(built("1-1"), { firstRelease: true }).run();
  expect(await refusal(publishing(built("2-1"), { firstRelease: true }).run())).toContain(
    "no first release",
  );
  rmSync(join(www, "yore.db"));
  expect(await refusal(publishing(built("2-1"), { firstRelease: true }).run())).toContain(
    "Nothing is served, and release 1",
  );
});

signing("a database that is not signed by us, or not whole, is refused", async () => {
  await publishing(built("1-1"), { firstRelease: true }).run();
  const db = join(www, "yore.db");
  writeFileSync(db, numbered(readFileSync(db), 9));
  expect(await refusal(publishing(built("2-1")).run())).toContain("not signed with a key of ours");
});

signing("an upload that broke off goes on", async () => {
  await publishing(built("1-1"), { firstRelease: true }).run();
  const { all } = publishing("");
  const broken = publishing(built("2-1"), {
    put(file, name, digest) {
      if (name === "yore.db") throw new Error("the line is dead");
      all.put(file, name, digest);
    },
  });
  expect(await refusal(broken.run())).toContain("the line is dead");
  // Its signature is of another now: nobody else can go on.
  expect(await refusal(publishing(built("3-1")).run())).toContain("--finish");
  await finish(all);
  expect(servedRelease()).toBe(2);
  expect(await refusal(finish(all))).toContain("No upload");
  await publishing(built("3-1")).run();
  expect(servedRelease()).toBe(3);
});

/** What docs/linux-packages.md has one do when the first subkey is to be used no
 *  more: revokes it, adds a third, and brings the second alone to a new GnuPG. */
function withoutFirst(): { publicKey: string; mac: string } {
  const drawer = join(work, "d");
  const mac = join(work, "m");
  const publicKey = join(work, "without.asc");
  if (existsSync(mac)) return { publicKey, mac };
  const at = (folder: string, args: readonly string[], input = "") => {
    const options = ["--homedir", folder, "--yes", "--pinentry-mode", "loopback", "--passphrase"];
    const ran = spawnSync("gpg", [...options, "", ...args], { input });
    if (ran.status !== 0) throw new Error(ran.stderr.toString());
  };
  for (const args of [
    [home, drawer],
    [mac, ""],
  ])
    if (args[1]) spawnSync("cp", ["-R", ...args]);
    else mkdirSync(args[0] ?? "", { mode: 0o700 });
  const answers = "key 1\nrevkey\ny\n1\n\ny\nsave\n";
  at(drawer, ["--no-tty", "--command-fd", "0", "--edit-key", "Test Key"], answers);
  const [primary] = readKeys(gpg("--list-keys", "--with-colons"));
  const more = ["--quick-add-key", primary?.fingerprint ?? "", "ed25519", "sign", "never"];
  at(drawer, ["--batch", ...more]);
  at(drawer, ["--batch", "--output", publicKey, "--armor", "--export"]);
  at(drawer, ["--batch", "--output", join(work, "without.gpg"), "--export"]);
  const secret = join(work, "second.key");
  at(drawer, ["--batch", "--output", secret, "--armor", "--export-secret-subkeys", `${second}!`]);
  at(mac, ["--batch", "--import", secret]);
  for (const each of [drawer, mac]) spawnSync("gpgconf", ["--homedir", each, "--kill", "all"]);
  return { publicKey, mac };
}
/** Does `then` with the GnuPG in `folder`. */
async function on(folder: string, then: () => Promise<void>): Promise<void> {
  process.env["GNUPGHOME"] = folder;
  try {
    await then();
  } finally {
    process.env["GNUPGHOME"] = home;
    spawnSync("gpgconf", ["--homedir", folder, "--kill", "all"]);
  }
}
const digestIn = (said: string) => /--accept-served (\w+)/.exec(said)?.[1] ?? "";

signing("a lost Mac: another one goes on over what a revoked key signed", async () => {
  await publishing(built("1-1"), { firstRelease: true }).run();
  const { publicKey, mac } = withoutFirst();
  await on(mac, async () => {
    const options = { state: join(folder, "new"), publicKey, key: second };
    const next = built("2-1", "1-2", "without.gpg");
    const said = await refusal(publishing(next, options).run());
    expect(said).toContain(`signed with ${first}, which has been revoked`);
    expect(digestIn(said)).toBe(digestOf(join(www, "yore.db")));
    const other = { ...options, acceptServed: "00" };
    expect(await refusal(publishing(next, other).run())).toContain("has been revoked");
    // Only forwards, and no name twice.
    const accepting = { ...options, acceptServed: digestIn(said) };
    const old = built("0-1", "1-2", "without.gpg");
    expect(await refusal(publishing(old, accepting).run())).toContain("older than what is served");
    const same = built("2-1", "1-1", "without.gpg");
    expect(await refusal(publishing(same, accepting).run())).toContain("needs a higher version");
    const one = publishing(next, accepting);
    await one.run();
    expect(one.said.join("\n")).toContain("ACCEPTED, THOUGH yore.db, as it is served, is signed");
    expect(servedRelease()).toBe(2);
    // From then on without a word.
    await publishing(built("3-1", "1-2", "without.gpg"), options).run();
    expect(servedRelease()).toBe(3);
  });
});

signing("a leaked key: nothing that its thief served is taken over", async () => {
  await publishing(built("1-1"), { firstRelease: true }).run();
  const { publicKey, mac } = withoutFirst();
  // The thief has the first key, and adds a package of another name.
  const thief = mkdtempSync(join(folder, "t-"));
  writeFileSync(join(thief, "glibc-9-1-aarch64.pkg.tar.zst"), "evil");
  for (const name of ["yore.db", "yore.files"])
    copyFileSync(join(www, name), join(thief, `${name}.tar.gz`));
  adding(thief)(["glibc-9-1-aarch64.pkg.tar.zst"], thief);
  const serve = (content: Buffer, key: string) => {
    for (const name of ["yore.db", "yore.files"]) {
      const file = join(www, name);
      writeFileSync(file, content);
      gpg("--yes", "--local-user", `${key}!`, "--output", `${file}.sig`, "--detach-sign", file);
    }
  };
  const theirs = numbered(readFileSync(join(thief, "yore.db.tar.gz")), 7);
  serve(theirs, first);
  // Also before it is revoked.
  expect(await refusal(publishing(built("2-1")).run())).toContain("has packages that are not ours");

  await on(mac, async () => {
    const options = { publicKey, key: second };
    const next = built("2-1", "1-2", "without.gpg");
    const said = await refusal(publishing(next, options).run());
    expect(said).toContain("has been revoked");
    const broken = publishing(next, {
      ...options,
      acceptServed: digestIn(said),
      put() {
        throw new Error("the line is dead");
      },
    });
    expect(await refusal(broken.run())).toContain("the line is dead");
    // It is not taken for ours because it was accepted once.
    expect(await refusal(publishing(next, options).run())).toContain("has been revoked");
    await finish(publishing("", options).all);
    expect(servedRelease()).toBe(8);
    expect(
      entriesOf(join(www, "yore.db"))
        .map(({ name }) => name)
        .sort(),
    ).toEqual(["yore-desktop", "yore-repository"]);

    // Neither signed nor a database.
    writeFileSync(join(www, "yore.db"), "junk");
    const junk = built("3-1", "1-3", "without.gpg");
    const unsigned = await refusal(publishing(junk, options).run());
    expect(unsigned).toContain("is not signed with a key of ours");
    const last = publishing(junk, { ...options, acceptServed: digestIn(unsigned) });
    await last.run();
    expect(last.said.join("\n")).toContain("No version can be read in it");
    expect(servedRelease()).toBe(9);
  });
});

signing("what changes while the question stands there is not published", async () => {
  await publishing(built("1-1"), { firstRelease: true }).run();
  const yes = (question: string) => /\((\d+)\)/.exec(question)?.[1] ?? "";
  const next = built("2-1");
  const changed = publishing(next, {
    ask(question) {
      writeFileSync(join(next, "yore-desktop-2-1-aarch64.pkg.tar.zst"), "other");
      return Promise.resolve(yes(question));
    },
  });
  expect(await refusal(changed.run())).toContain("not the one that was shown");
  expect(changed.uploaded).toEqual([]);
  const slow = publishing(built("3-1"), {
    state: join(folder, "elsewhere"),
    acceptServed: digestOf(join(www, "yore.db")),
    async ask(question) {
      await publishing(built("4-1")).run();
      return yes(question);
    },
  });
  expect(await refusal(slow.run())).toContain("has changed meanwhile");
  expect(slow.uploaded).toEqual([]);

  // The same for an upload that goes on days later.
  const dead = {
    put() {
      throw new Error("the line is dead");
    },
  };
  const broken = publishing(built("5-1"), dead);
  expect(await refusal(broken.run())).toContain("the line is dead");
  const { all } = publishing("");
  const signed = join(folder, "state/release/yore-desktop-5-1-aarch64.pkg.tar.zst");
  const right = readFileSync(signed);
  writeFileSync(signed, "other");
  expect(await refusal(finish(all))).toContain("not the one that was shown");
  writeFileSync(signed, right);
  const newer = { state: join(folder, "new"), acceptServed: digestOf(join(www, "yore.db")) };
  await publishing(built("6-1"), newer).run();
  expect(await refusal(finish(all))).toContain("has changed meanwhile");
  expect(entriesOf(join(www, "yore.db"))[0]?.version).toBe("6-1");
});

// How a run that goes on is told from one that was broken off.
const listed = spawnSync("ps", ["-p", String(process.pid)]).status === 0;

test.skipIf(!listed)("one run at a time", async () => {
  const state = join(folder, "state");
  let runs = 0;
  await alone(state, async () => {
    runs++;
    expect(await refusal(alone(state, () => Promise.resolve()))).toContain("publishing already");
  });
  // One that was broken off leaves its lock.
  writeFileSync(join(state, "lock"), String(spawnSync("true").pid));
  await alone(state, () => {
    runs++;
    return Promise.resolve();
  });
  expect(runs).toBe(2);
  expect(readdirSync(state)).toEqual([]);
});

signing("an older version, the same one, or other keys are not published", async () => {
  await publishing(built("2-1"), { firstRelease: true }).run();
  expect(await refusal(publishing(built("1-1")).run())).toContain("older than what is served");
  expect(await refusal(publishing(built("2-1")).run())).toContain("No package is new");
  // The same, and a key that is not here, before anything is built.
  const { all } = publishing("");
  const look = (version: string, more = {}) =>
    refusal(lookAhead({ ...all, ...more }, { "yore-desktop": version, "yore-repository": "1-1" }));
  expect(await look("2-1")).toContain("No package is new");
  expect(await look("1-1")).toContain("older than what is served");
  expect(await look("3-1", { key: "00" })).toContain("no secret key 00");
  expect(await look("3-1")).toBe("");
  const [primary = ""] = readKeys(gpg("--list-keys", "--with-colons")).map(
    ({ fingerprint }) => fingerprint,
  );
  gpg("--quick-add-key", primary, "ed25519", "sign", "never");
  writeFileSync(join(work, "three.asc"), gpg("--armor", "--export"));
  gpg("--output", join(work, "three.gpg"), "--export");
  const publicKey = join(work, "three.asc");
  expect(await refusal(publishing(built("3-1", "1-2"), { publicKey }).run())).toContain(
    "are not those of",
  );
  expect(
    await refusal(publishing(built("3-1", "1-1", "three.gpg"), { publicKey }).run()),
  ).toContain("needs a higher pkgrel");
  const third = readKeys(gpg("--list-keys", "--with-colons")).at(-1)?.fingerprint;
  const next = built("3-1", "1-2", "three.gpg");
  expect(await refusal(publishing(next, { publicKey, key: third }).run())).toContain(
    "Computers do not know",
  );
  await publishing(next, { publicKey }).run();
  await publishing(built("4-1", "1-2", "three.gpg"), { publicKey, key: third }).run();
  expect(servedRelease()).toBe(3);
});

signing("a key that computers do not know signs nothing", async () => {
  await publishing(built("1-1"), { firstRelease: true }).run();
  expect(await refusal(publishing(built("2-1"), { key: "00".repeat(20) }).run())).toContain(
    "GnuPG here has no secret key",
  );
  expect(await refusal(publishing(built("2-1"), { key: undefined }).run())).toContain(
    "Say which one",
  );
});
