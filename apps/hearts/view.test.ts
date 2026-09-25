import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../../sdk/gui/widget-kernel.ts";
import { Window } from "../../../sdk/gui/toolkit.ts";
import { buildHeartsView } from "./view.ts";

function recordingWindow(renderer: RecordingRenderer, target = "test-window"): Window {
  const root = new Window({ frame: { name: target, noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, target);
  root.own(() => mounted.unmount());
  return root;
}

function descendants(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

test("Hearts chrome composes CardTable and reactive overlays in one retained tree", () => {
  const renderer = new RecordingRenderer();
  const view = buildHeartsView(recordingWindow(renderer), {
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
  const shown = descendants(matchOverlay as WidgetNode);
  expect(shown.some((node) => node.state.content.text === "S wins")).toBe(true);
  expect(shown.some((node) => node.state.paint.typography?.weight === 600)).toBe(true);

  view.hideMatchOver();
  expect(matchOverlay?.state.layout.hidden).toBe(true);
  view.dispose();
  // A view is one content generation of its window: dispose empties the window
  // and leaves the frame mounted for the next generation (see mountView).
  expect(view.root.lifecycle).toBe("mounted");
  expect(view.root.childNodes).toHaveLength(0);
});
