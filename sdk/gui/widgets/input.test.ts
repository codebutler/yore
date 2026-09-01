import { expect, test } from "bun:test";
import { RecordingRenderer } from "../retained.ts";
import { RBox } from "./box.ts";
import { RInput } from "./input.ts";

test("Input synchronizes native edits before notifying value observers", () => {
  const renderer = new RecordingRenderer();
  const input = new RInput().value("before");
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
  const time = new RInput().type("time");
  const range = new RInput()
    .type("range")
    .numericBounds({ min: 1, max: 20, step: 2 })
    .onCommit((value) => commits.push(value));
  const root = new RBox().child(time).child(range);
  const mounted = root.mount(renderer, "root");

  renderer.emit({ type: "change", id: range.id, value: "9", checked: null });

  expect(time.state.control.inputType).toBe("time");
  expect(range.state.control).toMatchObject({ inputType: "range", min: 1, max: 20, step: 2 });
  expect(range.getValue()).toBe("9");
  expect(commits).toEqual(["9"]);
  mounted.dispose();
});
