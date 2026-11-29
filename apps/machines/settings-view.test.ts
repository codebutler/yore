import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import type { WidgetEvent } from "../../sdk/platform/renderer/types.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { buildSettingsView, type SettingsResult } from "./settings-view.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";

function recordingWindow(renderer: RecordingRenderer, target = "test-window"): Window {
  const root = new Window({ frame: { name: target, noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, target);
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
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

test("Machines Settings retains backend-defined controls and submits their real value types", () => {
  const renderer = new RecordingRenderer();
  let result: SettingsResult | null = null;
  let cancelled = 0;
  let reset = 0;
  const view = buildSettingsView(recordingWindow(renderer), {
    vmName: "Proof VM",
    fields: [
      {
        kind: "bytes",
        key: "memory",
        label: "Base Memory",
        default: 64 * 1024 * 1024,
        choices: [64 * 1024 * 1024, 128 * 1024 * 1024],
      },
      {
        kind: "choice",
        key: "boot",
        label: "Boot Order",
        default: 123,
        options: [
          { value: 123, label: "Hard Disk" },
          { value: 321, label: "CD-ROM" },
        ],
      },
      { kind: "toggle", key: "acpi", label: "ACPI", default: false },
    ],
    initial: { memory: 128 * 1024 * 1024, boot: 321, acpi: true },
    onCancel: () => cancelled++,
    onOk: (next) => (result = next),
    onResetDisk: () => reset++,
  });

  expect(renderer.mounts).toHaveLength(1);
  const nodes = descendants(view.handle.root);
  const name = nodes.find((node) => node.kind === "text-field");
  const selects = nodes.filter((node) => node.state.paint.recipe === "select");
  const checkbox = nodes.find((node) => node.kind === "checkbox");
  const ok = nodes.find((node) => node.kind === "button" && node.state.content.text === "OK");
  const cancel = nodes.find(
    (node) => node.kind === "button" && node.state.content.text === "Cancel",
  );
  const resetButton = nodes.find(
    (node) => node.kind === "button" && node.state.content.text === "Reset Hard Disk…",
  );
  expect(name).toBeDefined();
  expect(selects).toHaveLength(2);
  expect(checkbox).toBeDefined();
  expect(ok).toBeDefined();

  renderer.emit({
    type: "input",
    id: requiredFixtureValue(
      name,
      "Machines Settings retains backend-defined controls and submits their real value types requires name",
    ).id,
    value: "Renamed VM",
  });
  renderer.emit({
    type: "change",
    id: selects[0].id,
    value: String(64 * 1024 * 1024),
    checked: null,
  });
  renderer.emit({ type: "change", id: selects[1].id, value: "123", checked: null });
  requiredFixtureValue(
    checkbox,
    "Machines Settings retains backend-defined controls and submits their real value types requires checkbox",
  ).activate();
  renderer.emit(
    press(
      requiredFixtureValue(
        ok,
        "Machines Settings retains backend-defined controls and submits their real value types requires ok",
      ).id,
    ),
  );

  expect(result).toEqual({
    name: "Renamed VM",
    values: { memory: 64 * 1024 * 1024, boot: 123, acpi: false },
  });
  renderer.emit(
    press(
      requiredFixtureValue(
        cancel,
        "Machines Settings retains backend-defined controls and submits their real value types requires cancel",
      ).id,
    ),
  );
  renderer.emit(
    press(
      requiredFixtureValue(
        resetButton,
        "Machines Settings retains backend-defined controls and submits their real value types requires resetButton",
      ).id,
    ),
  );
  expect(cancelled).toBe(1);
  expect(reset).toBe(1);

  view.dispose();
  view.dispose();
  // A view is one content generation of its window: dispose empties the window
  // and leaves the frame mounted for the next generation (see mountView).
  expect(view.handle.root.lifecycle).toBe("mounted");
  expect(view.handle.root.childNodes).toHaveLength(0);
  expect(renderer.unmounts).toHaveLength(0);
});
