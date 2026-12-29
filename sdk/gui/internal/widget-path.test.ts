import { expect, test } from "bun:test";
import type { Rect } from "../../platform/renderer/types.ts";
import { Box, Button, Input, Text, Window } from "../toolkit.ts";
import type { WidgetNode } from "../widget-kernel.ts";
import {
  describeWidget,
  pointedWidget,
  registerWidgetSource,
  secretRects,
  widgetAround,
  widgetPathText,
  widgetsOnPath,
  widgetSteps,
} from "./widget-path.ts";

const rect = (left: number, top: number, width: number, height: number): Rect => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
});

/** The widget, laid out at `at` as far as these tests ask. */
function placed<T extends WidgetNode>(widget: T, at: Rect): T {
  widget.measure = () => at;
  return widget;
}

test("a path names the classes, the labels and which of its kind it is", () => {
  const bold = new Button("Bold");
  const italic = new Button("Italic");
  const row = new Box().ariaLabel("Format").children([bold, italic]);
  new Box().child(row);
  expect(widgetPathText(widgetSteps(italic))).toBe('Box > Box "Format" > Button[2] "Italic"');
});

test("a window is one step with its title, its frame included", () => {
  const save = new Button("Save");
  new Window({ frame: { name: "Notes" } }).title("Notes").child(new Box().child(save));
  expect(widgetPathText(widgetSteps(save))).toBe('Window "Notes" > Box > Button "Save"');
});

test("a field is named by its label or placeholder, never by what is typed in it", () => {
  const search = new Input().placeholder("Search").value("my secret plans");
  expect(widgetPathText(widgetSteps(search))).toBe('Input "Search"');
  const shell = new Box().child(new Input().value("my secret plans"));
  expect(widgetPathText(widgetSteps(shell))).toBe("Box");
});

test("a password field is a secret, also while its text is shown", () => {
  const hidden = placed(new Input().password(), rect(10, 20, 100, 18));
  const shown = placed(new Input().password().type("text"), rect(10, 50, 100, 18));
  const plain = placed(new Input(), rect(10, 80, 100, 18));
  const away = placed(new Input().password(), rect(10, 110, 100, 18));
  const root = new Box().children([hidden, shown, plain, new Box().hidden(true).child(away)]);
  expect(secretRects([root])).toEqual([rect(10, 20, 100, 18), rect(10, 50, 100, 18)]);
});

test("a field marked secret is one, though its text can be read", () => {
  const link = placed(new Input().secret(), rect(10, 20, 100, 18));
  expect(link.isPassword()).toBe(false);
  expect(link.isSecret()).toBe(true);
  expect(secretRects([new Box().child(link)])).toEqual([rect(10, 20, 100, 18)]);
  expect(link.secret(false).isSecret()).toBe(false);
  expect(new Input().password().isSecret()).toBe(true);
});

test("pointing at a button's words means the button", () => {
  const words = new Text("Send");
  const button = new Button().child(words);
  const root = new Box().child(button);
  const path = widgetsOnPath(root, [root.id, button.id, words.id], 0, 0);
  expect(path).toEqual([root, button, words]);
  expect(pointedWidget(path)).toBe(button);
});

test("a turned-off control is found though the hit test passes through it", () => {
  const off = placed(new Button("Send").enabled(false), rect(0, 0, 50, 20));
  const other = placed(new Button("Other"), rect(60, 0, 50, 20));
  const root = placed(new Box().children([off, other]), rect(0, 0, 200, 100));
  expect(pointedWidget(widgetsOnPath(root, [root.id], 10, 10))).toBe(off);
  expect(pointedWidget(widgetsOnPath(root, [root.id], 150, 10))).toBe(root);
});

test("an area means the innermost widget that holds all of it", () => {
  const cell = placed(new Box(), rect(10, 10, 20, 20));
  const row = placed(new Box().child(cell), rect(0, 0, 100, 40));
  const root = placed(new Box().child(row), rect(0, 0, 400, 400));
  const path = [root, row, cell];
  expect(widgetAround(path, rect(5, 5, 60, 30))).toBe(row);
  expect(widgetAround(path, rect(12, 12, 4, 4))).toBe(cell);
});

test("a stand-in is described by the realm its widget is in, or by itself when that fails", async () => {
  const standIn = new Button("Save");
  const answer = [{ type: "SaveButton", label: "Save" }];
  let reply = (): Promise<typeof answer | null> => Promise.resolve(answer);
  const forget = registerWidgetSource((id) => (id === standIn.id ? reply() : null));
  try {
    expect(await describeWidget(standIn)).toEqual(answer);
    reply = () => Promise.reject(new Error("the app is gone"));
    expect(await describeWidget(standIn)).toEqual(widgetSteps(standIn));
    expect(await describeWidget(new Text("Hello"))).toEqual([{ type: "Text", label: "Hello" }]);
  } finally {
    forget();
  }
});
