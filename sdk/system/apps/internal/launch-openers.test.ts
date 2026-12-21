// The opener seams past the runtime (#2870): Open With and URL dispatch load
// an app's module themselves, and their callers (Filer's menu, a clicked
// link, the boot's invite link) drop the promise. A failure there gets the
// same launch alert as a launch.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { promiseFrom } from "../../../std/promise.ts";
import { bindAppRuntime } from "../../apps.ts";
import { dispatchUrl } from "../../urls.ts";
import { openWithApp } from "../../files/internal/open-with-app.ts";
import { createAppRuntime } from "./app-runtime.ts";
import type { AppFactoryContext, AppProcessScope } from "./app-registry-types.ts";
import { launchFailureReported } from "./launch-failure.ts";

const loadFailure = new Error("Cannot find module '/apps/broken/index.ts'");
const urlFailure = new Error("no room for that invite");

let release: (() => void) | null = null;
beforeAll(() => {
  release = bindAppRuntime(
    createAppRuntime({
      catalog: {
        broken: {
          label: "Broken",
          kind: "app",
          module: () =>
            promiseFrom(() => {
              throw loadFailure;
            }),
        },
        linker: {
          label: "Linker",
          kind: "app",
          module: () =>
            promiseFrom(() => ({
              create: () => ({
                openUrl: () => {
                  throw urlFailure;
                },
              }),
            })),
        },
      },
      events: { processesChanged() {}, servicesChanged() {}, onWindowClosed: () => () => {} },
      scheduling: {
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        scheduleFrame: () => () => {},
      },
      windows: { showHideMilliseconds: 0, close: () => promiseFrom(() => true) },
      createFactoryContext: (scope: AppProcessScope): AppFactoryContext =>
        Object.freeze({ appId: scope.appId }) as unknown as AppFactoryContext,
      loadDevelopmentHost: () =>
        promiseFrom(() => {
          throw new Error("No development host");
        }),
    }),
  );
});
afterAll(() => {
  release?.();
  release = null;
});

// The alert itself has no desktop here; the reporter logs that it could not show.
const log = console.error;
const warn = console.warn;
beforeEach(() => {
  console.error = () => {};
  console.warn = () => {};
});
afterEach(() => {
  console.error = log;
  console.warn = warn;
});

test("Open With an app that cannot load shows the launch alert and settles", async () => {
  expect(await openWithApp("broken", { type: "file", path: "/Home/a.txt" })).toBeUndefined();
  expect(launchFailureReported(loadFailure)).toBe(true);
});

test("a URL whose app cannot take it shows the launch alert and still rejects", async () => {
  const rejected = await dispatchUrl("linker:join?s=1").then(
    () => null,
    (error: unknown) => error,
  );
  expect(rejected).toBe(urlFailure);
  expect(launchFailureReported(urlFailure)).toBe(true);
});
