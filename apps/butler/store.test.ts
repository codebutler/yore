import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { beforeEach as beforeStorageTest, afterEach as afterStorageTest } from "bun:test";
// Regression coverage for Butler prefs — especially the tool-calling toggle,
// which the toolkit port briefly broke by resetting the chat from stale
// store.toolsOn() instead of the checkbox's new value (prefs always saved
// false → checkbox reverted on restart).

import { expect, test, beforeEach } from "bun:test";
import { createButlerStore } from "./store.ts";

const mem = new Map<string, string>();
let releaseStorage = () => {};
beforeStorageTest(() => {
  releaseStorage = bindTestStorage(mem);
});
afterStorageTest(() => {
  releaseStorage();
});

beforeEach(() => mem.clear());

test("newChat({ tools: true }) turns tools on", () => {
  const store = createButlerStore();
  store.newChat({ tools: true });
  expect(store.toolsOn()).toBe(true);
});

test("tools pref round-trips through savePrefs / loadPrefs / newChat", () => {
  const store = createButlerStore();
  store.newChat({ model: "TinyLlama-1.1B-Chat-v1.0-q4f16_1-MLC", tools: true });
  store.savePrefs({
    model: store.model(),
    tools: store.toolsOn(),
  });

  // Simulate a restart: prefs survive, in-memory chat does not.
  const again = createButlerStore();
  const prefs = again.loadPrefs();
  expect(prefs.tools).toBe(true);
  again.newChat({ model: prefs.model, tools: prefs.tools });
  expect(again.toolsOn()).toBe(true);
});

test("resetting a chat must pass the NEW tools flag — stale toolsOn() stays false", () => {
  const store = createButlerStore();
  store.newChat();
  expect(store.toolsOn()).toBe(false);

  // Bug shape from applyTools before the fix: resetChatTo read toolsOn()
  // (still false) and persisted that, so enabling the checkbox never stuck.
  const newTools = true;
  store.newChat({ model: store.model(), tools: store.toolsOn() });
  expect(store.toolsOn()).toBe(false);

  store.newChat({ model: store.model(), tools: newTools });
  expect(store.toolsOn()).toBe(true);
  store.savePrefs({ tools: store.toolsOn() });
  expect(store.loadPrefs().tools).toBe(true);
});
