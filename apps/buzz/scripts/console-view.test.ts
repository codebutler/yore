import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../../sdk/gui/widget-kernel.ts";
import { Button, Tree, Window } from "../../../sdk/gui/toolkit.ts";
import { recordingWindowEnvironment } from "../../../sdk/gui/test-environment.ts";
import { windowSystem } from "../../../sdk/gui/internal/window-system.ts";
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
  view.handle.setScripts(
    [
      { name: "greet.wren", live: true, errors: 0 },
      { name: "dice.wren", live: true, errors: 0 },
    ],
    "greet.wren",
  );
  view.handle.append("[10:00:00] [greeter] hello", "stdout");
  view.handle.append("[10:00:01] [weather] ERROR: offline", "error");
  view.handle.setInspector([{ name: "counter", type: "Num", value: "41", children: 0 }]);
  view.handle.setStats("2 scripts loaded · 1 error");
  await new Promise((resolve) => setTimeout(resolve, 0));

  const nodes = descendants(view.handle.root);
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
    descendants(view.handle.root).some(
      (node) => node.state.content.text === "2 scripts loaded · 1 error",
    ),
  ).toBe(true);
  view.handle.clear();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(descendants(view.handle.root).map((node) => node.state.content.text)).not.toContain(
    "[10:00:00] [greeter] hello",
  );
  view.dispose();
  view.dispose();
  // A view is one content generation of its window: dispose empties the window
  // and leaves the frame mounted for the next generation (see mountView).
  expect(view.handle.root.lifecycle).toBe("mounted");
  expect(view.handle.root.childNodes).toHaveLength(0);
  expect(renderer.unmounts).toHaveLength(0);
});

test("Buzz Console names each script that does not respond, with a button that ends it", () => {
  const renderer = new RecordingRenderer();
  const ended: string[] = [];
  const view = buildConsoleView(
    recordingWindow(renderer),
    () => {},
    () => {},
    (name) => ended.push(name),
  );
  const buttons = () => descendants(view.handle.root).filter((node) => node instanceof Button);
  view.handle.setNotResponding(["greet.wren", "dice.wren"]);
  view.handle.root.flush();
  expect(descendants(view.handle.root).map((node) => node.state.content.text)).toContain(
    "dice.wren is not responding.",
  );
  expect(buttons().map((node) => node.state.semantics.label)).toEqual([
    "End greet.wren",
    "End dice.wren",
  ]);
  renderer.emit({
    type: "press",
    id: requiredFixtureValue(buttons()[1], "the second script's End").id,
    button: 0,
    clientX: 0,
    clientY: 0,
    clickCount: 1,
    pointerType: "mouse",
    bounds: { left: 0, top: 0, right: 80, bottom: 20, width: 80, height: 20 },
    modifiers: { shift: false, ctrl: false, alt: false, meta: false },
  });
  expect(ended).toEqual(["dice.wren"]);
  view.handle.setNotResponding([]);
  expect(buttons()).toEqual([]);
  view.dispose();
});

for (const route of ["submit", "select"] as const) {
  test(`Buzz Console ${route} retains native completion through reentrant disposal`, async () => {
    const host = recordingWindowEnvironment();
    const window = new Window({ frame: { name: `buzz-console-${route}` } });
    host.environment.mount(window);
    const pending = Promise.withResolvers<undefined>();
    const receivers: unknown[] = [];
    const calls: string[] = [];
    const admitted: Promise<unknown>[] = [];
    const own = host.environment.retirement.own.bind(host.environment.retirement);
    host.environment.retirement.own = (work) => {
      admitted.push(work);
      own(work);
    };
    function callback(this: unknown, value: string) {
      receivers.push(this);
      calls.push(value);
      window.dispose();
      return pending.promise;
    }
    const view = buildConsoleView(window, callback, callback);
    view.handle.setScripts([{ name: "greet.wren", live: true, errors: 0 }], null);
    windowSystem(window).reveal(false);
    window.visible(true).activate();
    window.flush();
    try {
      if (route === "submit") {
        const editor = requiredFixtureValue(
          descendants(window).find((node) => node.kind === "code-editor"),
          "Buzz console prompt",
        );
        host.renderer.emit({ type: "code-editor-submit", id: editor.id, document: "2 + 2" });
      } else {
        const row = requiredFixtureValue(
          descendants(window).find((node) => node.state.semantics.label === "greet.wren"),
          "Buzz VM selection row",
        );
        host.renderer.emit({
          type: "press",
          id: row.id,
          button: 0,
          clientX: 0,
          clientY: 0,
          clickCount: 1,
          pointerType: "mouse",
          bounds: { left: 0, top: 0, right: 80, bottom: 20, width: 80, height: 20 },
          modifiers: { shift: false, ctrl: false, alt: false, meta: false },
        });
      }
      expect(calls).toEqual([route === "submit" ? "2 + 2" : "greet.wren"]);
      expect(receivers).toEqual([undefined]);
      expect(admitted).toContain(pending.promise);
      expect(window.lifecycle).toBe("disposed");
      let finished = false;
      const retirement = host.environment.retirement.settled().then(
        () => {
          finished = true;
        },
        (error: unknown) => {
          finished = true;
          return error;
        },
      );
      await Promise.resolve();
      expect(finished).toBe(false);
      const failure = new Error(`Buzz Console ${route} failed`);
      pending.reject(failure);
      expect(await retirement).toBe(failure);
    } finally {
      view.dispose();
      window.dispose();
      host.environment.dispose();
    }
  });
}
