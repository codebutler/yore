import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../../sdk/gui/widget-kernel.ts";
import { signal } from "../../../sdk/gui/reactive.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { buildSolitaireView } from "./view.ts";

function retainedChrome(renderer: RecordingRenderer): WindowChrome {
  return {
    root: null as never,
    mountWidget(root: WidgetNode) {
      const mounted = root.mount(renderer, "solitaire-window");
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

test("Solitaire chrome retains CardTable, stats rows, and outside dismissal", async () => {
  const renderer = new RecordingRenderer();
  const view = buildSolitaireView(retainedChrome(renderer), {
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
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(statsPanel?.state.layout.hidden).toBe(false);
  expect(
    descendants(statsPanel as WidgetNode).some((node) => node.state.content.text === "2 / 3"),
  ).toBe(true);

  renderer.emit({
    type: "outside-press",
    id: (statsPanel as WidgetNode).id,
    clientX: 10,
    clientY: 20,
    targetIds: [],
  });
  expect(view.isStatsVisible()).toBe(false);
  expect(statsPanel?.state.layout.hidden).toBe(true);

  view.dispose();
  expect(view.root.lifecycle).toBe("disposed");
});
