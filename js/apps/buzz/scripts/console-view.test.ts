import { expect, test } from "bun:test";
import { signal } from "../../../../sdk/gui/reactive.ts";
import { RecordingRenderer, type RetainedNode } from "../../../../sdk/gui/retained.ts";
import type { WindowChrome } from "../../../../sdk/gui/window-chrome.ts";
import { buildConsoleView } from "./console-view.ts";

function retainedChrome(renderer: RecordingRenderer): WindowChrome {
  return {
    root: null as never,
    mountRetained(root: RetainedNode) {
      const mounted = root.mount(renderer, "buzz-console");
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

test("Buzz Console retains backlog lines, status, scrolling, clearing, and disposal", () => {
  const renderer = new RecordingRenderer();
  const view = buildConsoleView(retainedChrome(renderer));
  const log = descendants(view.root).find((node) => node.kind === "code-block");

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
  expect(view.root.lifecycle).toBe("disposed");
  expect(renderer.unmounts).toHaveLength(1);
});
