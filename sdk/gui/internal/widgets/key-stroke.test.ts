import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import type { KeyStrokeSample } from "./widget.ts";

test("onKeyStroke and onFocusChange report a descendant's keys and focus as values", () => {
  const button = new Button("Go");
  const host = new Box().child(button);
  const keys: KeyStrokeSample[] = [];
  const focus: boolean[] = [];
  host.onKeyStroke((sample) => {
    keys.push(sample);
    return sample.key === "Enter" ? { type: "consume" } : undefined;
  });
  host.onFocusChange((focused) => focus.push(focused));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(host).mount(renderer, "test");
  renderer.emit({
    type: "key",
    id: button.id,
    kind: "down",
    key: "a",
    code: "KeyA",
    keyCode: 65,
    modifiers: { shift: true, ctrl: false, meta: false, alt: true },
    repeat: false,
    composing: false,
  });
  const response = renderer.emit({
    type: "key",
    id: button.id,
    kind: "up",
    key: "Enter",
    code: "Enter",
    modifiers: { shift: false, ctrl: false, meta: false, alt: false },
    repeat: false,
    composing: false,
  });
  renderer.emit({ type: "focus", id: button.id, focused: true });
  renderer.emit({ type: "focus", id: button.id, focused: false });
  expect(keys[0]).toEqual({
    kind: "down",
    key: "a",
    code: "KeyA",
    keyCode: 65,
    location: 0,
    repeat: false,
    composing: false,
    inText: false,
    inLocalControl: false,
    shift: true,
    ctrl: false,
    alt: true,
    meta: false,
  });
  // No legacy key number from the platform reads as 0.
  expect(keys[1].keyCode).toBe(0);
  expect(response).toMatchObject({ type: "consume" });
  expect(focus).toEqual([true, false]);
  mounted.dispose();
});
