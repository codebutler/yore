import { expect, test } from "bun:test";
import { computed, signal } from "../../sdk/std/signal.ts";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import type { WidgetEvent } from "../../sdk/platform/renderer/types.ts";
import { PdfPages, Window } from "../../sdk/gui/toolkit.ts";
import { buildArchiverView } from "./view.ts";
import type { ArchiverStore, ArcRow, PreviewState } from "./store.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";

function recordingWindow(renderer: RecordingRenderer, target = "test-window"): Window {
  const root = new Window({ frame: { name: target, noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, target);
  root.own(() => mounted.unmount());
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

test("Archiver retains its table, capability previews, commands, and lifecycle", async () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const file = {
    kind: "file",
    name: "README.txt",
    size: 42,
    mtime: 1,
    entry: { name: "README.txt", path: "README.txt", size: 42, mtime: 1 },
  } satisfies ArcRow;
  const rows = signal<ArcRow[]>([{ kind: "folder", name: "Documents", size: 10 }, file]);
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
    statusText: computed(() => `${rows.get().length} entries`),
    preview,
    canExtract: computed(() => selected.get() !== null),
    canView: computed(() => selected.get()?.kind === "file"),
    canGoUp: computed(() => false),
    crumbs: signal<string[]>([]),
    iconVersion: signal(0),
    async loadArchive() {},
    navigate(path: string[]) {
      calls.push(`navigate:${path.join("/")}`);
    },
    goUp() {
      calls.push("up");
    },
    selectRow(row: ArcRow | null) {
      selected.set(row);
    },
    async openView(entry: typeof file.entry) {
      calls.push(`view:${entry.path}`);
      preview.set({
        kind: "text",
        name: entry.name,
        url: null,
        text: "Retained preview",
        size: entry.size,
      });
    },
    closePreview() {
      calls.push("close-preview");
      // A PDF is shown by PdfPages (it runs on every renderer), not a WebView.
      preview.set({ kind: "pdf", name: "x.pdf", url: null, text: "", size: 1 });
      expect(descendants(view.root).some((node) => node instanceof PdfPages)).toBe(true);
      expect(descendants(view.root).some((node) => node.kind === "web-view")).toBe(false);
      preview.set({ kind: "none", name: "", url: null, text: "", size: 0 });
    },
    async openViaPicker() {
      calls.push("open");
    },
    async doExtract() {
      calls.push("extract");
    },
    iconSpecFor() {
      return "file";
    },
    dispose() {},
    setOnTitle() {},
  } as unknown as ArchiverStore;

  const view = buildArchiverView(recordingWindow(renderer), store);
  expect(renderer.mounts).toHaveLength(1);
  expect(view.root.lifecycle).toBe("mounted");
  let nodes = descendants(view.root);
  expect(nodes.some((node) => node.state.content.text === "README.txt")).toBe(true);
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
  renderer.emit(press(row!.id));
  expect(selected.get()).toBe(file);

  nodes = descendants(view.root);
  const viewButton = nodes.find((node) => node.state.semantics.label === "View");
  expect(viewButton?.state.control.enabled).toBe(true);
  renderer.emit(press(viewButton!.id));
  await Promise.resolve();
  expect(calls).toEqual(["view:README.txt"]);
  expect(
    descendants(view.root).find(
      (node) => node.kind === "text" && node.state.content.textStyle === "codeBlock",
    )?.state,
  ).toMatchObject({
    content: { text: "Retained preview" },
  });

  const close = descendants(view.root).find((node) =>
    node.childNodes.some((child) => child.state.content.text === "Close"),
  );
  renderer.emit(press(close!.id));
  expect(calls).toEqual(["view:README.txt", "close-preview"]);
  expect(
    descendants(view.root).some(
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
    const shown = descendants(view.root).filter(
      (node) => node.kind === "media-player" || node.kind === "web-view" || node.kind === "image",
    );
    expect(shown.map((node) => node.kind)).toEqual([expected]);
  }
  preview.set({ kind: "none", name: "", url: null, text: "", size: 0 });

  view.dispose();
  view.dispose();
  // A view is one content generation of its window: dispose empties the window
  // and leaves the frame mounted for the next generation (see mountView).
  expect(view.root.lifecycle).toBe("mounted");
  expect(view.root.childNodes).toHaveLength(0);
  expect(renderer.unmounts).toHaveLength(0);
});
