import { expect, test } from "bun:test";
import { createArchiverStore } from "./store.ts";

test("Back and Forward retrace the folders visited inside an archive", () => {
  const store = createArchiverStore(null);
  expect(store.canGoBack.get()).toBe(false);
  store.navigate(["docs"]);
  store.navigate(["docs", "img"]);
  // Going nowhere new leaves the history alone.
  store.navigate(["docs", "img"]);
  store.goBack();
  expect(store.cwd.get()).toEqual(["docs"]);
  expect(store.canGoForward.get()).toBe(true);
  store.goBack();
  expect(store.cwd.get()).toEqual([]);
  expect(store.canGoBack.get()).toBe(false);
  store.goForward();
  expect(store.cwd.get()).toEqual(["docs"]);
  // Up is a navigation of its own: it clears what Forward would replay.
  store.goUp();
  expect(store.cwd.get()).toEqual([]);
  expect(store.canGoForward.get()).toBe(false);
  store.goBack();
  expect(store.cwd.get()).toEqual(["docs"]);
  store.dispose();
});
