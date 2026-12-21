import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  createLaunchFailureReporter,
  isLaunchCancellation,
  launchFailureNotice,
  launchFailureReported,
  type LaunchFailureNotice,
} from "./launch-failure.ts";

const app = { id: "glyphs", label: "Glyphs" };
let logged: unknown[][] = [];
const log = console.error;
beforeEach(() => {
  logged = [];
  console.error = (...args: unknown[]) => void logged.push(args);
});
afterEach(() => {
  console.error = log;
});

function recording() {
  const alerts: LaunchFailureNotice[] = [];
  const report = createLaunchFailureReporter((notice) => {
    alerts.push(notice);
    return Promise.resolve();
  });
  return { alerts, report };
}

test("the alert names the app, then the reason", () => {
  expect(launchFailureNotice("Glyphs", new Error("Worker failed to start"))).toEqual({
    title: "Can’t open",
    message: "Glyphs couldn’t open.\n\nWorker failed to start",
  });
  expect(launchFailureNotice("Glyphs", "no canvas").message).toBe(
    "Glyphs couldn’t open.\n\nno canvas",
  );
  expect(launchFailureNotice("Glyphs", new Error("")).message).toBe(
    "Glyphs couldn’t open.\n\nError",
  );
});

test("a failure is logged whole and shown once, however many layers report it", () => {
  const { alerts, report } = recording();
  const error = new Error("Cannot find module");
  report(app, error);
  report(app, error);
  expect(alerts).toHaveLength(1);
  expect(launchFailureReported(error)).toBe(true);
  expect(logged).toHaveLength(1);
  expect(logged[0]?.at(-1)).toBe(error);
});

test("cancellations and superseded launches are not news", () => {
  const { alerts, report } = recording();
  const named = (name: string) => Object.assign(new Error(name), { name });
  const coded = (code: string) => Object.assign(new Error(code), { code });
  for (const error of [
    coded("CANCELLED"),
    coded("EBROKENALIAS"),
    named("AbortError"),
    named("AppRuntimeStaleOperationError"),
    named("AppRuntimeDisposedError"),
  ]) {
    expect(isLaunchCancellation(error)).toBe(true);
    report(app, error);
  }
  expect(alerts).toEqual([]);
  expect(isLaunchCancellation(new Error("real"))).toBe(false);
  expect(isLaunchCancellation(null)).toBe(false);
});

test("an alert that cannot show is logged, never thrown into the launch", async () => {
  const throwing = createLaunchFailureReporter(() => {
    throw new Error("no dialog host");
  });
  expect(() => {
    throwing(app, new Error("a"));
  }).not.toThrow();
  const rejecting = createLaunchFailureReporter(() => Promise.reject(new Error("session ended")));
  rejecting(app, new Error("b"));
  await Promise.resolve();
  await Promise.resolve();
  expect(logged.map((args) => String(args[0]))).toEqual([
    "[apps] Glyphs (glyphs) couldn’t open:",
    "[apps] the alert about it failed too:",
    "[apps] Glyphs (glyphs) couldn’t open:",
    "[apps] the alert about it failed too:",
  ]);
});
