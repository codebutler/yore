import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { FieldGroup } from "./field-group.ts";

test("FieldGroup owns semantic submit cancellation", () => {
  const renderer = new RecordingRenderer();
  let submits = 0;
  const form = new FieldGroup().onSubmit(() => submits++);
  form.mount(renderer, "form");

  expect(form.snapshot()).toMatchObject({
    kind: "form",
    state: { interactions: { submit: true } },
  });
  expect(renderer.emit({ type: "submit", id: form.id })).toEqual({
    type: "prevent-default",
  });
  expect(submits).toBe(1);
});
