// Droplets on the real VM (its own worker, as on the desktop): what a dropped
// file's name may do, which files are droplets, and which scripts are asked
// about before they run.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { AppManifest } from "../system/apps.ts";
import * as apps from "../system/apps.ts";
import * as windows from "../system/windows.ts";
import * as toolkitWindows from "../system/windows/toolkit-app.ts";
import { bindFileSystem, type FileSystemHost } from "../system/files/internal/files-binding.ts";
import * as folders from "../system/scripting/internal/droplet-folder.ts";
import * as permissions from "../system/scripting/internal/permissions.ts";
import { dropletFiles } from "../system/scripting/internal/droplet-files.ts";
import {
  dropletIdForEntry,
  isDropletEntry,
} from "../system/scripting/internal/droplet-manifest.ts";
import { openEntry } from "../system/files/internal/file-opener.ts";
import { noteScriptEdited } from "../system/scripting/internal/script-run.ts";
import { bindTestStorage } from "../platform/storage-test-fixture.ts";
import { required } from "../std/testing/required.ts";
import { Console, Window, type ConsoleEntry } from "../gui/toolkit.ts";
import { openPathsWithDroplet, restoreDroplets, runWrenEntry, saveAsDroplet } from "./droplets.ts";

const DROPLETS = "/Home/Library/scripts/Droplets";

const OPENER = `
class Main is Droplet {
  static onOpen(path) {
    System.print("opened " + path.bytes.toList.toString)
  }
  static wipe() { System.print("wiped") }
}
`;

interface Rec {
  id: string;
  name: string;
  path: string;
  type: string;
  creator?: string;
  body?: string;
}

let disk: Rec[] = [];
let lines: string[] = [];
let registry: Record<string, AppManifest> = {};
let modules: Map<string, { openFile?(entry: unknown): unknown; show?(): unknown }>;
let saved: Record<string, "always" | "never">;
let questions: string[];
let answer: unknown;
let quits: string[];
let spies: Array<{ mockRestore(): void }> = [];
let releases: Array<() => void> = [];
let stop: (() => Promise<void>) | null = null;

function put(path: string, body: string, fields: Partial<Rec> = {}): Rec {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const rec: Rec = { id: `i${String(disk.length)}`, name, path, type: "wren", body, ...fields };
  disk.push(rec);
  return rec;
}

async function load(id: string) {
  const found = modules.get(id);
  if (found) return found;
  const made = (await required(registry[id], id).module()) as {
    create(): { openFile?(entry: unknown): unknown; show?(): unknown };
  };
  const app = made.create();
  modules.set(id, app);
  return app;
}

beforeEach(() => {
  disk = [];
  lines = [];
  registry = {};
  modules = new Map();
  saved = {};
  questions = [];
  answer = "once";
  quits = [];
  const byId = (id: string) => disk.find((r) => r.id === id);
  const fileSystem = {
    folder: (name: string) => `/Home/${name}`,
    invalidate() {},
    mkdir: () => Promise.resolve(),
    readById: (id: string) => {
      const rec = byId(id);
      return rec ? Promise.resolve(rec) : Promise.reject(new Error("ENOENT"));
    },
    stat: (path: string) =>
      Promise.resolve(
        path === DROPLETS ? { id: "dir" } : (disk.find((r) => r.path === path) ?? null),
      ),
    list: (dir: string) =>
      Promise.resolve(disk.filter((r) => r.path.slice(0, r.path.lastIndexOf("/")) === dir)),
    readBlob: () => Promise.resolve(new Blob([OPENER])),
    pathFor: (id: string) => Promise.resolve(byId(id)?.path ?? null),
    writeById: (id: string, rec: Partial<Rec>) =>
      Promise.resolve(Object.assign(required(byId(id), id), rec)),
    renameById: (id: string, { name }: { name: string }) =>
      Promise.resolve(Object.assign(required(byId(id), id), { name, path: `${DROPLETS}/${name}` })),
    watch: () => ({ cancel() {} }),
    listMounts: () => [{ path: "/Home" }, { path: "/Backup" }],
    isEjectable: (path: string) => path === "/Backup",
  };
  const appTable = apps.APPS;
  releases = [
    // Only what a droplet asks of a filesystem.
    bindFileSystem(fileSystem as unknown as FileSystemHost),
    bindTestStorage(new Map()),
  ];
  spies = [
    spyOn(folders, "dropletsDir").mockReturnValue(DROPLETS),
    spyOn(apps, "registerDynamicApp").mockImplementation(((id: string, row: AppManifest) => {
      registry[id] = row;
      appTable[id] = row;
    }) as never),
    spyOn(apps, "unregisterDynamicApp").mockImplementation(((id: string) => {
      Reflect.deleteProperty(registry, id);
      Reflect.deleteProperty(appTable, id);
    }) as never),
    spyOn(apps, "killApp").mockImplementation((() => {}) as never),
    spyOn(apps, "maybeQuit").mockImplementation((id: string) => {
      quits.push(id);
      modules.delete(id);
    }),
    spyOn(apps, "getProc").mockReturnValue({ setInterval() {} } as never),
    spyOn(apps, "loadAppModule").mockImplementation(load as never),
    spyOn(apps, "openApp").mockImplementation((async (id: string) =>
      (await load(id)).show?.()) as never),
    spyOn(windows, "showWindowGroup").mockImplementation((() => {}) as never),
    spyOn(toolkitWindows, "mountToolkitWindow").mockImplementation(((
      _options: unknown,
      build: (win: Window) => unknown,
    ) => {
      const win = new Window({ frame: { name: "console" } });
      build(win);
      return Promise.resolve({ win });
    }) as never),
    spyOn(Console.prototype, "appendEntries").mockImplementation(function (
      this: Console,
      entry: ConsoleEntry | readonly ConsoleEntry[],
    ) {
      for (const e of Array.isArray(entry) ? entry : [entry]) lines.push((e as ConsoleEntry).text);
      return this;
    } as never),
    spyOn(permissions, "loadPermissions").mockImplementation(() =>
      Promise.resolve(Object.entries(saved).map(([appId, value]) => ({ appId, value }))),
    ),
    spyOn(permissions, "setPermission").mockImplementation(((
      key: string,
      value: "always" | "never",
    ) => {
      saved[key] = value;
      return Promise.resolve();
    }) as never),
    spyOn(permissions, "askPermission").mockImplementation((_title, lead, subject, tail) => {
      questions.push(lead + subject + tail);
      return Promise.resolve(answer);
    }),
  ];
});

afterEach(async () => {
  await stop?.();
  stop = null;
  dropletFiles.clear();
  for (const id of Object.keys(registry)) apps.unregisterDynamicApp(id);
  for (const spy of spies) spy.mockRestore();
  for (const release of releases) release();
});

const opened = (path: string) =>
  `opened [${Array.from(new TextEncoder().encode(path)).join(", ")}]`;

test("a dropped file's name reaches the script as it is, whatever it is", async () => {
  const droplet = put(`${DROPLETS}/Sort.wren`, OPENER, { creator: "droplet:Sort" });
  stop = await restoreDroplets();
  const paths = [
    "/Home/50% off.pdf",
    "/Home/%(Main.wipe()).txt",
    '/Home/quo"te\\.txt',
    '/Home/") Main.wipe() ("',
    "/Home/new\nline.txt",
    "/Home/ünï🌶.txt",
  ];
  for (const path of paths) put(path, "", { type: "text" });
  await openPathsWithDroplet(droplet, paths);
  expect(lines).toEqual(["// running Sort.wren", ...paths.map(opened)]);
  // One question for the run, not one per file.
  expect(questions).toHaveLength(1);
});

test("only a script Save as Droplet marked is a droplet to drop on", async () => {
  const marked = put(`${DROPLETS}/Sort.wren`, OPENER, { creator: "droplet:Sort" });
  const plain = put(`${DROPLETS}/Plain.wren`, OPENER, { creator: "scribe" });
  const copies = [
    put("/Home/Desktop/Sort.wren", OPENER, { creator: "droplet:Sort" }),
    put("/Home/Trash/Sort.wren", OPENER, { creator: "droplet:Sort" }),
    put("/Neighbors/ada/Shared/Sort.wren", OPENER, { creator: "droplet:Sort" }),
    put("/Backup/Sort.wren", OPENER, { creator: "droplet:Sort" }),
  ];
  stop = await restoreDroplets();
  expect(dropletIdForEntry(marked)).toBe("droplet:Sort");
  for (const entry of [plain, ...copies]) expect(isDropletEntry(entry)).toBe(false);

  // Its entry under /Apps says the same; a neighbor's may not claim it.
  expect(isDropletEntry({ type: "app", appId: "droplet:Sort", path: "/Apps/Sort.app" })).toBe(true);
  expect(isDropletEntry({ type: "app", appId: "droplet:Plain", path: "/Apps/Plain.app" })).toBe(
    false,
  );
  expect(
    isDropletEntry({ type: "app", appId: "droplet:Sort", path: "/Neighbors/ada/Sort.app" }),
  ).toBe(false);
  // The mark leaves with the file, before the folder watch hears of it.
  expect(isDropletEntry({ ...marked, path: "/Home/Trash/Sort.wren" })).toBe(false);

  for (const entry of [plain, ...copies]) await openPathsWithDroplet(entry, ["/Home/Desktop"]);
  expect(lines).toEqual([]);
  expect(questions).toEqual([]);
});

test("a double-click runs a droplet's own file, and edits every other script", async () => {
  const marked = put(`${DROPLETS}/Sort.wren`, OPENER, { creator: "droplet:Sort" });
  const copy = put("/Home/Documents/Sort.wren", OPENER, { creator: "droplet:Sort" });
  const theirs = put("/Neighbors/ada/Shared/Sort.wren", OPENER, { creator: "droplet:Sort" });
  stop = await restoreDroplets();
  const edited: unknown[] = [];
  apps.registerDynamicApp("scribe", {
    label: "Scribe",
    opens: ["wren"],
    module: () =>
      Promise.resolve({
        create: () => ({ openFile: (entry: Rec) => void edited.push(entry.path) }),
      }),
  } as unknown as AppManifest);
  for (const entry of [copy, theirs]) await openEntry(entry);
  expect(edited).toEqual([copy.path, theirs.path]);
  expect(lines).toEqual([]);
  await openEntry(marked);
  expect(edited).toHaveLength(2);
  expect(lines).toEqual(["// running Sort.wren"]);
});

test("Save as Droplet marks the script, one already in the folder too", async () => {
  const outside = put("/Home/Documents/Sort.wren", OPENER, { creator: "scribe" });
  const inside = put(`${DROPLETS}/Plain.wren`, OPENER, { creator: "scribe" });
  stop = await restoreDroplets();
  for (const entry of [outside, inside]) {
    expect(isDropletEntry(entry)).toBe(false);
    const id = await saveAsDroplet(entry.id);
    expect(dropletIdForEntry(entry)).toBe(id);
  }
});

test("a script not written here is asked about, by name and place", async () => {
  const at = [
    ["/Neighbors/ada/Shared/Tidy.wren", "It is on your neighbor ada’s computer."],
    ["/Backup/Tidy.wren", "It is on Backup, a disc or drive."],
    [
      "/Home/Downloads/Tidy.wren",
      "It is in /Home/Downloads, and was not written in Scribe on this computer.",
    ],
  ] as const;
  for (const [path, where] of at) {
    questions = [];
    await runWrenEntry(put(path, OPENER));
    expect(questions).toEqual([`Allow Tidy to run? ${where}`]);
  }
});

test("a script whose record holds no text is read from its file", async () => {
  const rec = put("/Backup/Tidy.wren", "");
  delete rec.body;
  await runWrenEntry(rec);
  expect(questions).toHaveLength(1);
  expect(lines).toEqual(["// running Tidy.wren"]);
});

test("the answer is kept by the script's text, not by its path or name", async () => {
  answer = "always";
  await runWrenEntry(put("/Home/Downloads/Tidy.wren", OPENER));
  await runWrenEntry(put("/Home/Documents/Renamed.wren", OPENER));
  expect(questions).toHaveLength(1);
  expect(Object.keys(saved)).toHaveLength(1);
  expect(permissions.decisionSubject(required(Object.keys(saved)[0], "key"))).toMatchObject({
    kind: "script",
    name: "Tidy",
  });
  // Another text at the same path is another script.
  await runWrenEntry(put("/Home/Downloads/Tidy.wren", `${OPENER}\n// changed`));
  expect(questions).toHaveLength(2);
});

test("a refused script does not run, and shows nothing", async () => {
  answer = false;
  const script = put("/Home/Downloads/Tidy.wren", `System.print("ran")\n${OPENER}`);
  const refused = await runWrenEntry(script).then(
    () => null,
    (error: unknown) => error,
  );
  expect(refused).toMatchObject({ code: "CANCELLED" });
  expect(lines).toEqual([]);
  expect(quits).toEqual(["droplet:Tidy"]);
  // Asked again the next time: nothing was saved.
  answer = "never";
  await runWrenEntry(script).catch(() => {});
  expect(questions).toHaveLength(2);
  // A saved Never is not asked; it says where to change it.
  const denied = await runWrenEntry(script).then(
    () => null,
    (error: unknown) => error as Error & { code?: string },
  );
  expect(questions).toHaveLength(2);
  expect(denied?.message).toContain("Settings ▸ Security");
  expect(denied?.code).not.toBe("CANCELLED");
  expect(lines).toEqual([]);
});

test("a script typed in Scribe here runs without a question, edits included", async () => {
  const script = put("/Home/Documents/Mine.wren", OPENER);
  await noteScriptEdited(script.id, "", OPENER);
  await runWrenEntry(script);
  const next = `${OPENER}\n// two`;
  await noteScriptEdited(script.id, OPENER, next);
  await runWrenEntry(put("/Home/Documents/Mine copy.wren", next));
  expect(questions).toEqual([]);
});

test("editing a stranger's script here does not make it yours", async () => {
  const next = `${OPENER}\n// two`;
  const script = put("/Home/Downloads/Theirs.wren", next);
  await noteScriptEdited(script.id, OPENER, next);
  await runWrenEntry(script);
  expect(questions).toHaveLength(1);
});

test("editing a script that is always allowed keeps it running", async () => {
  answer = "always";
  await runWrenEntry(put("/Home/Downloads/Theirs.wren", OPENER));
  const next = `${OPENER}\n// two`;
  const edited = put("/Home/Documents/Theirs.wren", next);
  await noteScriptEdited(edited.id, OPENER, next);
  await runWrenEntry(edited);
  expect(questions).toHaveLength(1);
});
