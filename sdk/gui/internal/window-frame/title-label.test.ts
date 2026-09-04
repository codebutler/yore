import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { WindowTitleLabel } from "./title-label.ts";

test("window title label keeps leading text separate from its suffix child", () => {
  const label = new WindowTitleLabel("Draft", " *");
  expect(label.snapshot()).toMatchObject({
    kind: "window-title-label",
    state: { content: { windowTitleLabel: "Draft" } },
    children: [{ kind: "text-run", state: { content: { text: " *" } } }],
  });

  const renderer = new RecordingRenderer();
  const mounted = label.mount(renderer, "window");
  label.setLabel("Final");
  mounted.flush();
  expect(renderer.batches.at(-1)).toContainEqual({
    type: "content",
    id: label.id,
    changes: { windowTitleLabel: "Final" },
  });
});

test("window title label exposes edit commands and typed outcomes", () => {
  const renderer = new RecordingRenderer();
  const label = new WindowTitleLabel("Prior");
  const calls: unknown[] = [];
  label.mount(renderer, "window");

  const cancel = label.beginEdit({
    initial: "Initial",
    onCommit: (value) => calls.push(["commit", value]),
    onCancel: () => calls.push(["cancel"]),
  });
  expect(renderer.commands).toEqual([
    {
      type: "window-title-label",
      id: label.id,
      action: { type: "begin-edit", initial: "Initial" },
    },
  ]);

  renderer.emit({
    type: "window-title-label-edit",
    id: label.id,
    outcome: { type: "commit", value: "Renamed" },
  });
  renderer.emit({
    type: "window-title-label-edit",
    id: label.id,
    outcome: { type: "cancel" },
  });
  expect(calls).toEqual([["commit", "Renamed"]]);

  const second = label.beginEdit({
    initial: "Renamed",
    onCommit: (value) => calls.push(["commit", value]),
    onCancel: () => calls.push(["cancel"]),
  });
  second();
  second();
  cancel();
  expect(renderer.commands.slice(-2)).toEqual([
    {
      type: "window-title-label",
      id: label.id,
      action: { type: "begin-edit", initial: "Renamed" },
    },
    {
      type: "window-title-label",
      id: label.id,
      action: { type: "cancel-edit" },
    },
  ]);
});
