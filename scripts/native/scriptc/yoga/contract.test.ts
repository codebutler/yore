import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { inspectImportGraph } from "../../../renderer/import-graph.mjs";
import * as Yoga from "../../../../vendor/yoga/yoga.mjs";
import { values } from "./values.ts";

test("native Yoga constants match the vendored Wasm engine", () => {
  expect(Yoga).toMatchObject(values);
});

test("shared native-probe scenario retains its Wasm reference output", () => {
  const oracle = new URL("../probes/yoga-layout/oracle.ts", import.meta.url);
  const result = spawnSync(process.execPath, [oracle.pathname], {
    encoding: "utf8",
    timeout: 30_000,
  });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toBe(
    readFileSync(new URL("../probes/yoga-layout/expected.txt", import.meta.url), "utf8"),
  );
});

test("native scene composition does not load the Wasm Yoga engine", () => {
  const graph = inspectImportGraph({
    root: fileURLToPath(new URL("../../../../", import.meta.url)),
    entries: ["scripts/native/scriptc/probes/yoga-layout/scene-main.ts"],
    traverseTypeOnly: false,
    forbidden: (file) =>
      file === "vendor/yoga/yoga.mjs" ||
      file.endsWith("/yoga-wasm-engine.ts") ||
      file.endsWith("/scene-layout.ts"),
    trusted: (file) => file.startsWith("vendor/") || file.includes("node_modules/"),
  });
  expect(graph.failures).toEqual([]);
  expect(graph.files).toContain("sdk/platform/renderer/scene-layout-core.ts");
  expect(graph.files).toContain("scripts/native/scriptc/yoga/engine.ts");
});

test("shared retained-scene scenario preserves its Wasm reference output", () => {
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("../probes/yoga-layout/scene-oracle.ts", import.meta.url))],
    { encoding: "utf8", timeout: 30_000 },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toBe(
    readFileSync(new URL("../probes/yoga-layout/scene-expected.txt", import.meta.url), "utf8"),
  );
});
