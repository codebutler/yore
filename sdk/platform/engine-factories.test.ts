import { expect, test } from "bun:test";
import { engineFactory, registerEngineFactory, type EngineFactory } from "./engine-factories.ts";

test("factories are injected, cannot silently replace a live registration, and unbind explicitly", () => {
  const factory: EngineFactory = {
    label: "Test engine",
    create: () => {
      throw new Error("not started");
    },
  };
  expect(() => engineFactory("test-engine")).toThrow("Engine unavailable");
  const stop = registerEngineFactory("test-engine", factory);
  expect(engineFactory("test-engine")).toBe(factory);
  expect(() => registerEngineFactory("test-engine", factory)).toThrow("already registered");
  stop();
  const next = { ...factory };
  const stopNext = registerEngineFactory("test-engine", next);
  stop();
  expect(engineFactory("test-engine")).toBe(next);
  stopNext();
  expect(() => engineFactory("test-engine")).toThrow("Engine unavailable");
});
