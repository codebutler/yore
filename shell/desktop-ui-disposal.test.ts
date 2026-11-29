import { expect, test } from "bun:test";
import { createDesktopUiDisposer } from "./desktop-ui-disposal.ts";

test("desktop shutdown publishes one promise before reentrant callbacks and attempts every owner", async () => {
  const calls: string[] = [];
  const shellFailure = new Error("shell cleanup failed");
  const appFailure = new Error("application cleanup failed");
  const mountFailure = new Error("mount cleanup failed");
  const windowFailure = new Error("window-system cleanup failed");
  const environmentFailure = new Error("environment cleanup failed");
  const hostFailure = new Error("host cleanup failed");
  let dispose!: () => Promise<void>;
  let reentrant: Promise<void> | null = null;
  dispose = createDesktopUiDisposer({
    disposeShell: () => {
      calls.push("shell");
      throw shellFailure;
    },
    unbindApplications: () => {
      calls.push("unbind");
    },
    disposeApplications: () => {
      calls.push("applications");
      reentrant = dispose();
      throw appFailure;
    },
    disposeWindowMounts: () => {
      calls.push("mounts");
      throw mountFailure;
    },
    disposeWindowSystem: () => {
      calls.push("windows");
      throw windowFailure;
    },
    uninstallEnvironment: () => {
      calls.push("environment");
      throw environmentFailure;
    },
    disposeHost: () => {
      calls.push("host");
      throw hostFailure;
    },
  });

  const first = dispose();
  expect(dispose()).toBe(first);
  expect(first).rejects.toBeInstanceOf(AggregateError);
  await Promise.resolve();
  expect(reentrant).toBe(first);
  expect(calls).toEqual([
    "shell",
    "applications",
    "unbind",
    "mounts",
    "windows",
    "environment",
    "host",
  ]);
  expect((await first.catch((error: unknown) => error)).errors).toEqual([
    shellFailure,
    appFailure,
    mountFailure,
    windowFailure,
    environmentFailure,
    hostFailure,
  ]);
  expect(dispose()).toBe(first);
});
