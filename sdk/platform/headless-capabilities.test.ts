import { expect, test } from "bun:test";
import { fontsReady } from "./fonts.ts";
import { scheduleIdle } from "./scheduling.ts";
import { hasOpenTransientWindow } from "../system/windows.ts";
import { deviceMemory, heapStats, isApplePlatform, isMobileUserAgent } from "./system-info.ts";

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
    {
      expect(fontsReady()).rejects.toThrow("Font host is not bound");
      await Promise.resolve();
    }
    expect(hasOpenTransientWindow()).toBe(false);
    expect(heapStats()).toBeNull();
    expect(deviceMemory()).toBeNull();
    expect(isMobileUserAgent()).toBe(false);
    expect(isApplePlatform()).toBe(false);

    await new Promise<void>((resolve) => {
      scheduleIdle(resolve);
    });
  } finally {
    if (windowDescriptor) Object.defineProperty(globalThis, "window", windowDescriptor);
    if (documentDescriptor) Object.defineProperty(globalThis, "document", documentDescriptor);
    if (requestFrameDescriptor)
      Object.defineProperty(globalThis, "requestAnimationFrame", requestFrameDescriptor);
    if (cancelFrameDescriptor)
      Object.defineProperty(globalThis, "cancelAnimationFrame", cancelFrameDescriptor);
  }
});
