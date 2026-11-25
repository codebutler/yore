import { describe, expect, test } from "bun:test";
import { WINE_DEMOS, type WineDemo } from "./catalog.ts";
import { demoMounts, demoSetup, planFiles } from "./demos-store.ts";

const base: WineDemo = { id: "t", label: "T", group: "G", exe: "bin/t.exe" };

describe("planFiles", () => {
  test("bare paths land flat at c:\\<basename>", () => {
    const plans = planFiles({ ...base, dlls: ["bin/x.dll"], files: ["data/a.dat"] });
    expect(plans.map((p) => [p.rel, p.guestPaths])).toEqual([
      ["t.exe", ["c:\\t.exe"]],
      ["x.dll", ["c:\\x.dll"]],
      ["a.dat", ["c:\\a.dat"]],
    ]);
  });

  test("a file with several guest paths installs at the first and mounts the rest", () => {
    const demo: WineDemo = {
      ...base,
      files: [
        {
          url: "s/CP.JPG",
          vfsPaths: ["c:\\CP.JPG", "c:\\Program Files\\Plus!\\CP.JPG"],
          decodeImage: true,
        },
        { url: "s/b.dat", vfsPath: "c:\\Program Files\\Game\\b.dat" },
      ],
    };
    const plans = planFiles(demo);
    expect(plans.map((p) => p.rel)).toEqual(["t.exe", "CP.JPG", "Program Files/Game/b.dat"]);
    expect(demoMounts(demo)).toEqual([
      {
        rel: "CP.JPG",
        guestPaths: ["c:\\CP.JPG", "c:\\Program Files\\Plus!\\CP.JPG"],
        decodeImage: true,
      },
    ]);
  });

  test("two declarations of one installed file keep every alias", () => {
    const plans = planFiles({
      ...base,
      files: [
        { url: "a", vfsPath: "c:\\x.dat" },
        { url: "a", vfsPaths: ["c:\\x.dat", "c:\\sub\\x.dat"] },
      ],
    });
    expect(plans.find((p) => p.rel === "x.dat")?.guestPaths).toEqual([
      "c:\\x.dat",
      "c:\\sub\\x.dat",
    ]);
  });
});

describe("demoSetup", () => {
  test("carries only what the entry declares", () => {
    expect(demoSetup(base)).toEqual({ registryDlls: true });
    expect(demoSetup({ ...base, localBase: "/x/" })).toEqual({});
    expect(
      demoSetup({ ...base, win16Modules: ["FIELD100"], environment: { THRASH_DRIVER: "1" } }),
    ).toEqual({
      win16Modules: ["FIELD100"],
      environment: { THRASH_DRIVER: "1" },
      registryDlls: true,
    });
  });
});

describe("the generated catalog", () => {
  test("ids are unique and every entry plans its exe first", () => {
    const ids = WINE_DEMOS.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of WINE_DEMOS) expect(planFiles(d)[0]?.remote).toBe(d.exe);
  });

  test("lists berrry.wine's desktop programs and the Plus! 98 screen savers", () => {
    const ids = new Set(WINE_DEMOS.map((d) => d.id));
    for (const id of ["wep16_rodent", "dxball", "winamp", "quake2_demo", "aoe1", "scr_corbis"]) {
      expect(ids.has(id)).toBe(true);
    }
  });
});
