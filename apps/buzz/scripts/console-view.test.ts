import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../../sdk/gui/widget-kernel.ts";
import { Window } from "../../../sdk/gui/toolkit.ts";
import { buildConsoleView } from "./console-view.ts";

function recordingWindow(renderer: RecordingRenderer, target = "test-window"): Window {
  const root = new Window({ frame: { name: target, noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, target);
  root.own(() => mounted.unmount());
  return root;
}

function descendants(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

test("Buzz Console retains backlog lines, status, scrolling, clearing, and disposal", () => {
  const renderer = new RecordingRenderer();
  const view = buildConsoleView(recordingWindow(renderer));
  const log = descendants(view.root).find(
    (node) => node.kind === "text" && node.state.content.textStyle === "codeBlock",
  );

  expect(log).toBeDefined();
  expect(log?.state.paint.typography).toMatchObject({ family: "mono", preWrap: true, size: 14 });
  view.append("[10:00:00] [greeter] hello", false);
  view.append("[10:00:01] [weather] ERROR: offline", true);
  view.setStats("2 scripts loaded · 1 error");

  expect(log?.childNodes.map((node) => node.state.content.text)).toEqual([
    "[10:00:00] [greeter] hello\n",
    "[10:00:01] [weather] ERROR: offline\n",
  ]);
  expect(log?.childNodes[1].state.paint.foreground).toMatchObject({ token: "danger" });
  expect(
    descendants(view.root).some((node) => node.state.content.text === "2 scripts loaded · 1 error"),
  ).toBe(true);
  expect(renderer.commands).toEqual([
    { type: "scroll-to", id: log?.id, left: 0, top: Number.MAX_SAFE_INTEGER },
    { type: "scroll-to", id: log?.id, left: 0, top: Number.MAX_SAFE_INTEGER },
  ]);

  view.clear();
  expect(log?.childNodes).toHaveLength(0);
  view.dispose();
  view.dispose();
  // A view is one content generation of its window: dispose empties the window
  // and leaves the frame mounted for the next generation (see mountView).
  expect(view.root.lifecycle).toBe("mounted");
  expect(view.root.childNodes).toHaveLength(0);
  expect(renderer.unmounts).toHaveLength(0);
});
