import { fixturePromise } from "../std/testing/promise.ts";
import { required as requireFixture } from "../std/testing/required.ts";
// A document window's rows are `doc.*` commands: New, Open…, Recents, Save…,
// Move…, Duplicate, Export, History, Revert to and Name This Version…, in the
// File group; the window's history is the fallback target of Undo and Redo;
// and the Command Palette's Document section lists them.

import { afterEach, expect, test } from "bun:test";
import { addEditCommands } from "../gui/internal/edit-commands.ts";
import { curatedList, groupList } from "../gui/internal/palette-model.ts";
import { menuOpening } from "../gui/internal/menu-tree.ts";
import { Window } from "../gui/toolkit.ts";
import { windowSystem } from "../gui/internal/window-system.ts";
import { widgetKernel } from "../gui/internal/widget-kernel-access.ts";
import { recordingEnvironment } from "../gui/test-environment.ts";
import { bindStorageHost, type StorageHost } from "../platform/storage-host.ts";
import { installDocumentCommands, type DocumentCfg } from "./documents.ts";
import type { AppVfs } from "./files/internal/vfs-instance.ts";
import { vfsAppDataFolder, vfsFolder } from "./files/internal/vfs-folders.ts";
import { createRealFileSystem } from "./files/internal/real-file-system.ts";
import { bunRealFileOperations } from "../platform/native/real-files.ts";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  setWindowHistory,
  setWindowRevert,
  type WindowHistory,
} from "./windows/internal/window-policy-state.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const memory = new Map<string, string>();
const host: StorageHost = {
  local: {
    get: (key) => memory.get(key) ?? null,
    set: (key, value) => void memory.set(key, value),
    delete: (key) => void memory.delete(key),
    clear: () => {
      memory.clear();
    },
    entries: () => [...memory],
  },
  session: {
    get: () => null,
    set: () => {},
    delete: () => {},
    clear: () => {},
    entries: () => [],
  },
  onLocalChange: () => () => {},
};
let unbind: (() => void) | null = null;
afterEach(() => {
  unbind?.();
  unbind = null;
  memory.clear();
});

/** One file, inode "inode-1", with two saved versions. */
function fakeVfs(path: string, existing: readonly string[] = []) {
  const watchers = new Set<(event: object) => void>();
  const vfs = {
    pathFor: (id: string) => fixturePromise(() => (id === "inode-1" ? path : null)),
    statById: () => fixturePromise(() => ({ id: "inode-1", path, modifiedAt: 1 })),
    stat: (at: string) => fixturePromise(() => (existing.includes(at) ? { path: at } : null)),
    isWritablePath: () => true,
    listVersionsById: () =>
      fixturePromise(() => [
        { vid: 2, ts: 2000, size: 1, label: "Named" },
        { vid: 1, ts: 1000, size: 1 },
      ]),
    watch: (_path: string, handler: (event: object) => void) => {
      watchers.add(handler);
      return { cancel: () => void watchers.delete(handler) };
    },
    folder: vfsFolder,
    appDataFolder: vfsAppDataFolder,
  } as unknown as AppVfs;
  return {
    vfs,
    write: () => {
      for (const watcher of Array.from(watchers)) watcher({ kind: "write", id: "inode-1" });
    },
  };
}

function fixture(path: string, extra: Partial<DocumentCfg> = {}, existing: string[] = []) {
  const files = fakeVfs(path, existing);
  const env = recordingEnvironment(800);
  const box = { left: 100, top: 10, right: 200, bottom: 30, width: 100, height: 20 };
  const command = env.renderer.command.bind(env.renderer);
  env.renderer.command = (tree, request) =>
    request.type === "measure" ? { type: "rect", rect: box } : command(tree, request);
  const win = new Window({ frame: { name: "notes.txt", document: true } });
  env.environment.mount(win);
  win.visible(true).activate();
  windowSystem(win).configure({ app: "text", instanceKey: "inode-1" });
  const removeEdit = addEditCommands(win);
  const cfg: DocumentCfg = {
    app: "text",
    appLabel: "Text",
    draftBody: { type: "txt", creator: "text", body: "" },
    open: () => {},
    vfs: files.vfs,
    exporter: { formats: ["pdf", "txt"], build: () => fixturePromise(() => "") },
    ...extra,
  };
  return {
    env,
    win,
    cfg,
    files,
    dispose(this: void) {
      removeEdit();
      env.environment.dispose();
    },
  };
}

function history(log: string[] = []): WindowHistory {
  let undone = false;
  const listeners = new Set<() => void>();
  const changed = () => {
    listeners.forEach((listener) => {
      listener();
    });
  };
  return {
    canUndo: () => !undone,
    undo: () => {
      undone = true;
      log.push("undo");
      changed();
    },
    canRedo: () => undone,
    redo: () => {
      undone = false;
      log.push("redo");
      changed();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    timeline: () => ({ steps: [], applied: 0, enabled: true }) as never,
  };
}

const docIds = (win: Window) =>
  win
    .commands()
    .map((c) => c.id)
    .filter((id) => id.startsWith("doc."));

test("the document commands come in order, in the File group", async () => {
  const { win, cfg, dispose } = fixture("/Home/Documents/Text/notes.txt");
  try {
    setWindowHistory(win, history());
    setWindowRevert(win, { apply: () => {} });
    const stop = installDocumentCommands(win, cfg);
    await tick();
    expect(docIds(win)).toEqual([
      "doc.new",
      "doc.open",
      "doc.recents",
      "doc.save",
      "doc.move",
      "doc.duplicate",
      "doc.export",
      "doc.history",
      "doc.revert",
      "doc.name-version",
    ]);
    const doc = win.commands().filter((c) => c.id.startsWith("doc."));
    expect(doc.every((c) => c.getGroup() === "File")).toBe(true);
    expect(doc.map((c) => c.getLabel())).toEqual([
      "New",
      "Open…",
      "Recents",
      "Save…",
      "Move…",
      "Duplicate",
      "Export",
      "History",
      "Revert to",
      "Name This Version…",
    ]);
    // Submenus: Recents and Revert fill their Menu as they open; Export lists its formats.
    expect(
      requireFixture(
        win.command("doc.recents"),
        'documents-commands.test.ts:172: expected win.command("doc.recents")',
      ).getSubmenu(),
    ).not.toBeNull();
    expect(
      requireFixture(
        win.command("doc.revert"),
        'documents-commands.test.ts:173: expected win.command("doc.revert")',
      ).getSubmenu(),
    ).not.toBeNull();
    expect(
      requireFixture(
        win.command("doc.export"),
        'documents-commands.test.ts:174: expected win.command("doc.export")',
      ).getSubmenu(),
    ).not.toBeNull();
    stop();
    expect(docIds(win)).toEqual([]);
  } finally {
    dispose();
  }
});

test("enabled follows the file: a draft saves, a document moves", async () => {
  const saved = fixture("/Home/Documents/Text/notes.txt");
  try {
    installDocumentCommands(saved.win, saved.cfg);
    await tick();
    expect(
      requireFixture(
        saved.win.command("doc.save"),
        'documents-commands.test.ts:187: expected saved.win.command("doc.save")',
      ).isEnabled(),
    ).toBe(false);
    expect(
      requireFixture(
        saved.win.command("doc.move"),
        'documents-commands.test.ts:188: expected saved.win.command("doc.move")',
      ).isEnabled(),
    ).toBe(true);
    expect(
      requireFixture(
        saved.win.command("doc.duplicate"),
        'documents-commands.test.ts:189: expected saved.win.command("doc.duplicate")',
      ).isEnabled(),
    ).toBe(true);
    // Nothing else was opened yet: Recents is greyed out.
    expect(
      requireFixture(
        saved.win.command("doc.recents"),
        'documents-commands.test.ts:191: expected saved.win.command("doc.recents")',
      ).isEnabled(),
    ).toBe(false);
  } finally {
    saved.dispose();
  }
  const draft = fixture("/Home/Library/text/Drafts/Draft");
  try {
    installDocumentCommands(draft.win, draft.cfg);
    await tick();
    expect(
      requireFixture(
        draft.win.command("doc.save"),
        'documents-commands.test.ts:199: expected draft.win.command("doc.save")',
      ).isEnabled(),
    ).toBe(true);
    expect(
      requireFixture(
        draft.win.command("doc.move"),
        'documents-commands.test.ts:200: expected draft.win.command("doc.move")',
      ).isEnabled(),
    ).toBe(false);
  } finally {
    draft.dispose();
  }
});

test("Recents lists the documents that still exist", async () => {
  unbind = bindStorageHost(host);
  memory.set(
    "yore.document.recents:Text",
    JSON.stringify(["/Home/Documents/Text/a.txt", "/Home/Documents/Text/gone.txt"]),
  );
  const { win, cfg, dispose } = fixture("/Home/Documents/Text/notes.txt", {}, [
    "/Home/Documents/Text/a.txt",
  ]);
  try {
    installDocumentCommands(win, cfg);
    await tick();
    const recents = requireFixture(
      win.command("doc.recents"),
      'documents-commands.test.ts:218: expected win.command("doc.recents")',
    );
    expect(recents.isEnabled()).toBe(true);
    const row = recents.menuItem();
    menuOpening(row);
    expect(row.items().map((item) => item.getText())).toEqual(["a.txt"]);
  } finally {
    dispose();
  }
});

test("a history that comes later adds History and Name This Version", async () => {
  const { win, cfg, dispose } = fixture("/Home/Documents/Text/notes.txt", { exporter: undefined });
  try {
    installDocumentCommands(win, cfg);
    await tick();
    expect(docIds(win)).toEqual([
      "doc.new",
      "doc.open",
      "doc.recents",
      "doc.save",
      "doc.move",
      "doc.duplicate",
    ]);
    setWindowHistory(win, history());
    await tick();
    setWindowRevert(win, { apply: () => {} });
    await tick();
    expect(docIds(win).slice(-3)).toEqual(["doc.history", "doc.revert", "doc.name-version"]);
    setWindowHistory(win, null);
    setWindowRevert(win, null);
    await tick();
    expect(docIds(win)).toHaveLength(6);
  } finally {
    dispose();
  }
});

test("doc commands added while a view is live outlast its hot rebuild", async () => {
  const { win, cfg, dispose } = fixture("/Home/Documents/Text/notes.txt", { exporter: undefined });
  try {
    installDocumentCommands(win, cfg);
    await tick();
    // The app's view is built (a content generation), and only then does its
    // history arrive: History, Revert to and Name This Version are added now.
    const disposeView = widgetKernel(win).beginContentGeneration();
    setWindowHistory(win, history());
    setWindowRevert(win, { apply: () => {} });
    await tick();
    expect(docIds(win).slice(-3)).toEqual(["doc.history", "doc.revert", "doc.name-version"]);
    // The dev loop rebuilds the view in place: the window system's commands stay.
    disposeView();
    expect(docIds(win)).toEqual([
      "doc.new",
      "doc.open",
      "doc.recents",
      "doc.save",
      "doc.move",
      "doc.duplicate",
      "doc.history",
      "doc.revert",
      "doc.name-version",
    ]);
    expect(win.command("edit.undo")).not.toBeNull();
  } finally {
    dispose();
  }
});

test("with no field focused, Undo and Redo run the window's history", async () => {
  const { win, cfg, dispose } = fixture("/Home/Documents/Text/notes.txt");
  try {
    const log: string[] = [];
    setWindowHistory(win, history(log));
    installDocumentCommands(win, cfg);
    await tick();
    const undo = requireFixture(
      win.command("edit.undo"),
      'documents-commands.test.ts:293: expected win.command("edit.undo")',
    );
    const redo = requireFixture(
      win.command("edit.redo"),
      'documents-commands.test.ts:294: expected win.command("edit.redo")',
    );
    expect(undo.isEnabled()).toBe(true);
    expect(redo.isEnabled()).toBe(false);
    expect(undo.run()).toBe(true);
    expect(log).toEqual(["undo"]);
    await tick();
    expect(undo.isEnabled()).toBe(false);
    expect(redo.isEnabled()).toBe(true);
    redo.run();
    expect(log).toEqual(["undo", "redo"]);
    // A history swapped in later is the target.
    const second: string[] = [];
    setWindowHistory(win, history(second));
    await tick();
    requireFixture(
      win.command("edit.undo"),
      'documents-commands.test.ts:308: expected win.command("edit.undo")',
    ).run();
    expect(second).toEqual(["undo"]);
    // And with none, there is nothing to undo.
    setWindowHistory(win, null);
    await tick();
    expect(
      requireFixture(
        win.command("edit.undo"),
        'documents-commands.test.ts:313: expected win.command("edit.undo")',
      ).isEnabled(),
    ).toBe(false);
  } finally {
    dispose();
  }
});

test("the palette's File page is the doc commands, each once", async () => {
  const { win, cfg, dispose } = fixture("/Home/Documents/Text/notes.txt");
  try {
    setWindowHistory(win, history());
    installDocumentCommands(win, cfg);
    await tick();
    const list = curatedList(win);
    const file = list.rows.find((row) => row.kind === "group" && row.group.title === "File");
    if (file?.kind !== "group") throw new Error("no File page");
    const commands = groupList(file.group).rows.flatMap((row) =>
      row.kind === "command" ? [row.command.id] : [],
    );
    expect(commands.filter((id) => id.startsWith("doc."))).toEqual(docIds(win));
    // Commands only: a document window has no menu rows of its own.
    expect(list.rows.every((row) => row.kind !== "menu")).toBe(true);
  } finally {
    dispose();
  }
});

test("a share that starts while the window stays active refuses Revert", async () => {
  unbind = bindStorageHost(host);
  const { win, cfg, dispose } = fixture("/Home/Documents/Text/notes.txt");
  try {
    let sharing = false;
    const flushed: string[] = [];
    setWindowRevert(win, {
      enabled: () => !sharing,
      flush: () => void flushed.push("flush"),
      apply: () => {},
    });
    installDocumentCommands(win, cfg);
    await tick();
    const revert = requireFixture(
      win.command("doc.revert"),
      'documents-commands.test.ts:351: expected win.command("doc.revert")',
    );
    expect(revert.isEnabled()).toBe(true);

    // A share begins; nothing told the commands. The shown state is stale,
    // but a row from the old list refuses to run.
    sharing = true;
    expect(revert.isEnabled()).toBe(true);
    const row = revert.menuItem();
    menuOpening(row);
    row.items()[0].click();
    await tick();
    expect(flushed).toEqual([]);

    // The palette opening reads the policy again.
    windowSystem(win).openCommandPalette();
    expect(revert.isEnabled()).toBe(false);
    windowSystem(win).closeCommandPalette();

    // And it comes back when the share ends.
    sharing = false;
    windowSystem(win).openCommandPalette();
    await tick();
    expect(revert.isEnabled()).toBe(true);
    windowSystem(win).closeCommandPalette();
  } finally {
    dispose();
  }
});

test("opening the palette re-reads a history that cannot say it changed", async () => {
  const { win, cfg, dispose } = fixture("/Home/Documents/Text/notes.txt");
  try {
    let undoable = false;
    const log: string[] = [];
    setWindowHistory(win, {
      canUndo: () => undoable,
      undo: () => void log.push("undo"),
      canRedo: () => false,
      redo: () => {},
    });
    installDocumentCommands(win, cfg);
    await tick();
    expect(
      requireFixture(
        win.command("edit.undo"),
        'documents-commands.test.ts:393: expected win.command("edit.undo")',
      ).isEnabled(),
    ).toBe(false);
    undoable = true;
    windowSystem(win).openCommandPalette();
    expect(
      requireFixture(
        win.command("edit.undo"),
        'documents-commands.test.ts:396: expected win.command("edit.undo")',
      ).isEnabled(),
    ).toBe(true);
    windowSystem(win).closeCommandPalette();
    // Running it asks the history once more.
    undoable = false;
    requireFixture(
      win.command("edit.undo"),
      'documents-commands.test.ts:400: expected win.command("edit.undo")',
    ).run();
    expect(log).toEqual([]);
  } finally {
    dispose();
  }
});

test("a real file keeps no versions: Revert to and Name This Version… are off", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "yore-doc-real-")));
  const path = join(root, "notes.txt");
  await writeFile(path, "hello");
  const vfs = createRealFileSystem({
    ops: { ...bunRealFileOperations(() => Promise.resolve(path)), homeDirectory: () => root },
    appDataRoot: join(root, "support"),
    closed: { yore: [] },
  });
  const id = requireFixture((await vfs.stat(path))?.id, "documents-commands.test.ts: real id");
  const env = recordingEnvironment(800);
  const win = new Window({ frame: { name: "notes.txt", document: true } });
  env.environment.mount(win);
  win.visible(true).activate();
  windowSystem(win).configure({ app: "text", instanceKey: id });
  try {
    setWindowHistory(win, history());
    setWindowRevert(win, { apply: () => {} });
    installDocumentCommands(win, {
      app: "text",
      appLabel: "Text",
      draftBody: { type: "txt", creator: "text", body: "" },
      open: () => {},
      vfs,
    });
    const move = requireFixture(win.command("doc.move"), "documents-commands.test.ts: doc.move");
    for (let i = 0; i < 100 && !move.isEnabled(); i++) await tick();
    // The file is real and writable: it moves. It has no history to go back to.
    expect(move.isEnabled()).toBe(true);
    expect(requireFixture(win.command("doc.revert"), "doc.revert").isEnabled()).toBe(false);
    expect(requireFixture(win.command("doc.name-version"), "doc.name-version").isEnabled()).toBe(
      false,
    );
  } finally {
    env.environment.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
