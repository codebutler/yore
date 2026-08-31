import { expect, test } from "bun:test";
import { signal } from "./reactive.ts";
import { RecordingRenderer, type RetainedNode } from "./retained.ts";
import {
  bindKeyed,
  bindRetained,
  Box,
  Button,
  Checkbox,
  Grid,
  Heading,
  Image,
  Label,
  Progress,
  RBox,
  RLabel,
  Separator,
  Select,
  Slider,
  Stack,
  TextArea,
  Window,
  fg,
  percent,
} from "./retained-widgets.ts";
import { mountView } from "./view.ts";
import type { WindowChrome } from "./toolkit.ts";

test("existing semantic fluent trees construct as retained state", () => {
  const renderer = new RecordingRenderer();
  let saved = false;
  const tree = new Box()
    .flexCol()
    .gap(8)
    .children([
      new Label().text("Hello"),
      new Button().text("Save").onPress(() => void (saved = true)),
    ]);

  expect(renderer.mounts).toHaveLength(0);
  tree.mount(renderer, "compatibility-test");
  expect(renderer.mounts[0].root).toMatchObject({
    kind: "box",
    state: { layout: { mode: "column", gap: 8 } },
    children: [
      { kind: "label", state: { content: { text: "Hello" } } },
      { kind: "button", state: { content: { text: "Save" } } },
    ],
  });
  expect(saved).toBe(false);
});

test("mountView mounts and disposes one retained application root", () => {
  const renderer = new RecordingRenderer();
  const visible = signal(true);
  const chrome: WindowChrome = {
    root: null as never,
    mountRetained(root: RetainedNode) {
      const mounted = root.mount(renderer, "window-chrome");
      return () => mounted.dispose();
    },
    setTitle() {},
    onKey() {},
    activate() {},
    visible,
  };
  const view = mountView(chrome, (cx) => ({
    root: new Window(cx.chrome).children([new Label("Mounted")]),
  }));

  expect(renderer.mounts).toHaveLength(1);
  expect(view.root.lifecycle).toBe("mounted");
  view.dispose();
  view.dispose();
  expect(view.root.lifecycle).toBe("disposed");
  expect(renderer.unmounts).toHaveLength(1);
});

test("typed layout and content primitives produce closed semantic state", () => {
  const overlay = new Label("Overlay");
  const tree = new Box().children([
    new Grid(3)
      .gap(6)
      .w(percent(50))
      .children([new Heading(2, "Library"), new Image("/icon.png", "Library icon")]),
    new Stack().h(40).children([overlay]),
    new Separator(),
    new Label("Framed")
      .border(fg(0.4))
      .shadow(fg(0.2), 1, 2, 4)
      .translate(3, 4)
      .scale(1.1)
      .motion(["transform", "opacity"], 120, "ease-out", 10),
  ]);
  const snapshot = tree.snapshot();

  expect(snapshot.children[0]).toMatchObject({
    kind: "grid",
    state: {
      layout: { mode: "grid", columns: 3, gap: 6, width: { unit: "percent", value: 50 } },
    },
    children: [
      {
        kind: "heading",
        state: { content: { text: "Library", headingLevel: 2 }, semantics: { role: "heading" } },
      },
      {
        kind: "image",
        state: { content: { imageSource: "/icon.png", imageAlt: "Library icon" } },
      },
    ],
  });
  expect(snapshot.children[1]).toMatchObject({
    kind: "stack",
    state: { layout: { mode: "stack" } },
  });
  expect(overlay.state.layout).toMatchObject({
    position: "absolute",
    inset: { top: 0, right: 0, bottom: 0, left: 0 },
  });
  expect(snapshot.children[2]).toMatchObject({
    kind: "separator",
    state: { semantics: { role: "separator" } },
  });
  expect(snapshot.children[3].state.paint).toMatchObject({
    border: { width: 1, pattern: "solid" },
    shadow: { offsetX: 1, offsetY: 2, blur: 4, spread: 0 },
    transform: { translateX: 3, translateY: 4, scaleX: 1.1, scaleY: 1.1 },
    motion: {
      properties: ["transform", "opacity"],
      durationMs: 120,
      easing: "ease-out",
      delayMs: 10,
    },
  });
});

test("retained controls synchronize typed native value events", () => {
  const renderer = new RecordingRenderer();
  const changes: Array<boolean | number | string> = [];
  const checkbox = new Checkbox().ariaLabel("Complete").onChange((value) => changes.push(value));
  const slider = new Slider(25, 0, 100, 5).onInput((value) => changes.push(value));
  const select = new Select([
    { value: "all", label: "All" },
    { value: "done", label: "Completed" },
  ])
    .value("done")
    .onChange((value) => changes.push(value));
  const root = new Box().children([
    new TextArea().value("Notes"),
    checkbox,
    slider,
    select,
    new Progress(0.4, 1),
  ]);
  root.mount(renderer, "controls");

  renderer.emit({ type: "change", id: checkbox.id, value: "on", checked: true });
  renderer.emit({ type: "input", id: slider.id, value: "40" });
  renderer.emit({ type: "change", id: select.id, value: "all", checked: null });

  expect(changes).toEqual([true, 40, "all"]);
  expect(checkbox.state.control.checked).toBe(true);
  expect(checkbox.state.semantics.checked).toBe(true);
  expect(slider.state.control.value).toBe("40");
  expect(select.state.control.value).toBe("all");
  expect(root.snapshot().children).toMatchObject([
    { kind: "text-area", state: { control: { value: "Notes" } } },
    { kind: "checkbox" },
    { kind: "slider", state: { control: { min: 0, max: 100, step: 5 } } },
    {
      kind: "select",
      children: [
        { kind: "option", state: { content: { text: "All" }, control: { value: "all" } } },
        { kind: "option", state: { content: { text: "Completed" }, control: { value: "done" } } },
      ],
    },
    { kind: "progress", state: { control: { progress: 0.4, max: 1 } } },
  ]);
});

test("pointer, wheel, and drag samples route without native event objects", () => {
  const renderer = new RecordingRenderer();
  const samples: string[] = [];
  const target = new Box()
    .onPointer((event) => samples.push(`pointer:${event.phase}:${event.pointerId}`))
    .onWheel((event) => samples.push(`wheel:${event.deltaY}:${event.unit}`))
    .onDrag((event) => samples.push(`drag:${event.phase}:${event.deltaX}:${event.deltaY}`));
  target.mount(renderer, "events");
  const bounds = { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 };
  const modifiers = { shift: false, alt: false, ctrl: false, meta: false };

  renderer.emit({
    type: "pointer",
    id: target.id,
    phase: "down",
    pointerId: 4,
    pointerType: "pen",
    primary: true,
    button: 0,
    buttons: 1,
    clientX: 5,
    clientY: 6,
    pressure: 0.5,
    bounds,
    modifiers,
  });
  renderer.emit({
    type: "wheel",
    id: target.id,
    deltaX: 0,
    deltaY: 12,
    unit: "pixel",
    clientX: 5,
    clientY: 6,
    bounds,
    modifiers,
  });
  renderer.emit({
    type: "drag",
    id: target.id,
    phase: "move",
    pointerId: 4,
    pointerType: "pen",
    startX: 5,
    startY: 6,
    clientX: 13,
    clientY: 16,
    deltaX: 8,
    deltaY: 10,
    stepX: 3,
    stepY: 4,
    bounds,
    modifiers,
  });

  expect(samples).toEqual(["pointer:down:4", "wheel:12:pixel", "drag:move:8:10"]);
  expect(target.state.interactions).toMatchObject({ pointer: true, wheel: true, drag: true });
});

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
