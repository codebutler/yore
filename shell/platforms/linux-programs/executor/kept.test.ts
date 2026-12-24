import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync } from "node:fs";
import { mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  eachStart,
  followKept,
  keptEntries,
  keptList,
  notedKept,
  noteKept,
  outside,
  reaches,
  type MacPlace,
} from "./kept.ts";

// A list is opened through /proc.
const linux = test.if(process.platform === "linux");

const PLACES: readonly MacPlace[] = [
  { inside: "/Macintosh HD/System Folder", path: "/data/System Folder", own: true },
  { inside: "/Macintosh HD/Home", path: "/data/Home" },
  { inside: "/Macintosh HD/Home/Documents", path: "/home/ann/Documents" },
  { inside: "/Macintosh HD/Home/Documents/dotfiles", path: null },
];

test("a path leads into the folders the Mac was given, and nowhere else", () => {
  const at = (path: string) => outside(PLACES, path)?.path ?? null;
  expect(at("/Macintosh HD/Home/Documents/Letter")).toBe("/home/ann/Documents/Letter");
  expect(at("/Macintosh HD/Home/Notes")).toBe("/data/Home/Notes");
  expect(outside(PLACES, "/Macintosh HD/System Folder/Prefs")).toEqual({
    path: "/data/System Folder/Prefs",
    own: true,
  });
  for (const path of [
    "/Macintosh HD/Home/Documents",
    "/Macintosh HD/Home/Documents/../../x",
    "/Macintosh HD/Home/Documents//x",
    "/Macintosh HD/Home/Documents/dotfiles/ssh",
    "/Macintosh HD/Home/Documents/dotfiles",
    "/Macintosh HD/Elsewhere/x",
    "/settings/cnidmap",
    "Letter",
    "",
  ])
    expect(at(path)).toBeNull();
});

test("a place the Mac may not see counts before the one around it, wherever it stands", () => {
  const D = "/Macintosh HD/Home/Documents";
  for (const places of [PLACES, [...PLACES].reverse()]) {
    expect(outside(places, `${D}/dotfiles`)).toBeNull();
    expect(outside(places, `${D}/dotfiles/ssh`)).toBeNull();
    expect(outside(places, `${D}/dotfiles 2`)?.path).toBe("/home/ann/Documents/dotfiles 2");
  }
  // Given and refused at once: refused.
  expect(outside([{ inside: D, path: "/a" }, ...PLACES, { inside: D, path: null }], `${D}/x`)).toBe(
    null,
  );
});

test("the same rule for a path outside", () => {
  const may = (path: string) => reaches(PLACES, path);
  expect(may("/home/ann/Documents/Letter")).toBe(true);
  expect(may("/data/Home/Notes")).toBe(true);
  for (const path of [
    "/home/ann/Documents",
    "/home/ann/Documents/dotfiles",
    "/home/ann/Documents/dotfiles/ssh",
    "/home/ann/Documents/../x",
    "/home/ann/Letter",
    // Another folder is where the Mac would find this one.
    "/data/Home/Documents/Letter",
  ])
    expect(may(path)).toBe(false);
});

test("a file is the Mac's own only if it always was", () => {
  const [S, D] = ["/Macintosh HD/System Folder", "/Macintosh HD/Home/Documents"];
  const own = (...names: string[]) =>
    keptEntries(`${["deleted", `${S}/.k`, `${S}/Temp`, "", ...names].join("\0")}\0\n`, PLACES).map(
      (it) => it.kind === "aside" && it.item.own,
    );
  expect(own()).toEqual([true]);
  expect(own(`${S}/Before`)).toEqual([true]);
  expect(own(`${S}/Before`, `${D}/Letter`)).toEqual([false]);
});

async function mac(work: (it: { systems: string; at: string; secret: string }) => Promise<void>) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "yore-kept-")));
  const systems = join(folder, "Systems");
  const at = join(systems, "browser");
  const secret = join(folder, "secret");
  await mkdir(join(at, "settings"), { recursive: true });
  await mkdir(secret);
  await writeFile(join(secret, "file"), "secret");
  try {
    await work({ systems, at, secret });
  } finally {
    await rm(folder, { recursive: true });
  }
}

linux("whatever the Mac made of its list goes, and nothing a link in it leads to", () =>
  mac(async ({ systems, at, secret }) => {
    const list = (mark: string) => join(at, "settings", keptList(mark));
    for (const mark of ["a1", "a2", "a3"]) await noteKept(at, mark, { id: mark, places: PLACES });
    // A folder with links in it, a link to a folder, and one to a file.
    await mkdir(join(list("a1"), "deep"), { recursive: true });
    await writeFile(join(list("a1"), "deep/x"), "");
    await symlink(secret, join(list("a1"), "deep/link"));
    await symlink(secret, list("a2"));
    await symlink(join(secret, "file"), list("a3"));

    const told: string[] = [];
    await eachStart(await notedKept(systems), async ({ mark }) => {
      const kept = await followKept(at, mark, ({ path }) => void told.push(path));
      await kept.over();
    });
    expect(told).toEqual([]);
    expect(await readdir(join(at, "settings"))).toEqual([]);
    expect(await notedKept(systems)).toEqual([]);
    expect(await readFile(join(secret, "file"), "utf8")).toBe("secret");
  }),
);

test("one start that fails does not keep the others from being settled", async () => {
  const done: string[] = [];
  await eachStart(["a", "b", "c"], (mark) => {
    if (mark === "b") return Promise.reject(new Error("broken"));
    done.push(mark);
    return Promise.resolve();
  });
  expect(done).toEqual(["a", "c"]);
});

linux("a list that cannot be removed is left for the next time", () =>
  mac(async ({ at }) => {
    await noteKept(at, "b1", { id: "b1", places: PLACES });
    const kept = await followKept(at, "b1", () => {});
    // Its folder is a link by now, so nothing is removed there.
    await rm(join(at, "settings"), { recursive: true });
    await mkdir(join(at, "elsewhere"));
    await writeFile(join(at, "elsewhere", keptList("b1")), "");
    await symlink(join(at, "elsewhere"), join(at, "settings"));
    await kept.over();
    expect(existsSync(join(at, "elsewhere", keptList("b1")))).toBe(true);
    expect(existsSync(join(at, "kept-b1.json"))).toBe(true);
  }),
);

test("the engine's list is read as it says, and what leads elsewhere is left out", () => {
  const D = "/Macintosh HD/Home/Documents";
  const text = [
    ["deleted", `${D}/.k1`, `${D}/A\nB`, "", `${D}/Old`, "/etc/passwd"],
    ["deleted", `${D}/.k2`, `${D}/Temp`, "3"],
    ["copied", `${D}/.k3`, `${D}/Letter`],
    ["closed", `${D}/.k3`, `${D}/Letter 2`],
    ["deleted", "/etc", "/etc/passwd", ""],
    ["renamed", `${D}/.k4`, `${D}/x`],
    ["moved", `${D}/Trip`, `${D}/Archive/Trip`],
    ["moved", `${D}/Trip`, "/etc"],
  ]
    .map((parts) => `${parts.join("\0")}\0\n`)
    .join("");
  const at = "/home/ann/Documents";
  expect(keptEntries(text, PLACES)).toEqual([
    {
      kind: "aside",
      item: { path: `${at}/A\nB`, folder: `${at}/.k1`, own: false, formerly: [`${at}/Old`] },
    },
    {
      kind: "aside",
      item: {
        path: `${at}/Temp`,
        folder: `${at}/.k2`,
        own: false,
        formerly: [],
        madeAgoMs: 3000,
      },
    },
    {
      kind: "aside",
      item: { path: `${at}/Letter`, folder: `${at}/.k3`, own: false, copy: true },
    },
    { kind: "closed", folder: `${at}/.k3`, path: `${at}/Letter 2` },
    { kind: "moved", from: `${at}/Trip`, to: `${at}/Archive/Trip` },
  ]);
});

linux("a list the app did not get through is there for the next one", () =>
  mac(async ({ at }) => {
    await noteKept(at, "c1", { id: "c1", places: PLACES });
    const list = join(at, "settings", keptList("c1"));
    const D = "/Macintosh HD/Home/Documents";
    await writeFile(list, `${["deleted", `${D}/.k`, `${D}/Letter`, ""].join("\0")}\0\n`);
    const kept = await followKept(at, "c1", () => {});
    // The app ends, and the Mac with it.
    await kept.stop();
    await kept.over();
    expect(existsSync(list)).toBe(true);
    expect(existsSync(join(at, "kept-c1.json"))).toBe(true);
  }),
);

linux("without its settings a start has nothing left to settle", () =>
  mac(async ({ at }) => {
    await noteKept(at, "d1", { id: "d1", places: PLACES });
    const kept = await followKept(at, "d1", () => {});
    await rm(join(at, "settings"), { recursive: true });
    await kept.over();
    expect(existsSync(join(at, "kept-d1.json"))).toBe(false);
  }),
);
