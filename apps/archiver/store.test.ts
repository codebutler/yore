import { afterAll, beforeAll, expect, test } from "bun:test";
import { createArchiverStore } from "./store.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";

// App state reads need storage; a test realm binds none of its own.
let releaseStorage = () => {};
beforeAll(() => {
  releaseStorage = bindTestStorage(new Map());
});
afterAll(() => {
  releaseStorage();
});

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
