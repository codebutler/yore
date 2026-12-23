import { describe, expect, test } from "bun:test";
import { bindVfsFolders } from "../../sdk/system/testing/internal/folders.ts";
import { WINE_DEMOS, type WineDemo } from "./catalog.ts";
import { withLocalExtraFiles } from "./catalog-local.ts";
import {
  demoDir,
  demoMounts,
  demoSetup,
  fetchAssetBlob,
  isCatalogFolder,
  isCatalogProgram,
  moveLegacyFolder,
  planFiles,
  type LegacyFolderFs,
} from "./demos-store.ts";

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

describe("moveLegacyFolder", () => {
  // A path ending in "/" is a folder; the slash is not part of its name.
  function fakeFs(paths: string[]): LegacyFolderFs & { paths: Set<string>; moves: string[] } {
    const folders = new Set(paths.filter((p) => p.endsWith("/")).map((p) => p.slice(0, -1)));
    const set = new Set(paths.map((p) => p.replace(/\/$/, "")));
    const moves: string[] = [];
    const type = (p: string) => (folders.has(p) ? "folder" : "file");
    return {
      paths: set,
      moves,
      stat: (path) => Promise.resolve(set.has(path) ? { type: type(path) } : null),
      list: (path) =>
        Promise.resolve(
          [...set]
            .filter((p) => p.startsWith(`${path}/`) && !p.slice(path.length + 1).includes("/"))
            .map((p) => ({ name: p.slice(path.length + 1), type: type(p) })),
        ),
      move: (from, to) => {
        moves.push(`${from} -> ${to}`);
        const moving = [...set].filter((p) => p === from || p.startsWith(`${from}/`));
        for (const p of moving) {
          set.delete(p);
          set.add(to + p.slice(from.length));
          if (folders.delete(p)) folders.add(to + p.slice(from.length));
        }
        return Promise.resolve({});
      },
    };
  }

  test("does nothing when the old folder is absent", async () => {
    const fs = fakeFs(["/L/new/"]);
    expect(await moveLegacyFolder(fs, "/L/old", "/L/new")).toBe(0);
    expect(fs.moves).toEqual([]);
  });

  test("moves the whole folder when the new one does not exist", async () => {
    const fs = fakeFs(["/L/old/", "/L/old/Programs/", "/L/old/Programs/FreeCell/"]);
    expect(await moveLegacyFolder(fs, "/L/old", "/L/new")).toBe(1);
    expect(fs.moves).toEqual(["/L/old -> /L/new"]);
    expect(fs.paths.has("/L/new/Programs/FreeCell")).toBe(true);
  });

  test("merges into an existing folder, folder by folder, leaving files both have", async () => {
    const fs = fakeFs([
      "/L/old/",
      "/L/old/Programs/",
      "/L/old/Programs/FreeCell/",
      "/L/old/Programs/FreeCell/freecell.exe",
      "/L/old/Programs/Notepad/",
      "/L/old/Programs/Notepad/notepad.exe",
      "/L/old/prefix.reg",
      "/L/new/",
      "/L/new/Programs/",
      "/L/new/Programs/Notepad/",
      "/L/new/Programs/Notepad/notepad.exe",
    ]);
    expect(await moveLegacyFolder(fs, "/L/old", "/L/new")).toBe(2);
    expect(fs.moves).toEqual([
      "/L/old/Programs/FreeCell -> /L/new/Programs/FreeCell",
      "/L/old/prefix.reg -> /L/new/prefix.reg",
    ]);
    expect(fs.paths.has("/L/new/Programs/FreeCell/freecell.exe")).toBe(true);
    expect(fs.paths.has("/L/old/Programs/Notepad/notepad.exe")).toBe(true);
  });
});

describe("the desktop's extra files", () => {
  const winamp = WINE_DEMOS.find((d) => d.id === "winamp");

  test("Winamp installs the MIDI plug-in beside its own plug-ins", () => {
    if (!winamp) throw new Error("the catalog has no Winamp");
    const plan = planFiles(withLocalExtraFiles(winamp)).find(
      (p) => p.rel === "plugins/in_midi.dll",
    );
    expect(plan?.guestPaths).toEqual(["c:\\plugins\\in_midi.dll"]);
    expect(plan?.remote).toEndWith("/vendor/wine-demos/winamp/in_midi.dll");
    expect(new URL(plan?.remote ?? "").protocol).toBe("file:");
  });

  test("an extra file keeps the program on its own asset host", () => {
    if (!winamp) throw new Error("the catalog has no Winamp");
    const merged = withLocalExtraFiles(winamp);
    expect(merged.localBase).toBeUndefined();
    expect(demoSetup(merged).registryDlls).toBe(true);
  });

  test("a whole URL is fetched as is, not under the asset host", async () => {
    const asked: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      (input: string | URL | Request): Promise<Response> => {
        asked.push(
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        );
        return Promise.resolve(new Response("MZ"));
      },
      { preconnect: realFetch.preconnect },
    );
    try {
      const blob = await fetchAssetBlob("https://host.example/base/", "https://app.example/x.dll");
      expect(await blob.text()).toBe("MZ");
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(asked).toEqual(["https://app.example/x.dll"]);
  });
});

describe("a program of the catalog", () => {
  // SHA-256 of "abc" and of nothing.
  const abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  const bytes = (text: string) => new TextEncoder().encode(text);

  test("is one in its own folder, with all code there as it came", async () => {
    const release = bindVfsFolders();
    try {
      const [demo, other] = [WINE_DEMOS[0], WINE_DEMOS[1]];
      if (!demo || !other) throw new Error("no catalog");
      const known = { [demo.id]: [abc], [other.id]: ["0".repeat(64)] };
      expect(await isCatalogProgram(demoDir(demo), [bytes("abc")], known)).toBe(true);
      expect(await isCatalogProgram(demoDir(demo), [bytes("abc"), bytes("x")], known)).toBe(false);
      expect(await isCatalogProgram(demoDir(other), [bytes("abc")], known)).toBe(false);
      expect(await isCatalogProgram("/Home/Desktop", [bytes("abc")], known)).toBe(false);
      expect(isCatalogFolder(demoDir(demo))).toBe(true);
      expect(isCatalogFolder(`${demoDir(demo)}/Sub`)).toBe(true);
      expect(isCatalogFolder(`${demoDir(demo)} 2`)).toBe(false);
    } finally {
      release();
    }
  });
});
