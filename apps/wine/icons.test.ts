import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { WINE_DEMOS } from "./catalog.ts";
import { WINE_LOCAL_DEMOS } from "./catalog-local.ts";

// The gallery draws ./icons/<id>.png for every entry; a demo added without
// one paints a broken image (Miranda IM shipped that way).
test("every Wine catalog entry ships its gallery icon", () => {
  const missing = [...WINE_LOCAL_DEMOS, ...WINE_DEMOS]
    .map((demo) => demo.id)
    .filter((id) => !existsSync(fileURLToPath(new URL(`./icons/${id}.png`, import.meta.url))));
  expect(missing).toEqual([]);
});
