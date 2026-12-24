import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { IconGridLabel, commitIconGridLabelRename, nameEnd } from "./icon-grid-label.ts";
import { Box } from "./box.ts";
import { Input } from "./input.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";

test("IconGridLabel carries the editable-name semantic kind", () => {
  expect(widgetKernel(new IconGridLabel("Home")).snapshot()).toMatchObject({
    kind: "box",
    state: { content: { text: "Home" } },
  });
});

test("IconGridLabel swaps in a toolkit input and commits on Enter", async () => {
  const renderer = new RecordingRenderer();
  const label = new IconGridLabel("Home");
  const root = new Box().child(label);
  widgetKernel(root).mount(renderer, "root");
  const commits: string[] = [];

  const renamed = label.beginRename().then((name) => name && commits.push(name));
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
  expect(widgetKernel(label).state.content.text).toBe("Work");
  await renamed;
  expect(commits).toEqual(["Work"]);
});

test("disposing an active rename owns the detached label and cannot commit it", () => {
  const renderer = new RecordingRenderer();
  const label = new IconGridLabel("Home");
  const root = new Box().child(label);
  widgetKernel(root).mount(renderer, "root");
  const commits: string[] = [];
  void commitIconGridLabelRename(label, (name) => {
    commits.push(name);
  });
  const input = root.childNodes[0] as Input;
  input.editValue("Work", 4, 4);
  root.dispose();
  expect(input.lifecycle).toBe("disposed");
  expect(label.lifecycle).toBe("disposed");
  expect(commits).toEqual([]);
});

test("failed asynchronous rename restores its original label", async () => {
  const pendingOperations: Promise<unknown>[] = [];
  const renderer = new RecordingRenderer();
  const label = new IconGridLabel("original");
  const root = new Box().child(label);
  widgetKernel(root).mount(renderer, "root");
  let fail!: (reason: unknown) => void;
  const commit = new Promise<void>((_, reject) => {
    fail = reject;
  });
  const renamed = commitIconGridLabelRename(label, () => commit);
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
  expect(widgetKernel(label).state.content.text).toBe("renamed");
  pendingOperations.push(Promise.resolve(label.beginRename()));
  expect(root.childNodes).toEqual([label]); // No edit can capture a pending, uncommitted name.
  fail(new Error("EEXIST"));
  await renamed;
  expect(widgetKernel(label).state.content.text).toBe("original");
  pendingOperations.push(Promise.resolve(label.beginRename()));
  expect(root.childNodes[0]).toBeInstanceOf(Input);
  root.dispose();

  await Promise.all(pendingOperations);
});

test("a rename selects the name and leaves the extension", () => {
  const selected = (name: string, folder = false) => {
    const label = new IconGridLabel(name);
    const root = new Box().child(label);
    const renderer = new RecordingRenderer();
    widgetKernel(root).mount(renderer, "root");
    void commitIconGridLabelRename(label, () => {}, { folder });
    const command = renderer.commands.find((each) => each.type === "set-text-selection");
    root.dispose();
    return command && name.slice(command.selection.start, command.selection.end);
  };
  expect(selected("Notes.txt")).toBe("Notes");
  expect(selected("v1.2.final.pdf")).toBe("v1.2.final");
  // A folder has no extension.
  expect(selected("v1.2", true)).toBe("v1.2");
});

test("a name without an extension is all name", () => {
  for (const name of ["Home", ".profile", "St. Louis trip", "Ends.", ""])
    expect(nameEnd(name)).toBe(name.length);
  expect(nameEnd("Backup.tar.gz")).toBe("Backup".length);
});
