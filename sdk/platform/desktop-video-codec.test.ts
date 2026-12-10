import { expect, test } from "bun:test";
import {
  availableDesktopVideoCodecs,
  desktopVideoCodec,
  negotiateDesktopVideoCodec,
  registerDesktopVideoCodec,
  type DesktopVideoCodec,
} from "./desktop-video-codec.ts";

function fakeCodec(name: string, available = () => true): DesktopVideoCodec {
  return {
    name,
    available,
    createEncoder: () => ({
      encode: () => Promise.resolve({ bytes: new Uint8Array([1, 2, 3]), keyframe: true }),
      close() {},
    }),
    createDecoder: () => ({
      decode: (_bytes, width, height) =>
        Promise.resolve({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
      reset() {},
      close() {},
    }),
  };
}

test("video codec registry validates names, probes availability, and negotiates in client preference order", () => {
  expect(() => registerDesktopVideoCodec(fakeCodec("INVALID_NAME"))).toThrow();
  const unregisterA = registerDesktopVideoCodec(fakeCodec("vp8-test"));
  const unregisterB = registerDesktopVideoCodec(fakeCodec("h264-test"));
  const unregisterOff = registerDesktopVideoCodec(fakeCodec("off-test", () => false));
  const unregisterThrow = registerDesktopVideoCodec(
    fakeCodec("throw-test", () => {
      throw new Error("probe failed");
    }),
  );
  try {
    expect(() => registerDesktopVideoCodec(fakeCodec("vp8-test"))).toThrow();
    expect(availableDesktopVideoCodecs()).toContain("vp8-test");
    expect(availableDesktopVideoCodecs()).toContain("h264-test");
    expect(availableDesktopVideoCodecs()).not.toContain("off-test");
    expect(availableDesktopVideoCodecs()).not.toContain("throw-test");
    expect(desktopVideoCodec("off-test")).toBeNull();
    expect(desktopVideoCodec("throw-test")).toBeNull();
    expect(desktopVideoCodec("vp8-test")?.name).toBe("vp8-test");
    expect(negotiateDesktopVideoCodec(["unknown", "h264-test", "vp8-test"])?.name).toBe(
      "h264-test",
    );
    expect(negotiateDesktopVideoCodec(["off-test", "missing"])).toBeNull();
  } finally {
    unregisterA();
    unregisterB();
    unregisterOff();
    unregisterThrow();
  }
  expect(desktopVideoCodec("vp8-test")).toBeNull();
});
