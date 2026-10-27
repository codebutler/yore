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

test("Input preserves native time settlement and numeric bounds", () => {
  const renderer = new RecordingRenderer();
  const commits: string[] = [];
  const time = new Input().type("time").onCommit((value) => commits.push(value));
  const number = new Input().type("number").numericBounds({ min: 1, max: 20, step: 2 });
  const root = new Box().child(time).child(number);
  const mounted = root.mount(renderer, "root");

  renderer.emit({ type: "change", id: time.id, value: "09:30", checked: null });
  renderer.emit({ type: "focus", id: time.id, focused: false });

  expect(time.state.control.inputType).toBe("time");
  expect(number.state.control).toMatchObject({ inputType: "number", min: 1, max: 20, step: 2 });
  expect(time.getValue()).toBe("09:30");
  expect(commits).toEqual(["09:30"]);
  mounted.dispose();
});

test("typing after Escape can still commit within the same focus session", () => {
  const renderer = new RecordingRenderer();
  const commits: string[] = [];
  const input = new Input().value("before").onCommit((value) => commits.push(value));
  const mounted = input.mount(renderer, "root");
  renderer.emit({ type: "focus", id: input.id, focused: true });
  renderer.emit({ type: "input", id: input.id, value: "draft" });
  renderer.emit(key(input.id, "Escape", false));
  renderer.emit({ type: "input", id: input.id, value: "after" });
  renderer.emit(key(input.id, "Enter", false));
  renderer.emit({ type: "focus", id: input.id, focused: false });
  expect(commits).toEqual(["after"]);
  mounted.dispose();
});

test("a programmatic value push during focus does not commit on blur", () => {
  const renderer = new RecordingRenderer();
  const commits: string[] = [];
  const input = new Input().value("before").onCommit((value) => commits.push(value));
  const mounted = input.mount(renderer, "root");
  renderer.emit({ type: "focus", id: input.id, focused: true });
  input.value("external");
  renderer.emit({ type: "focus", id: input.id, focused: false });
  expect(input.getValue()).toBe("external");
  expect(commits).toEqual([]);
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
