import { expect, test } from "bun:test";
import { admitNativeHostAddon, nativeHostWeakReference } from "./native-host-addon.mjs";

const status = {
  mainThread: true,
  disposed: false,
  visible: true,
  presentedFrames: 1,
  droppedDiscreteEvents: 0,
  displayCallbacksAfterStop: 0,
  syntheticPerformWindowDragCallEntered: false,
  syntheticPerformWindowDragCallExited: false,
  windowResizeCount: 0,
  windowX: 1,
  windowY: 2,
};
const viewport = { type: "viewport", width: 4, height: 4, pixelWidth: 8, pixelHeight: 8, scale: 2 };

test("preserves nonenumerable N-API receivers and native PNG byte identity", () => {
  const addon = {},
    host = {},
    options = { title: "fixture", width: 4, height: 4 },
    png = Buffer.from([1, 2, 3]);
  Object.defineProperty(addon, "createWindow", {
    value: function (received) {
      expect(this).toBe(addon);
      expect(received).toBe(options);
      return host;
    },
  });
  Object.defineProperty(host, "poll", {
    value: function () {
      expect(this).toBe(host);
      return [
        viewport,
        { type: "focus", focused: true },
        { type: "pointer", phase: "move", x: 1, y: 2, button: 0, modifiers: 0 },
        { type: "key", phase: "down", key: "a", keyCode: 0, repeat: false, modifiers: 0 },
        { type: "input-loss", dropped: 1 },
        { type: "close-request" },
        { type: "closed" },
        { type: "frame-due", timestampMs: 1 },
      ];
    },
  });
  Object.defineProperty(host, "status", {
    value: function () {
      expect(this).toBe(host);
      return status;
    },
  });
  Object.defineProperty(host, "captureViewPng", {
    value: function () {
      expect(this).toBe(host);
      return png;
    },
  });
  const admitted = admitNativeHostAddon(addon).createWindow(options);
  expect(admitted.poll()).toHaveLength(8);
  expect(admitted.status()).toEqual(status);
  expect(admitted.captureViewPng()).toBe(png);
  expect(nativeHostWeakReference(admitted).deref()).toBe(host);
});

test("leaves native argument rejection and the thrown error identity intact", () => {
  const pixels = new Int8Array(4),
    failure = Object.assign(new Error("invalid BGRA storage"), {
      code: "ERR_NATIVE_HOST_ARGUMENT",
    });
  const host = admitNativeHostAddon({
    createWindow: () => ({
      presentBgra(received, width, height, rowBytes) {
        expect(received).toBe(pixels);
        expect([width, height, rowBytes]).toEqual([1.5, 1, 4]);
        throw failure;
      },
    }),
  }).createWindow();
  let observed;
  try {
    host.presentBgra(pixels, 1.5, 1, 4);
  } catch (error) {
    observed = error;
  }
  expect(observed).toBe(failure);
});

test("rejects malformed native output before it reaches renderer clients", () => {
  const host = admitNativeHostAddon({
    createWindow: () => ({
      poll: () => [{ ...viewport, pixelWidth: "8" }],
      status: () => ({ ...status, disposed: 1 }),
      captureViewPng: () => [1, 2, 3],
    }),
  }).createWindow();
  expect(() => host.poll()).toThrow();
  expect(() => host.status()).toThrow();
  expect(() => host.captureViewPng()).toThrow();
});
