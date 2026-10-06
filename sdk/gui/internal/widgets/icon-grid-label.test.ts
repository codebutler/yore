import { expect, test } from "bun:test";
import { IconGridLabel } from "./icon-grid-label.ts";
import { Box } from "./box.ts";
import { Input } from "./input.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";

test("IconGridLabel carries the editable-name semantic kind", () => {
  expect(new IconGridLabel("Home").snapshot()).toMatchObject({
    kind: "icon-grid-label",
    state: { content: { text: "Home" } },
  });
});

test("IconGridLabel swaps in a toolkit input and commits on Enter", () => {
  const renderer = new RecordingRenderer();
  const label = new IconGridLabel("Home");
  const root = new Box().child(label);
  root.mount(renderer, "root");
  const commits: string[] = [];

  label.beginRename({ onCommit: (name) => commits.push(name) });
  const input = root.childNodes[0];
  expect(input).toBeInstanceOf(Input);
  (input as Input).editValue("Work", 4, 4);
  renderer.emit({
    type: "key",
    id: input.id,
    kind: "down",
    key: "Enter",
    code: "Enter",
    repeat: false,
    composing: false,
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });

  expect(root.childNodes).toEqual([label]);
  expect(label.state.content.text).toBe("Work");
  expect(commits).toEqual(["Work"]);
});

test("disposing an active rename owns the detached label and cannot commit it", () => {
  const renderer = new RecordingRenderer();
  const label = new IconGridLabel("Home");
  const root = new Box().child(label);
  root.mount(renderer, "root");
  const commits: string[] = [];
  label.beginRename({
    onCommit: (name) => {
      commits.push(name);
    },
  });
  const input = root.childNodes[0] as Input;
  input.editValue("Work", 4, 4);
  root.dispose();
  expect(input.lifecycle).toBe("disposed");
  expect(label.lifecycle).toBe("disposed");
  expect(commits).toEqual([]);
});

test("failed asynchronous rename restores its original label", async () => {
  const renderer = new RecordingRenderer();
  const label = new IconGridLabel("original");
  const root = new Box().child(label);
  root.mount(renderer, "root");
  let fail!: (reason: unknown) => void;
  const commit = new Promise<void>((_, reject) => {
    fail = reject;
  });
  label.beginRename({ onCommit: () => commit });
  const input = root.childNodes[0] as Input;
  input.editValue("renamed", 7, 7);
  renderer.emit({
    type: "key",
    id: input.id,
    kind: "down",
    key: "Enter",
    code: "Enter",
    repeat: false,
    composing: false,
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(label.state.content.text).toBe("renamed");
  label.beginRename();
  expect(root.childNodes).toEqual([label]); // No edit can capture a pending, uncommitted name.
  fail(new Error("EEXIST"));
  await Promise.resolve();
  await Promise.resolve();
  expect(label.state.content.text).toBe("original");
  label.beginRename();
  expect(root.childNodes[0]).toBeInstanceOf(Input);
  root.dispose();
});
