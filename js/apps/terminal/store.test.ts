import { test, expect } from "bun:test";
import { signal } from "../../../sdk/gui/reactive.ts";
import { createTerminalStore, type TerminalTab } from "./store.ts";

function tab(n: number, id: string): TerminalTab {
  return { id, n, shell: "ash", rendererKind: "ghostty", title: signal(String(n)) };
}

test("tab ids are unique across windows (tabs move between them)", () => {
  const a = createTerminalStore("w1");
  const b = createTerminalStore("w2");
  expect(a.mintId(a.nextNumber())).not.toBe(b.mintId(b.nextNumber()));
});

test("insertTab lands before/after a target, or appends when targetless", () => {
  const s = createTerminalStore("w1");
  const t1 = tab(1, "w1t1");
  const t2 = tab(2, "w1t2");
  s.addTab(t1);
  s.addTab(t2);

  s.insertTab(tab(9, "adopted"), "w1t1", true);
  expect(s.ids()).toEqual(["w1t1", "adopted", "w1t2"]);

  s.insertTab(tab(8, "second"), "w1t1", false);
  expect(s.ids()).toEqual(["second", "w1t1", "adopted", "w1t2"]);

  // Dropped on the strip's empty space — append at the end.
  s.insertTab(tab(7, "last"), null, false);
  expect(s.ids()).toEqual(["second", "w1t1", "adopted", "w1t2", "last"]);

  // An id already present moves rather than duplicating.
  s.insertTab(s.getTab("last")!, "second", false);
  expect(s.ids()).toEqual(["last", "second", "w1t1", "adopted", "w1t2"]);
});

test("reserveNumber keeps an adopted tab's number from being reissued", () => {
  const s = createTerminalStore("w1");
  expect(s.nextNumber()).toBe(1);
  s.reserveNumber(5);
  expect(s.nextNumber()).toBe(6);
  // A lower number never rewinds the counter.
  s.reserveNumber(2);
  expect(s.nextNumber()).toBe(7);
});
