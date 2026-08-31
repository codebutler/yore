import { expect, test } from "bun:test";
import { signal } from "../../../sdk/gui/reactive.ts";
import { RecordingRenderer, type RetainedNode } from "../../../sdk/gui/retained.ts";
import type { RetainedEvent, WidgetId } from "../../../sdk/platform/renderer/types.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { createButlerStore } from "./store.ts";
import { buildButlerView } from "./view.ts";

function retainedChrome(renderer: RecordingRenderer): WindowChrome {
  return {
    root: null as never,
    mountRetained(root: RetainedNode) {
      const mounted = root.mount(renderer, "butler-window");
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

function key(id: WidgetId, value: string, shift = false): RetainedEvent {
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

test("Butler is one retained tree with bounded input and explicit chevron metrics", () => {
  const renderer = new RecordingRenderer();
  const store = createButlerStore();
  const sends: string[] = [];
  const view = buildButlerView(retainedChrome(renderer), {
    store,
    onSend: (text) => sends.push(text),
    onEscape() {},
    makeDriver() {},
  });

  expect(renderer.mounts).toHaveLength(1);
  const nodes = descendants(view.root);
  expect(nodes.some((node) => node.kind === "assistant-character")).toBe(true);

  const prompt = nodes.find((node) => node.state.content.icon === "chevron-right");
  expect(prompt?.state.layout).toMatchObject({
    width: { unit: "px", value: 14 },
    height: { unit: "px", value: 14 },
  });
  expect(prompt?.state.paint.typography?.size).toBe(14);

  const input = nodes.find((node) => node.kind === "text-area");
  expect(input?.state.control).toMatchObject({ rows: 1, autoGrowRows: 5 });
  renderer.emit({ type: "input", id: input!.id, value: "hello" });
  renderer.emit(key(input!.id, "Enter"));
  expect(sends).toEqual(["hello"]);
  renderer.emit(key(input!.id, "Enter", true));
  expect(sends).toEqual(["hello"]);

  view.dispose();
  store.dispose();
});
