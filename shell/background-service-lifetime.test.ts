import { expect, test } from "bun:test";
import { startBackgroundServices } from "./background-service-lifetime.ts";

const flush = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

test("stop-only services are owned before pending startup and never started eagerly", async () => {
  const events: string[] = [];
  const stops: Array<() => void> = [];
  let active = true;
  const pending = Promise.withResolvers<{ start(): Promise<void>; stop(): unknown }>();
  startBackgroundServices(
    [
      ["pending", () => pending.promise],
      { name: "on demand", stop: () => events.push("stop on demand") },
    ],
    () => active,
    (stop) => stops.push(stop),
  );
  expect(stops).toHaveLength(1);
  expect(events).toEqual([]);
  active = false;
  for (const stop of stops.splice(0).reverse()) stop();
  pending.resolve({
    start: () => {
      events.push("start pending");
      return Promise.resolve();
    },
    stop: () => events.push("stop pending"),
  });
  await flush();
  expect(events).toEqual(["stop on demand"]);
  expect(stops).toEqual([]);
});

test("loaded services retain startup and reverse-owner shutdown order", async () => {
  const events: string[] = [];
  const stops: Array<() => void> = [];
  startBackgroundServices(
    [
      [
        "loaded",
        () =>
          Promise.resolve({
            start: () => {
              events.push("start loaded");
              return Promise.resolve();
            },
            stop: () => events.push("stop loaded"),
          }),
      ],
      { name: "on demand", stop: () => events.push("stop on demand") },
    ],
    () => true,
    (stop) => stops.push(stop),
  );
  await flush();
  expect(events).toEqual(["start loaded"]);
  for (const stop of stops.reverse()) stop();
  expect(events).toEqual(["start loaded", "stop loaded", "stop on demand"]);
});

test("async failures retain service-specific diagnostics without skipping cleanup", async () => {
  const failure = new Error("unavailable transport");
  const warnings: Array<[string, unknown]> = [];
  const stops: Array<() => void> = [];
  let cleaned = false;
  startBackgroundServices(
    [
      ["failed", () => Promise.reject(failure)],
      {
        name: "on demand",
        stop: () => Promise.reject(failure),
      },
      {
        name: "other",
        stop: () => {
          cleaned = true;
        },
      },
    ],
    () => true,
    (stop) => stops.push(stop),
    (message, error) => warnings.push([message, error]),
  );
  await flush();
  for (const stop of stops.reverse()) stop();
  await flush();
  expect(cleaned).toBe(true);
  expect(warnings).toEqual([
    ["[desktop] failed bootstrap failed:", failure],
    ["[desktop] on demand stop failed:", failure],
  ]);
});

test("synchronous stop failures remain visible to the owner's error aggregation", () => {
  const failure = new Error("stop failed");
  const stops: Array<() => void> = [];
  startBackgroundServices(
    [
      {
        name: "on demand",
        stop: () => {
          throw failure;
        },
      },
    ],
    () => true,
    (stop) => stops.push(stop),
  );
  expect(stops).toHaveLength(1);
  for (const stop of stops) expect(stop).toThrow(failure);
});
