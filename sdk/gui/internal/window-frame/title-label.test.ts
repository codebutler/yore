import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { WindowTitleLabel } from "./title-label.ts";

test("window title label keeps leading text separate from its suffix child", () => {
  const label = new WindowTitleLabel("Draft", " *");
  expect(widgetKernel(label).snapshot()).toMatchObject({
    kind: "window-title-label",
    state: { content: { windowTitleLabel: "Draft" } },
    children: [{ kind: "text", state: { content: { text: " *" } } }],
  });

  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(label).mount(renderer, "window");
  label.setLabel("Final");
  mounted.flush();
  expect(renderer.batches.at(-1)).toContainEqual({
    type: "content",
    id: label.id,
    changes: { windowTitleLabel: "Final" },
  });
});

test("title editing uses ordinary Input and ignores composing Enter", () => {
  const renderer = new RecordingRenderer();
  const label = new WindowTitleLabel("Prior", " *");
  const calls: unknown[] = [];
  widgetKernel(label).mount(renderer, "window");
  renderer.commandResults.push({
    type: "rect",
    rect: { left: 0, top: 0, right: 90, bottom: 18, width: 90, height: 18 },
  });
  const cancel = label.beginEdit({
    initial: "Initial",
    onCommit: (value) => calls.push(value),
    onCancel: () => calls.push("cancel"),
  });
  const input = requiredFixtureValue(
    label.childNodes.find((child) => child.kind === "text-field"),
    'title editing uses ordinary Input and ignores composing Enter requires label.childNodes.find((child) => child.kind === "text-field")',
  );
  expect(renderer.commands.slice(-2)).toEqual([
    { type: "focus", id: input.id, preventScroll: false },
    { type: "set-text-selection", id: input.id, selection: { start: 0, end: 7 } },
  ]);
  renderer.emit({ type: "input", id: input.id, value: " Renamed " });
  const key = {
    type: "key" as const,
    id: input.id,
    kind: "down" as const,
    key: "Enter",
    code: "Enter",
    repeat: false,
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  };
  renderer.emit({ ...key, composing: true });
  expect(calls).toEqual([]);
  renderer.emit({ ...key, composing: false });
  cancel();
  expect(calls).toEqual(["Renamed"]);
  expect(input.lifecycle).toBe("disposed");
  expect(label.childNodes).toHaveLength(1);
});

test("replacement and disposal cancel exactly once without committing", () => {
  const renderer = new RecordingRenderer();
  const label = new WindowTitleLabel("Prior");
  widgetKernel(label).mount(renderer, "window");
  const calls: string[] = [];
  const edit = (name: string) => ({
    initial: name,
    onCommit: () => calls.push("commit"),
    onCancel: () => calls.push(name),
  });
  renderer.commandResults.push({
    type: "rect",
    rect: { left: 0, top: 0, right: 90, bottom: 18, width: 90, height: 18 },
  });
  const first = label.beginEdit(edit("first"));
  renderer.commandResults.push({
    type: "rect",
    rect: { left: 0, top: 0, right: 90, bottom: 18, width: 90, height: 18 },
  });
  const second = label.beginEdit(edit("second"));
  first();
  expect(calls).toEqual(["first"]);
  label.dispose();
  second();
  expect(calls).toEqual(["first", "second"]);
});
