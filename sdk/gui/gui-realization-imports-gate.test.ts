import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { runGuiRealizationImportsGate } from "../../scripts/check-gui-realization-imports.mjs";

const gate = fileURLToPath(
  new URL("../../scripts/check-gui-realization-imports.mjs", import.meta.url),
);
const roots: string[] = [];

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
  const stdout: string[] = [];
  const stderr: string[] = [];
  const status = runGuiRealizationImportsGate(root, {
    log: (message: string) => stdout.push(message),
    error: (message: string) => stderr.push(message),
  });
  return { root, status, stdout: stdout.join("\n"), stderr: stderr.join("\n") };
}

describe("GUI concrete-realization import gate", () => {
  test("rejects concrete renderer, browser host, and rendering vendor categories", () => {
    for (const destination of [
      "sdk/platform/renderer/dom/dom-renderer.ts",
      "sdk/platform/renderer/skia-painter.ts",
      "sdk/platform/renderer/dom/browser-ui-services.ts",
      "sdk/platform/renderer/dom/canvas-presentation.ts",
      "sdk/platform/renderer/dom/shell-styles.ts",
      "sdk/platform/renderer/dom/window-frame-renderer.ts",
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
        "sdk/gui/bridge.mjs":
          'export { default } from "/sdk/platform/renderer/dom/dom-renderer.ts";',
        "sdk/platform/renderer/dom/dom-renderer.ts": "export default 1;",
      });
      expect(result.status, `${source}\n${result.stdout}\n${result.stderr}`).toBe(1);
    }
  });

  test("allows erased concrete types and renderer-neutral runtime dependencies", () => {
    const result = runGate({
      "sdk/gui/probe.ts": [
        'import type { Value } from "/sdk/platform/renderer/dom/dom-renderer.ts";',
        'import { shared } from "/sdk/platform/renderer/frame-defaults.ts";',
        'import solid from "/vendor/solid/solid.mjs";',
        "export { shared, solid };",
      ].join("\n"),
      "sdk/platform/renderer/dom/dom-renderer.ts": "export type Value = number;",
      "sdk/platform/renderer/frame-defaults.ts": "export const shared = 1;",
      "vendor/solid/solid.mjs": "export default 1;",
    });
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
  });
});

// The category matrix above runs the gate in-process (it used to spawn one `bun`
// per fixture, which is what made it time out under load). This test keeps
// executable/exit-code coverage of the CLI entry point, at two spawns instead of
// eleven. Each spawn pays a cold module load: ~0.4 s idle, ~1.2 s with every core
// saturated — 30 s leaves room for a loaded laptop or a 2-vCPU runner.
test("check-gui-realization-imports CLI agrees with the in-process gate", () => {
  for (const fixture of [
    { "sdk/gui/probe.ts": "export const value = 1;" },
    {
      "sdk/gui/probe.ts": 'import value from "/sdk/platform/renderer/dom/dom-renderer.ts";',
      "sdk/platform/renderer/dom/dom-renderer.ts": "export default 1;",
    },
  ]) {
    const expected = runGate(fixture);
    const result = spawnSync(process.execPath, [gate], { cwd: expected.root, encoding: "utf8" });
    expect(result.status).toBe(expected.status);
    expect(result.stdout.trim()).toBe(expected.stdout.trim());
    expect(result.stderr.trim()).toBe(expected.stderr.trim());
  }
}, 30_000);
