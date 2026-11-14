import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { Window } from "../../../gui/toolkit.ts";
import type { AppFactoryContext } from "../../apps/internal/app-registry-types.ts";
import { toolkitApp } from "./toolkit-app.ts";

test("toolkit app retirement waits for asynchronous guest cleanup", async () => {
  const window = new Window();
  let finish = () => {};
  const guestStopped = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const context = {
    appId: "guest-test",
    windows: {
      mount(manifest: { setup(window: Window): void }) {
        return fixturePromise(() => {
          manifest.setup(window);
          return window;
        });
      },
      show() {},
    },
  } as unknown as AppFactoryContext;
  const app = toolkitApp(context, { app: "guest-test", title: "Guest" }, () => ({}), {
    onQuit: () => guestStopped,
  });
  await app.show();
  let retired = false;
  const retirement = Promise.resolve(app.onQuit()).then(() => {
    retired = true;
  });
  await Promise.resolve();
  expect(retired).toBe(false);
  finish();
  await retirement;
  expect(retired).toBe(true);
});

test("hot replacement waits for guest cleanup before releasing its window", async () => {
  const window = new Window();
  let finish = () => {};
  const guestStopped = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const context = {
    appId: "guest-test",
    windows: {
      mount(manifest: { setup(window: Window): void }) {
        return fixturePromise(() => {
          manifest.setup(window);
          return window;
        });
      },
      show() {},
    },
  } as unknown as AppFactoryContext;
  const app = toolkitApp(context, { app: "guest-test", title: "Guest" }, () => ({}), {
    onQuit: () => guestStopped,
  });
  await app.show();
  const retirement = Promise.resolve(app.development.release(window));
  expect(app.development.owns(window)).toBe(true);
  finish();
  await retirement;
  expect(app.development.owns(window)).toBe(false);
});
