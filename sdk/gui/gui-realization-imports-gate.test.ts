import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const gate = fileURLToPath(
  new URL("../../scripts/check-gui-realization-imports.mjs", import.meta.url),
);
const roots: string[] = [];

// Every test here spawns a fresh Bun process that loads the whole module
// graph. That measured 3-7s per test on a 2-vCPU runner, so Bun's 5s
// default timed out whenever the suite ran under load. File-scoped.
setDefaultTimeout(60_000);

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function runGate(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "yore-gui-realization-imports-"));
  roots.push(root);
  for (const [name, source] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, source);
  }
  mkdirSync(join(root, "sdk/gui"), { recursive: true });
  return spawnSync("bun", [gate], { cwd: root, encoding: "utf8" });
}

describe("GUI concrete-realization import gate", () => {
  test("rejects concrete renderer, browser host, and rendering vendor categories", () => {
    for (const destination of [
      "sdk/platform/renderer/dom-renderer.ts",
      "sdk/platform/renderer/skia-painter.ts",
      "sdk/platform/renderer/browser-ui-services.ts",
      "sdk/platform/renderer/canvas-presentation.ts",
      "sdk/platform/renderer/shell-styles.ts",
      "sdk/platform/renderer/window-frame-renderer.ts",
      "vendor/canvaskit/canvaskit.cjs",
      "vendor/yoga/yoga.mjs",
    ]) {
      const result = runGate({
        "sdk/gui/probe.ts": `import value from "/${destination}"; export { value };`,
        [destination]: "export default 1;",
      });
      expect(result.status, `${destination}\n${result.stdout}\n${result.stderr}`).toBe(1);
      expect(result.stderr).toContain("concrete rendering");
    }
  });

  test("a type-first edge does not hide a later runtime transitive edge", () => {
    const result = runGate({
      "sdk/gui/probe.ts":
        'import type { Value } from "./middle.ts"; import { value } from "./middle.ts";',
      "sdk/gui/middle.ts":
        'export type Value = number; export { default as value } from "/sdk/platform/renderer/skia-renderer.ts";',
      "sdk/platform/renderer/skia-renderer.ts": "export default 1;",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("sdk/gui/probe.ts:1 -> sdk/gui/middle.ts:1");
  });

  test("rejects realization concealed by a vendor wrapper", () => {
    const result = runGate({
      "sdk/gui/probe.ts": 'import value from "/vendor/bridge.mjs"; export { value };',
      "vendor/bridge.d.mts": "declare const value: number; export default value;",
      "vendor/bridge.mjs": 'export { default } from "../sdk/platform/renderer/skia-renderer.ts";',
      "sdk/platform/renderer/skia-renderer.ts": "export default 1;",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("vendor/bridge.mjs:1");
  });

  test("fails closed for relative require, import-equals, and computed imports", () => {
    for (const source of [
      'const value = require("./bridge.mjs"); export { value };',
      'import value = require("./bridge.mjs"); export { value };',
      'const path = "./bridge.mjs"; export const load = () => import(path);',
    ]) {
      const result = runGate({
        "sdk/gui/probe.ts": source,
        "sdk/gui/bridge.mjs": 'export { default } from "/sdk/platform/renderer/dom-renderer.ts";',
        "sdk/platform/renderer/dom-renderer.ts": "export default 1;",
      });
      expect(result.status, `${source}\n${result.stdout}\n${result.stderr}`).toBe(1);
    }
  });

  test("allows erased concrete types and renderer-neutral runtime dependencies", () => {
    const result = runGate({
      "sdk/gui/probe.ts": [
        'import type { Value } from "/sdk/platform/renderer/dom-renderer.ts";',
        'import { shared } from "/sdk/platform/renderer/frame-defaults.ts";',
        'import solid from "/vendor/solid/solid.mjs";',
        "export { shared, solid };",
      ].join("\n"),
      "sdk/platform/renderer/dom-renderer.ts": "export type Value = number;",
      "sdk/platform/renderer/frame-defaults.ts": "export const shared = 1;",
      "vendor/solid/solid.mjs": "export default 1;",
    });
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
  });
});
