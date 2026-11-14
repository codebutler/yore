import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../../sdk/gui/widget-kernel.ts";
import { Tree, Window } from "../../../sdk/gui/toolkit.ts";
import { buildConsoleView } from "./console-view.ts";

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

test("Buzz Console renders VMs and an inspector tree and submits Wren", async () => {
  const renderer = new RecordingRenderer();
  const submitted: string[] = [];
  const view = buildConsoleView(recordingWindow(renderer), (line) => submitted.push(line));
  view.setScripts(["greet.wren", "dice.wren"], "greet.wren");
  view.append("[10:00:00] [greeter] hello", "stdout");
  view.append("[10:00:01] [weather] ERROR: offline", "error");
  view.setInspector([{ name: "counter", type: "Num", value: "41", children: 0 }]);
  view.setStats("2 scripts loaded · 1 error");
  await new Promise((resolve) => setTimeout(resolve, 0));

  const nodes = descendants(view.root);
  const trees = nodes.filter((node): node is Tree => node instanceof Tree);
  const editor = nodes.find((node) => node.kind === "code-editor");
  expect(trees).toHaveLength(2);
  expect(nodes.map((node) => node.state.content.text)).toContain("greet.wren");
  expect(nodes.map((node) => node.state.content.text)).toContain("dice.wren");
  expect(nodes.map((node) => node.state.content.text)).toContain("[10:00:00] [greeter] hello");
  expect(nodes.map((node) => node.state.content.text)).toContain(
    "[10:00:01] [weather] ERROR: offline",
  );
  expect(nodes.map((node) => node.state.content.text)).toContain("counter: Num");
  renderer.emit({
    type: "code-editor-submit",
    id: requiredFixtureValue(
      editor,
      "Buzz Console renders VMs and an inspector tree and submits Wren requires editor",
    ).id,
    document: "2 + 2",
  });
  expect(submitted).toEqual(["2 + 2"]);
  expect(
    descendants(view.root).some((node) => node.state.content.text === "2 scripts loaded · 1 error"),
  ).toBe(true);
  view.clear();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(descendants(view.root).map((node) => node.state.content.text)).not.toContain(
    "[10:00:00] [greeter] hello",
  );
  view.dispose();
  view.dispose();
  // A view is one content generation of its window: dispose empties the window
  // and leaves the frame mounted for the next generation (see mountView).
  expect(view.root.lifecycle).toBe("mounted");
  expect(view.root.childNodes).toHaveLength(0);
  expect(renderer.unmounts).toHaveLength(0);
});
