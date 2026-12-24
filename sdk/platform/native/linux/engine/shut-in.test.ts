// What an engine that is shut in can still do, on the kernel this runs on and
// as on one with less of Landlock. Only a Linux with a C compiler can tell.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** What it may do in any case. */
const ALWAYS = ["own-limit", "start-thread", "abort"];
const here = process.platform === "linux" && !!Bun.which("cc");
const source = (name: string) => fileURLToPath(new URL(name, import.meta.url));

describe.skipIf(!here)("an engine that is shut in", () => {
  let folder = "";
  const program = (abi?: number) =>
    join(folder, `check-${abi === undefined ? "own" : String(abi)}`);
  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), "shut-in-"));
    for (const abi of [undefined, 0, 2])
      expect(
        spawnSync(
          "cc",
          [
            "-std=gnu17",
            "-D_GNU_SOURCE",
            "-Wall",
            "-Wextra",
            "-Werror",
            "-o",
            program(abi),
            ...(abi === undefined ? [] : [`-DSHUT_IN_TEST_ABI=${String(abi)}`]),
            source("engine.c"),
            source("shut-in-check.c"),
          ],
          { encoding: "utf8" },
        ).stderr,
      ).toBe("");
  });
  afterAll(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  /** Runs it in folders of its own; answers what it could do, and what it said
   *  as it gave up. */
  function check(uses: { read?: boolean; write?: boolean; threads?: boolean }, abi?: number) {
    const home = mkdtempSync(join(folder, "home-"));
    const at = (name: string) => join(home, name);
    mkdirSync(at("read"));
    mkdirSync(at("write"));
    writeFileSync(at("read/file"), "kept");
    writeFileSync(at("elsewhere"), "kept");
    const { stdout, stderr } = spawnSync(
      program(abi),
      [
        uses.read ? at("read") : "-",
        uses.write ? at("write") : "-",
        at("elsewhere"),
        String(process.pid),
        ...(uses.threads ? ["threads"] : []),
      ],
      { input: "", encoding: "utf8" },
    );
    expect(readFileSync(at("elsewhere"), "utf8")).toBe("kept");
    expect(readFileSync(at("read/file"), "utf8")).toBe("kept");
    const could = stderr
      .split("\n")
      .filter((line) => line.endsWith(" 1"))
      .map((line) => line.slice(0, -2));
    return { could, ran: stderr.includes("run 0"), said: stdout };
  }

  test("reads the folder it is given and changes nothing in it", () => {
    expect(check({ read: true })).toMatchObject({ could: ["read", ...ALWAYS], ran: true });
  });
  test("has no file when it is given none", () => {
    expect(check({})).toMatchObject({ could: ALWAYS, ran: true });
  });
  test("has a folder of its own, and none of the others", () => {
    expect(check({ read: true, write: true })).toMatchObject({
      could: ["read", "make", "rename", "remove", ...ALWAYS],
      ran: true,
    });
  });

  test("does not start with a folder of its own where Landlock is missing or too old", () => {
    for (const abi of [0, 2]) {
      const { could, ran, said } = check({ read: true, write: true }, abi);
      expect(could).toEqual([]);
      expect(ran).toBe(false);
      expect(said).toContain("Landlock");
    }
  });
  test("goes without files where there is no Landlock", () => {
    expect(check({ read: true }, 0)).toMatchObject({ could: ALWAYS, ran: true });
  });
  test("shuts in the threads that run already, or opens nothing", () => {
    for (const abi of [undefined, 2]) {
      const { could, ran } = check({ read: true, threads: true }, abi);
      expect(could.filter((what) => what !== "read")).toEqual(ALWAYS);
      expect(ran).toBe(true);
    }
    expect(check({ read: true, write: true, threads: true }, 2).ran).toBe(false);
  });
  test("empties no file where Landlock does not say who may", () => {
    expect(check({ read: true }, 2)).toMatchObject({ could: ["read", ...ALWAYS], ran: true });
  });
});
