import { expect, test } from "bun:test";
import { Box } from "../../../../sdk/gui/toolkit.ts";
import { controlInstance } from "./instance.ts";
import type { PropValue } from "./types.ts";

test("a user change is written back silently, then the handler runs", () => {
  let paints = 0;
  let emit:
    | ((event: string, args?: PropValue[], changes?: Record<string, PropValue>) => void)
    | null = null;
  const instance = controlInstance(
    new Box(),
    { text: "Text1" },
    () => paints++,
    (fire) => {
      emit = fire;
    },
  );
  const seen: PropValue[] = [];
  instance.on("Change", () => seen.push(instance.get("text")));
  expect(paints).toBe(1);
  emit!("Change", [], { text: "typed" });
  expect(instance.get("text")).toBe("typed");
  expect(seen).toEqual(["typed"]);
  // No repaint: the widget already shows what the user typed.
  expect(paints).toBe(1);
  // A change with no handler is still recorded.
  emit!("Scroll", [], { text: "again" });
  expect(instance.get("text")).toBe("again");
  instance.set("text", "from code");
  expect(paints).toBe(2);
});
