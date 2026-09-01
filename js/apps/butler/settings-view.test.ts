import { expect, test } from "bun:test";
import { signal } from "../../../sdk/gui/reactive.ts";
import { RecordingRenderer, type RetainedNode } from "../../../sdk/gui/retained.ts";
import type { RetainedEvent } from "../../../sdk/platform/renderer/types.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { buildButlerSettingsView } from "./settings-view.ts";

function retainedChrome(renderer: RecordingRenderer): WindowChrome {
  return {
    root: null as never,
    mountRetained(root: RetainedNode) {
      const mounted = root.mount(renderer, "butler-settings-window");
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

function press(id: RetainedNode["id"]): RetainedEvent {
  return {
    type: "press",
    id,
    button: 0,
    clientX: 0,
    clientY: 0,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 80, bottom: 26, width: 80, height: 26 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  };
}

test("B.U.T.L.E.R. Settings retains refreshed controls, callbacks, and disposal", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const view = buildButlerSettingsView(retainedChrome(renderer), {
    modelOptions: [
      { value: "small", label: "Small" },
      { value: "large", label: "Large" },
    ],
    engineOptions: [
      { header: "Local" },
      { value: "sam", label: "SAM" },
      { value: "piper", label: "Piper", trailingIcon: "px-star-solid" },
    ],
    proactiveOptions: [
      { value: "off", label: "Off" },
      { value: "tray", label: "Tray attention only" },
      { value: "tips", label: "Tips (character)" },
    ],
    onModel: (value) => calls.push(`model:${value}`),
    onTools: (value) => calls.push(`tools:${value}`),
    onEngine: (value) => calls.push(`engine:${value}`),
    onVoice: (value) => calls.push(`voice:${value}`),
    onProactive: (value) => calls.push(`proactive:${value}`),
    onProactiveVoice: (value) => calls.push(`proactiveVoice:${value}`),
    onResetDismissed: () => calls.push("reset"),
    onClose: () => calls.push("close"),
  });

  expect(renderer.mounts).toHaveLength(1);
  const nodes = descendants(view.root);
  const selects = nodes.filter((node) => node.state.paint.recipe === "select");
  const checks = nodes.filter((node) => node.kind === "checkbox");
  const reset = nodes.find(
    (node) => node.kind === "button" && node.state.content.text === "Reset dismissed tips",
  );
  const done = nodes.find((node) => node.kind === "button" && node.state.content.text === "Done");
  expect(selects).toHaveLength(3);
  expect(checks).toHaveLength(3);
  expect(reset).toBeDefined();
  expect(done).toBeDefined();

  view.refresh({
    model: "large",
    tools: true,
    engine: "piper",
    voice: false,
    proactive: "tray",
    proactiveVoice: true,
  });
  expect(selects.map((node) => node.state.control.value)).toEqual(["large", "piper", "tray"]);
  expect(checks.map((node) => node.state.control.checked)).toEqual([true, false, true]);

  renderer.emit({ type: "change", id: selects[0].id, value: "small", checked: null });
  renderer.emit({ type: "change", id: checks[0].id, value: "", checked: false });
  renderer.emit({ type: "change", id: selects[1].id, value: "sam", checked: null });
  renderer.emit({ type: "change", id: checks[1].id, value: "", checked: true });
  renderer.emit({ type: "change", id: selects[2].id, value: "tips", checked: null });
  renderer.emit({ type: "change", id: checks[2].id, value: "", checked: false });
  renderer.emit(press(reset!.id));
  renderer.emit(press(done!.id));
  expect(calls).toEqual([
    "model:small",
    "tools:false",
    "engine:sam",
    "voice:true",
    "proactive:tips",
    "proactiveVoice:false",
    "reset",
    "close",
  ]);

  view.dispose();
  view.dispose();
  expect(view.root.lifecycle).toBe("disposed");
  expect(renderer.unmounts).toHaveLength(1);
});
