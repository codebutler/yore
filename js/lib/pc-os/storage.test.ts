import { test, expect, beforeEach } from "bun:test";
import { createStorage } from "./storage.ts";

// bun has no localStorage; back it with a Map so the facade's namespacing +
// clear/subscribe logic is fully headless-testable.
function mockLocalStorage(): { store: Storage; m: Map<string, string> } {
  const m = new Map<string, string>();
  // Annotate as Storage directly; the object literal satisfies the interface structurally.
  const store: Storage = {
    // m.get(k) is string | undefined; ?? null collapses undefined to null without assertion.
    getItem: (k: string): string | null => m.get(k) ?? null,
    setItem: (k: string, v: string): void => void m.set(k, String(v)),
    removeItem: (k: string): void => void m.delete(k),
    clear: (): void => m.clear(),
    key: (i: number): string | null => [...m.keys()][i] ?? null,
    get length(): number {
      return m.size;
    },
  };
  return { store, m };
}

let mock: ReturnType<typeof mockLocalStorage>;
beforeEach(() => {
  mock = mockLocalStorage();
  // Object.defineProperty bypasses the readonly constraint on globalThis.localStorage
  // without a type assertion; `localStorage` is non-writable in the DOM typing.
  Object.defineProperty(globalThis, "localStorage", {
    value: mock.store,
    writable: true,
    configurable: true,
  });
});

test("namespaces keys per app (cb.app:<id>:<key>)", () => {
  const s = createStorage("filer");
  s.set("view", "grid");
  expect(mock.m.get("cb.app:filer:view")).toBe("grid");
  expect(s.get("view")).toBe("grid");
  expect(s.get("missing")).toBe(null);
});

test("apps are isolated — one cannot read/clobber another's keys", () => {
  const a = createStorage("filer");
  const b = createStorage("calc");
  a.set("x", "1");
  b.set("x", "2");
  expect(a.get("x")).toBe("1");
  expect(b.get("x")).toBe("2");
  expect(mock.m.get("cb.app:filer:x")).toBe("1");
  expect(mock.m.get("cb.app:calc:x")).toBe("2");
});

test("getJson/setJson round-trip; corrupt or missing → null (never throws)", () => {
  const s = createStorage("a");
  s.setJson("o", { n: 1, t: "x" });
  expect(s.getJson("o")).toEqual({ n: 1, t: "x" });
  s.set("bad", "{not json");
  expect(s.getJson("bad")).toBe(null);
  expect(s.getJson("missing")).toBe(null);
});

test("remove deletes only that key", () => {
  const s = createStorage("a");
  s.set("x", "1");
  s.set("y", "2");
  s.remove("x");
  expect(s.get("x")).toBe(null);
  expect(s.get("y")).toBe("2");
});

test("clear wipes ONLY this app's namespace", () => {
  const a = createStorage("filer");
  const b = createStorage("calc");
  a.set("x", "1");
  a.set("y", "2");
  b.set("z", "3");
  a.clear();
  expect(a.get("x")).toBe(null);
  expect(a.get("y")).toBe(null);
  expect(b.get("z")).toBe("3"); // other app untouched
});

test("subscribe fires on set + remove (new value / null); unsubscribe stops it", () => {
  const s = createStorage("a");
  const seen: (string | null)[] = [];
  const un = s.subscribe("k", (v) => seen.push(v));
  s.set("k", "1");
  s.remove("k");
  expect(seen).toEqual(["1", null]);
  un();
  s.set("k", "2");
  expect(seen).toEqual(["1", null]); // no further notifications
});

test("subscribe is scoped to its key", () => {
  const s = createStorage("a");
  const seen: unknown[] = [];
  s.subscribe("k", (v) => seen.push(v));
  s.set("other", "x");
  expect(seen).toEqual([]);
});
