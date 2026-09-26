import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { runPlatformImportsGate } from "../../scripts/check-platform-imports.mjs";

const gate = fileURLToPath(new URL("../../scripts/check-platform-imports.mjs", import.meta.url));
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function runGate(source: string, destination = "sdk/gui/contract.ts") {
  const root = mkdtempSync(join(tmpdir(), "yore-platform-imports-"));
  roots.push(root);
  const platformFile = join(root, "sdk/platform/probe.ts");
  const destinationFile = join(root, destination);
  mkdirSync(dirname(platformFile), { recursive: true });
  mkdirSync(dirname(destinationFile), { recursive: true });
  writeFileSync(platformFile, source);
  writeFileSync(
    destinationFile,
    "export default 1; export const value = 1; export type Value = number;\n",
  );
  const stdout: string[] = [];
  const stderr: string[] = [];
  const status = runPlatformImportsGate(root, {
    log: (message: string) => stdout.push(message),
    error: (message: string) => stderr.push(message),
  });
  return { root, status, stdout: stdout.join("\n"), stderr: stderr.join("\n") };
}

describe("platform upward-import gate", () => {
  test("rejects every literal runtime route into GUI", () => {
    for (const source of [
      'import value from "../gui/contract.ts";',
      'export { value } from "../gui/contract.ts";',
      'const load = () => import("../gui/contract.ts");',
      'const value = require("../gui/contract.ts");',
      'import value = require("../gui/contract.ts");',
      'import value, { type Value } from "../gui/contract.ts";',
    ]) {
      const result = runGate(source);
      expect(result.status, `${source}\n${result.stdout}\n${result.stderr}`).toBe(1);
      expect(result.stderr).toContain("runtime sdk/gui/**");
    }
  });

  test("allows explicit erased GUI type dependencies", () => {
    for (const source of [
      'import type Value from "../gui/contract.ts";',
      'import { type Value } from "../gui/contract.ts";',
      'export type { Value } from "../gui/contract.ts";',
      'export { type Value } from "../gui/contract.ts";',
      'type Value = import("../gui/contract.ts").Value;',
      'import type Value = require("../gui/contract.ts");',
    ]) {
      const result = runGate(source);
      expect(result.status, `${source}\n${result.stdout}\n${result.stderr}`).toBe(0);
    }
  });

  test("still rejects type-only dependencies into programs", () => {
    const result = runGate('import type { Value } from "../../js/contract.ts";', "js/contract.ts");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("js/**");
  });
});

// The category matrix above runs the gate in-process (it used to spawn one `bun`
// per import form, which is what made it time out under load). This test keeps
// executable/exit-code coverage of the CLI entry point, at two spawns instead of
// eight. Each spawn pays a cold `typescript-api` load: ~0.6 s idle, ~1.5 s with
// every core saturated — 30 s leaves room for a loaded laptop or a 2-vCPU runner.
test("check-platform-imports CLI agrees with the in-process gate", () => {
  for (const fixture of [
    'import type { Value } from "../gui/contract.ts";',
    'import { value } from "../gui/contract.ts";',
  ]) {
    const expected = runGate(fixture);
    const result = spawnSync(process.execPath, [gate], { cwd: expected.root, encoding: "utf8" });
    expect(result.status).toBe(expected.status);
    expect(result.stdout.trim()).toBe(expected.stdout.trim());
    expect(result.stderr.trim()).toBe(expected.stderr.trim());
  }
}, 30_000);
