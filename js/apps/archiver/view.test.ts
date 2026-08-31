import { expect, test } from "bun:test";
import { computed, signal } from "../../../sdk/gui/reactive.ts";
import { RecordingRenderer, type RetainedNode } from "../../../sdk/gui/retained.ts";
import type { RetainedEvent } from "../../../sdk/platform/renderer/types.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { buildArchiverView } from "./view.ts";
import type { ArchiverStore, ArcRow, PreviewState } from "./store.ts";

function retainedChrome(renderer: RecordingRenderer): WindowChrome {
  return {
    root: null as never,
    mountRetained(root: RetainedNode) {
      const mounted = root.mount(renderer, "archiver-window");
      return () => mounted.dispose();
    },
    setTitle() {},
    onKey() {},
    activate() {},
    visible: signal(true),
  };
}

function descendants(root: RetainedNode): RetainedNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

function press(id: RetainedNode["id"], clickCount = 1): RetainedEvent {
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

  const view = buildArchiverView(retainedChrome(renderer), store);
  expect(renderer.mounts).toHaveLength(1);
  expect(view.root.lifecycle).toBe("mounted");
  let nodes = descendants(view.root);
  expect(nodes.some((node) => node.state.content.text === "README.txt")).toBe(true);
  expect(nodes.filter((node) => node.kind === "media-player")).toHaveLength(2);
  expect(nodes.some((node) => node.kind === "web-view")).toBe(true);
  expect(nodes.some((node) => node.kind === "code-block")).toBe(true);

  const row = nodes.find(
    (node) =>
      node.kind === "table-row" &&
      descendants(node).some((child) => child.state.content.text === "README.txt"),
  );
  renderer.emit(press(row!.id));
  expect(selected.get()).toBe(file);

  nodes = descendants(view.root);
  const viewButton = nodes.find((node) => node.state.semantics.label === "View");
  expect(viewButton?.state.control.enabled).toBe(true);
  renderer.emit(press(viewButton!.id));
  await Promise.resolve();
  expect(calls).toEqual(["view:README.txt"]);
  expect(descendants(view.root).find((node) => node.kind === "code-block")?.state).toMatchObject({
    layout: { hidden: false },
    content: { text: "Retained preview" },
  });

  const close = descendants(view.root).find((node) =>
    node.childNodes.some((child) => child.state.content.text === "Close"),
  );
  renderer.emit(press(close!.id));
  expect(calls).toEqual(["view:README.txt", "close-preview"]);

  view.dispose();
  view.dispose();
  expect(view.root.lifecycle).toBe("disposed");
  expect(renderer.unmounts).toHaveLength(1);
});
