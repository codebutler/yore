import { expect, test } from "bun:test";
import { registerAppProvider, startAppProviders } from "./apps.ts";

test("provider startup rolls back every started owner and can retry", async () => {
  const events: string[] = [];
  const removeFirst = registerAppProvider({
    id: "test-first",
    prepare: () => events.push("prepare first"),
    start: () => {
      events.push("start first");
      return () => events.push("stop first");
    },
  });
  const removeFailing = registerAppProvider({
    id: "test-failing",
    prepare: () => events.push("prepare failing"),
    start: () => {
      throw new Error("startup failed");
    },
  });
  try {
    {
      expect(startAppProviders()).rejects.toThrow("startup failed");
      await Promise.resolve();
    }
    expect(events).toEqual(["prepare first", "prepare failing", "start first", "stop first"]);
    removeFailing();
    const stop = await startAppProviders();
    await stop();
    expect(events.slice(-3)).toEqual(["prepare first", "start first", "stop first"]);
  } finally {
    removeFailing();
    removeFirst();
  }
});

test("provider teardown runs every cleanup even when one fails", async () => {
  const events: string[] = [];
  const removeFirst = registerAppProvider({
    id: "test-cleanup-first",
    start: () => () => {
      events.push("first");
      throw new Error("first failed");
    },
  });
  const removeSecond = registerAppProvider({
    id: "test-cleanup-second",
    start: () => () => {
      events.push("second");
      throw new Error("second failed");
    },
  });
  try {
    const stop = await startAppProviders();
    const disposal = stop();
    expect(stop()).toBe(disposal);
    {
      expect(disposal).rejects.toThrow("App provider cleanup failed");
      await Promise.resolve();
    }
    expect(events).toEqual(["second", "first"]);
  } finally {
    removeSecond();
    removeFirst();
  }
});
