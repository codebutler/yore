import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import type { WidgetEvent } from "../../sdk/platform/renderer/types.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { buildButlerSettingsView } from "./settings-view.ts";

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

function press(id: WidgetNode["id"]): WidgetEvent {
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
  const view = buildButlerSettingsView(recordingWindow(renderer), {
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
    onTools: (value) => calls.push(`tools:${String(value)}`),
    onEngine: (value) => calls.push(`engine:${value}`),
    onVoice: (value) => calls.push(`voice:${String(value)}`),
    onProactive: (value) => calls.push(`proactive:${value}`),
    onProactiveVoice: (value) => calls.push(`proactiveVoice:${String(value)}`),
    onResetDismissed: () => calls.push("reset"),
    onClose: () => calls.push("close"),
  });

  expect(renderer.mounts).toHaveLength(1);
  const nodes = descendants(view.handle.root);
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

  view.handle.refresh({
    models: [
      { value: "small", label: "Small" },
      { value: "large", label: "Large" },
    ],
    model: "large",
    tools: true,
    engine: "piper",
    voice: false,
    tips: true,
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
  renderer.emit(
    press(
      requiredFixtureValue(
        reset,
        "B.U.T.L.E.R. Settings retains refreshed controls, callbacks, and disposal requires reset",
      ).id,
    ),
  );
  renderer.emit(
    press(
      requiredFixtureValue(
        done,
        "B.U.T.L.E.R. Settings retains refreshed controls, callbacks, and disposal requires done",
      ).id,
    ),
  );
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
  // A view is one content generation of its window: dispose empties the window
  // and leaves the frame mounted for the next generation (see mountView).
  expect(view.handle.root.lifecycle).toBe("mounted");
  expect(view.handle.root.childNodes).toHaveLength(0);
  expect(renderer.unmounts).toHaveLength(0);
});
