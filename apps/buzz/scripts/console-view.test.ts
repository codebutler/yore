import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../../sdk/gui/widget-kernel.ts";
import { Select, Window } from "../../../sdk/gui/toolkit.ts";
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

test("Buzz Console selects a script VM and submits Wren from the shared prompt", async () => {
  const renderer = new RecordingRenderer();
  const submitted: string[] = [];
  const selected: string[] = [];
  const view = buildConsoleView(
    recordingWindow(renderer),
    (line) => submitted.push(line),
    (name) => selected.push(name),
  );
  view.setScripts(["greet.wren", "dice.wren"], "greet.wren");
  view.append("[10:00:00] [greeter] hello", "stdout");
  view.append("[10:00:01] [weather] ERROR: offline", "error");
  view.setInspector(["counter: Num\n  41"]);
  view.setStats("2 scripts loaded · 1 error");
  await new Promise((resolve) => setTimeout(resolve, 0));

  const nodes = descendants(view.root);
  const select = nodes.find((node): node is Select => node instanceof Select);
  const editor = nodes.find((node) => node.kind === "code-editor");
  expect(select?.getEntries().map((entry) => "label" in entry && entry.label)).toEqual([
    "greet.wren",
    "dice.wren",
  ]);
  expect(nodes.map((node) => node.state.content.text)).toContain("[10:00:00] [greeter] hello");
  expect(nodes.map((node) => node.state.content.text)).toContain(
    "[10:00:01] [weather] ERROR: offline",
  );
  expect(nodes.map((node) => node.state.content.text)).toContain("counter: Num\n  41");
  renderer.emit({ type: "change", id: select!.id, value: "dice.wren", checked: null });
  renderer.emit({ type: "code-editor-submit", id: editor!.id, document: "2 + 2" });
  expect(selected).toEqual(["dice.wren"]);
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
