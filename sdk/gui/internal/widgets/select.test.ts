import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { signal } from "../../../std/signal.ts";
import { Select } from "./select.ts";
import { Box } from "./box.ts";
import { RetainedScene } from "../../../platform/renderer/retained-scene.ts";
import {
  SceneLayout,
  type SceneLayoutEnvironment,
} from "../../../platform/renderer/scene-layout.ts";

test("Select binds a non-first value into its custom trigger and visible label", () => {
  const value = signal("second");
  const select = new Select([
    { value: "first", label: "First" },
    { value: "second", label: "Second" },
  ]).bindValue(value);

  expect(select.getValue()).toBe("second");
  expect(widgetKernel(select).snapshot().children).toMatchObject([
    { kind: "text", state: { content: { text: "Second", textStyle: "inline" } } },
    {
      kind: "icon",
      state: { content: { icon: "chevron-down-2" } },
    },
  ]);

  value.set("first");
  expect(select.getValue()).toBe("first");
  expect(widgetKernel(select).snapshot()).toMatchObject({
    kind: "box",
    state: {
      paint: { recipe: "select" },
      semantics: { role: "button", focusable: true, tabIndex: 0, expanded: false },
      interactions: { keyboard: true, press: true },
    },
    children: [{ state: { content: { text: "First" } } }, {}],
  });
});

test("Select preserves its subtle caret and disabled trigger contracts", () => {
  const select = new Select([{ value: "first", label: "First" }])
    .subtleCaret()
    .popupStyle("context")
    .enabled(false);

  expect(widgetKernel(select).snapshot()).toMatchObject({
    state: {
      layout: { mode: "row", align: "center" },
      paint: { opacity: 0.55, cursor: "default", pointerEvents: "none" },
      semantics: { disabled: true, focusable: false, tabIndex: -1 },
    },
    children: [
      {
        state: {
          layout: { grow: 1, minWidth: { unit: "px", value: 0 } },
          content: { text: "First" },
        },
      },
      {
        state: {
          layout: {
            grow: 0,
            shrink: 0,
            width: { unit: "px", value: 11 },
            height: { unit: "px", value: 11 },
          },
          paint: {
            opacity: 1,
          },
          content: { icon: "chevron-down" },
        },
      },
    ],
  });
});

// The Yoga layout the Skia renderer uses: 10px per character, one 20px line.
const layoutEnvironment: SceneLayoutEnvironment = {
  metrics: {
    viewportWidth: 800,
    viewportHeight: 600,
    containingWidth: 800,
    containingHeight: 600,
    fontSize: 20,
    characterWidth: 10,
    safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
  },
  typography: { family: "ui", size: 20 },
  measureText: (text, _style, width) => ({
    width: Math.min(width ?? Infinity, text.length * 10),
    height: 20,
  }),
};

function labelWidth(select: Select, root: Box): number {
  const scene = new RetainedScene(widgetKernel(root).snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, layoutEnvironment);
    const label = widgetKernel(select).snapshot().children[0];
    return layout.get(label.id).rect.width;
  } finally {
    layout.dispose();
  }
}

test("a Select that hugs its content gives its label the text's width under Yoga", () => {
  // Buzz's status pill: a content-width Select. With a flex-basis-0 label
  // Yoga sized the row from the basis and the label drew nothing on Skia.
  const select = new Select([{ value: "a", label: "Available" }]).flexNone();
  const root = new Box().flexCol().w(400).child(new Box().alignSelf("start").child(select));
  expect(labelWidth(select, root)).toBe(90);
});

test("a narrow Select still shrinks its label to fit", () => {
  const select = new Select([{ value: "a", label: "A very long option label" }]).w(100);
  const root = new Box().flexCol().w(400).child(select);
  expect(labelWidth(select, root)).toBeLessThan(100);
});
