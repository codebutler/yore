import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { bindVfsFolders } from "../../sdk/system/testing/internal/folders.ts";
import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { CodeEditor, Text, WebView, Window } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import type { EventMap, RequestContext, RenderPreviewResult } from "./store.ts";

const original = await import("./store.ts");
const path = "/Home/Site/index.md";
/** What the page holds; undefined when it is not text. */
let pageText: string | undefined = "Initial";
let save: (path: string, body: string) => Promise<boolean> = () => fixturePromise(() => true);
let preview: (
  source: string,
  request: RequestContext,
  overlay: EventMap,
) => Promise<RenderPreviewResult> = () =>
  fixturePromise(() => ({ html: "<h1>Preview</h1>", entries: [] }));
const registration = mock.module("./store.ts", () => ({
  ...original,
  ensureSite: () => fixturePromise(() => {}),
  ensurePreviewStore: (overlay: EventMap) =>
    fixturePromise(() => {
      overlay.seeded = true;
    }),
  buildSiteTree: () =>
    fixturePromise(() => ({
      nodes: [{ id: path, label: "index.md" }],
      pages: [{ path, name: "index.md" }],
    })),
  loadPageRecord: () =>
    fixturePromise(() => ({ path, name: "index.md", type: "webpage", body: pageText })),
  savePage: (path: string, body: string) => save(path, body),
  renderPreviewSource: (source: string, request: RequestContext, overlay: EventMap) =>
    preview(source, request, overlay),
}));
if (registration) await registration;
const { buildSpinView } = await import("./view.ts");

// Spin asks for its site folder by name: bind the VFS's answers.
let releaseFolders = () => {};
beforeAll(() => {
  releaseFolders = bindVfsFolders();
});
afterAll(() => {
  releaseFolders();
});

function deferred<T>() {
  const callbacks: { resolve?: (value: T) => void; reject?: (error: unknown) => void } = {};
  const promise = new Promise<T>((resolve, reject) => {
    callbacks.resolve = resolve;
    callbacks.reject = reject;
  });
  return {
    promise,
    resolve: required(callbacks.resolve, "Deferred resolver"),
    reject: required(callbacks.reject, "Deferred rejecter"),
  };
}
function nodes(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(nodes)];
}
async function microtasks(): Promise<void> {
  for (let index = 0; index < 16; index++) await Promise.resolve();
}
async function fixture() {
  const host = recordingEnvironment();
  const root = new Window({ frame: { name: "spin-view" } });
  host.environment.mount(root);
  // The recording renderer has no CodeMirror engine. Supply only its consumed
  // read-document capability; all mounting, events and lifecycle stay real.
  let document = "Initial";
  const command = host.renderer.command.bind(host.renderer);
  host.renderer.command = (tree, request) => {
    if (request.type === "code-editor" && request.action.type === "read-document")
      return { type: "code-editor", result: { type: "string", value: document } };
    return command(tree, request);
  };
  const view = buildSpinView(root);
  await view.handle.onShown();
  const editor = required(
    nodes(root).find((node): node is CodeEditor => node instanceof CodeEditor),
    "Active page editor",
  );
  const edit = (value: string) => {
    document = value;
    editor.setValue(document);
    root.flush();
    host.renderer.emit({ type: "code-editor-change", id: editor.id, document, userEdit: true });
  };
  return { host, root, view, editor, edit };
}

test("Spin opens no editor over a file that is not text", async () => {
  pageText = undefined;
  try {
    const host = recordingEnvironment();
    const root = new Window({ frame: { name: "spin-unread" } });
    host.environment.mount(root);
    const view = buildSpinView(root);
    await view.handle.onShown();
    expect(nodes(root).some((node) => node instanceof CodeEditor)).toBe(false);
    expect(
      nodes(root).some((node) => node instanceof Text && node.getText().startsWith("Not opened")),
    ).toBe(true);
    await view.handle.onQuit();
    view.dispose();
    root.dispose();
    host.environment.dispose();
  } finally {
    pageText = "Initial";
  }
});

test("Spin quit snapshots the pending edit and waits for its final native save", async () => {
  const saving = deferred<boolean>();
  const writes: Array<{ path: string; body: string }> = [];
  save = (path, body) => {
    writes.push({ path, body });
    return saving.promise;
  };
  const f = await fixture();
  try {
    f.edit("Unsaved final body");
    const completion = f.view.handle.onQuit();
    expect(f.view.handle.onQuit()).toBe(completion);
    f.view.dispose();
    let finished = false;
    const observed = completion.then(() => {
      finished = true;
    });
    await microtasks();
    expect(writes).toEqual([{ path, body: "Unsaved final body" }]);
    expect(finished).toBe(false);
    saving.resolve(true);
    await observed;
    expect(finished).toBe(true);
  } finally {
    saving.resolve(true);
    await f.view.handle.onQuit();
    f.view.dispose();
    f.root.dispose();
    f.host.environment.dispose();
    save = () => fixturePromise(() => true);
  }
});

test("Spin keeps preview request and overlay identity while rejecting late publication after quit", async () => {
  const rendering = deferred<RenderPreviewResult>();
  const requests: Array<{ source: string; request: RequestContext; overlay: EventMap }> = [];
  preview = (source, request, overlay) => {
    requests.push({ source, request, overlay });
    return rendering.promise;
  };
  const f = await fixture();
  const frame = required(
    nodes(f.root).find((node): node is WebView => node instanceof WebView),
    "Preview WebView",
  );
  const document = spyOn(frame, "document");
  try {
    await Bun.sleep(270);
    // Opening the split Preview tab and the existing debounce each render.
    expect(requests.length).toBe(2);
    const request = required(requests[0], "Preview admitted");
    expect(request.source).toBe("Initial");
    expect(request.request).toEqual({ method: "GET", path: "/index.md", query: {}, post: {} });
    expect(request.overlay.seeded).toBe(true);
    expect(required(requests[1], "Debounced preview admitted").overlay).toBe(request.overlay);
    request.overlay.set("sandbox-key", "only this view");
    const completion = f.view.handle.onQuit();
    f.view.dispose();
    let finished = false;
    const observed = completion.then(() => {
      finished = true;
    });
    await microtasks();
    expect(finished).toBe(false);
    rendering.resolve({ html: "<h1>Late</h1>", entries: [{ kind: "log", message: "late" }] });
    await observed;
    expect(document).not.toHaveBeenCalled();
    expect(requests.length).toBe(2);
    expect(request.overlay.get("sandbox-key")).toBe("only this view");
  } finally {
    rendering.resolve({ html: "", entries: [] });
    await f.view.handle.onQuit();
    document.mockRestore();
    f.view.dispose();
    f.root.dispose();
    f.host.environment.dispose();
    preview = () => fixturePromise(() => ({ html: "", entries: [] }));
  }
});

test("Spin final quit save follows an already-admitted older save without serializing active edits", async () => {
  const older = deferred<boolean>();
  const latest = deferred<boolean>();
  const writes: string[] = [];
  save = (_path, body) => {
    writes.push(body);
    return writes.length === 1 ? older.promise : latest.promise;
  };
  const f = await fixture();
  try {
    f.edit("Older body");
    await Bun.sleep(520);
    expect(writes).toEqual(["Older body"]);
    f.edit("Final body");
    const completion = f.view.handle.onQuit();
    f.view.dispose();
    let finished = false;
    const observed = completion.then(() => {
      finished = true;
    });
    await microtasks();
    expect(writes).toEqual(["Older body"]);
    expect(finished).toBe(false);
    older.resolve(true);
    await microtasks();
    expect(writes).toEqual(["Older body", "Final body"]);
    expect(finished).toBe(false);
    latest.resolve(true);
    await observed;
    expect(finished).toBe(true);
  } finally {
    older.resolve(true);
    latest.resolve(true);
    await f.view.handle.onQuit();
    f.view.dispose();
    f.root.dispose();
    f.host.environment.dispose();
    save = () => fixturePromise(() => true);
  }
});

test("Spin final save rejects with the exact native storage failure", async () => {
  const saving = deferred<boolean>();
  const marker = { source: "native final write" };
  save = () => saving.promise;
  const f = await fixture();
  try {
    f.edit("Final body");
    const completion = f.view.handle.onQuit();
    const observed = completion.then(
      () => undefined,
      (error: unknown) => error,
    );
    await microtasks();
    saving.reject(marker);
    expect(await observed).toBe(marker);
    expect(f.view.handle.onQuit()).toBe(completion);
  } finally {
    f.view.dispose();
    f.root.dispose();
    f.host.environment.dispose();
    save = () => fixturePromise(() => true);
  }
});
