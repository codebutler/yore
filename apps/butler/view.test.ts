import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import type { WidgetEvent, WidgetId } from "../../sdk/platform/renderer/types.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { createButlerStore } from "./store.ts";
import { buildButlerView } from "./view.ts";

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

function key(id: WidgetId, value: string, shift = false): WidgetEvent {
  return {
    type: "key",
    id,
    kind: "down",
    key: value,
    code: value,
    repeat: false,
    composing: false,
    modifiers: { shift, alt: false, ctrl: false, meta: false },
  };
}

test("Butler is one retained tree with bounded input and a flow-sized chevron", () => {
  const renderer = new RecordingRenderer();
  const store = createButlerStore();
  const sends: string[] = [];
  const view = buildButlerView(recordingWindow(renderer), {
    store,
    onSend: (text) => sends.push(text),
    onEscape() {},
    makeDriver() {},
  });

  expect(renderer.mounts).toHaveLength(1);
  const nodes = descendants(view.handle.root);
  expect(nodes.some((node) => node.state.content.icon === "robot")).toBe(true);

  const prompt = nodes.find((node) => node.state.content.icon === "chevron-right");
  expect(prompt?.parent?.kind).toBe("text");

  const input = nodes.find((node) => node.kind === "text-area");
  expect(input?.state.control).toMatchObject({ rows: 1, autoGrowRows: 5 });
  renderer.emit({
    type: "input",
    id: requiredFixtureValue(
      input,
      "Butler is one retained tree with bounded input and a flow-sized chevron requires input",
    ).id,
    value: "hello",
  });
  renderer.emit(
    key(
      requiredFixtureValue(
        input,
        "Butler is one retained tree with bounded input and a flow-sized chevron requires input",
      ).id,
      "Enter",
    ),
  );
  expect(sends).toEqual(["hello"]);
  renderer.emit(
    key(
      requiredFixtureValue(
        input,
        "Butler is one retained tree with bounded input and a flow-sized chevron requires input",
      ).id,
      "Enter",
      true,
    ),
  );
  expect(sends).toEqual(["hello"]);

  view.dispose();
  store.dispose();
});
