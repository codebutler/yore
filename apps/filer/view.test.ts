import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import type { WidgetEvent } from "../../sdk/platform/renderer/types.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { Box } from "../../sdk/gui/toolkit.ts";
import { signal } from "../../sdk/std/signal.ts";
import { buildFilerView } from "./view.ts";

function recordingWindow(renderer: RecordingRenderer, target = "test-window"): Window {
  const root = new Window({ frame: { name: target, noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, target);
  root.own(() => mounted.unmount());
  return root;
}

function descendants(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

function press(id: WidgetNode["id"]): WidgetEvent {
  return {
    type: "press",
    id,
    button: 0,
    clientX: 20,
    clientY: 20,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 200, bottom: 30, width: 200, height: 30 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  };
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
    windowHost: { async open() {} },
    preview: new Box(),
  });

  expect(renderer.mounts).toHaveLength(1);
  expect(view.root.lifecycle).toBe("mounted");
  expect(view.pathBarBox.parent).not.toBeNull();
  expect(view.documents.parent).not.toBeNull();

  const nodes = descendants(view.root);
  expect(nodes).toContain(view.pathBarBox);
  expect(nodes).toContain(view.documents);
  expect(nodes.some((node) => node.state.semantics.role === "separator")).toBe(true);
  expect(view.tree.parent?.state.layout.padding).toBeUndefined();

  expect(view.findVisible.get()).toBe(false);
  renderer.emit(press(view.findButton.id));
  expect(view.findVisible.get()).toBe(true);

  view.dispose();
  // A view is one content generation of its window: dispose empties the window
  // and leaves the frame mounted for the next generation (see mountView).
  expect(view.root.lifecycle).toBe("mounted");
  expect(view.root.childNodes).toHaveLength(0);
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
    windowHost: { async open() {} },
    preview: new Box(),
  });

  const icon = view.tree.childNodes[0]?.childNodes[1];
  expect(icon?.state.content.glyph?.spec).toEqual({ base: "px-folder", inside: "px-home" });
  view.dispose();
});
