import { expect, test } from "bun:test";
import { WINE_DEMOS } from "../../../../apps/berrrywine/catalog.ts";
import { WINE_LOCAL_DEMOS } from "../../../../apps/berrrywine/catalog-local.ts";
import { driveParts, registryText } from "../../../../sdk/platform/native/linux/wine/drive.ts";
import { splitArguments, wineWords } from "./places.ts";
import { catalogSetup } from "./setup.ts";

test("every program of the catalog can be set up on a drive of its own", () => {
  for (const demo of [...WINE_LOCAL_DEMOS, ...WINE_DEMOS]) {
    const setup = catalogSetup(demo);
    const program = demo.exe.slice(demo.exe.lastIndexOf("/") + 1);
    expect(setup.files?.map(({ to }) => to)).toContain(`c:\\${program}`);
    for (const { to } of setup.files ?? []) expect([to, driveParts(to)]).not.toEqual([to, null]);
    expect(registryText(setup.registry ?? [])).not.toContain("undefined");
  }
});

test("a file is started by what it is", () => {
  expect(wineWords("Z:\\a.msi", "")).toEqual(["msiexec", "/i", "Z:\\a.msi"]);
  expect(wineWords("Z:\\a.SCR", "")).toEqual(["Z:\\a.SCR", "/s"]);
  expect(wineWords("Z:\\a.hlp", "")).toEqual(["winhlp32", "Z:\\a.hlp"]);
  expect(wineWords("Z:\\a.exe", '-x "b c"')).toEqual(["Z:\\a.exe", "-x", "b c"]);
  expect(splitArguments('/f"a b" ""')).toEqual(["/fa b", ""]);
});
