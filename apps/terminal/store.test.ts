import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { test, expect } from "bun:test";
import { signal } from "../../sdk/std/signal.ts";
import { createTerminalStore, type TerminalTab } from "./store.ts";

function tab(n: number, id: string): TerminalTab {
  return { id, n, shell: "ash", title: signal(String(n)), icon: "terminal", tooltip: "Yore Shell" };
}

test("tab ids are unique across windows (tabs move between them)", () => {
  const a = createTerminalStore("w1");
  const b = createTerminalStore("w2");
  expect(a.mintId(a.nextNumber())).not.toBe(b.mintId(b.nextNumber()));
});

test("an adopted tab appends once — the document layout places it", () => {
  const s = createTerminalStore("w1");
  s.addTab(tab(1, "w1t1"));
  s.adoptTab(tab(9, "adopted"));
  expect(s.ids()).toEqual(["w1t1", "adopted"]);
  // An id already present is not duplicated.
  s.adoptTab(
    requiredFixtureValue(
      s.getTab("adopted"),
      'an adopted tab appends once — the document layout places it requires s.getTab("adopted")',
    ),
  );
  expect(s.ids()).toEqual(["w1t1", "adopted"]);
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
