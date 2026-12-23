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
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  entriesOf,
  finish,
  lookAhead,
  numbered,
  packagesIn,
  publish,
  readKeys,
  releaseOf,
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
  for (const more of ["glibc-9-1-aarch64.pkg.tar.zst", "yore-desktop-2-1-aarch64.pkg.tar.zst"]) {
    writeFileSync(join(folder, more), "");
    expect(() => packagesIn(folder)).toThrow("is to have");
    rmSync(join(folder, more));
  }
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

signing("an older version, the same one, or other keys are not published", async () => {
  await publishing(built("2-1"), { firstRelease: true }).run();
  expect(await refusal(publishing(built("1-1")).run())).toContain("older than what is served");
  expect(await refusal(publishing(built("2-1")).run())).toContain("No package is new");
  // The same, and a key that is not here, before anything is built.
  const { all } = publishing("");
  expect(await refusal(lookAhead(all, "2"))).toContain("No package is new");
  expect(await refusal(lookAhead({ ...all, key: "00" }, "3"))).toContain("no secret key 00");
  expect(await refusal(lookAhead(all, "3"))).toBe("");
  const [primary = ""] = readKeys(gpg("--list-keys", "--with-colons")).map(
    ({ fingerprint }) => fingerprint,
  );
  gpg("--quick-add-key", primary, "ed25519", "sign", "never");
  writeFileSync(join(work, "three.asc"), gpg("--armor", "--export"));
  gpg("--output", join(work, "three.gpg"), "--export");
  const publicKey = join(work, "three.asc");
  expect(await refusal(publishing(built("3-1"), { publicKey }).run())).toContain(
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
