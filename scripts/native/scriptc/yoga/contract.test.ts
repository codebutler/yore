import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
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
