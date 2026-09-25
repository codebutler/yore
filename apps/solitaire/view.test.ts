import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../../sdk/gui/widget-kernel.ts";
import { Window } from "../../../sdk/gui/toolkit.ts";
import { buildSolitaireView } from "./view.ts";

function recordingWindow(renderer: RecordingRenderer, target = "test-window"): Window {
  const root = new Window({ frame: { name: target, noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, target);
  root.own(() => mounted.unmount());
  return root;
}

function descendants(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

test("Solitaire chrome retains CardTable, stats rows, and outside dismissal", async () => {
  const renderer = new RecordingRenderer();
  const view = buildSolitaireView(recordingWindow(renderer), {
    onSelectGame() {},
    onNew() {},
    onUndo() {},
    onToggleMute: () => true,
    onStats() {},
    onDifficulty() {},
  });

  expect(renderer.mounts).toHaveLength(1);
  expect(view.table.parent).toBe(view.root);
  expect(view.root.state.paint.texture).toBe("felt");

  const statsPanel = descendants(view.root).find((node) => node.state.semantics.role === "dialog");
  expect(statsPanel?.state.layout.hidden).toBe(true);

  view.setStatsRows([{ name: "Klondike", value: "2 / 3" }]);
  view.setStatsVisible(true);

  expect(statsPanel?.state.layout.hidden).toBe(false);
  expect(
    descendants(statsPanel as WidgetNode).some((node) => node.state.content.text === "2 / 3"),
  ).toBe(true);

  const trigger = descendants(view.root).find(
    (node) => node.state.semantics.label === "Statistics",
  )!;
  renderer.emit({
    type: "outside-press",
    id: statsPanel!.id,
    clientX: 10,
    clientY: 20,
    targetWidgets: [trigger.id],
  });
  expect(view.isStatsVisible()).toBe(true);

  renderer.emit({
    type: "outside-press",
    id: (statsPanel as WidgetNode).id,
    clientX: 10,
    clientY: 20,
    targetWidgets: [],
  });
  expect(view.isStatsVisible()).toBe(false);
  expect(statsPanel?.state.layout.hidden).toBe(true);

  view.dispose();
  // A view is one content generation of its window: dispose empties the window
  // and leaves the frame mounted for the next generation (see mountView).
  expect(view.root.lifecycle).toBe("mounted");
  expect(view.root.childNodes).toHaveLength(0);
});
