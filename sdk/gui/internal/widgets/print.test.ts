import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Box } from "./box.ts";

test("Widget.print routes a closed page setup through its renderer", () => {
  const renderer = new RecordingRenderer();
  const list = new Box();
  widgetKernel(list).mount(renderer, "tasks");

  list.print({ title: "Tasks", orientation: "portrait", margin: "narrow" });

  expect(renderer.commands).toEqual([
    {
      type: "print",
      id: list.id,
      options: { title: "Tasks", orientation: "portrait", margin: "narrow" },
    },
  ]);
});

test("Widget.print defaults to the browser's own page setup", () => {
  const renderer = new RecordingRenderer();
  const list = new Box();
  widgetKernel(list).mount(renderer, "tasks");

  expect(list.print()).toBe(list);
  expect(renderer.commands).toEqual([{ type: "print", id: list.id, options: {} }]);
});

test("printing an unmounted widget is a programming error, not a silent no-op", () => {
  expect(() => new Box().print()).toThrow("widget is not mounted");
});
