import { expect, test } from "bun:test";
import { catalogAssetUrl, readCatalogAsset } from "./catalog-asset.ts";

test("bundled VM assets resolve under the application on Bun", async () => {
  const url = catalogAssetUrl("vendor/minivmac/vMac-Plus.rom");
  expect(url.pathname).toEndWith("/vendor/minivmac/vMac-Plus.rom");
  expect((await readCatalogAsset("vendor/minivmac/vMac-Plus.rom")).length).toBe(131072);
});

test("bundled VM asset paths cannot escape their root", () => {
  for (const path of ["../rom", "/vendor/rom", "https://example.com/rom", "vendor\\rom"])
    expect(() => catalogAssetUrl(path)).toThrow();
});
