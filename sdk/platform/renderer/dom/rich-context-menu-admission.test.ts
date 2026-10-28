import { expect, test } from "bun:test";
import { admitRichContextMenu } from "./rich-context-menu-admission.ts";

test("an early shared rich-editor right-click is suppressed until presentation", () => {
  let prevented = 0;
  const event = { preventDefault: () => prevented++ };
  expect(admitRichContextMenu(true, false, event)).toBe(false);
  expect(prevented).toBe(1);
  expect(admitRichContextMenu(true, true, event)).toBe(true);
  expect(admitRichContextMenu(false, false, event)).toBe(true);
  expect(prevented).toBe(1);
});
