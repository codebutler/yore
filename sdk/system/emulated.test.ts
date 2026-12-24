// The question about a program that did not come with Yore, and what its
// answer is worth.

import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { mkdtempSync, openAsBlob, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vfsFolder } from "./files/internal/vfs-folders.ts";
import { bindVfsFolders } from "./testing/internal/folders.ts";
import type { DriveFiles } from "./emulated.ts";
import { folder, type FileEntry, type MountInfo } from "./files.ts";

interface Asked {
  title: string;
  okLabel: string;
  defaultButton: unknown;
  extraButtons: { label: string; value: string }[];
}
const asked: Asked[] = [];
let answer: unknown = false;
const real = await import("./dialog/internal/open-dialog.ts");
await mock.module("./dialog/internal/open-dialog.ts", () => ({
  ...real,
  openDialog: (opts: Asked) => {
    asked.push(opts);
    return Promise.resolve(answer);
  },
}));

const permissions = await import("./scripting/internal/permissions.ts");
const {
  carryAnswer,
  codeDigest,
  contentDigest,
  digestOfCode,
  emulatedAccess,
  emulatedAnswer,
  isPrivate,
  OwnClipboard,
  programPlace,
  programView,
  TakenFolder,
} = await import("./emulated.ts");

/** What the computer says of a folder. */
const kinds = new Map<string, "disc" | "wide">();
/** The computer's own disk: what is on it, and what is a link. */
let computer: DriveFiles | null = null;
const ownFolder = async (path: string, programs: string) =>
  (await programPlace(path, programs)).folder;

const volumes = {
  "/Game CD": "no",
  "/run/media/ann/CD": "no",
  "/Stick": "yes",
  "/run/media/ann/STICK": "yes",
} as const;
const saved = new Map<string, "always" | "never">();
const releases: (() => void)[] = [];
beforeAll(() => {
  releases.push(
    // What a Linux computer has beside the apps' data.
    bindVfsFolders({
      yoreFolders: () => ["/Home/.config/yore"],
      // Downloads as the user's language calls it.
      folder: (name) => (name === "downloads" ? "/Home/Descargas" : vfsFolder(name)),
      folderKind: (path) => kinds.get(path) ?? null,
      isShared: (path) => path.startsWith("/mnt/nas/"),
      isEjectable: (path) => path in volumes,
      listMounts: () =>
        Object.entries({ "/Home": "yes", "/Apps": "no", ...volumes } as const)
          .map(([path, writable]) => ({ path, backend: "test", writable }) as MountInfo)
          .concat([
            { path: "/Neighbors", backend: "neighbors", writable: "partial" },
            { path: "/run/user/7/servers/nas", backend: "server", writable: "partial" },
          ]),
      realPath: (path) => computer?.realPath?.(path) ?? Promise.resolve(path),
      list: async (path) => ((await computer?.list(path)) ?? []) as FileEntry[],
    }),
    permissions.setPermissionsWorkerTransport({
      loadPermissions: () =>
        Promise.resolve([...saved].map(([appId, value]) => ({ appId, value }))),
      setPermission: (appId, value) => {
        if (value === "ask") saved.delete(appId);
        else saved.set(appId, value);
        return Promise.resolve();
      },
    }),
  );
});
afterAll(() => {
  for (const release of releases) release();
});
beforeEach(() => {
  saved.clear();
  asked.length = 0;
  answer = false;
});

const A = "a".repeat(64);
const B = "b".repeat(64);
const program = (digest: string, name = "Game") => ({
  name,
  path: `/Home/Games/${name}.exe`,
  folder: null,
  digest,
});

test("two answers, no default, and Cancel saves nothing", async () => {
  expect(await emulatedAccess(program(A))).toBeNull();
  expect(saved.size).toBe(0);
  expect(asked).toMatchObject([
    {
      title: "Run “Game”?",
      okLabel: "Run",
      defaultButton: "none",
      extraButtons: [{ label: "Run with My Files", value: "files" }],
    },
  ]);
  answer = true;
  expect(await emulatedAccess(program(A))).toBe("own");
  answer = "files";
  expect(await emulatedAccess(program(B))).toBe("files");
  expect(asked).toHaveLength(3);
});

test("the answer belongs to the content, whatever the file is called", async () => {
  answer = "files";
  await emulatedAccess(program(A));
  expect(await emulatedAccess(program(A, "Renamed"))).toBe("files");
  expect(asked).toHaveLength(1);
  answer = true;
  expect(await emulatedAccess(program(B))).toBe("own");
  expect(asked).toHaveLength(2);
});

test("two starts at once ask once", async () => {
  answer = true;
  expect(await Promise.all([emulatedAccess(program(A)), emulatedAccess(program(A))])).toEqual([
    "own",
    "own",
  ]);
  expect(asked).toHaveLength(1);
});

test("a Never in Settings refuses, whichever answer it was", async () => {
  for (const access of ["own", "files"] as const) {
    saved.clear();
    saved.set(permissions.emulatedKey(access, A, "Game"), "never");
    saved.set(permissions.emulatedKey(access === "own" ? "files" : "own", A, "Game"), "always");
    let refused = "";
    await emulatedAccess(program(A)).catch((error: unknown) => {
      refused = String(error);
    });
    expect(refused).toContain("You chose never to run “Game”");
  }
  expect(asked).toEqual([]);
});

test("a program that changed itself takes its answer along", async () => {
  saved.set(permissions.emulatedKey("own", A, "Game"), "always");
  await carryAnswer("own", A, B, "Game", true);
  expect([await emulatedAnswer(A), await emulatedAnswer(B)]).toEqual([null, "own"]);
  // Its original is still there.
  await carryAnswer("own", B, A, "Game", false);
  expect([await emulatedAnswer(A), await emulatedAnswer(B)]).toEqual(["own", "own"]);
});

test("no answer is carried to more access, over a Never, or once it was taken back", async () => {
  saved.set(permissions.emulatedKey("own", A, "Game"), "always");
  await carryAnswer("files", A, B, "Game", true);
  expect(await emulatedAnswer(B)).toBeNull();
  await carryAnswer("own", "c".repeat(64), B, "Game", true);
  expect(await emulatedAnswer(B)).toBeNull();
  saved.set(permissions.emulatedKey("own", B, "Game"), "never");
  await carryAnswer("own", A, B, "Game", true);
  expect([await emulatedAnswer(A), await emulatedAnswer(B)]).toEqual(["own", "never"]);
});

test("a digest tells forks, names and files apart", async () => {
  expect(await contentDigest(["abc"])).toBe(
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  const digests = await Promise.all([
    contentDigest(["ab", "c"]),
    contentDigest(["a", "bc"]),
    contentDigest(["abc", ""]),
    codeDigest([{ path: "", parts: ["abc"] }]),
    codeDigest([{ path: "x.dll", parts: ["abc"] }]),
  ]);
  expect(new Set(digests).size).toBe(5);
  const two = [
    { path: "", parts: ["a"] },
    { path: "x.dll", parts: ["b"] },
  ];
  expect(await codeDigest(two)).toBe(await codeDigest([...two].reverse()));
  const digested = await Promise.all(
    two.map(async ({ path, parts }) => ({ path, digest: await contentDigest(parts) })),
  );
  expect(await digestOfCode(digested)).toBe(await codeDigest(two));
});

test("a folder that holds other things is nobody's own", async () => {
  const programs = "/Home/Library/berrrywine/Programs";
  for (const path of [
    "/x.exe",
    "/Home/x.exe",
    "/Home/Desktop/x.exe",
    "/Home/Downloads/x.exe",
    "/Home/Descargas/x.exe",
    "/Home/Videos/x.exe",
    "/Home/Documents/x.exe",
    "/Home/Library/x.exe",
    "/Home/Library/notes/x.exe",
    "/Neighbors/ann/x.exe",
    "/Neighbors/ann/Shared/x.exe",
    `${programs}/x.exe`,
  ])
    expect([path, await ownFolder(path, programs)]).toEqual([path, null]);
  // The same folders in the spelling of a disk that ignores case.
  for (const path of ["/Home/desktop/x.exe", "/home/DESCARGAS/x.exe"])
    expect([path, await ownFolder(path, programs)]).toEqual([path, null]);
  for (const dir of ["/Home/Desktop/Game", "/Home/Descargas/Game/bin", `${programs}/Game`])
    expect(await ownFolder(`${dir}/x.exe`, programs)).toBe(dir);
});

test("the top of a disc is the program's, that of a disk with other things is not", async () => {
  const own = (path: string) => ownFolder(path, "/Home/Library/berrrywine/Programs");
  expect(await own("/Game CD/setup.exe")).toBe("/Game CD");
  expect(await own("/run/media/ann/CD/setup.exe")).toBe("/run/media/ann/CD");
  expect(await own("/Stick/setup.exe")).toBeNull();
  expect(await own("/run/media/ann/STICK/setup.exe")).toBeNull();
  expect(await own("/run/media/ann/STICK/Game/setup.exe")).toBe("/run/media/ann/STICK/Game");
  // Read-only too, and no disc.
  expect(await own("/Apps/setup.exe")).toBeNull();
});

test("what the computer knows of a folder counts before its name", async () => {
  const programs = "/Home/Library/berrrywine/Programs";
  const own = (path: string) => ownFolder(path, programs);
  kinds.set("/run/media/ann/NEW", "wide").set("/run/media/ann/MAC", "disc");
  // A link to Documents; and Yore's own, where only the app puts programs.
  kinds.set("/Home/papers", "wide").set(`${programs}/Game`, "wide");
  expect(await own("/run/media/ann/NEW/setup.exe")).toBeNull();
  expect(await own("/run/media/ann/MAC/setup.exe")).toBe("/run/media/ann/MAC");
  expect(await own("/Home/papers/x.exe")).toBeNull();
  expect(await own(`${programs}/Game/x.exe`)).toBe(`${programs}/Game`);
  kinds.clear();
});

/** A disk with these files, and what was done to it. */
function diskOf(paths: string[], links: Record<string, string> | null = null) {
  const done: string[] = [];
  const did =
    (name: string) =>
    (...args: unknown[]) => {
      done.push([name, ...args.filter((it) => typeof it === "string")].join(" "));
      return Promise.resolve();
    };
  const files: DriveFiles = {
    stat: (path) =>
      Promise.resolve(
        paths.some((it) => it.startsWith(`${path}/`))
          ? { type: "folder" }
          : paths.includes(path)
            ? { type: "file" }
            : null,
      ),
    list: (path) => {
      const from = path === "/" ? "/" : `${path}/`;
      const names = paths.filter((it) => it.startsWith(from)).map((it) => it.slice(from.length));
      return Promise.resolve(
        [...new Set(names.map((it) => it.split("/")[0] ?? ""))].map((name) => ({ name })),
      );
    },
    readBlob: (path) => Promise.resolve(new Blob([path])),
    write: did("write"),
    mkdir: did("mkdir"),
    remove: did("remove"),
    move: did("move"),
    patch: did("patch"),
    readFork: (path) => Promise.resolve(new Blob([path])),
    ...(links && {
      realPath: (path) => {
        for (const [link, to] of Object.entries(links))
          if (path === link || path.startsWith(`${link}/`))
            return to
              ? Promise.resolve(to + path.slice(link.length))
              : Promise.reject(new Error("ELOOP"));
        return Promise.resolve(path);
      },
    }),
  };
  return { files, done };
}
/** Whose folder each program is in, on a computer with these links: null for one
 *  that gets a folder made for it. */
async function ownOn(
  links: Record<string, string>,
  programs: string,
  dirs: Record<string, string | null>,
) {
  computer = diskOf(["/Home/a.txt", ...Object.keys(links)], links).files;
  try {
    for (const [dir, own] of Object.entries(dirs))
      expect([dir, await ownFolder(`${dir}/x.exe`, programs)]).toEqual([dir, own]);
  } finally {
    computer = null;
  }
}
const PROGRAMS = "/Home/Library/berrrywine/Programs";

test("Documents that is a link to another disk is nobody's own by either way", () =>
  ownOn({ "/Home/Documents": "/mnt/big/Papers" }, PROGRAMS, {
    "/Home/Documents": null,
    "/mnt/big/Papers": null,
    // Around them.
    "/mnt/big": null,
    // A folder in there is, and it is asked about and given by one path.
    "/Home/Documents/Game": "/mnt/big/Papers/Game",
    "/mnt/big/Papers/Game": "/mnt/big/Papers/Game",
    "/mnt/big/Game": "/mnt/big/Game",
  }));

test("a home folder that is a link keeps what is private in it", async () => {
  const links = { "/Home": "/var/home/ann" };
  await ownOn(links, PROGRAMS, {
    "/var/home/ann": null,
    "/var/home/ann/Documents": null,
    "/var/home/ann/Downloads": null,
    "/var/home/ann/.ssh": null,
    "/var/home/ann/.config/yore": null,
    "/var/home/ann/Library/notes": null,
    [PROGRAMS]: null,
    "/var/home/ann/Library/berrrywine/Programs": null,
    "/var/home/ann/Library/berrrywine/Programs/App":
      "/var/home/ann/Library/berrrywine/Programs/App",
    "/Home/Game": "/var/home/ann/Game",
    "/var/home/ann/Game": "/var/home/ann/Game",
  });
  computer = diskOf(["/Home/a.txt"], links).files;
  for (const path of ["/Home/.ssh", "/var/home/ann/.ssh/id", "/var/home/ann/Library/x"])
    expect([path, await isPrivate(path)]).toEqual([path, true]);
  expect(await isPrivate("/var/home/ann/Documents")).toBe(false);
  computer = null;
});

test("the games' folder may be a link, and a game's folder is still the game's", async () => {
  const games = folder("games");
  await ownOn({ [games]: "/mnt/big/Play" }, games, {
    [games]: null,
    "/mnt/big/Play": null,
    [`${games}/Keen`]: "/mnt/big/Play/Keen",
    "/mnt/big/Play/Keen": "/mnt/big/Play/Keen",
  });
  // One that is all of the home folder opens nothing that is private in there.
  await ownOn({ [games]: "/Home" }, games, {
    "/Home/.ssh/keys": null,
    "/Home/Library/notes": null,
    "/Home/Keen": "/Home/Keen",
  });
});

test("a link in a game's folder does not make what it leads to the game's", async () => {
  const games = folder("games");
  await ownOn(
    { [`${games}/Keen/papers`]: "/Home/Documents", [`${games}/Evil`]: "/Home/.ssh/keys" },
    games,
    { [`${games}/Keen/papers`]: null, [`${games}/Evil`]: null, [`${games}/Keen`]: `${games}/Keen` },
  );
  // Nor is a program that is a link itself in the folder the link is in.
  await ownOn({ [`${games}/Keen/x.exe`]: "/Home/Documents/x.exe" }, games, {
    [`${games}/Keen`]: null,
  });
});

test("what a hidden file of the home folder is a link to is nobody's own", () =>
  ownOn(
    { "/Home/.config": "/Home/Setup/config", "/Home/.all": "/Home", "/Home/.gone": "" },
    PROGRAMS,
    {
      "/Home/Setup/config/app": null,
      "/Home/Setup": null,
      "/Home/Setup/other": "/Home/Setup/other",
      "/Home/Game": "/Home/Game",
    },
  ));

test("a game's folder on the disk that .games leads to is the game's", async () => {
  const links = {
    "/Home/.games": "/mnt/big/Play",
    "/Home/.face": "/mnt/big/Play/Keen Art/me.png",
    "/Home/.saves": "/mnt/big/Play/saves",
  };
  await ownOn(links, PROGRAMS, {
    "/mnt/big/Play/Keen": "/mnt/big/Play/Keen",
    "/mnt/big/Play/Apogee/Keen": "/mnt/big/Play/Apogee/Keen",
    "/Home/.games/Keen": "/mnt/big/Play/Keen",
    // It leads there itself, or something hidden is in it.
    "/mnt/big/Play": null,
    "/Home/.games": null,
    "/mnt/big": null,
    "/mnt/big/Play/saves": null,
    "/mnt/big/Play/Keen Art": null,
    "/mnt/big/Play/.keys/x": null,
    "/Home/.games/.keys": null,
    "/Home/.other/Keen": null,
  });
  await ownOn({ "/Home/.games": "/mnt/big/Play", "/Home": "/var/home/ann" }, PROGRAMS, {
    "/mnt/big/Play/Keen": "/mnt/big/Play/Keen",
  });

  const paths = ["/Home/a.txt", ...Object.keys(links), "/mnt/big/Play/Keen/data/1"];
  computer = diskOf([...paths, "/mnt/big/Play/Other/x"], links).files;
  try {
    // The game sees its own folder, and no other program sees that.
    const own = programView(computer, "/mnt/big/Play/Keen");
    expect(await (await own.readBlob("/mnt/big/Play/Keen/data/1")).text()).not.toBe("");
    expect(await own.stat("/mnt/big/Play/Other/x")).toBeNull();
    expect(await programView(computer, "/mnt/big").stat("/mnt/big/Play/Keen/data/1")).toBeNull();
    expect(await isPrivate("/mnt/big/Play/Keen/data/1")).toBe(true);
  } finally {
    computer = null;
  }
});

test("what every other hidden link leads to stays private, on any disk", async () => {
  for (const name of [".ssh", ".config", ".mozilla", ".wine", ".anything"])
    await ownOn({ [`/Home/${name}`]: "/mnt/big/moved" }, PROGRAMS, {
      "/mnt/big/moved/app": null,
      [`/Home/${name}/app`]: null,
      "/mnt/big/moved": null,
      "/mnt/big/Game": "/mnt/big/Game",
    });
  // Also what .games leads to, when it is among settings or in the home folder,
  // or when another link leads there too, or to something below.
  await ownOn({ "/Home/.games": "/mnt/big/.config/x" }, PROGRAMS, {
    "/mnt/big/.config/x/app": null,
    "/Home/.games/app": null,
  });
  await ownOn({ "/Home/.games": "/Home/Play" }, PROGRAMS, {
    "/Home/Play/Keen": null,
    "/Home/.games/Keen": null,
  });
  await ownOn({ "/Home/.games": "/mnt/big/moved", "/Home/.config": "/mnt/big/moved" }, PROGRAMS, {
    "/mnt/big/moved/app": null,
    "/Home/.games/app": null,
  });
  await ownOn({ "/Home/.games": "/mnt/big", "/Home/.ssh": "/mnt/big/keys" }, PROGRAMS, {
    "/mnt/big/keys/app": null,
    "/mnt/big/Game": "/mnt/big/Game",
  });
});

test("what the computer says holds other things is nobody's own, whatever its name", async () => {
  kinds.set("/run/media/ann/NEW", "wide").set("/run/media/ann/MAC", "disc");
  // Yore's own is private and so counts as wide; only the app puts programs there.
  kinds.set(`${PROGRAMS}/App`, "wide");
  try {
    await ownOn({ "/Home/stick": "/run/media/ann/NEW" }, PROGRAMS, {
      "/run/media/ann/NEW": null,
      "/Home/stick": null,
      "/Home/stick/Game": "/run/media/ann/NEW/Game",
      "/run/media/ann/MAC": "/run/media/ann/MAC",
      [`${PROGRAMS}/App`]: `${PROGRAMS}/App`,
    });
  } finally {
    kinds.clear();
  }
});

test("what lies on another computer is only ever copied from there", async () => {
  computer = diskOf([], { "/Home/ann": "/Neighbors/ann/Shared", "/Home/lost": "" }).files;
  const at = (dir: string) => programPlace(`${dir}/x.exe`, PROGRAMS);
  try {
    // Right in what a neighbor or a server shares it lies among other files.
    for (const dir of ["/Neighbors/ann", "/Neighbors/ann/Shared", "/Home/ann"])
      expect([dir, await at(dir)]).toEqual([dir, { folder: null, isShared: true }]);
    expect(await at("/run/user/7/servers/nas")).toEqual({ folder: null, isShared: true });
    // One with a folder to itself is copied with that.
    for (const dir of ["/Neighbors/ann/Shared/Game", "/run/user/7/servers/nas/a/Game"])
      expect(await at(dir)).toEqual({ folder: dir, isShared: true });
    // The computer knows of others, mounted by whoever.
    expect(await at("/mnt/nas/Game")).toEqual({ folder: "/mnt/nas/Game", isShared: true });
    expect(await at("/Home/Game")).toEqual({ folder: "/Home/Game", isShared: false });
    // One that cannot be told may be there.
    expect(await at("/Home/lost")).toEqual({ folder: null, isShared: true });
  } finally {
    computer = null;
  }
});

test("a folder of which it cannot be told where it is is nobody's own", () =>
  ownOn({ "/Home/Game": "", "/Home/Music": "" }, PROGRAMS, {
    "/Home/Game": null,
    // A disk that is not in takes nothing from the others.
    "/Home/Other": "/Home/Other",
  }));

test("a program's view asks the disk for the move it was asked for", async () => {
  const { files } = diskOf(["/Home/a.txt", "/Home/b.txt"]);
  const asked: unknown[] = [];
  const move: DriveFiles["move"] = (...args) => Promise.resolve(asked.push(args));
  const view = programView({ ...files, move }, "/Home");
  await view.move("/Home/a.txt", "/Home/b.txt", { overwrite: true });
  await view.move("/Home/a.txt", "/Home/c.txt");
  expect(asked).toEqual([
    ["/Home/a.txt", "/Home/b.txt", { overwrite: true }],
    ["/Home/a.txt", "/Home/c.txt", undefined],
  ]);
});
test("a folder with a hidden file in it neither goes nor has its place taken", async () => {
  const { files, done } = diskOf(["/Home/Old", "/Home/Old/.keep", "/Home/New", "/Home/Game"]);
  const kept: DriveFiles = {
    ...files,
    stat: (path) => Promise.resolve({ name: path.slice(6), type: "folder" }),
    list: async (path, options) =>
      (await files.list(path)).filter(
        ({ name = "" }) => options?.hidden === true || !name.startsWith("."),
      ),
  };
  const view = programView((await TakenFolder.take(kept, "/Home/Game")).over(kept), "/Home");
  expect(await view.list("/Home/Old")).toEqual([]);
  const tries = [
    view.remove("/Home/Old"),
    view.move("/Home/New", "/Home/Old", { overwrite: true }),
  ];
  expect(await Promise.allSettled(tries)).toMatchObject([
    { reason: { code: "ENOTEMPTY" } },
    { reason: { code: "ENOTEMPTY" } },
  ]);
  expect(done).toEqual([]);
});
const namesIn = async (files: DriveFiles, path: string) =>
  (await files.list(path)).map(({ name }) => name);
/** Every way to a path is closed, and nothing was done. */
async function closed(view: DriveFiles, path: string, done: string[], ok = "/Home/a.txt") {
  expect(await view.stat(path)).toBeNull();
  const tries = await Promise.allSettled([
    view.list(path),
    view.readBlob(path),
    view.readFork?.(path, "rsrc") ?? Promise.reject(new Error()),
    view.patch?.(path, {}) ?? Promise.reject(new Error()),
    view.write(path, {}),
    view.mkdir(path),
    view.remove(path),
    view.move(path, `${ok}2`),
    view.move(ok, path),
  ]);
  expect([path, tries.map(({ status }) => status)]).toEqual([path, tries.map(() => "rejected")]);
  expect(done).toEqual([]);
}

test("a program with the user’s files sees the home folder without its Library", async () => {
  const { files, done } = diskOf([
    "/Home/a.txt",
    "/Home/Library/executor/Profiles/x/System",
    "/Home/Library/berrrywine/Programs/App/app.ini",
    "/Home/Documents/Library/mine",
    "/Home/.config/yore/settings.sqlite",
    "/Neighbors/ann/b.txt",
  ]);
  const view = programView(files, "/Home");
  await closed(view, "/Home/.config/yore/settings.sqlite", done);
  expect(await namesIn(view, "/")).toEqual(["Home"]);
  expect(await namesIn(view, "/Home")).toEqual(["a.txt", "Documents"]);
  // Only the one in the home folder is the Library.
  expect(await namesIn(view, "/Home/Documents/Library")).toEqual(["mine"]);
  for (const path of [
    "/Home/Library",
    "/Home/Library/executor/Profiles",
    "/Home/Library/executor/Profiles/x/System",
    "/Home/Library/berrrywine/Programs/App/app.ini",
    // However it is spelled.
    "/Home/library/executor",
    "/Home/LIBRARY",
    "/Home/L\u0131brary",
    "/Home/\uff2c\uff49brary",
    "/Home/Lib\u200drary/executor",
    "/Home//Library",
    "/Home/./Library",
    "/Home/Documents/../Library",
    "/Home/../Neighbors/ann/b.txt",
    "/Neighbors/ann/b.txt",
    "/Homework",
  ])
    await closed(view, path, done);
});

test("nor does it see the hidden files at the top of the home folder", async () => {
  const { files, done } = diskOf(
    [
      "/Home/a.txt",
      "/Home/.ssh/id",
      "/Home/.profile",
      "/Home/.all/a.txt",
      "/Home/Documents/.draft",
      "/Home/Setup/profile",
      "/Home/Setup/notes",
      "/Home/link/id",
    ],
    {
      "/Home/link": "/Home/.ssh",
      "/Home/.profile": "/Home/Setup/profile",
      "/Home/.all": "/Home",
    },
  );
  const view = programView(files, "/Home");
  expect(await namesIn(view, "/Home")).toEqual(["a.txt", "Documents", "Setup"]);
  // Deeper down they are files like others.
  expect(await namesIn(view, "/Home/Documents")).toEqual([".draft"]);
  // What a hidden one is a link to is as private.
  expect(await namesIn(view, "/Home/Setup")).toEqual(["notes"]);
  for (const path of [
    "/Home/.ssh",
    "/Home/.ssh/id",
    "/Home/.SSH/id",
    "/Home/\u2024ssh/id",
    "/Home/.new",
    "/Home/.all/a.txt",
    "/Home/link/id",
    "/Home/Setup/profile",
  ])
    await closed(view, path, done);
  // Nor is what holds it moved to where it would be seen.
  expect(await Promise.allSettled([view.move("/Home/Setup", "/Home/Other")])).toMatchObject([
    { status: "rejected" },
  ]);
  expect(done).toEqual([]);
  // By itself such a folder is nobody's own.
  expect(
    await ownFolder("/Home/.config/app/x.exe", "/Home/Library/berrrywine/Programs"),
  ).toBeNull();
});

test("when it cannot be told what is hidden, nothing is there", async () => {
  const links: Record<string, string> = { "/Home/.odd": "" };
  const { files, done } = diskOf(["/Home/a.txt", "/Home/b", "/Home/.odd"], links);
  const view = programView(files, "/Home");
  await closed(view, "/Home/a.txt", done, "/Home/b");
  // What failed is asked again.
  links["/Home/.odd"] = "/Home/b";
  expect(await view.stat("/Home/a.txt")).not.toBeNull();
  expect(await view.stat("/Home/b")).toBeNull();
  const unlisted = programView(
    { ...files, list: () => Promise.reject(new Error("EACCES")) },
    "/Home",
  );
  expect(await unlisted.stat("/Home/a.txt")).toBeNull();
});

test("a hidden file made while the program runs is known before anything is changed", async () => {
  const paths = ["/Home/a.txt", "/Home/Setup/profile"];
  const links: Record<string, string> = {};
  const { files, done } = diskOf(paths, links);
  const view = programView(files, "/Home");
  expect(await view.stat("/Home/Setup/profile")).not.toBeNull();
  paths.push("/Home/.profile");
  links["/Home/.profile"] = "/Home/Setup/profile";
  for (const change of [
    () => view.write("/Home/Setup/profile", {}),
    () => view.move("/Home/Setup", "/Home/Other"),
  ])
    expect((await Promise.allSettled([change()]))[0].status).toBe("rejected");
  expect(done).toEqual([]);
  expect(await view.stat("/Home/Setup/profile")).toBeNull();
});

test("the Library stays where it is", async () => {
  const { files, done } = diskOf(["/Home/a.txt", "/Home/Library/x", "/Home/Documents/b"]);
  const view = programView(files, "/Home");
  const tries = await Promise.allSettled([
    view.move("/Home", "/Home/Documents/Home"),
    view.move("/Home/Documents", "/Home"),
    view.move("/Home/Documents", "/Home/Library"),
    view.move("/Home/Documents", "/Home/library"),
    view.remove("/Home"),
  ]);
  expect(tries.map(({ status }) => status)).toEqual(tries.map(() => "rejected"));
  expect(done).toEqual([]);
  await view.move("/Home/Documents", "/Home/Papers");
  await view.write("/Home/new", {});
  expect(done).toEqual(["move /Home/Documents /Home/Papers", "write /Home/new"]);
});

test("a link leads where it leads", async () => {
  const { files, done } = diskOf(
    [
      "/Home/a.txt",
      "/Home/link/executor",
      "/Home/out/x",
      "/Home/odd/x",
      "/Home/near/b",
      "/Home/Documents/b",
      "/Home/Library/x",
    ],
    {
      "/Home/link": "/Home/Library",
      "/Home/out": "/etc",
      "/Home/odd": "",
      "/Home/near": "/Home/Documents",
    },
  );
  const view = programView(files, "/Home");
  expect(await namesIn(view, "/Home")).toEqual(["a.txt", "near", "Documents"]);
  expect(await (await view.readBlob("/Home/near/b")).text()).toBe("/Home/near/b");
  for (const path of ["/Home/link/executor", "/Home/out/x", "/Home/odd/x"])
    await closed(view, path, done);
  // Nor is the Library reached when it is itself behind a link.
  const moved = diskOf(["/Home/a.txt", "/Home/Library/x", "/Home/Data/x"], {
    "/Home/Library": "/Home/Data",
  });
  await closed(programView(moved.files, "/Home"), "/Home/Data/x", moved.done);
  // A program with one folder does not leave it that way either.
  const own = diskOf(["/Home/Game/x", "/Home/Game/link/a.txt"], { "/Home/Game/link": "/Home" });
  await closed(
    programView(own.files, "/Home/Game"),
    "/Home/Game/link/a.txt",
    own.done,
    "/Home/Game/x",
  );
});

test("a folder goes only when nothing is in it, a link by itself", async () => {
  // Papers holds a link into the Library, which the program does not see.
  const links = {
    "/Home/Papers/link": "/Home/Library",
    "/Home/near": "/Home/Documents",
    "/Home/note": "/Home/a.txt",
  };
  const { files, done } = diskOf(
    ["/Home/a.txt", "/Home/note", "/Home/near/b", "/Home/Documents/b", "/Home/Papers/link/x"],
    links,
  );
  const empty = "/Home/Empty";
  const disk: DriveFiles = {
    ...files,
    stat: (path) => (path === empty ? Promise.resolve({ type: "folder" }) : files.stat(path)),
  };
  const view = programView(disk, "/Home");
  expect(await namesIn(view, "/Home/Papers")).toEqual([]);
  // A disk that does not tell a link from the folder it leads to: that stays.
  for (const path of ["/Home/Papers", "/Home/Documents", "/Home/near"])
    expect([path, (await Promise.allSettled([view.remove(path)]))[0].status]).toEqual([
      path,
      "rejected",
    ]);
  expect(done).toEqual([]);
  await view.remove(empty);
  await view.remove("/Home/note");
  expect(done.splice(0)).toEqual([`remove ${empty}`, "remove /Home/note"]);
  // One that says so removes the link.
  const telling: DriveFiles = {
    ...disk,
    stat: async (path) => {
      const it = await disk.stat(path);
      return it && path === "/Home/near" ? { ...it, linkTarget: "/Home/Documents" } : it;
    },
  };
  await programView(telling, "/Home").remove("/Home/near");
  expect(done).toEqual(["remove /Home/near"]);
});

test("a folder in the Library is given by itself", async () => {
  const dir = "/Home/Library/executor/Kept/Game";
  const { files, done } = diskOf([`${dir}/x`, "/Home/Library/executor/Mac/y", "/Home/a.txt"]);
  const view = programView(files, dir);
  expect(await namesIn(view, dir)).toEqual(["x"]);
  await view.move(`${dir}/x`, `${dir}/z`);
  expect(done.splice(0)).toHaveLength(1);
  for (const path of ["/Home/Library/executor/Mac/y", "/Home/a.txt"])
    await closed(view, path, done, `${dir}/x`);
});

test("the clipboard of a confined program follows the user's hands", () => {
  const key = (name: string, held: Partial<Record<"ctrl" | "shift" | "alt" | "meta", true>>) => ({
    key: name,
    ctrl: false,
    shift: false,
    alt: false,
    meta: false,
    ...held,
  });
  expect(OwnClipboard.pastes(key("v", { ctrl: true }))).toBe(true);
  expect(OwnClipboard.pastes(key("V", { meta: true, shift: true }))).toBe(true);
  expect(OwnClipboard.pastes(key("Insert", { shift: true }))).toBe(true);
  expect(OwnClipboard.pastes(key("v", {}))).toBe(false);
  expect(OwnClipboard.pastes(key("v", { ctrl: true, alt: true }))).toBe(false);
  expect(OwnClipboard.pastes(key("c", { ctrl: true }))).toBe(false);
  const clipboard = new OwnClipboard();
  expect(clipboard.mayCopy()).toBe(false);
  clipboard.touched();
  expect(clipboard.mayCopy()).toBe(true);
});

test("files on the computer's disk are told apart by what is in them, not by their length", async () => {
  const folder = mkdtempSync(join(tmpdir(), "yore-digest-"));
  try {
    const digest = async (text: string) => {
      const path = join(folder, text);
      writeFileSync(path, text);
      return contentDigest([await openAsBlob(path), "AppleDouble"]);
    };
    expect(await digest("abcde")).not.toBe(await digest("vwxyz"));
    expect(await digest("abcde")).toBe(await contentDigest(["abcde", "AppleDouble"]));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
