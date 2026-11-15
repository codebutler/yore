import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SCRIPTC_REF, ensureScriptc } from "./toolchain.mjs";

const DARWIN_ARM64 = { platform: "darwin", arch: "arm64" };
const OTHER_REF = "0000000000000000000000000000000000000000";

async function scratch() {
  return mkdtemp(join(tmpdir(), "yore-scriptc-toolchain-"));
}

// A stand-in for the processes a real build spawns. It records each command
// and leaves behind the files the real one would, so ensureScriptc's own
// checks run against them.
/** @param {{cliVersion?:string,helperVersion?:string,node?:string,helperFailure?:boolean,missingHelper?:boolean}} [options] */
function fakeRun({
  cliVersion = "0.4.7",
  helperVersion = cliVersion,
  node = "v24.4.0",
  helperFailure = false,
  missingHelper = false,
} = {}) {
  /** @type {string[]} */
  const calls = [];
  /** @type {NonNullable<Parameters<import("./toolchain.mjs").Run>[2]>[]} */
  const helperBuilds = [];
  /** @type {import("./toolchain.mjs").Run} */
  async function run(command, args, options = {}) {
    calls.push([command, ...args].join(" "));
    if (command === "node" && args[0] === "--version") return node;
    if (command === "git" && args[0] === "init") {
      const checkout = args[args.length - 1];
      await mkdir(join(checkout, "packages/cli/dist"), { recursive: true });
      await mkdir(join(checkout, "packages/llvm-darwin-arm64"), { recursive: true });
      await writeFile(
        join(checkout, "packages/cli/package.json"),
        JSON.stringify({ name: "scriptc", version: cliVersion }),
      );
      await writeFile(join(checkout, "packages/cli/dist/main.js"), "");
      await writeFile(
        join(checkout, "packages/llvm-darwin-arm64/package.json"),
        JSON.stringify({ name: "@scriptc/llvm-darwin-arm64", version: helperVersion }),
      );
    }
    if (
      command === "node" &&
      args[0] === "scripts/build.mjs" &&
      options.cwd?.endsWith("packages/llvm-darwin-arm64")
    ) {
      helperBuilds.push(options);
      if (helperFailure) throw new Error("source helper build failed");
      if (!missingHelper) {
        await mkdir(join(options.cwd, "bin"), { recursive: true });
        await writeFile(join(options.cwd, "bin/scriptc-llvm-codegen"), "");
      }
    }
    if (command === "git" && args.includes("rev-parse")) return SCRIPTC_REF;
    if (command === "brew") return "/opt/homebrew/opt/llvm@22";
    return "";
  }
  return { run, calls, helperBuilds };
}

describe("ensureScriptc", () => {
  test("SCRIPTC_REF is a full commit", () => {
    expect(SCRIPTC_REF).toMatch(/^[0-9a-f]{40}$/);
  });

  test("toolchain reuses a cache built with the current ref and recipe", async () => {
    const cacheDir = await scratch();
    try {
      const { run, calls } = fakeRun();
      await ensureScriptc({ cacheDir, run, host: DARWIN_ARM64 });
      calls.length = 0;
      const result = await ensureScriptc({ cacheDir, run, host: DARWIN_ARM64 });
      expect(result).toEqual({ cli: join(cacheDir, "scriptc-cli"), ref: SCRIPTC_REF });
      expect(calls.filter((call) => !call.startsWith("node --version"))).toEqual([]);
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  test("same-ref caches with an npm helper are rebuilt from source", async () => {
    const cacheDir = await scratch();
    try {
      await writeFile(join(cacheDir, "ref"), `${SCRIPTC_REF}\n`);
      await writeFile(join(cacheDir, "scriptc-cli"), "old wrapper");
      await mkdir(join(cacheDir, "helper"));
      await writeFile(join(cacheDir, "helper", "old-package"), "stale helper");
      const { run, helperBuilds } = fakeRun();
      await ensureScriptc({ cacheDir, run, host: DARWIN_ARM64 });
      expect(helperBuilds).toHaveLength(1);
      expect(existsSync(join(cacheDir, "helper"))).toBe(false);
      expect(existsSync(join(cacheDir, "build-revision"))).toBe(true);
      expect(await readFile(join(cacheDir, "scriptc-cli"), "utf8")).not.toBe("old wrapper");
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  test("toolchain refuses a cache stamped with another ref", async () => {
    const cacheDir = await scratch();
    try {
      await writeFile(join(cacheDir, "ref"), `${OTHER_REF}\n`);
      await writeFile(join(cacheDir, "scriptc-cli"), "#!/bin/sh\n");
      const { run, calls } = fakeRun();
      await expectRejection(ensureScriptc({ cacheDir, run, host: DARWIN_ARM64 }), OTHER_REF);
      expect(calls.some((call) => call.startsWith("git"))).toBe(false);
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  test("toolchain fails when the helper version differs from the fork's cli version", async () => {
    const cacheDir = await scratch();
    try {
      const { run } = fakeRun({ cliVersion: "0.4.8", helperVersion: "0.4.7" });
      await expectRejection(
        ensureScriptc({ cacheDir, run, host: DARWIN_ARM64 }),
        /0\.4\.7.*0\.4\.8|0\.4\.8.*0\.4\.7/,
      );
      expect(existsSync(join(cacheDir, "ref"))).toBe(false);
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  test("a fresh build compiles the helper beside the fork's cli with pinned LLVM", async () => {
    const cacheDir = await scratch();
    try {
      const { run, calls, helperBuilds } = fakeRun();
      const result = await ensureScriptc({ cacheDir, run, host: DARWIN_ARM64 });
      expect(result.ref).toBe(SCRIPTC_REF);
      expect((await readFile(join(cacheDir, "ref"), "utf8")).trim()).toBe(SCRIPTC_REF);
      const wrapper = await readFile(result.cli, "utf8");
      expect(wrapper).toContain(join(cacheDir, "scriptc/packages/cli/dist/main.js"));
      expect(
        existsSync(join(cacheDir, "scriptc/packages/llvm-darwin-arm64/bin/scriptc-llvm-codegen")),
      ).toBe(true);
      expect(calls.some((call) => call.startsWith("npm "))).toBe(false);
      expect(helperBuilds).toEqual([
        {
          cwd: join(cacheDir, "scriptc/packages/llvm-darwin-arm64"),
          env: {
            LLVM_DIR: "/opt/homebrew/opt/llvm@22/lib/cmake/llvm",
            CC: "/opt/homebrew/opt/llvm@22/bin/clang",
            CXX: "/opt/homebrew/opt/llvm@22/bin/clang++",
            CMAKE_BUILD_PARALLEL_LEVEL: "2",
          },
        },
      ]);
      expect(calls.some((call) => call.includes("install --frozen-lockfile"))).toBe(true);
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  for (const failure of ["helperFailure", "missingHelper"]) {
    test(`an incomplete source helper build is never stamped ready: ${failure}`, async () => {
      const cacheDir = await scratch();
      try {
        const { run } = fakeRun({ [failure]: true });
        await expectRejection(ensureScriptc({ cacheDir, run, host: DARWIN_ARM64 }), /helper build/);
        expect(existsSync(join(cacheDir, "ref"))).toBe(false);
        expect(existsSync(join(cacheDir, "build-revision"))).toBe(false);
        expect(existsSync(join(cacheDir, "scriptc-cli"))).toBe(false);
      } finally {
        await rm(cacheDir, { recursive: true, force: true });
      }
    });
  }

  test("an old Node is refused with the version found", async () => {
    const cacheDir = await scratch();
    try {
      const { run } = fakeRun({ node: "v20.20.2" });
      await expectRejection(ensureScriptc({ cacheDir, run, host: DARWIN_ARM64 }), "v20.20.2");
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });
});

/** Await the real operation and retain the existing synchronous throw matcher.
 * @param {Promise<unknown>} operation @param {string|RegExp} expected */
async function expectRejection(operation, expected) {
  let rejected = false;
  /** @type {unknown} */
  let failure;
  try {
    await operation;
  } catch (error) {
    rejected = true;
    failure = error;
  }
  expect(rejected).toBe(true);
  expect(() => {
    throw failure;
  }).toThrow(expected);
}
