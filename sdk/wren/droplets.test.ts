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
import { runFileAction } from "../system/files/internal/file-actions.ts";
import { openEntry } from "../system/files/internal/file-opener.ts";
import {
  checkMayStart,
  noteAppMade,
  noteScriptEdited,
  programDigest,
  wasWrittenHere,
} from "../system/scripting/internal/script-run.ts";
import { bindTestStorage } from "../platform/storage-test-fixture.ts";
import { required } from "../std/testing/required.ts";
import { Console, Window, type ConsoleEntry } from "../gui/toolkit.ts";
import * as dialogs from "../system/dialog.ts";
import * as runtime from "./runtime/runtime.ts";
import { blankProject, serializeProject } from "./runtime/project-model.ts";
import {
  madeAppVerbs,
  makeApp,
  openPathsWithDroplet,
  restoreDroplets,
  runWrenEntry,
  saveAsDroplet,
} from "./droplets.ts";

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
  app?: { kind: string };
  libraries?: Record<string, string>;
}

let disk: Rec[] = [];
let lines: string[] = [];
let registry: Record<string, AppManifest> = {};
/** What the app runtime and the launchers call on an app's instance. */
interface Instance {
  openFile?(entry: unknown): unknown;
  show?(): unknown;
  start?(): unknown;
  openUrl?(url: string): unknown;
  runFileAction?(action: string, ctx: { entry: unknown }): unknown;
  runInTerminal?(context: object, args: string[]): Promise<number>;
}

let modules: Map<string, Instance>;
/** The made apps' runs that started, by the text of their project. */
let runs: string[];
let alerts: string[];
let saved: Record<string, "always" | "never">;
let questions: string[];
let answer: unknown;
/** The window each question is a sheet on. */
let askedIn: unknown[];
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
    create(): Instance;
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
  askedIn = [];
  answer = "once";
  quits = [];
  runs = [];
  alerts = [];
  const byId = (id: string) => disk.find((r) => r.id === id);
  const fileSystem = {
    folder: (name: string) => `/Home/${name}`,
    appDataFolder: (id: string) => `/Home/Library/${id}`,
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
    statById: (id: string) => Promise.resolve(byId(id) ?? null),
    write: (path: string, rec: Partial<Rec>) =>
      Promise.resolve(put(path, rec.body ?? "", { type: "wrench", ...rec })),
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
    spyOn(apps, "getProc").mockReturnValue({
      setInterval() {},
      keepAlive: () => () => {},
    } as never),
    spyOn(apps, "loadAppModule").mockImplementation(load as never),
    spyOn(apps, "openApp").mockImplementation((async (id: string) =>
      (await load(id)).show?.()) as never),
    spyOn(apps, "quitApp").mockImplementation(((id: string) => {
      quits.push(id);
      modules.delete(id);
    }) as never),
    spyOn(dialogs, "alertDialog").mockImplementation(((message: string) => {
      alerts.push(message);
      return Promise.resolve();
    }) as never),
    // A made app's program, as far as this file goes: that it started.
    spyOn(runtime, "startRun").mockImplementation(((
      project: Parameters<typeof runtime.startRun>[0],
    ) => {
      runs.push(serializeProject(project));
      return {
        begin: () => true,
        raise() {},
        deliver() {},
        windows: () => [],
        callVerb: () => Promise.resolve("answered"),
        end() {},
        ended: Promise.resolve(),
      };
    }) as never),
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
    spyOn(permissions, "askPermission").mockImplementation(
      (_title, lead, subject, tail, detail) => {
        questions.push(`${lead}${subject}${tail}\n${detail?.path ?? ""}`);
        askedIn.push(detail?.parent ?? null);
        return Promise.resolve(answer);
      },
    ),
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
  for (const path of [
    "/Neighbors/ada/Shared/Tidy.wren",
    "/Backup/Tidy.wren",
    "/Home/Downloads/Tidy.wren",
  ]) {
    questions = [];
    await runWrenEntry(put(path, OPENER));
    expect(questions).toEqual([
      `Allow Tidy to run? It may not have been written on this computer.\n${path}`,
    ]);
  }
});

test("the question is a sheet on the window the start came from", async () => {
  const droplet = put(`${DROPLETS}/Sort.wren`, OPENER, { creator: "droplet:Sort" });
  const made = put(`${DROPLETS}/Made.wrench`, PROJECT, {
    creator: "droplet:Made",
    type: "wrench",
  });
  const elsewhere = put("/Home/Downloads/Tidy.wren", OPENER);
  put(FILE.path, "", { type: "text" });
  stop = await restoreDroplets();
  const folder = new Window({ frame: { name: "folder" } });
  const appId = (entry: Rec) => required(dropletIdForEntry(entry), entry.path);
  const open = (entry: Rec) => (parent: Window | null) =>
    openEntry({ type: "app", appId: appId(entry), path: `/Apps/${entry.name}` }, parent);
  const starts: Record<string, (parent: Window | null) => Promise<unknown>> = {
    "a script opened": open(droplet),
    "a made app opened": open(made),
    "Run on a droplet": (parent) => runWrenEntry(droplet, parent),
    "Run on another script": (parent) => runWrenEntry(elsewhere, parent),
    "a file dropped on a droplet": (parent) => openPathsWithDroplet(droplet, [FILE.path], parent),
    "a file dropped on a made app": (parent) => openPathsWithDroplet(made, [FILE.path], parent),
    "a made app's file action": (parent) => runFileAction(appId(made), "go", FILE, parent),
  };
  answer = "never";
  for (const [name, start] of Object.entries(starts)) {
    askedIn = [];
    for (const parent of [folder, null]) {
      // Refused, so the same start asks again.
      saved = {};
      await start(parent).catch(() => {});
    }
    expect([name, ...askedIn]).toEqual([name, folder, null]);
  }
});

test("a project that scripts changed names them in the question", async () => {
  const program = { kind: "app", name: "Tidy", path: "/Home/Tidy.wrench", text: PROJECT } as const;
  for (const changedBy of [["Helper"], ["Helper", "\u202eOther\n"], ["Helper", ""], [""]])
    await checkMayStart({ ...program, changedBy });
  expect(questions.map((asked) => asked.split("\n")[0])).toEqual([
    "Allow Tidy to run? “Helper” changed it since you last saved it.",
    "Allow Tidy to run? “Helper” and “Other” changed it since you last saved it.",
    "Allow Tidy to run? “Helper” and a script changed it since you last saved it.",
    "Allow Tidy to run? A script changed it since you last saved it.",
  ]);
});

test("a library is asked about once, for every project that uses it", async () => {
  answer = "always";
  const library = { kind: "library", name: "Contacts", path: "/Home/Contacts.wrench" } as const;
  await checkMayStart({ ...library, text: PROJECT });
  await checkMayStart({ ...library, text: PROJECT });
  expect(questions).toHaveLength(1);
  expect(questions[0]).toStartWith("Allow Contacts to run?");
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

test("a script with no Main is asked about; one whose Main cannot run is not run", async () => {
  answer = false;
  const print = 'System.print("ran")\n';
  await runWrenEntry(put("/Home/Downloads/Plain.wren", print)).catch(() => {});
  expect(questions).toHaveLength(1);
  expect(lines).toEqual([]);
  await runWrenEntry(put("/Home/Downloads/Bad.wren", `${print}class Main {}\n`));
  expect(questions).toHaveLength(1);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain("Main is not a Droplet");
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

test("a stranger's script stays theirs when it is emptied and put back", async () => {
  const script = put("/Home/Downloads/Theirs.wren", OPENER);
  await noteScriptEdited(script.id, OPENER, "");
  await noteScriptEdited(script.id, "", OPENER);
  await runWrenEntry(script);
  expect(questions).toHaveLength(1);
  // The user's own is emptied and written again as before.
  const mine = put("/Home/Documents/Mine.wren", `${OPENER}\n// mine`);
  await noteScriptEdited(mine.id, "", mine.body ?? "");
  await noteScriptEdited(mine.id, mine.body ?? "", "");
  await noteScriptEdited(mine.id, "", `${OPENER}\n// again`);
  mine.body = `${OPENER}\n// again`;
  await runWrenEntry(mine);
  expect(questions).toHaveLength(1);
});

test("a Never stands above having written it here", async () => {
  answer = "never";
  const script = put("/Home/Downloads/Theirs.wren", OPENER);
  const run = () =>
    runWrenEntry(script).then(
      () => "ran",
      (error: unknown) => String(error),
    );
  await run();
  // Typed or pasted into a file made here.
  await noteScriptEdited("new", "", OPENER);
  expect(await run()).toContain("Settings ▸ Security");
  expect(await wasWrittenHere({ text: OPENER })).toBe(false);
  // Nor is what comes of it the user's.
  const next = `${OPENER}\n// two`;
  await noteScriptEdited("new", OPENER, next);
  expect(await wasWrittenHere({ text: next })).toBe(false);
  // And one written here that got its Never later.
  await noteScriptEdited("other", "", next);
  await runWrenEntry(put("/Home/Documents/Two.wren", next));
  saved[permissions.scriptRunKey(await programDigest(next), "Two")] = "never";
  script.body = next;
  expect(await run()).toContain("Settings ▸ Security");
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

// ── Every way in ─────────────────────────────────────────────────────
// Whatever starts a program made from a file goes through the place that
// reads its text, and is asked there (script-run.ts). A door is what a
// launcher calls: droplets.ts for a drop and the Run menu, the registry
// (openApp / loadAppModule) for all the rest.

const PROJECT = serializeProject(blankProject());
const FILE = { id: "f", path: "/Home/a.txt" };

type Door = (id: string, entry: Rec) => unknown;
const DOORS: Record<string, Door> = {
  "the Start menu, /Apps, Startup, the Run dialog, Apps.launch": (id) => apps.openApp(id),
  "a double-click, an alias": (_, entry) => openEntry(entry),
  "a drop on its icon": (_, entry) => openPathsWithDroplet(entry, [FILE.path]),
  "a file opened with it": async (id) => (await load(id)).openFile?.(FILE),
};
const APP_DOORS: Record<string, Door> = {
  "a file action": async (id) => (await load(id)).runFileAction?.("go", { entry: FILE }),
  "a URL": async (id) => (await load(id)).openUrl?.("thing:one"),
  "Apps.tell": (id) => madeAppVerbs(id, ["go"])["go"]?.({}),
};

/** Goes through `door` to the file, which is a droplet or a made app. */
async function through(door: Door, fields: Partial<Rec> & { name: string; body: string }) {
  await stop?.();
  for (const id of Object.keys(registry)) apps.unregisterDynamicApp(id);
  dropletFiles.clear();
  modules.clear();
  disk = [];
  [questions, lines, runs, alerts, quits] = [[], [], [], [], []];
  const stem = fields.name.replace(/\.wren(ch)?$/, "");
  const entry = put(`${DROPLETS}/${fields.name}`, fields.body, {
    creator: `droplet:${stem}`,
    ...fields,
  });
  put(FILE.path, "", { type: "text" });
  stop = await restoreDroplets();
  const id = required(Object.keys(registry)[0], "registered");
  await Promise.resolve(door(id, entry)).catch(() => {});
}

for (const [name, door] of Object.entries({ ...DOORS, ...APP_DOORS })) {
  test(`a made app not made here is asked about: ${name}`, async () => {
    answer = false;
    const made = { name: "Made.wrench", type: "wrench", body: PROJECT };
    await through(door, made);
    expect(questions).toEqual([
      `Allow Made to run? It may not have been written on this computer.\n${DROPLETS}/Made.wrench`,
    ]);
    expect(runs).toEqual([]);
    // The user's own answer is no error to show.
    expect(alerts).toEqual([]);
    expect(quits).toEqual(["droplet:Made"]);

    // The name and the type say which loader reads it, never whether to ask.
    for (const fields of [
      { ...made, type: "wren" },
      { ...made, name: "Made.wren" },
    ]) {
      await through(door, fields);
      expect(questions).toHaveLength(1);
      expect(runs).toEqual([]);
    }

    answer = "once";
    await through(door, made);
    expect(questions).toHaveLength(1);
    expect(runs).toEqual([PROJECT]);
  });
}

for (const [name, door] of Object.entries(DOORS)) {
  test(`a script runs only when asked, whatever it calls itself: ${name}`, async () => {
    answer = false;
    const body = `System.print("ran")\n${OPENER}`;
    await through(door, { name: "Tidy.wren", type: "wren", body });
    expect(questions).toHaveLength(1);
    expect(lines).toEqual([]);
    // As a made app it is no project, and no Wren of it runs.
    answer = "once";
    for (const fields of [
      { name: "Tidy.wrench", type: "wren", body },
      { name: "Tidy.wrench", type: "wrench", body },
      { name: "Tidy.wren", type: "wrench", body },
    ]) {
      await through(door, fields);
      expect(lines).toEqual([]);
      expect(runs).toEqual([]);
    }
    // And a project that calls itself a script is asked about as one.
    await through(door, { name: "Made.wren", type: "wren", body: PROJECT });
    expect(runs).toEqual([]);
    expect(lines.join("\n")).not.toContain("ran");
  });
}

test("a made wallpaper or saver and a terminal program are asked about too", async () => {
  const start: Door = async (id) => {
    (await load(id)).start?.();
    // start() answers nothing: it is over once the program runs, or was refused and quit.
    while (!runs.length && !quits.length) await Bun.sleep(1);
  };
  for (const kind of ["wallpaper", "saver"]) {
    const made = { name: "Made.wrench", type: "wrench", body: PROJECT, app: { kind } };
    answer = false;
    await through(start, made);
    expect(questions).toHaveLength(1);
    expect(runs).toEqual([]);
    answer = "once";
    await through(start, made);
    expect(runs).toEqual([PROJECT]);
  }
  const sink = { write() {} };
  answer = false;
  await through(
    async (id) => (await load(id)).runInTerminal?.({ stdout: sink, stderr: sink }, []),
    {
      name: "Made.wrench",
      type: "wrench",
      body: PROJECT,
      app: { kind: "terminal" },
    },
  );
  expect(questions).toHaveLength(1);
  expect(quits).toEqual(["droplet:Made"]);
});

test("a made saver is asked about before it covers the screen, and once is one start", async () => {
  const may: boolean[] = [];
  const start: Door = async (id) => {
    const row = registry[id];
    // Quietly first (the idle wait), then as it is picked, then quietly again.
    for (const ask of [false, true, false]) may.push((await row?.mayStart?.(ask)) ?? true);
    if (!may.at(-1)) return;
    (await load(id)).start?.();
    while (!runs.length && !quits.length) await Bun.sleep(1);
    may.push((await row?.mayStart?.(false)) ?? true);
  };
  const made = { name: "Made.wrench", type: "wrench", body: PROJECT, app: { kind: "saver" } };
  answer = false;
  await through(start, made);
  expect(may.splice(0)).toEqual([false, false, false]);
  expect(questions).toHaveLength(1);
  expect(runs).toEqual([]);
  answer = "once";
  await through(start, made);
  expect(may.splice(0)).toEqual([false, true, true, false]);
  expect(questions).toHaveLength(1);
  expect(runs).toEqual([PROJECT]);
});

test("a saver picked and previewed at once is asked about once, and both have the answer", async () => {
  const may: boolean[] = [];
  const both: Door = async (id) => {
    const row = registry[id];
    may.push(
      ...(await Promise.all([true, true].map(async (ask) => (await row?.mayStart?.(ask)) ?? true))),
    );
  };
  const made = { name: "Made.wrench", type: "wrench", body: PROJECT, app: { kind: "saver" } };
  for (const [said, allowed] of [
    [false, false],
    ["once", true],
  ] as const) {
    answer = said;
    await through(both, made);
    expect(may.splice(0)).toEqual([allowed, allowed]);
    expect(questions).toHaveLength(1);
  }
});

test("Run starts Wren scripts and nothing else", async () => {
  for (const [name, type] of [
    ["Tidy.wrench", "wren"],
    ["Tidy.wren", "wrench"],
    ["Tidy.txt", "text"],
  ] as const) {
    const refused = await runWrenEntry(put(`/Home/Downloads/${name}`, OPENER, { type })).then(
      () => null,
      (error: unknown) => error as Error,
    );
    expect(refused?.message).toContain("not a Wren script");
  }
  expect(Object.keys(registry)).toEqual([]);
  expect(questions).toEqual([]);
});

test("an app made here runs without a question until something else writes it", async () => {
  const libraries = { "/Home/Library/L.wrench": "library" };
  await noteScriptEdited("s", "", PROJECT);
  await noteScriptEdited("l", "", "library");
  stop = await restoreDroplets();
  await makeApp({ sourceId: "s", name: "Made", body: PROJECT, libraries } as never);
  const rec = required(
    disk.find((r) => r.name === "Made.wrench"),
    "made",
  );
  const launch = async () => {
    modules.clear();
    await apps.openApp("droplet:Made");
  };
  await launch();
  expect(questions).toEqual([]);
  expect(runs).toHaveLength(1);
  // No field of the file says it: a library changed from outside asks.
  rec.libraries = { "/Home/Library/L.wrench": "another" };
  await launch();
  expect(questions).toHaveLength(1);
  // Making it again is making it here, once that library is the user's too.
  const from = { text: PROJECT, imported: ["another"] };
  await noteAppMade("s", PROJECT, rec.libraries, from);
  await launch();
  expect(questions).toHaveLength(2);
  await noteScriptEdited("l", "library", "another");
  await noteAppMade("s", PROJECT, rec.libraries, from);
  await launch();
  expect(questions).toHaveLength(2);
  // And so is an edit of its own file in Wrench.
  const next = serializeProject({
    ...blankProject(),
    project: { ...blankProject().project, name: "Two" },
  });
  await noteScriptEdited(rec.id, PROJECT, next, rec.libraries);
  rec.body = next;
  await launch();
  expect(questions).toHaveLength(2);
});

test("an app made from somebody else's project is asked about, until the user allows it", async () => {
  stop = await restoreDroplets();
  const make = () => makeApp({ sourceId: "s", name: "Made", body: PROJECT } as never);
  const launch = async () => {
    modules.clear();
    await apps.openApp("droplet:Made");
  };
  await make();
  await launch();
  expect(questions).toHaveLength(1);
  // Always, and an app made of it again is the user's.
  answer = "always";
  await launch();
  const next = serializeProject({
    ...blankProject(),
    project: { ...blankProject().project, name: "Two" },
  });
  await noteAppMade("s", next, {}, { text: PROJECT });
  required(
    disk.find((r) => r.name === "Made.wrench"),
    "made",
  ).body = next;
  await launch();
  expect(questions).toHaveLength(2);
});

test("a library somebody else wrote is not trusted for being used in an app made here", async () => {
  const theirs = OPENER;
  const libraries = { "/Home/Library/L.wrench": theirs };
  await noteScriptEdited("s", "", PROJECT);
  stop = await restoreDroplets();
  await makeApp({ sourceId: "s", name: "Made", body: PROJECT, libraries } as never);
  await apps.openApp("droplet:Made");
  expect(questions).toHaveLength(1);
  questions.length = 0;
  // The library, started as a program.
  await runWrenEntry(put("/Home/Downloads/L.wren", theirs));
  expect(questions).toHaveLength(1);
  // The library, in another app, and the project with it under another path.
  const other = serializeProject({
    ...blankProject(),
    project: { ...blankProject().project, name: "Other" },
  });
  const from: Array<Partial<Rec> & { name: string; body: string; asked: number }> = [
    { name: "Other.wrench", type: "wrench", body: other, libraries, asked: 1 },
    {
      name: "Moved.wrench",
      type: "wrench",
      body: PROJECT,
      libraries: { "/Home/Library/M.wrench": theirs },
      asked: 1,
    },
    // Without the library it is the text the user wrote, and nothing else.
    { name: "Bare.wrench", type: "wrench", body: PROJECT, asked: 0 },
  ];
  for (const { asked, ...fields } of from) {
    await through((id) => apps.openApp(id), fields);
    expect({ name: fields.name, asked: questions.length }).toEqual({ name: fields.name, asked });
  }
});
