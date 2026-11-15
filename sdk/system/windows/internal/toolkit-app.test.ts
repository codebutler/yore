import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { Window } from "../../../gui/window.ts";
import { toolkitApp, type ToolkitAppContext } from "../toolkit.ts";

function contextFor(window: Window): ToolkitAppContext {
  const windows: Window[] = [];
  return {
    appId: "guest-test",
    windows: {
      mount(manifest) {
        return fixturePromise(() => {
          if (!windows.length) {
            windows.push(window);
            manifest.setup?.(window);
          }
          return window;
        });
      },
      windows: () => windows,
      frontmost: () => windows[0] ?? null,
      show() {},
      hide() {},
      close() {
        return fixturePromise(() => {
          return true;
        });
      },
      onBeforeClose: () => () => {},
    },
  };
}

test("toolkit app retirement waits for asynchronous guest cleanup", async () => {
  const window = new Window();
  let finish = () => {};
  const guestStopped = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const context = contextFor(window);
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
  const context = contextFor(window);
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

test("portable lifecycle preserves process identity and singleton show/hide hooks", async () => {
  const window = new Window();
  const context = contextFor(window);
  expect(() => toolkitApp(context, { app: "other", title: "Other" }, () => ({}))).toThrow(
    "cannot use guest-test",
  );
  const events: string[] = [];
  const app = toolkitApp(
    context,
    { app: "guest-test", title: "Guest", singleton: true },
    () => {
      events.push("build");
      return { value: 42 };
    },
    {
      onShow: async () => {
        await Promise.resolve();
        events.push("show");
      },
      onHide: () => {
        events.push("hide");
      },
      onQuit: () => {
        events.push("quit");
      },
    },
  );
  const first = await app.show();
  expect(first).toEqual({ value: 42 });
  app.hide();
  expect(await app.show()).toBe(first);
  expect(app.active()).toBe(first);
  await app.onQuit();
  expect(events).toEqual(["build", "show", "hide", "show", "quit"]);
});
