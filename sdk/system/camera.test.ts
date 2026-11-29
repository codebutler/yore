import { fixturePromise } from "../std/testing/promise.ts";
import { afterEach, expect, test } from "bun:test";
import { bindCameraHost, type CameraCapture, type CameraPixels } from "../platform/camera.ts";
import { openCamera } from "./camera.ts";

let unbind: (() => void) | null = null;
afterEach(() => {
  unbind?.();
  unbind = null;
});

function pixels(width: number, height: number, value: number): CameraPixels {
  return { width, height, data: new Uint8Array(width * height * 4).fill(value) };
}

function fakeHost(segmentation: boolean) {
  const calls: string[] = [];
  const capture: CameraCapture = {
    frame: () => fixturePromise(() => pixels(2, 2, 7)),
    segmentation: segmentation
      ? {
          start: () => void calls.push("start"),
          stop: () => void calls.push("stop"),
          loading: false,
          mask: () => fixturePromise(() => pixels(1, 1, 255)),
        }
      : null,
    close: () => void calls.push("close"),
  };
  unbind = bindCameraHost({ open: () => fixturePromise(() => capture) });
  return calls;
}

test("a camera with no host bound says this desktop has none", async () => {
  {
    expect(openCamera()).rejects.toMatchObject({ name: "MediaUnsupportedError" });
    await Promise.resolve();
  }
});

test("frames and masks come from the host; closing releases it once", async () => {
  const calls = fakeHost(true);
  const camera = await openCamera({ idealWidth: 320, idealHeight: 240 });
  expect((await camera.frame())?.width).toBe(2);
  expect(camera.canSegment).toBe(true);
  camera.segment(true);
  expect((await camera.mask())?.data[3]).toBe(255);
  camera.segment(false);
  camera.close();
  camera.close();
  expect(calls).toEqual(["start", "stop", "close"]);
  expect(await camera.frame()).toBeNull();
  expect(await camera.mask()).toBeNull();
});

test("segmenting where the desktop cannot is refused, not ignored", async () => {
  fakeHost(false);
  const camera = await openCamera();
  expect(camera.canSegment).toBe(false);
  expect(() => {
    camera.segment(true);
  }).toThrow(/cannot separate the background/);
  expect(await camera.mask()).toBeNull();
  camera.close();
});
