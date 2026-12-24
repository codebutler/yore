// The login's window is placed by the screens: with none said it was put on one
// of no size, and only a corner of its frame was to be seen.
import { expect, test } from "bun:test";
import { onScreensChange, screens } from "../../../sdk/platform/screens.ts";
import type { LinuxScreen } from "../../../sdk/platform/native/linux/display.ts";
import { recordingEnvironment } from "../../../sdk/gui/test-environment.ts";
import { installLoginScreens } from "./screens.ts";

const { geometry } = recordingEnvironment().environment.services;

const screen = (name: string, x: number, enabled = true): LinuxScreen => ({
  name,
  make: "",
  model: "",
  size: null,
  enabled,
  modes: [],
  mode: null,
  x,
  y: 0,
  width: 1440,
  height: 900,
  scale: 1,
  rotation: 0,
  turns: true,
  vrr: false,
});

test("in a window the login has that window's size", () => {
  const release = installLoginScreens(geometry, null);
  const { width, height } = geometry.read();
  expect(width).toBeGreaterThan(0);
  expect(screens()).toEqual([{ left: 0, top: 0, width, height }]);
  release();
});

test("on the display it stands on the first screen that is on, and follows", () => {
  let connected = [screen("off", 0, false), screen("a", 0), screen("b", 1440)];
  let changed = () => {};
  const release = installLoginScreens(
    {
      read: () => geometry.read(),
      subscribe(listener) {
        changed = listener;
        return () => {};
      },
    },
    { screens: () => connected },
  );
  expect(screens().map(({ left }) => left)).toEqual([0, 1440]);
  let heard = 0;
  const stop = onScreensChange(() => heard++);
  connected = [screen("b", 0)];
  changed();
  expect(heard).toBeGreaterThan(0);
  expect(screens()).toEqual([{ left: 0, top: 0, width: 1440, height: 900 }]);
  stop();
  release();
});
