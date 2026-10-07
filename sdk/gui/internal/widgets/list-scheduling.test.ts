import { expect, test } from "bun:test";
import { recordingEnvironment } from "../../test-environment.ts";
import { signal } from "../../../std/signal.ts";
import { List } from "./list-view.ts";
import { Box } from "./box.ts";
import { SelectionModel } from "./selection-model.ts";

test("list navigation coalesces scrolling on the owning clock and cancels on disposal", () => {
  const host = recordingEnvironment();
  const selection = new SelectionModel<string>();
  const list = new List(signal<readonly string[]>(["a", "b", "c"]))
    .row((value) => new Box().text(value.get()))
    .selection(selection);
  host.environment.mount(list);
  host.scheduler.flush();
  const down = () =>
    host.renderer.emit({
      type: "key",
      id: list.id,
      kind: "down",
      key: "ArrowDown",
      code: "ArrowDown",
      repeat: false,
      composing: false,
      modifiers: { shift: false, ctrl: false, alt: false, meta: false },
    });
  down();
  down();
  expect(selection.anchor()).toBe("b");
  expect(host.renderer.commands).toHaveLength(0);
  host.scheduler.flush();
  expect(host.renderer.commands).toHaveLength(1);
  expect(host.renderer.commands[0]).toMatchObject({
    type: "scroll-into-view",
    id: list.childNodes[1].id,
  });
  down();
  list.dispose();
  host.scheduler.flush();
  expect(host.renderer.commands).toHaveLength(1);
  host.environment.dispose();
});
