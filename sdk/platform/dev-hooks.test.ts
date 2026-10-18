import { expect, test } from "bun:test";
import { bindDevHookHost, getDevHook, setDevHook, type DevHookHost } from "./dev-hooks.ts";

test("early and late DevTools hooks reach only the selected host", () => {
  setDevHook("__linuxWlDebug", true);
  expect(getDevHook("__linuxWlDebug")).toBeUndefined();
  const values = new Map<string, unknown>();
  const host: DevHookHost = {
    set(name, value) {
      values.set(name, value);
    },
    get(name) {
      return values.get(name) as never;
    },
  };
  const release = bindDevHookHost(host);
  try {
    expect(getDevHook("__linuxWlDebug")).toBe(true);
    setDevHook("__linuxWlDebug", false);
    expect(values.get("__linuxWlDebug")).toBe(false);
    expect(() => bindDevHookHost(host)).toThrow("already bound");
  } finally {
    release();
  }
  expect(getDevHook("__linuxWlDebug")).toBeUndefined();
  const releaseAgain = bindDevHookHost(host);
  expect(getDevHook("__linuxWlDebug")).toBe(false);
  releaseAgain();
});
