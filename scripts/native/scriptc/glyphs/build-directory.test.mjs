import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { prepareBuildDirectory } from "./build-directory.mjs";

test("build preflight refuses stale success evidence before checking compiler or launching builds", () => {
  const directory = mkdtempSync(join(tmpdir(), "glyphs-build-guard-"));
  try {
    prepareBuildDirectory(directory);
    writeFileSync(join(directory, "build-manifest.json"), "old manifest");
    writeFileSync(join(directory, "glyphs"), "old executable");
    const result = spawnSync(
      process.execPath,
      [new URL("./build.mjs", import.meta.url).pathname, directory],
      { encoding: "utf8", env: { ...process.env, SCRIPTC: "/nonexistent/compiler" } },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Build directory must be empty");
    expect(readdirSync(directory).sort()).toEqual(["build-manifest.json", "glyphs"]);
    expect(readFileSync(join(directory, "glyphs"), "utf8")).toBe("old executable");
    expect(readFileSync(join(directory, "build-manifest.json"), "utf8")).toBe("old manifest");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
