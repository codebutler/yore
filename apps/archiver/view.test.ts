import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { computed, signal } from "../../sdk/std/signal.ts";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import type { WidgetEvent } from "../../sdk/platform/renderer/types.ts";
import { ColumnBrowser, DataTable, IconGrid, PdfPages, Window } from "../../sdk/gui/toolkit.ts";
import { buildArchiverView } from "./view.ts";
import type { ArchiverStore, ArchiverViewMode, ArcRow, PreviewState } from "./store.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";

function recordingWindow(renderer: RecordingRenderer, target = "test-window"): Window {
  const root = new Window({ frame: { name: target, noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, target);
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

function descendants(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

function press(id: WidgetNode["id"], clickCount = 1): WidgetEvent {
  return {
    type: "press",
    id,
    button: 0,
    clientX: 20,
    clientY: 20,
    clickCount,
    bounds: { left: 0, top: 0, right: 200, bottom: 30, width: 200, height: 30 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  };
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

test("Archiver retains its table, capability previews, commands, and lifecycle", async () => {
  const renderer = new MeasuringRenderer();
  const calls: string[] = [];
  const file = {
    kind: "file",
    name: "README.txt",
    size: 42,
    mtime: 1,
    entry: { name: "README.txt", path: "README.txt", size: 42, mtime: 1 },
  } satisfies ArcRow;
  const folder = {
    kind: "folder",
    name: "Documents",
    size: 10,
    path: ["Documents"],
  } satisfies ArcRow;
  const inner = {
    kind: "file",
    name: "draft.txt",
    size: 3,
    mtime: 1,
    entry: { name: "draft.txt", path: "Documents/draft.txt", size: 3, mtime: 1 },
  } satisfies ArcRow;
  const rows = signal<ArcRow[]>([folder, file]);
  const innerRows: ArcRow[] = [inner];
  const viewMode = signal<ArchiverViewMode>("list");
  const selected = signal<ArcRow | null>(null);
  const preview = signal<PreviewState>({
    kind: "none",
    name: "",
    url: null,
    text: "",
    size: 0,
  });
  const store = {
    archiveOpen: signal(true),
    archiveName: signal("proof.zip"),
    cwd: signal<string[]>([]),
    selected,
    rows,
    statusText: computed(() => `${String(rows.get().length)} entries`),
    preview,
    canExtract: computed(() => selected.get() !== null),
    canView: computed(() => selected.get()?.kind === "file"),
    canGoUp: computed(() => false),
    canGoBack: computed(() => false),
    canGoForward: computed(() => false),
    viewMode,
    setViewMode: (mode: ArchiverViewMode) => {
      viewMode.set(mode);
    },
    rowsAt: (at: string[]) => (at.length ? innerRows : rows.get()),
    crumbs: signal<string[]>([]),
    iconVersion: signal(0),
    async loadArchive() {},
    navigate(path: string[]) {
      calls.push(`navigate:${path.join("/")}`);
    },
    goUp() {
      calls.push("up");
    },
    goBack() {},
    goForward() {},
    isFolder: (at: string[]) => at.length === 0,
    folderNames: () => ["Documents"],
    selectRow(row: ArcRow | null) {
      selected.set(row);
    },
    openView(entry: typeof file.entry) {
      return fixturePromise(() => {
        calls.push(`view:${entry.path}`);
        preview.set({
          kind: "text",
          name: entry.name,
          url: null,
          text: "Retained preview",
          size: entry.size,
        });
      });
    },
    closePreview() {
      calls.push("close-preview");
      // A PDF is shown by PdfPages (it runs on every renderer), not a WebView.
      preview.set({ kind: "pdf", name: "x.pdf", url: null, text: "", size: 1 });
      expect(descendants(view.handle.root).some((node) => node instanceof PdfPages)).toBe(true);
      expect(descendants(view.handle.root).some((node) => node.kind === "web-view")).toBe(false);
      preview.set({ kind: "none", name: "", url: null, text: "", size: 0 });
    },
    doExtract() {
      return fixturePromise(() => {
        calls.push("extract");
      });
    },
    iconSpecFor() {
      return "file";
    },
    dispose() {},
  } as unknown as ArchiverStore;

  const view = buildArchiverView(recordingWindow(renderer), store);
  expect(renderer.mounts).toHaveLength(1);
  expect(view.handle.root.lifecycle).toBe("mounted");
  let nodes = descendants(view.handle.root);
  expect(nodes.some((node) => node.state.content.text === "README.txt")).toBe(true);
  // The toolbar slot: Back/Forward/Up, Extract and View are commands; the
  // shared path field (its root crumb names the archive) and the view switch
  // are toolbar items.
  // Opening another archive is the document command Open… (doc.open).
  const bar = view.handle.root
    .toolbarItems()
    .flatMap((item) =>
      item.getContent()
        ? descendants(
            requiredFixtureValue(
              item.getContent(),
              "Archiver retains its table, capability previews, commands, and lifecycle requires item.getContent()",
            ),
          )
        : [],
    );
  expect(bar.some((node) => node.state.content.text === "proof.zip")).toBe(true);
  // Back/Forward/Up are the window's commands, not buttons inside the field.
  for (const label of ["Back", "Forward", "Up"])
    expect(bar.some((node) => node.state.semantics.label === label)).toBe(false);
  expect(view.handle.root.toolbarEntries()).toEqual([
    "archiver.back",
    "archiver.forward",
    "archiver.up",
    "archiver.path",
    "archiver.mode",
    "archiver.extract",
    "archiver.view",
  ]);
  expect(view.handle.root.command("archiver.open")).toBeNull();
  // Previews are built when shown: nothing is open, so no player, PDF view
  // or text block exists yet (a renderer without video refuses only video).
  expect(nodes.some((node) => node.kind === "media-player")).toBe(false);
  expect(nodes.some((node) => node.kind === "web-view")).toBe(false);
  expect(
    nodes.some((node) => node.kind === "text" && node.state.content.textStyle === "codeBlock"),
  ).toBe(false);

  const row = nodes.find(
    (node) =>
      node.state.semantics.role === "row" &&
      descendants(node).some((child) => child.state.content.text === "README.txt"),
  );
  expect(row).toBeDefined();
  renderer.emit(
    press(
      requiredFixtureValue(
        row,
        "Archiver retains its table, capability previews, commands, and lifecycle requires row",
      ).id,
    ),
  );
  expect(selected.get()).toBe(file);

  nodes = descendants(view.handle.root);
  const viewCommand = requiredFixtureValue(
    view.handle.root.command("archiver.view"),
    'Archiver retains its table, capability previews, commands, and lifecycle requires view.root.command("archiver.view")',
  );
  expect(viewCommand.isEnabled()).toBe(true);
  viewCommand.run();
  await Promise.resolve();
  expect(calls).toEqual(["view:README.txt"]);
  expect(
    descendants(view.handle.root).find(
      (node) => node.kind === "text" && node.state.content.textStyle === "codeBlock",
    )?.state,
  ).toMatchObject({
    content: { text: "Retained preview" },
  });

  const close = descendants(view.handle.root).find((node) =>
    node.childNodes.some((child) => child.state.content.text === "Close"),
  );
  renderer.emit(
    press(
      requiredFixtureValue(
        close,
        "Archiver retains its table, capability previews, commands, and lifecycle requires close",
      ).id,
    ),
  );
  expect(calls).toEqual(["view:README.txt", "close-preview"]);
  expect(
    descendants(view.handle.root).some(
      (node) => node.kind === "text" && node.state.content.textStyle === "codeBlock",
    ),
  ).toBe(false);

  // Each kind builds its own preview, and only that one.
  for (const [kind, expected] of [
    ["audio", "media-player"],
    ["video", "media-player"],
    ["image", "image"],
  ] as const) {
    preview.set({ kind, name: `x.${kind}`, url: `blob:${kind}`, text: "", size: 1 });
    const shown = descendants(view.handle.root).filter(
      (node) => node.kind === "media-player" || node.kind === "web-view" || node.kind === "image",
    );
    expect(shown.map((node) => node.kind)).toEqual([expected]);
  }
  preview.set({ kind: "none", name: "", url: null, text: "", size: 0 });

  // Filer's three views: the toggle sits in the toolbar, and each view shows
  // the same rows.
  for (const label of ["List view", "Icon view", "Column view"])
    expect(bar.some((node) => node.state.semantics.label === label)).toBe(true);
  viewMode.set("icons");
  expect(descendants(view.handle.root).some((node) => node instanceof IconGrid)).toBe(true);
  expect(descendants(view.handle.root).some((node) => node instanceof DataTable)).toBe(false);
  viewMode.set("columns");
  const browser = descendants(view.handle.root).find((node) => node instanceof ColumnBrowser);
  expect(browser?.getColumns().map((c) => c.id)).toEqual(["folder:"]);
  // Choosing a folder opens its contents in the next column.
  selected.set(folder);
  expect(browser?.getColumns().map((c) => c.id)).toEqual(["folder:", "folder:Documents"]);
  expect(browser?.getColumns()[1]?.items.map((i) => i.label)).toEqual(["draft.txt"]);
  // A file chosen deeper than the current folder keeps its folder's column.
  selected.set(inner);
  expect(browser?.getColumns().map((c) => c.id)).toEqual(["folder:", "folder:Documents"]);
  viewMode.set("list");

  view.dispose();
  view.dispose();
  // A view is one content generation of its window: dispose empties the window
  // and leaves the frame mounted for the next generation (see mountView).
  expect(view.handle.root.lifecycle).toBe("mounted");
  expect(view.handle.root.childNodes).toHaveLength(0);
  expect(renderer.unmounts).toHaveLength(0);
});
