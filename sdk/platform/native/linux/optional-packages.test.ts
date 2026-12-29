import { expect, test } from "bun:test";
import { isBefore, isOutdated, planOf } from "./optional-packages.ts";
import { hasOutdated } from "./pacman.ts";

test("what an installation takes is all pacman would bring", () => {
  const out = "sdl12-compat 1.2.78-1 78000\ndosbox 0.74.3-4 900000\n";
  expect(planOf({ status: 0, out, err: "" }, "")).toEqual({
    state: "ready",
    packages: [
      { name: "dosbox", version: "0.74.3-4", from: null, size: 900000 },
      { name: "sdl12-compat", version: "1.2.78-1", from: null, size: 78000 },
    ],
  });
});

test("nothing is installed beside what is out of date", () => {
  const plan = (outdated: string) =>
    planOf({ status: 0, out: "dosbox 1-1 9\n", err: "" }, outdated);
  expect(plan("mesa 1-1 -> 2-1\n").state).toBe("with-update");
  // The user keeps that one as it is.
  expect(plan("linux 1-1 -> 2-1 [ignored]\n").state).toBe("ready");
  expect(hasOutdated("")).toBe(false);
});

test("a package these repositories lack is told from databases that were never fetched", () => {
  const err = "error: target not found: dosbox\n";
  expect(planOf({ status: 1, out: "", err }, "")).toEqual({
    state: "unavailable",
    names: ["dosbox"],
  });
  const never = "warning: database file for 'extra' does not exist (use '-Sy' to download)\n";
  expect(planOf({ status: 1, out: "", err: never + err }, "").state).toBe("with-update");
});

test("a version the servers no longer have asks for an update", () => {
  expect(isOutdated("failed retrieving file 'dosbox-0.74.3-4-aarch64.pkg.tar.xz' from a")).toBe(
    true,
  );
  expect(isOutdated("not enough free disk space")).toBe(false);
});

test("a version is told from an earlier one", () => {
  expect(isBefore("bubblewrap 0.10.0\n", "0.11.0")).toBe(true);
  expect(isBefore("bubblewrap 0.11.0\n", "0.11.0")).toBe(false);
  expect(isBefore("bubblewrap 0.13\n", "0.11.0")).toBe(false);
  expect(isBefore("bubblewrap 1.0.0\n", "0.11.0")).toBe(false);
  expect(isBefore("", "0.11.0")).toBe(true);
});
