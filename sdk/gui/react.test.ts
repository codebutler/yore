import { expect, test } from "bun:test";
import { RecordingRenderer } from "./widget-kernel.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { Box as BoxWidget } from "./internal/widgets/box.ts";
import type { Widget } from "./internal/widgets/widget.ts";
import {
  Box,
  Button,
  Checkbox,
  Input,
  Text,
  createRoot,
  h,
  useState,
  type ReactNode,
} from "./react.ts";

function mountRoot() {
  const renderer = new RecordingRenderer();
  const container = new BoxWidget();
  const mounted = widgetKernel(container).mount(renderer, "root");
  const root = createRoot(container);
  return {
    renderer,
    container,
    root,
    dispose: () => {
      mounted.dispose();
    },
  };
}

function texts(widget: Widget): string[] {
  return widget.childNodes.map((child) => (child as Widget).getText());
}

const press = (renderer: RecordingRenderer, widget: Widget) =>
  renderer.emit({
    type: "press",
    id: widget.id,
    button: 0,
    clientX: 0,
    clientY: 0,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
    modifiers: { ctrl: false, meta: false, alt: false, shift: false },
  });

test("render builds the widgets synchronously, props through the fluent setters", () => {
  const { container, root, dispose } = mountRoot();
  root.render(
    h(Box, { flexCol: true, gap: 6 }, h(Text, null, "one"), h(Text, { weight: "bold" }, "two")),
  );
  const box = container.childNodes[0] as BoxWidget;
  expect(box).toBeInstanceOf(BoxWidget);
  expect(widgetKernel(box).state.layout.mode).toBe("column");
  expect(texts(box)).toEqual(["one", "two"]);
  root.unmount();
  expect(container.childNodes).toHaveLength(0);
  dispose();
});

test("string and number children of a text widget become one text", () => {
  const { container, root, dispose } = mountRoot();
  root.render(h(Text, null, 3, " items left"));
  expect((container.childNodes[0] as Widget).getText()).toBe("3 items left");
  root.render(h(Text, null, 2, " items left"));
  expect((container.childNodes[0] as Widget).getText()).toBe("2 items left");
  dispose();
});

test("a removed prop goes back to what the widget's reader said before", () => {
  const { container, root, dispose } = mountRoot();
  root.render(h(Button, { args: ["Go"], enabled: false }));
  const button = container.childNodes[0] as Widget;
  expect(button.isEnabled()).toBe(false);
  root.render(h(Button, { args: ["Go"] }));
  expect(button.isEnabled()).toBe(true);
  expect(container.childNodes[0]).toBe(button);
  dispose();
});

test("keyed children reorder without being rebuilt, and a removed one is disposed", () => {
  const { container, root, dispose } = mountRoot();
  const list = (items: string[]) =>
    h(Box, null, ...items.map((item): ReactNode => h(Text, { key: item }, item)));
  root.render(list(["a", "b", "c"]));
  const box = container.childNodes[0] as Widget;
  const [a, b, c] = box.childNodes as Widget[];
  root.render(list(["c", "a"]));
  expect(texts(box)).toEqual(["c", "a"]);
  expect(box.childNodes[0]).toBe(c);
  expect(box.childNodes[1]).toBe(a);
  expect(b?.lifecycle).toBe("disposed");
  dispose();
});

test("an event prop subscribes once and always calls the current handler", () => {
  const { renderer, container, root, dispose } = mountRoot();
  const calls: string[] = [];
  root.render(h(Button, { args: ["Go"], onClick: () => calls.push("first") }));
  const button = container.childNodes[0] as Widget;
  root.render(h(Button, { args: ["Go"], onClick: () => calls.push("second") }));
  press(renderer, button);
  expect(calls).toEqual(["second"]);
  dispose();
});

test("an event prop that goes away takes its subscription back, press target included", () => {
  const { renderer, container, root, dispose } = mountRoot();
  const calls: string[] = [];
  root.render(h(Box, { onClick: () => calls.push("on") }));
  const box = container.childNodes[0] as Widget;
  const pressTarget = () => widgetKernel(box).snapshot().state.interactions.press;
  expect(pressTarget()).toBe(true);

  root.render(h(Box, null));
  expect(pressTarget()).toBeUndefined();
  press(renderer, box);
  expect(calls).toEqual([]);

  root.render(h(Box, { onClick: undefined }));
  expect(pressTarget()).toBeUndefined();

  root.render(h(Box, { onClick: () => calls.push("again") }));
  expect(pressTarget()).toBe(true);
  press(renderer, box);
  expect(calls).toEqual(["again"]);
  dispose();
});

test("state set in an event has reached the widgets when the event returns", () => {
  const { renderer, container, root, dispose } = mountRoot();
  function Counter() {
    const [n, setN] = useState(0);
    return h(
      Box,
      null,
      h(Text, null, `${String(n)} clicks`),
      h(Button, {
        args: ["+"],
        onClick: () => {
          setN(n + 1);
        },
      }),
    );
  }
  root.render(h(Counter, null));
  const box = container.childNodes[0] as Widget;
  press(renderer, box.childNodes[1] as Widget);
  expect((box.childNodes[0] as Widget).getText()).toBe("1 clicks");
  press(renderer, box.childNodes[1] as Widget);
  expect((box.childNodes[0] as Widget).getText()).toBe("2 clicks");
  dispose();
});

test("a controlled input follows typing; a checkbox reports and shows its state", () => {
  const { renderer, container, root, dispose } = mountRoot();
  const seen: string[] = [];
  function Form() {
    const [text, setText] = useState("");
    const [done, setDone] = useState(false);
    seen.push(text);
    return h(
      Box,
      null,
      h(Input, { value: text, onInput: setText }),
      h(Checkbox, { args: ["Done"], checked: done, onChange: setDone }),
      h(Text, null, done ? "done" : "open"),
    );
  }
  root.render(h(Form, null));
  const box = container.childNodes[0] as Widget;
  const [input, checkbox, label] = box.childNodes as Widget[];
  if (!input || !checkbox || !label) throw new Error("expected three children");
  renderer.emit({ type: "input", id: input.id, value: "milk" });
  expect(seen.at(-1)).toBe("milk");
  renderer.emit({ type: "change", id: checkbox.id, value: null, checked: true });
  expect(label.getText()).toBe("done");
  dispose();
});

test("a widget that holds no children refuses child elements", () => {
  const { root, dispose } = mountRoot();
  const errors: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => errors.push(args);
  try {
    root.render(h(Input, null, h(Text, null, "x") as never));
  } finally {
    console.error = original;
  }
  expect(errors.length).toBeGreaterThan(0);
  dispose();
});
