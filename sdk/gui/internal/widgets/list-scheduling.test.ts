import { expect, test } from "bun:test";
import { recordingEnvironment } from "../../test-environment.ts";
import { ListView } from "./list-view.ts";

test("list navigation coalesces scrolling on the owning clock and cancels on disposal", () => {
  const host = recordingEnvironment();
  const list = new ListView(["a", "b", "c"].map((label) => ({ id: label, label })));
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
  expect(list.getValue()).toBe("b");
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
