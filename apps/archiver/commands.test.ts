import { expect, test } from "bun:test";
import { computed, signal } from "../../sdk/std/signal.ts";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { buildArchiverView } from "./view.ts";
import type { ArchiverStore, ArcRow } from "./store.ts";

function recordingWindow(renderer: RecordingRenderer): Window {
  const root = new Window({
    frame: { name: "archiver-commands", noTitlebar: true, noResize: true },
  });
  const mounted = root.mount(renderer, "archiver-commands");
  root.own(() => mounted.unmount());
  windowSystem(root).reveal(false);
  return root;
}

// The path field measures its crumbs to keep the last one in view; answer
// every measurement with an empty box.
class MeasuringRenderer extends RecordingRenderer {
  override command(...args: Parameters<RecordingRenderer["command"]>) {
    const result = super.command(...args);
    if (args[1].type !== "measure" || result.type !== "none") return result;
    return {
      type: "rect" as const,
      rect: { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
    };
  }
}

function build(calls: string[]) {
  const file = {
    kind: "file",
    name: "a.txt",
    size: 1,
    mtime: 1,
    entry: { name: "a.txt", path: "a.txt", size: 1, mtime: 1 },
  } satisfies ArcRow;
  const selected = signal<ArcRow | null>(null);
  const cwd = signal<string[]>([]);
  const store = {
    archiveOpen: signal(true),
    archiveName: signal("a.zip"),
    cwd,
    selected,
    rows: signal<ArcRow[]>([file]),
    statusText: signal(""),
    preview: signal({ kind: "none", name: "", url: null, text: "", size: 0 }),
    canExtract: computed(() => selected.get() !== null),
    canView: computed(() => selected.get()?.kind === "file"),
    canGoUp: computed(() => cwd.get().length > 0),
    canGoBack: computed(() => cwd.get().length > 0),
    canGoForward: computed(() => false),
    viewMode: signal("list"),
    setViewMode() {},
    rowsAt: () => [file],
    isFolder: (at: string[]) => at.length === 0,
    folderNames: () => [],
    crumbs: signal<string[]>([]),
    iconVersion: signal(0),
    navigate() {},
    goUp: () => calls.push("up"),
    goBack: () => calls.push("back"),
    goForward: () => calls.push("forward"),
    selectRow: (row: ArcRow | null) => selected.set(row),
    openView: async (entry: { path: string }) => void calls.push(`view:${entry.path}`),
    closePreview() {},
    doExtract: async () => void calls.push("extract"),
    iconSpecFor: () => "file",
  } as unknown as ArchiverStore;
  return {
    view: buildArchiverView(recordingWindow(new MeasuringRenderer()), store),
    selected,
    cwd,
    file,
  };
}

test("Archiver declares its commands, no title list, and its toolbar as default", () => {
  const { view } = build([]);
  const win = view.root;
  const spec: Array<[string, string, string]> = [
    ["archiver.extract", "Extract", "download"],
    ["archiver.view", "View", "eye"],
    ["archiver.back", "Back", "arrow-left"],
    ["archiver.forward", "Forward", "arrow-right"],
    ["archiver.up", "Up", "arrow-up"],
  ];
  for (const [id, label, icon] of spec) {
    const command = win.command(id)!;
    expect([command.getLabel(), command.getIcon()]).toEqual([label, icon]);
  }
  expect(win.commands().filter((c) => c.id.startsWith("archiver.")).length).toBe(5);
  expect(win.getTitleCommands()).toEqual([]);
  // Back/Forward/Up lead the toolbar; the path field (the crumbs) and the
  // view switch are toolbar items; opening another archive is the document's Open….
  expect(win.toolbarEntries()).toEqual([
    "archiver.back",
    "archiver.forward",
    "archiver.up",
    "archiver.path",
    "archiver.mode",
    "archiver.extract",
    "archiver.view",
  ]);
  expect(win.toolbarItems().map((i) => i.id)).toEqual(["archiver.path", "archiver.mode"]);
  view.dispose();
});

test("the commands follow the store's state and drive it", async () => {
  const calls: string[] = [];
  const { view, selected, cwd, file } = build(calls);
  const win = view.root;

  const extract = win.command("archiver.extract")!;
  const viewCommand = win.command("archiver.view")!;
  const up = win.command("archiver.up")!;
  expect([extract.isEnabled(), viewCommand.isEnabled(), up.isEnabled()]).toEqual([
    false,
    false,
    false,
  ]);
  selected.set(file);
  cwd.set(["dir"]);
  expect([extract.isEnabled(), viewCommand.isEnabled(), up.isEnabled()]).toEqual([
    true,
    true,
    true,
  ]);
  extract.run();
  viewCommand.run();
  up.run();
  await Promise.resolve();
  win.command("archiver.back")!.run();
  expect(calls).toEqual(["extract", "view:a.txt", "up", "back"]);
  view.dispose();
});
