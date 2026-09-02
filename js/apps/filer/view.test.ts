import { expect, test } from "bun:test";
import { signal } from "../../../sdk/gui/reactive.ts";
import { RecordingRenderer, type WidgetNode } from "../../../sdk/gui/widget-kernel.ts";
import type { WidgetEvent } from "../../../sdk/platform/renderer/types.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { buildFilerView } from "./view.ts";

function recordingChrome(renderer: RecordingRenderer): WindowChrome {
  return {
    root: null as never,
    mountWidget(root: WidgetNode) {
      const mounted = root.mount(renderer, "filer-window");
      return () => mounted.dispose();
    },
    setTitle() {},
    onKey() {},
    activate() {},
    visible: signal(true),
  };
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
  const view = buildFilerView(recordingChrome(renderer), {
    treeRoots: () => [{ id: "/Home", label: "Home", icon: "folder" }],
    treeExpanded: () => new Set(["/Home"]),
    onTreeSelect() {},
    onTreeToggle() {},
    onTreeContext() {},
    initialPath: "/Home",
  });

  expect(renderer.mounts).toHaveLength(1);
  expect(view.root.lifecycle).toBe("mounted");
  expect(view.pathBarBox.parent).not.toBeNull();
  expect(view.bodyHost.parent).not.toBeNull();

  const nodes = descendants(view.root);
  expect(nodes).toContain(view.pathBarBox);
  expect(nodes).toContain(view.bodyHost);
  expect(nodes.some((node) => node.state.semantics.role === "separator")).toBe(true);

  expect(view.findVisible.get()).toBe(false);
  renderer.emit(press(view.findButton.id));
  expect(view.findVisible.get()).toBe(true);

  view.dispose();
  expect(view.root.lifecycle).toBe("disposed");
});
