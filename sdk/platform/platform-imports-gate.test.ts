import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const gate = fileURLToPath(new URL("../../scripts/check-platform-imports.mjs", import.meta.url));
const roots: string[] = [];

// Every test here spawns a fresh Bun process that loads the whole module
// graph. That measured 3-7s per test on a 2-vCPU runner, so Bun's 5s
// default timed out whenever the suite ran under load. File-scoped.
setDefaultTimeout(60_000);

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
  return spawnSync("bun", [gate], { cwd: root, encoding: "utf8" });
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
