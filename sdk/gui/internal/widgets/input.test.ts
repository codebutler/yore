import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { Input } from "./input.ts";
import { TextArea } from "./text-area.ts";

const key = (id: number, value: "Enter" | "Escape", composing: boolean) => ({
  type: "key" as const,
  id,
  kind: "down" as const,
  key: value,
  code: value,
  repeat: false,
  composing,
  modifiers: { shift: false, alt: false, ctrl: false, meta: false },
});

test("Input synchronizes native edits before notifying value observers", () => {
  const renderer = new RecordingRenderer();
  const input = new Input().value("before");
  const observed: string[] = [];
  input.onInput(() => observed.push(input.getValue()));
  const mounted = input.mount(renderer, "root");

  renderer.emit({ type: "input", id: input.id, value: "after" });

  expect(input.getValue()).toBe("after");
  expect(observed).toEqual(["after"]);
  mounted.dispose();
});

test("Input preserves time, range, numeric bounds, and commit semantics", () => {
  const renderer = new RecordingRenderer();
  const commits: string[] = [];
  const time = new Input().type("time");
  const range = new Input()
    .type("range")
    .numericBounds({ min: 1, max: 20, step: 2 })
    .onCommit((value) => commits.push(value));
  const root = new Box().child(time).child(range);
  const mounted = root.mount(renderer, "root");

  renderer.emit({ type: "change", id: range.id, value: "9", checked: null });

  expect(time.state.control.inputType).toBe("time");
  expect(range.state.control).toMatchObject({ inputType: "range", min: 1, max: 20, step: 2 });
  expect(range.getValue()).toBe("9");
  expect(commits).toEqual(["9"]);
  mounted.dispose();
});

test("shared text commits once on Enter or blur and Escape cancels the draft", () => {
  const renderer = new RecordingRenderer();
  const input = new Input().value("original");
  const area = new TextArea().value("line");
  const commits: string[] = [];
  input.onCommit((value) => commits.push(`input:${value}`));
  area.onCommit((value) => commits.push(`area:${value}`));
  const mounted = new Box().child(input).child(area).mount(renderer, "root");

  renderer.emit({ type: "focus", id: input.id, focused: true });
  renderer.emit({ type: "input", id: input.id, value: "entered" });
  renderer.emit(key(input.id, "Enter", false));
  renderer.emit({ type: "change", id: input.id, value: "entered", checked: null });
  renderer.emit({ type: "focus", id: input.id, focused: false });
  renderer.emit({ type: "focus", id: input.id, focused: true });
  renderer.emit({ type: "input", id: input.id, value: "discard" });
  renderer.emit(key(input.id, "Escape", false));
  renderer.emit({ type: "focus", id: input.id, focused: false });
  renderer.emit({ type: "focus", id: area.id, focused: true });
  renderer.emit({ type: "input", id: area.id, value: "line\nmore" });
  renderer.emit(key(area.id, "Enter", false));
  renderer.emit({ type: "focus", id: area.id, focused: false });

  expect(commits).toEqual(["input:entered", "area:line\nmore"]);
  mounted.dispose();
});

test("text controls leave composing Enter and Escape to the native input method", () => {
  for (const control of [new Input(), new TextArea()]) {
    const renderer = new RecordingRenderer();
    const actions: string[] = [];
    control
      .value("candidate")
      .onEnter((value) => actions.push(`enter:${value}`))
      .onEscape(() => actions.push("escape"));
    const mounted = control.mount(renderer, "root");

    expect(renderer.emit(key(control.id, "Enter", true))).toEqual({ type: "ignored" });
    expect(renderer.emit(key(control.id, "Escape", true))).toEqual({ type: "ignored" });
    expect(actions).toEqual([]);

    expect(renderer.emit(key(control.id, "Enter", false))).toEqual({ type: "consume" });
    expect(renderer.emit(key(control.id, "Escape", false))).toEqual({ type: "consume" });
    expect(actions).toEqual(["enter:candidate", "escape"]);
    mounted.dispose();
  }
});
