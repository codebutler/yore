import { expect, test } from "bun:test";
import { RecordingRenderer, type RetainedNode } from "../../../sdk/gui/retained.ts";
import { signal } from "../../../sdk/gui/reactive.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { buildHeartsView } from "./view.ts";

function retainedChrome(renderer: RecordingRenderer): WindowChrome {
  return {
    root: null as never,
    mountRetained(root: RetainedNode) {
      const mounted = root.mount(renderer, "hearts-window");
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

test("Hearts chrome composes CardTable and reactive overlays in one retained tree", () => {
  const renderer = new RecordingRenderer();
  const view = buildHeartsView(retainedChrome(renderer), {
    onNew() {},
    onToggleMute: () => true,
    onPassClick() {},
    onNewMatch() {},
  });

  expect(renderer.mounts).toHaveLength(1);
  expect(view.table.parent).toBe(view.root);

  const initial = descendants(view.root);
  const matchOverlay = initial.find((node) => node.state.paint.backdropBlur === 2);
  expect(matchOverlay?.state.layout.hidden).toBe(true);

  view.showMatchOver([
    { place: 1, seat: "S", score: 42, winner: true },
    { place: 2, seat: "W", score: 61, winner: false },
  ]);
  expect(matchOverlay?.state.layout.hidden).toBe(false);
  const shown = descendants(matchOverlay as RetainedNode);
  expect(shown.some((node) => node.state.content.text === "S wins")).toBe(true);
  expect(shown.some((node) => node.state.paint.typography?.weight === 600)).toBe(true);

  view.hideMatchOver();
  expect(matchOverlay?.state.layout.hidden).toBe(true);
  view.dispose();
  expect(view.root.lifecycle).toBe("disposed");
});
