import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { APP_TABLE } from "./app-table.ts";
import { NATIVE_APP_TABLE, NATIVE_BUNDLED_WAPS, NATIVE_EXCLUDED } from "./native-app-table.ts";
import { installedWrapRows } from "./wrap-app-manifest.ts";
import { parseProject } from "../sdk/wren/runtime/project-model.ts";

test("every full native manifest is included or explicitly excluded from the slice", () => {
  for (const id of Object.keys(APP_TABLE)) {
    expect(Number(id in NATIVE_APP_TABLE) + Number(id in NATIVE_EXCLUDED)).toBe(1);
    if (id in NATIVE_EXCLUDED) expect(NATIVE_EXCLUDED[id]).toContain("desktop/Calc slice");
  }
  expect(Object.keys(NATIVE_EXCLUDED).sort()).toEqual(Object.keys(APP_TABLE).sort());
});

test("the slice installs Calc's real WAP and no TypeScript stand-in or other app", async () => {
  expect(Object.keys(NATIVE_APP_TABLE)).toEqual([]);
  expect(NATIVE_BUNDLED_WAPS).toHaveLength(1);
  const calc = NATIVE_BUNDLED_WAPS[0];
  if (!calc) throw new Error("Calc WAP was not bundled");
  expect(calc.path).toBe("/Apps/Accessories/Calc.wap");
  const body = await readFile(new URL(calc.url), "utf8");
  const rows = installedWrapRows(calc.path, parseProject(body));
  expect(rows.map(([id]) => id)).toEqual(["calc"]);
  expect(calc.present(body).launchable).toBe(true);
});
