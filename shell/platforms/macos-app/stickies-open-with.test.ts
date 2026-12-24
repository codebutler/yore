// Standalone Stickies "Open With" handling: opening, editing, following,
// closing, and quitting external plain-text files outside stickiesDir().
import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TextArea, type Window } from "../../../sdk/gui/toolkit.ts";
import { recordingWindowEnvironment } from "../../../sdk/gui/test-environment.ts";
import type { WidgetNode } from "../../../sdk/gui/widget-kernel.ts";
import { bunRealFileOperations } from "../../../sdk/platform/native/real-files.ts";
import { bindStorageHost } from "../../../sdk/platform/storage-host.ts";
import { appWindows, loadAppModule, quitApp } from "../../../sdk/system/apps.ts";
import { createAppearancePreferences } from "../../../sdk/system/appearance/internal/preferences.ts";
import {
  list,
  remove,
  renameById,
  stat,
  writeText,
  type FileEntry,
} from "../../../sdk/system/files.ts";
import { openWithApp } from "../../../sdk/system/files/internal/open-with-app.ts";
import { setDialogWorkerTransport } from "../../../sdk/system/dialog/internal/transport.ts";
import { createRealFileSystem } from "../../../sdk/system/files/internal/real-file-system.ts";
import { closeWindow } from "../../../sdk/system/windows.ts";
import { createNativeStorage } from "../../../scripts/native/storage.ts";
import { manifest as stickiesManifest } from "../../../apps/stickies/manifest.ts";
import { stickiesDir } from "../../../apps/stickies/store.ts";
import { testHostPlatform } from "../../test-host-platform.ts";
import { startPackagedSession } from "./session.ts";
import type { SkiaApi } from "../../../sdk/platform/renderer/skia-api.ts";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function descendants(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(descendants)];
}

function findTextArea(win: WidgetNode): TextArea {
  const area = descendants(win).find((node): node is TextArea => node instanceof TextArea);
  if (!area) throw new Error("Sticky window has no TextArea");
  return area;
}

async function requireStat(path: string): Promise<FileEntry> {
  const entry = await stat(path);
  if (!entry) throw new Error(`Expected file to exist: ${path}`);
  return entry;
}

function requireStickyWindow(index = 0): Window {
  const win = appWindows("stickies")[index];
  if (!win) throw new Error(`Expected Stickies window at index ${String(index)}`);
  return win;
}

async function rejectionMessage(promise: Promise<unknown> | undefined): Promise<string> {
  if (!promise) return "";
  return promise.then(
    () => "",
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
}

async function until(condition: () => boolean, ms = 5_000): Promise<boolean> {
  for (let waited = 0; waited < ms; waited += 10) {
    if (condition()) return true;
    await Bun.sleep(10);
  }
  return condition();
}

async function stickiesSession() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "yore-stickies-open-with-")));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const documents = join(home, "Documents");
  const support = join(root, "support");
  const profile = join(root, "profile");
  await mkdir(documents, { recursive: true });
  await mkdir(profile, { recursive: true });

  const prefs = createNativeStorage(profile);
  const releaseStorage = bindStorageHost(prefs);
  cleanups.push(() => {
    releaseStorage();
    prefs.dispose();
  });

  const preferences = createAppearancePreferences(prefs, { dark: false, reducedMotion: false });
  cleanups.push(() => {
    preferences.dispose();
  });

  const screen = recordingWindowEnvironment(1024, 768, { host: null });
  cleanups.push(() => {
    screen.environment.dispose();
  });
  const timer = setInterval(() => {
    screen.scheduler.advance(16);
  }, 16);
  cleanups.push(() => {
    clearInterval(timer);
  });

  const files = createRealFileSystem({
    ops: { ...bunRealFileOperations(() => Promise.resolve(null)), homeDirectory: () => home },
    appDataRoot: support,
    closed: { yore: [] },
  });

  const session = await startPackagedSession(
    { initialApp: "stickies", catalog: { stickies: stickiesManifest } },
    files,
    {
      environment: screen.environment,
      // Nothing here reads a picture.
      kit: {} as SkiaApi,
      platform: testHostPlatform({ isApple: true }).platform,
      onSuspend: () => () => {},
      preferences,
      bindings: [],
    },
  );
  cleanups.push(() => session.dispose());
  return { root, home, documents, support, session, renderer: screen.renderer };
}

test("Open With opens an external plain-text file, edits persist, and closing preserves the file", async () => {
  const { documents, renderer } = await stickiesSession();
  const notePath = join(documents, "todo.txt");
  await writeFile(notePath, "Buy milk\nWalk dog");

  const entry = await requireStat(notePath);
  await openWithApp("stickies", entry);

  expect(appWindows("stickies")).toHaveLength(1);
  const win = requireStickyWindow(0);
  expect(win.getTitle()).toBe("todo.txt");
  const area = findTextArea(win);
  expect(area.getValue()).toBe("Buy milk\nWalk dog");
  // Did not create a blank managed note in stickiesDir().
  expect(await list(stickiesDir()).catch(() => [])).toEqual([]);

  // Opening the same external file again focuses the existing window without duplicating it.
  await openWithApp("stickies", entry);
  expect(appWindows("stickies")).toHaveLength(1);

  // Edit via input event and immediately close before the 400ms save debounce fires.
  renderer.emit({ type: "input", id: area.id, value: "Buy oat milk\nWalk dog" });
  expect(area.getValue()).toBe("Buy oat milk\nWalk dog");
  expect(await closeWindow(win)).toBe(true);
  expect(appWindows("stickies")).toHaveLength(0);

  // The external file stays on disk with the flushed edits (never moved to Trash).
  expect(await readFile(notePath, "utf8")).toBe("Buy oat milk\nWalk dog");

  // Re-opening the file opens a fresh sticky with the persisted text.
  const reopened = await requireStat(notePath);
  await openWithApp("stickies", reopened);
  expect(appWindows("stickies")).toHaveLength(1);
  expect(findTextArea(requireStickyWindow(0)).getValue()).toBe("Buy oat milk\nWalk dog");
});

test("opening multiple external files opens separate cascaded windows that close independently", async () => {
  const { documents } = await stickiesSession();
  const firstPath = join(documents, "one.txt");
  const secondPath = join(documents, "two.txt");
  await writeFile(firstPath, "first note");
  await writeFile(secondPath, "second note");

  await openWithApp("stickies", await requireStat(firstPath));
  await openWithApp("stickies", await requireStat(secondPath));

  const windows = appWindows("stickies");
  expect(windows).toHaveLength(2);
  expect(windows.map((w) => w.getTitle()).sort()).toEqual(["one.txt", "two.txt"]);
  const firstWin = requireStickyWindow(0);
  const secondWin = requireStickyWindow(1);
  expect(
    firstWin.frame().left !== secondWin.frame().left ||
      firstWin.frame().top !== secondWin.frame().top,
  ).toBe(true);

  expect(await closeWindow(firstWin)).toBe(true);
  expect(appWindows("stickies")).toHaveLength(1);
  expect(await readFile(firstPath, "utf8")).toBe("first note");
  expect(await readFile(secondPath, "utf8")).toBe("second note");
});

test("external stickies survive managed-folder sync alongside Stickies' own notes", async () => {
  const { documents } = await stickiesSession();
  const externalPath = join(documents, "scratch.md");
  await writeFile(externalPath, "# Ideas");

  const entry = await requireStat(externalPath);
  await openWithApp("stickies", entry);
  expect(appWindows("stickies").map((w) => w.getTitle())).toEqual(["scratch.md"]);

  // Opening Stickies with no path creates/opens a managed note in stickiesDir()
  // and runs syncAllStickies(); the external note must stay open beside it.
  const mod = (await loadAppModule("stickies")) as { show: (path?: string) => Promise<void> };
  await mod.show();
  const titles = appWindows("stickies")
    .map((w) => w.getTitle())
    .sort();
  expect(titles).toEqual(["Sticky 1", "scratch.md"]);
});

test("external stickies follow renames, external edits, and removals", async () => {
  const { documents } = await stickiesSession();
  const notePath = join(documents, "draft.txt");
  await writeFile(notePath, "first");

  const entry = await requireStat(notePath);
  const id = entry.id;
  if (!id) throw new Error("Expected file id");
  await openWithApp("stickies", entry);
  const win = requireStickyWindow(0);
  const area = findTextArea(win);
  expect(win.getTitle()).toBe("draft.txt");
  expect(area.getValue()).toBe("first");

  // Rename updates the sticky window title.
  const renamedPath = join(documents, "renamed.txt");
  await renameById(id, { name: "renamed.txt" });
  expect(await until(() => win.getTitle() === "renamed.txt")).toBe(true);

  // External write updates the sticky body live.
  await writeText(renamedPath, "updated externally");
  expect(await until(() => area.getValue() === "updated externally")).toBe(true);

  // Deleting the file detaches the external sticky window.
  await remove(renamedPath);
  expect(await until(() => appWindows("stickies").length === 0)).toBe(true);
});

test("quitting Stickies flushes pending external edits and leaves the file on disk", async () => {
  const { documents, session, renderer } = await stickiesSession();
  const notePath = join(documents, "memo.txt");
  await writeFile(notePath, "before quit");

  const entry = await requireStat(notePath);
  await openWithApp("stickies", entry);
  const win = requireStickyWindow(0);
  const area = findTextArea(win);
  renderer.emit({ type: "input", id: area.id, value: "saved on quit" });

  expect(await session.requestQuit()).toBe(true);
  expect(session.signal.aborted).toBe(true);
  expect(await readFile(notePath, "utf8")).toBe("saved on quit");
});

/** What the user answers when asked whose version stays, and what was asked. */
function answering(answer: string | null) {
  const asked: string[] = [];
  const user = { answer, asked };
  cleanups.push(
    setDialogWorkerTransport({
      message: (message: string) => {
        asked.push(message);
        return Promise.resolve(user.answer);
      },
      confirm: (message: string) => {
        asked.push(message);
        return Promise.resolve(true);
      },
    } as unknown as Parameters<typeof setDialogWorkerTransport>[0]),
  );
  return user;
}

async function textsIn(folder: string): Promise<string[]> {
  const names = await readdir(folder);
  return Promise.all(names.map((name) => readFile(join(folder, name), "utf8")));
}

test("another program's change does not replace what was typed unasked", async () => {
  const { documents, renderer } = await stickiesSession();
  const notePath = join(documents, "memo.txt");
  await writeFile(notePath, "first");
  await openWithApp("stickies", await requireStat(notePath));
  const area = findTextArea(requireStickyWindow(0));
  const user = answering("Use Theirs");

  renderer.emit({ type: "input", id: area.id, value: "typed by the user" });
  await writeFile(notePath, "theirs");
  expect(await until(() => area.getValue() === "theirs")).toBe(true);
  expect(user.asked).toHaveLength(1);
  expect(await readFile(notePath, "utf8")).toBe("theirs");
  expect(await textsIn(documents)).toContain("typed by the user");
});

test("a sticky stays open until it is said whose version stays", async () => {
  const { documents, renderer } = await stickiesSession();
  const notePath = join(documents, "memo.txt");
  await writeFile(notePath, "first");
  await openWithApp("stickies", await requireStat(notePath));
  const win = requireStickyWindow(0);
  const area = findTextArea(win);
  const user = answering(null);

  renderer.emit({ type: "input", id: area.id, value: "typed by the user" });
  await writeFile(notePath, "theirs");
  expect(await closeWindow(win)).toBe(false);
  expect(appWindows("stickies")).toHaveLength(1);
  expect(area.getValue()).toBe("typed by the user");
  expect(await readFile(notePath, "utf8")).toBe("theirs");

  user.answer = "Keep Mine";
  expect(await closeWindow(win)).toBe(true);
  expect(await readFile(notePath, "utf8")).toBe("typed by the user");
  expect(await textsIn(documents)).toContain("theirs");
});

test("what was typed as a sticky's file was removed becomes a note", async () => {
  const { documents, renderer } = await stickiesSession();
  const notePath = join(documents, "memo.txt");
  await writeFile(notePath, "first");
  await openWithApp("stickies", await requireStat(notePath));
  const area = findTextArea(requireStickyWindow(0));

  renderer.emit({ type: "input", id: area.id, value: "typed last" });
  await remove(notePath);
  let texts: string[] = [];
  for (let i = 0; i < 100 && !texts.length; i++) {
    await Bun.sleep(50);
    const notes = await list(stickiesDir()).catch(() => []);
    texts = await Promise.all(notes.map((note) => readFile(note.path ?? "", "utf8")));
  }
  expect(texts).toEqual(["typed last"]);
});

test("quitting Stickies keeps its notes and asks nothing", async () => {
  const { renderer } = await stickiesSession();
  const mod = (await loadAppModule("stickies")) as { show: (path?: string) => Promise<void> };
  await mod.show();
  const [note] = await list(stickiesDir());
  if (!note?.path) throw new Error("Expected a note");
  const user = answering(null);
  renderer.emit({ type: "input", id: findTextArea(requireStickyWindow(0)).id, value: "keep me" });

  await quitApp("stickies");
  expect(appWindows("stickies")).toHaveLength(0);
  expect(user.asked).toEqual([]);
  expect(await readFile(note.path, "utf8")).toBe("keep me");
});

test("folders and binary files are refused cleanly instead of opening garbled stickies", async () => {
  const { documents } = await stickiesSession();
  const folderPath = join(documents, "Subfolder");
  await mkdir(folderPath);
  const pngPath = join(documents, "picture.png");
  await writeFile(pngPath, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]));

  const mod = (await loadAppModule("stickies")) as {
    openFile: (entry: { path?: string }) => Promise<void> | undefined;
  };
  expect(await rejectionMessage(mod.openFile({ path: folderPath }))).toMatch(/Folders/i);
  expect(await rejectionMessage(mod.openFile({ path: pngPath }))).toMatch(/Only text files/);
  expect(appWindows("stickies")).toHaveLength(0);
});
