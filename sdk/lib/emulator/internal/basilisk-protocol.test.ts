// @ts-nocheck
import { test, expect } from "bun:test";
import {
  INPUT,
  CONTROL_I32_LEN,
  LOCK,
  DISK_BLOCK_SIZE,
  framebufferByteLength,
  dirtyBitmapByteLength,
  tryAcquireEmulLock,
  releaseEmulLock,
  tryAcquireUiLock,
  releaseUiLock,
} from "./basilisk-protocol.ts";

test("input indices are distinct and within the control buffer", () => {
  const vals = Object.values(INPUT);
  expect(new Set(vals).size).toBe(vals.length);
  for (const v of vals) expect(v).toBeLessThan(CONTROL_I32_LEN);
});

test("framebuffer length is RGBA-sized", () => {
  expect(framebufferByteLength(640, 480)).toBe(640 * 480 * 4);
});

test("dirty bitmap covers 40MB disk", () => {
  const disk = 40 * 1024 * 1024;
  expect(dirtyBitmapByteLength(disk)).toBe(Math.ceil(disk / DISK_BLOCK_SIZE / 8));
});

test("cyclical lock UI → emul → UI", () => {
  const i32 = new Int32Array(CONTROL_I32_LEN);
  // Starts READY_FOR_UI_THREAD (0)
  expect(tryAcquireUiLock(i32)).toBe(true);
  expect(i32[INPUT.lock]).toBe(LOCK.UI_THREAD_LOCK);
  expect(tryAcquireUiLock(i32)).toBe(false);
  releaseUiLock(i32);
  expect(i32[INPUT.lock]).toBe(LOCK.READY_FOR_EMUL_THREAD);
  expect(tryAcquireEmulLock(i32)).toBe(1);
  expect(i32[INPUT.lock]).toBe(LOCK.EMUL_THREAD_LOCK);
  releaseEmulLock(i32);
  expect(i32[INPUT.lock]).toBe(LOCK.READY_FOR_UI_THREAD);
});
