import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  dropPackage,
  earlierAddress,
  hasPackage,
  hasSigned,
  installedVersion,
  keepAfterUpdate,
  keepOnly,
  keepPackage,
  offeredPackage,
  packageVersion,
  passedOver,
  previousPackage,
  setPassedOver,
  setReplaced,
} from "./kept-packages.ts";

let root = "";
let cache = "";
let kept = "";
/** (`vercmp` is pacman's: these versions compare as numbers do.) */
const newer = (a: string, b: string) => parseFloat(a) > parseFloat(b);
const file = (version: string) => `yore-desktop-${version}-aarch64.pkg.tar.zst`;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "yore-kept-packages-"));
  cache = join(root, "cache");
  kept = join(root, "kept");
  mkdirSync(cache);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

test("only a package file of Yore's own has a version", () => {
  expect(packageVersion(file("0.1.0.r3869.g29414fd-1"))).toBe("0.1.0.r3869.g29414fd-1");
  expect(packageVersion("yore-desktop-1:2-1-any.pkg.tar.xz")).toBe("1:2-1");
  expect(packageVersion("yore-desktop-1-1-any.pkg.tar.xz.sig")).toBeNull();
  expect(packageVersion("yore-desktop-extras-1-1-any.pkg.tar.xz")).toBeNull();
  expect(packageVersion("mesa-1-1-any.pkg.tar.xz")).toBeNull();
});

test("the installed version is what pacman's database says", () => {
  expect(installedVersion(root)).toBeNull();
  mkdirSync(join(root, "local", "yore-desktop-extras-9-9"), { recursive: true });
  expect(installedVersion(root)).toBeNull();
  mkdirSync(join(root, "local", "yore-desktop-0.1.0.r1.gabc-1"));
  expect(installedVersion(root)).toBe("0.1.0.r1.gabc-1");
});

test("the way back outlives pacman's cache, and takes no room of its own", () => {
  writeFileSync(join(cache, file("1-1")), "one");
  writeFileSync(join(cache, `${file("1-1")}.sig`), "signature");
  expect(keepPackage("1-1", [cache], kept)).toBe(true);
  expect(statSync(join(kept, file("1-1"))).nlink).toBe(2);
  rmSync(cache, { recursive: true });
  expect(previousPackage("2-1", kept, newer)).toEqual({
    version: "1-1",
    file: join(kept, file("1-1")),
  });
  expect(readdirSync(kept).sort()).toEqual([file("1-1"), `${file("1-1")}.sig`]);
  // It is no way back from itself.
  expect(previousPackage("1-1", kept, newer)).toBeNull();
  expect(keepPackage("2-1", [cache], kept)).toBe(false);
});

test("an earlier version is where the newest one is, under its own name", () => {
  const server = "https://packages.example/aarch64/";
  const offered = offeredPackage(
    `yore-desktop-extras 9-1 ${server}x\nyore-desktop 3-1 ${server}${file("3-1")}\n`,
  );
  expect(offered).toEqual({ version: "3-1", address: server + file("3-1") });
  expect(offeredPackage("error: target not found: yore-desktop\n")).toBeNull();
  expect(offered && earlierAddress("0.1.0.r1.gabc-1", offered)).toBe(
    server + file("0.1.0.r1.gabc-1"),
  );
  // Of a file by another name nothing is known.
  expect(earlierAddress("1-1", { version: "3-1", address: `${server}newest` })).toBeNull();
});

test("a download that broke off is not kept, nor in the way of what is", () => {
  mkdirSync(join(kept, ".again"), { recursive: true });
  writeFileSync(join(kept, ".again", file("1-1")), "half");
  expect(hasPackage("1-1", [kept, cache])).toBe(false);
  writeFileSync(join(cache, file("1-1")), "one");
  expect(hasPackage("1-1", [kept, cache])).toBe(true);
  keepPackage("1-1", [cache], kept);
  keepOnly(["1-1"], kept);
  expect(readdirSync(kept)).toEqual([file("1-1")]);
});

test("a version that is not kept leaves the newest one before it to go back to", () => {
  for (const version of ["1-1", "3-1", "2-1"]) {
    writeFileSync(join(cache, file(version)), version);
    keepPackage(version, [cache], kept);
  }
  setReplaced("1-1", kept);
  // 4-1 was installed from a file, and 5-1 takes its place.
  const offered = previousPackage("4-1", kept, newer, "4-1")?.version;
  expect(offered).toBe("3-1");
  setReplaced("4-1", kept);
  keepAfterUpdate("4-1", "5-1", kept, newer);
  expect(previousPackage("5-1", kept, newer)?.version).toBe("3-1");
  // The next update has a better one, and tidies up.
  for (const version of ["5-1", "6-1"]) {
    writeFileSync(join(cache, file(version)), version);
    keepPackage(version, [cache], kept);
  }
  setReplaced("5-1", kept);
  keepAfterUpdate("5-1", "6-1", kept, newer);
  expect(readdirSync(kept).sort()).toEqual(["replaced", file("5-1"), file("6-1")]);
});

test("one that is downloaded again counts with its signature, and by what is in it", () => {
  const holds = (text: string) => () => text;
  writeFileSync(join(cache, file("1-1")), "one");
  expect(hasSigned("1-1", cache, holds("yore-desktop 1-1"))).toBe(false);
  writeFileSync(join(cache, `${file("1-1")}.sig`), "signature");
  expect(hasSigned("1-1", cache, holds("yore-desktop 1-1"))).toBe(true);
  expect(hasSigned("2-1", cache, holds("yore-desktop 2-1"))).toBe(false);
  // Another one by its name.
  expect(hasSigned("1-1", cache, holds("yore-desktop 0-9"))).toBe(false);
  expect(hasSigned("1-1", cache, holds(""))).toBe(false);
});

test("one that was gone back from by hand is no way back from a newer one", () => {
  for (const version of ["1-1", "3-1"]) {
    writeFileSync(join(cache, file(version)), version);
    writeFileSync(join(cache, `${file(version)}.sig`), "signature");
    keepPackage(version, [cache], kept);
  }
  // From 3-1 to 2-1, of which there is no package, and then to 4-1.
  expect(passedOver("2-1", kept, newer)).toBe("3-1");
  dropPackage("3-1", kept);
  expect(previousPackage("4-1", kept, newer)?.version).toBe("1-1");
  expect(readdirSync(kept).sort()).toEqual([file("1-1"), `${file("1-1")}.sig`]);
});

test("a package with no signature is kept without one", () => {
  writeFileSync(join(cache, file("1-1")), "one");
  expect(keepPackage("1-1", [cache], kept)).toBe(true);
  expect(readdirSync(kept)).toEqual([file("1-1")]);
});

test("what was gone back from is no way back, and older packages go", () => {
  for (const version of ["1-1", "2-1", "3-1"]) {
    writeFileSync(join(cache, file(version)), version);
    keepPackage(version, [cache], kept);
  }
  keepOnly(["2-1", "3-1"], kept);
  expect(readdirSync(kept).sort()).toEqual([file("2-1"), file("3-1")]);
  setPassedOver("3-1", kept);
  expect(passedOver("2-1", kept, newer)).toBe("3-1");
  expect(previousPackage("2-1", kept, newer)).toBeNull();
  keepOnly(["2-1"], kept);
  expect(passedOver("2-1", kept, newer)).toBe("3-1");
  // Installed all the same, it is not left out any more.
  expect(passedOver("3-1", kept, newer)).toBeNull();
  setPassedOver(null, kept);
  expect(passedOver("2-1", kept, newer)).toBeNull();
});

test("a version gone back from by hand is left out too", () => {
  for (const version of ["1-1", "2-1"]) {
    writeFileSync(join(cache, file(version)), version);
    keepPackage(version, [cache], kept);
  }
  setReplaced("1-1", kept);
  expect(passedOver("2-1", kept, newer)).toBeNull();
  // `pacman -U` of the kept one, in a terminal.
  expect(passedOver("1-1", kept, newer)).toBe("2-1");
  expect(previousPackage("1-1", kept, newer)).toBeNull();
  // One installed over both, by whomever.
  expect(passedOver("3-1", kept, newer)).toBeNull();
  expect(passedOver(null, kept, newer)).toBeNull();
});

test("the way back is the version the last update replaced, whatever else was left there", () => {
  for (const version of ["1-1", "3-1", "9-1"]) {
    writeFileSync(join(cache, file(version)), version);
    keepPackage(version, [cache], kept);
  }
  setReplaced("3-1", kept);
  expect(previousPackage("10-1", kept, newer)?.version).toBe("3-1");
  // An update that brought no new Yore replaced nothing.
  keepOnly(["1-1", "3-1"], kept);
  expect(previousPackage("3-1", kept, newer)?.version).toBe("1-1");
});
