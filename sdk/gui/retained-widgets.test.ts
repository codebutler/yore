import { expect, test } from "bun:test";
import { signal } from "./reactive.ts";
import { RecordingRenderer } from "./retained.ts";
import { bindKeyed, bindRetained, RBox, RLabel } from "./retained-widgets.ts";

test("double-click handlers receive the typed click count", () => {
  const renderer = new RecordingRenderer();
  let calls = 0;
  const label = new RLabel("Edit me").onDoubleClick(() => calls++);
  label.mount(renderer, "test");
  const event = {
    type: "press" as const,
    id: label.id,
    button: 0,
    clientX: 0,
    clientY: 0,
    bounds: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  };

  renderer.emit({ ...event, clickCount: 1 });
  renderer.emit({ ...event, clickCount: 2 });

  expect(calls).toBe(1);
});

test("keyed children retain an independent reactive ownership scope", () => {
  const first = { id: "a" };
  const second = { id: "b" };
  const values = signal([first]);
  const alternate = signal(false);
  let renders = 0;
  const parent = bindKeyed(
    new RBox(),
    values,
    (value) => value,
    (value) =>
      bindRetained(() => {
        renders++;
        return new RLabel(`${value.id}:${alternate.get()}`);
      }),
  );

  expect(renders).toBe(1);
  values.set([first, second]);
  expect(renders).toBe(2);
  alternate.set(true);
  expect(renders).toBe(4);
  parent.dispose();
});
