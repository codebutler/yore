import { expect, test } from "bun:test";
import { createSurfTabs } from "./tabs.ts";

const tab = (id: string) => ({ id });
const ids = (tabs: ReturnType<typeof createSurfTabs<{ id: string }>>) =>
  tabs.tabs.get().map((t) => t.id);

test("add appends and activates", () => {
  const tabs = createSurfTabs<{ id: string }>();
  tabs.add(tab("a"));
  tabs.add(tab("b"));
  expect(ids(tabs)).toEqual(["a", "b"]);
  expect(tabs.active.get()).toBe("b");
});

test("add after a tab inserts right after it; background keeps the active tab", () => {
  const tabs = createSurfTabs<{ id: string }>();
  tabs.add(tab("a"));
  tabs.add(tab("b"));
  tabs.active.set("a");
  tabs.add(tab("n"), { after: "a", background: true });
  expect(ids(tabs)).toEqual(["a", "n", "b"]);
  expect(tabs.active.get()).toBe("a");
});

test("remove hands the record back and leaves the active tab to the layout", () => {
  const tabs = createSurfTabs<{ id: string }>();
  const a = tab("a");
  tabs.add(a);
  tabs.add(tab("b"));
  expect(tabs.remove("a")).toBe(a);
  expect(tabs.remove("gone")).toBeNull();
  expect(ids(tabs)).toEqual(["b"]);
  expect(tabs.has("a")).toBe(false);
  expect(tabs.get("b")?.id).toBe("b");
  expect(tabs.active.get()).toBe("b");
});

test("adding a tab that is already here does nothing", () => {
  const tabs = createSurfTabs<{ id: string }>();
  const a = tab("a");
  tabs.add(a);
  tabs.add(a);
  expect(ids(tabs)).toEqual(["a"]);
});
