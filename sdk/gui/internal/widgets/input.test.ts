import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { signal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Input } from "./input.ts";
import { TextArea } from "./text-area.ts";

const key = (id: number, value: "Enter" | "Escape", composing: boolean, keyCode = 0) => ({
  type: "key" as const,
  id,
  kind: "down" as const,
  key: value,
  code: value,
  repeat: false,
  composing,
  keyCode,
  modifiers: { shift: false, alt: false, ctrl: false, meta: false },
});

test("Input synchronizes native edits before notifying value observers", () => {
  const renderer = new RecordingRenderer();
  const input = new Input().value("before");
  const observed: string[] = [];
  input.onInput(() => observed.push(input.getValue()));
  const mounted = widgetKernel(input).mount(renderer, "root");

  renderer.emit({ type: "input", id: input.id, value: "after" });

  expect(input.getValue()).toBe("after");
  expect(observed).toEqual(["after"]);
  mounted.dispose();
});

test("every Input type keeps the shared one-line value contract", () => {
  for (const type of ["text", "url", "date", "time", "number", "password"] as const) {
    const renderer = new RecordingRenderer();
    const initial = type === "date" ? "2024-02-29" : type === "time" ? "09:30" : "before";
    const input = new Input().type(type).value(initial);
    const mounted = widgetKernel(input).mount(renderer, "root");
    expect(widgetKernel(input).snapshot().state.control).toMatchObject({
      inputType: type,
      value: initial,
    });
    renderer.emit({ type: "input", id: input.id, value: "after" });
    expect(input.getValue()).toBe("after");
    mounted.dispose();
  }
});

test("date and time Inputs commit native-shaped values after editing", () => {
  for (const [type, valid, invalid, hint] of [
    ["date", "2024-02-29", "2025-02-29", "YYYY-MM-DD"],
    ["time", "09:30", "24:30", "HH:MM"],
  ] as const) {
    const renderer = new RecordingRenderer();
    const commits: string[] = [];
    const input = new Input().type(type).onCommit((value) => commits.push(value));
    const mounted = widgetKernel(input).mount(renderer, "root");
    expect(input.getPlaceholder()).toBe(hint);
    input.value(invalid);
    expect(input.getValue()).toBe("");

    renderer.emit({ type: "focus", id: input.id, focused: true });
    renderer.emit({ type: "input", id: input.id, value: invalid });
    expect(input.getValue()).toBe(invalid); // Keep the draft visible while editing.
    renderer.emit({ type: "focus", id: input.id, focused: false });
    expect(input.getValue()).toBe("");
    expect(commits).toEqual([""]); // Invalid draft commits the native input's empty value.

    renderer.emit({ type: "focus", id: input.id, focused: true });
    renderer.emit({ type: "input", id: input.id, value: valid });
    renderer.emit({ type: "focus", id: input.id, focused: false });
    expect(input.getValue()).toBe(valid);
    expect(commits).toEqual(["", valid]);
    mounted.dispose();
  }
});

test("Input commits user edits once on Enter or blur, not programmatic values", () => {
  const renderer = new RecordingRenderer();
  const commits: string[] = [];
  const input = new Input().value("before").onCommit((value) => commits.push(value));
  const mounted = widgetKernel(input).mount(renderer, "root");

  renderer.emit({ type: "focus", id: input.id, focused: true });
  input.value("programmatic");
  renderer.emit({ type: "focus", id: input.id, focused: false });
  expect(commits).toEqual([]);

  renderer.emit({ type: "focus", id: input.id, focused: true });
  renderer.emit({ type: "input", id: input.id, value: "typed" });
  renderer.emit(key(input.id, "Enter", false, 229));
  expect(commits).toEqual([]);
  renderer.emit(key(input.id, "Enter", false));
  renderer.emit({ type: "focus", id: input.id, focused: false });
  expect(commits).toEqual(["typed"]);

  renderer.emit({ type: "focus", id: input.id, focused: true });
  renderer.emit({ type: "input", id: input.id, value: "blurred" });
  renderer.emit({ type: "focus", id: input.id, focused: false });
  expect(commits).toEqual(["typed", "blurred"]);

  renderer.emit({ type: "focus", id: input.id, focused: true });
  input.editValue("manual", 6);
  renderer.emit(key(input.id, "Enter", false));
  expect(commits).toEqual(["typed", "blurred", "manual"]);
  mounted.dispose();
});

test("Escape cancels only the current text draft", () => {
  const renderer = new RecordingRenderer();
  const commits: string[] = [];
  const input = new Input().value("before").onCommit((value) => commits.push(value));
  const mounted = widgetKernel(input).mount(renderer, "root");

  renderer.emit({ type: "focus", id: input.id, focused: true });
  renderer.emit({ type: "input", id: input.id, value: "discard" });
  renderer.emit(key(input.id, "Escape", true));
  expect(input.getValue()).toBe("discard");
  renderer.emit(key(input.id, "Escape", false, 229));
  expect(input.getValue()).toBe("discard");
  renderer.emit(key(input.id, "Escape", false));
  expect(input.getValue()).toBe("before");
  renderer.emit({ type: "focus", id: input.id, focused: false });
  expect(commits).toEqual([]);

  renderer.emit({ type: "focus", id: input.id, focused: true });
  renderer.emit({ type: "input", id: input.id, value: "draft" });
  renderer.emit(key(input.id, "Escape", false));
  expect(input.getValue()).toBe("before");
  renderer.emit({ type: "input", id: input.id, value: "after" });
  renderer.emit(key(input.id, "Enter", false));
  expect(commits).toEqual(["after"]);
  mounted.dispose();
});

test("Escape restores the latest program value without an input event", () => {
  const renderer = new RecordingRenderer();
  const inputs: string[] = [];
  const commits: string[] = [];
  const input = new Input()
    .value("before")
    .onInput((value) => inputs.push(value))
    .onCommit((value) => commits.push(value));
  const mounted = widgetKernel(input).mount(renderer, "root");

  renderer.emit({ type: "focus", id: input.id, focused: true });
  input.value("program");
  renderer.emit({ type: "input", id: input.id, value: "draft" });
  renderer.emit(key(input.id, "Escape", false));
  renderer.emit({ type: "focus", id: input.id, focused: false });
  expect(input.getValue()).toBe("program");
  expect(inputs).toEqual(["draft"]);
  expect(commits).toEqual([]);
  mounted.dispose();
});

test("Escape leaves multiline text alone", () => {
  const renderer = new RecordingRenderer();
  const area = new TextArea().value("before").onCommit(() => {});
  const mounted = widgetKernel(area).mount(renderer, "root");
  renderer.emit({ type: "focus", id: area.id, focused: true });
  renderer.emit({ type: "input", id: area.id, value: "draft" });
  renderer.emit(key(area.id, "Escape", false));
  expect(area.getValue()).toBe("draft");
  mounted.dispose();
});

test("Input preserves time and numeric bounds with shared commits", () => {
  const renderer = new RecordingRenderer();
  const commits: string[] = [];
  const time = new Input().type("time").onCommit((value) => commits.push(value));
  const number = new Input()
    .type("number")
    .numericBounds({ min: 1, max: 20, step: 2 })
    .onCommit((value) => commits.push(value));
  const root = new Box().child(time).child(number);
  const mounted = widgetKernel(root).mount(renderer, "root");

  renderer.emit({ type: "focus", id: time.id, focused: true });
  renderer.emit({ type: "input", id: time.id, value: "12:30" });
  renderer.emit({ type: "focus", id: time.id, focused: false });
  renderer.emit({ type: "focus", id: number.id, focused: true });
  renderer.emit({ type: "input", id: number.id, value: "9" });
  renderer.emit(key(number.id, "Enter", false));

  expect(widgetKernel(time).state.control.inputType).toBe("time");
  expect(widgetKernel(number).state.control).toMatchObject({
    inputType: "number",
    min: 1,
    max: 20,
    step: 2,
  });
  expect(number.getValue()).toBe("9");
  expect(commits).toEqual(["12:30", "9"]);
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
    const mounted = widgetKernel(control).mount(renderer, "root");

    expect(renderer.emit(key(control.id, "Enter", true))).toEqual({ type: "ignored" });
    expect(renderer.emit(key(control.id, "Escape", true))).toEqual({ type: "ignored" });
    expect(renderer.emit(key(control.id, "Enter", false, 229))).toEqual({ type: "ignored" });
    expect(renderer.emit(key(control.id, "Escape", false, 229))).toEqual({ type: "ignored" });
    expect(actions).toEqual([]);

    expect(renderer.emit(key(control.id, "Enter", false))).toEqual({ type: "consume" });
    expect(renderer.emit(key(control.id, "Escape", false))).toEqual({ type: "consume" });
    expect(actions).toEqual(["enter:candidate", "escape"]);
    mounted.dispose();
  }
});

test("bindPlaceholder follows its signal", () => {
  const hint = signal("What's happening?");
  const field = new TextArea().bindPlaceholder(hint);
  expect(field.getPlaceholder()).toBe("What's happening?");
  hint.set("Write your reply");
  expect(field.getPlaceholder()).toBe("Write your reply");
});
