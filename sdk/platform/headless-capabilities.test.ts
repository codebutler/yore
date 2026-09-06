import { expect, test } from "bun:test";
import { openExternal } from "./external-navigation.ts";
import { fontsReady } from "./fonts.ts";
import { scheduleFrame, scheduleIdle } from "./scheduling.ts";
import { hasOpenModalLayer } from "./shell-state.ts";

test("browser-only platform capabilities degrade safely without browser globals", async () => {
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
  const requestFrameDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "requestAnimationFrame",
  );
  const cancelFrameDescriptor = Object.getOwnPropertyDescriptor(globalThis, "cancelAnimationFrame");

  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "document");
  Reflect.deleteProperty(globalThis, "requestAnimationFrame");
  Reflect.deleteProperty(globalThis, "cancelAnimationFrame");

  try {
    expect(() => openExternal("https://example.com/")).not.toThrow();
    await expect(fontsReady()).resolves.toBeUndefined();
    expect(hasOpenModalLayer()).toBe(false);

    const frameTime = await new Promise<number>((resolve) => scheduleFrame(resolve));
    expect(Number.isFinite(frameTime)).toBe(true);
    await new Promise<void>((resolve) => scheduleIdle(resolve));
  } finally {
    if (windowDescriptor) Object.defineProperty(globalThis, "window", windowDescriptor);
    if (documentDescriptor) Object.defineProperty(globalThis, "document", documentDescriptor);
    if (requestFrameDescriptor)
      Object.defineProperty(globalThis, "requestAnimationFrame", requestFrameDescriptor);
    if (cancelFrameDescriptor)
      Object.defineProperty(globalThis, "cancelAnimationFrame", cancelFrameDescriptor);
  }
});
