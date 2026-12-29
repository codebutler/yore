import { itemAt } from "../../sdk/std/array.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { Box } from "../../sdk/gui/toolkit.ts";
import { signal } from "../../sdk/std/signal.ts";
import { buildFilerView } from "./view.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";

// App state reads need storage; a test realm binds none of its own.
let releaseStorage = () => {};
beforeAll(() => {
  releaseStorage = bindTestStorage(new Map());
});
afterAll(() => {
  releaseStorage();
});

function recordingWindow(renderer: RecordingRenderer, target = "test-window"): Window {
  const root = new Window({ frame: { name: target, noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, target);
  root.own(() => {
    mounted.unmount();
  });
  return root;
}

function descendants(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

test("Filer mounts one semantic window tree with replaceable content hosts", () => {
  const renderer = new RecordingRenderer();
  const view = buildFilerView(recordingWindow(renderer), {
    treeRoots: () => [{ id: "/Home", label: "Home", icon: "folder" }],
    treeExpanded: () => new Set(["/Home"]),
    onTreeSelect() {},
    onTreeToggle() {},
    onTreeContext() {},
    initialPath: "/Home",
    tabs: signal([]),
    activeTab: signal(null),
    onNewTab() {},
    onCloseTab() {},
    onAdoptTab() {},
    windowHost: () => {},
    preview: new Box(),
    onBack() {},
    onForward() {},
    onUp() {},
    navState: signal({ back: false, forward: false, up: false }),
    onFindReveal() {},
    lookInside: null,
    onLookInside: () => Promise.resolve(false),
    onFindOpen() {},
    canRename: signal(false),
    onRename() {},
  });

  expect(renderer.mounts).toHaveLength(1);
  expect(view.handle.root.lifecycle).toBe("mounted");
  expect(view.handle.pathFieldBox.parent).not.toBeNull();
  expect(view.handle.documents.parent).not.toBeNull();

  const nodes = descendants(view.handle.root);
  // The path field host sits in the window's toolbar strip, outside the content tree.
  expect(nodes).toContain(view.handle.documents);
  expect(nodes.some((node) => node.state.semantics.role === "separator")).toBe(true);
  expect(view.handle.tree.parent?.state.layout.padding).toBeUndefined();

  expect(view.handle.findVisible.get()).toBe(false);
  requiredFixtureValue(
    view.handle.root.command("filer.find"),
    'Filer mounts one semantic window tree with replaceable content hosts requires view.root.command("filer.find")',
  ).run();
  expect(view.handle.findVisible.get()).toBe(true);

  view.dispose();
  // A view is one content generation of its window: dispose empties the window
  // and leaves the frame mounted for the next generation (see mountView).
  expect(view.handle.root.lifecycle).toBe("mounted");
  expect(view.handle.root.childNodes).toHaveLength(0);
});

test("Filer keeps composed folder glyphs in its tree", () => {
  const renderer = new RecordingRenderer();
  const view = buildFilerView(recordingWindow(renderer), {
    treeRoots: () => [
      { id: "/Home", label: "Home", glyph: { base: "px-folder", inside: "px-home" } },
    ],
    treeExpanded: () => new Set(),
    onTreeSelect() {},
    onTreeToggle() {},
    onTreeContext() {},
    initialPath: "/Home",
    tabs: signal([]),
    activeTab: signal(null),
    onNewTab() {},
    onCloseTab() {},
    onAdoptTab() {},
    windowHost: () => {},
    preview: new Box(),
    onBack() {},
    onForward() {},
    onUp() {},
    navState: signal({ back: false, forward: false, up: false }),
    onFindReveal() {},
    lookInside: null,
    onLookInside: () => Promise.resolve(false),
    onFindOpen() {},
    canRename: signal(false),
    onRename() {},
  });

  const row = itemAt(view.handle.tree.childNodes, 0);
  // The row's glyph, wherever it sits among the row's parts (a check box may
  // come before it).
  const icon = row?.childNodes.find((child) => child.state.content.glyph !== undefined);
  expect(icon?.state.content.glyph?.spec).toEqual({ base: "px-folder", inside: "px-home" });
  view.dispose();
});
