import { expect, test } from "bun:test";
import { signal } from "./reactive.ts";
import { RecordingRenderer, type RetainedNode } from "./retained.ts";
import {
  bindKeyed,
  bindRetained,
  Box,
  Button,
  Grid,
  Heading,
  Image,
  Label,
  RBox,
  RLabel,
  Separator,
  Stack,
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
    new Label("Framed").border(fg(0.4)).shadow(fg(0.2), 1, 2, 4),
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
  });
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
