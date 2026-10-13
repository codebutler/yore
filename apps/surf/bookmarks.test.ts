import { expect, test } from "bun:test";
import { createSurfBookmarks } from "./bookmarks.ts";

test("saved bookmarks survive a new store, update in place, and can be removed", () => {
  let persisted: unknown = [{ url: "https://one.test/", title: "One" }, { bad: true }];
  const create = () =>
    createSurfBookmarks(
      () => persisted,
      (entries) => (persisted = entries),
    );
  const first = create();
  expect(first.entries.get()).toEqual([{ url: "https://one.test/", title: "One" }]);
  first.save("https://two.test/", "Two");
  first.save("https://one.test/", "Renamed");
  expect(create().entries.get()).toEqual([
    { url: "https://one.test/", title: "Renamed" },
    { url: "https://two.test/", title: "Two" },
  ]);
  first.remove("https://one.test/");
  expect(create().entries.get()).toEqual([{ url: "https://two.test/", title: "Two" }]);
});
