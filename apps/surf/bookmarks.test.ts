import { expect, test } from "bun:test";
import { createSurfBookmarks, type DefaultBookmark } from "./bookmarks.ts";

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

test("defaults arrive once per version, after the user's own, and a removed one stays removed", () => {
  let persisted: unknown = [{ url: "https://mine.test/", title: "Mine" }];
  let seen: unknown;
  let list: DefaultBookmark[] = [
    { url: "file:///System/Web/Welcome.html", title: "Welcome", version: 1 },
    { url: "https://mine.test/", title: "Already saved", version: 1 },
  ];
  const create = () =>
    createSurfBookmarks(
      () => persisted,
      (entries) => (persisted = entries),
      { list, seen: () => seen, markSeen: (version) => (seen = version) },
    );
  expect(create().entries.get()).toEqual([
    { url: "https://mine.test/", title: "Mine" },
    { url: "file:///System/Web/Welcome.html", title: "Welcome" },
  ]);
  expect(seen).toBe(1);
  create().remove("file:///System/Web/Welcome.html");
  expect(create().entries.get()).toEqual([{ url: "https://mine.test/", title: "Mine" }]);

  list = [...list, { url: "https://new.test/", title: "New", version: 2 }];
  expect(create().entries.get()).toEqual([
    { url: "https://mine.test/", title: "Mine" },
    { url: "https://new.test/", title: "New" },
  ]);
  expect(seen).toBe(2);
});
