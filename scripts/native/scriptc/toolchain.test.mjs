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
function fakeRun({ cliVersion = "0.4.7", helperVersion = cliVersion, node = "v24.4.0" } = {}) {
  const calls = [];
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
    }
    if (command === "npm" && args[0] === "install") {
      const prefix = args[args.indexOf("--prefix") + 1];
      const pkg = join(prefix, "node_modules/@scriptc/llvm-darwin-arm64");
      await mkdir(join(pkg, "bin"), { recursive: true });
      await writeFile(
        join(pkg, "package.json"),
        JSON.stringify({ name: "@scriptc/llvm-darwin-arm64", version: helperVersion }),
      );
      await writeFile(join(pkg, "bin/scriptc-llvm-codegen"), "");
    }
    if (command === "git" && args.includes("rev-parse")) return SCRIPTC_REF;
    if (command === "brew") return "/opt/homebrew/opt/llvm@22";
    void options;
    return "";
  }
  return { run, calls };
}

describe("ensureScriptc", () => {
  test("SCRIPTC_REF is a full commit", () => {
    expect(SCRIPTC_REF).toMatch(/^[0-9a-f]{40}$/);
  });

  test("toolchain reuses a cache stamped with SCRIPTC_REF", async () => {
    const cacheDir = await scratch();
    try {
      await writeFile(join(cacheDir, "ref"), `${SCRIPTC_REF}\n`);
      await writeFile(join(cacheDir, "scriptc-cli"), "#!/bin/sh\n");
      const { run, calls } = fakeRun();
      const result = await ensureScriptc({ cacheDir, run, host: DARWIN_ARM64 });
      expect(result).toEqual({ cli: join(cacheDir, "scriptc-cli"), ref: SCRIPTC_REF });
      expect(calls.filter((call) => !call.startsWith("node --version"))).toEqual([]);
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
      await expect(ensureScriptc({ cacheDir, run, host: DARWIN_ARM64 })).rejects.toThrow(OTHER_REF);
      expect(calls.some((call) => call.startsWith("git"))).toBe(false);
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  test("toolchain fails when the helper version differs from the fork's cli version", async () => {
    const cacheDir = await scratch();
    try {
      const { run } = fakeRun({ cliVersion: "0.4.8", helperVersion: "0.4.7" });
      await expect(ensureScriptc({ cacheDir, run, host: DARWIN_ARM64 })).rejects.toThrow(
        /0\.4\.7.*0\.4\.8|0\.4\.8.*0\.4\.7/,
      );
      expect(existsSync(join(cacheDir, "ref"))).toBe(false);
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  test("a fresh build installs the helper beside the fork's cli and stamps the ref last", async () => {
    const cacheDir = await scratch();
    try {
      const { run, calls } = fakeRun();
      const result = await ensureScriptc({ cacheDir, run, host: DARWIN_ARM64 });
      expect(result.ref).toBe(SCRIPTC_REF);
      expect((await readFile(join(cacheDir, "ref"), "utf8")).trim()).toBe(SCRIPTC_REF);
      const wrapper = await readFile(result.cli, "utf8");
      expect(wrapper).toContain(join(cacheDir, "scriptc/packages/cli/dist/main.js"));
      expect(
        existsSync(join(cacheDir, "scriptc/packages/llvm-darwin-arm64/bin/scriptc-llvm-codegen")),
      ).toBe(true);
      expect(calls).toContain(
        `npm install --prefix ${join(cacheDir, "helper")} --no-save --no-audit --no-fund --ignore-scripts @scriptc/llvm-darwin-arm64@0.4.7`,
      );
      expect(calls.some((call) => call.includes("install --frozen-lockfile"))).toBe(true);
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  test("an old Node is refused with the version found", async () => {
    const cacheDir = await scratch();
    try {
      const { run } = fakeRun({ node: "v20.20.2" });
      await expect(ensureScriptc({ cacheDir, run, host: DARWIN_ARM64 })).rejects.toThrow(
        "v20.20.2",
      );
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });
});
