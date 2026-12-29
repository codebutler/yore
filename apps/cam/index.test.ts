// Whose launch turns the camera on: the user's own, never a link's.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { bindCameraHost } from "../../sdk/platform/camera.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { create } from "./index.ts";

let opened = 0;
/** What the next windows wait for as they open. */
let mounts: Promise<void>[] = [];
let app: ReturnType<typeof create>;
let release: () => void = () => {};

beforeEach(() => {
  opened = 0;
  mounts = [];
  const host = recordingEnvironment();
  const window = new Window({ frame: { name: "cam-index" } });
  host.environment.mount(window);
  let built = false;
  const unbind = bindCameraHost({
    open: () => {
      opened++;
      return Promise.resolve({
        frame: () => Promise.resolve(null),
        segmentation: null,
        close() {},
      });
    },
  });
  app = create({
    appId: "cam",
    windows: {
      async mount(manifest: { setup?: (window: Window) => unknown }) {
        await mounts.shift();
        if (!built) {
          built = true;
          await manifest.setup?.(window);
        }
        return window;
      },
      windows: () => [window],
      frontmost: () => window,
      show() {},
      hide() {},
      onBeforeClose: () => () => {},
    },
  } as unknown as AppFactoryContext);
  release = () => {
    void app.onQuit();
    unbind();
    window.dispose();
    host.environment.dispose();
  };
});

afterEach(() => {
  release();
});

test("two links at once leave the camera off, whichever window opens first", async () => {
  let open: () => void = () => {};
  const slow = new Promise<void>((resolve) => {
    open = resolve;
  });
  mounts = [Promise.resolve(), slow];
  const first = app.openUrl();
  const second = app.openUrl();
  await first;
  open();
  await second;
  expect(opened).toBe(0);
  await app.show();
  expect(opened).toBe(1);
});

test("the user's own launch turns it on, while a link is opening too", async () => {
  await Promise.all([app.openUrl(), app.show()]);
  expect(opened).toBe(1);
  // A link to a Cam that is on leaves it on.
  await app.openUrl();
  expect(opened).toBe(1);
});
