import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Input } from "../../widgets/input.ts";
import { WindowBodyContent } from "./body-content.ts";

test("window body content is a semantic display-contents root", () => {
  const body = new WindowBodyContent();

  expect(body.snapshot()).toMatchObject({
    kind: "box",
    state: { layout: { mode: "contents" } },
  });
});

test("window body content owns one renderer tree and routes child focus and input", () => {
  const renderer = new RecordingRenderer();
  const values: string[] = [];
  const input = new Input().value("before").onInput((value) => values.push(value));
  const body = new WindowBodyContent().child(input);
  const mounted = body.mount(renderer, "body-shadow");

  expect(renderer.mounts).toHaveLength(1);
  expect(renderer.mounts[0]).toMatchObject({
    target: "body-shadow",
    root: {
      kind: "box",
      children: [{ id: input.id, kind: "text-field" }],
    },
  });

  input.focus();
  expect(renderer.commands).toEqual([{ type: "focus", id: input.id, preventScroll: false }]);
  expect(renderer.emit({ type: "input", id: input.id, value: "after" })).toEqual({
    type: "ignored",
  });
  expect(values).toEqual(["after"]);

  mounted.dispose();
  expect(renderer.unmounts).toHaveLength(1);
});
