// @ts-nocheck
import { test, expect } from "bun:test";
import {
  INPUT,
  CONTROL_I32_LEN,
  framebufferByteLength,
  acquireLock,
  releaseLock,
  LOCK_FREE,
  LOCK_HELD,
} from "./protocol.js";

test("input indices are distinct and within the control buffer", () => {
  const vals = Object.values(INPUT);
  expect(new Set(vals).size).toBe(vals.length);
  for (const v of vals) expect(v).toBeLessThan(CONTROL_I32_LEN);
});

test("framebuffer length is RGBA-sized", () => {
  expect(framebufferByteLength(512, 342)).toBe(512 * 342 * 4);
});

test("lock is exclusive then re-acquirable", () => {
  const i32 = new Int32Array(CONTROL_I32_LEN);
  expect(acquireLock(i32)).toBe(1);
  expect(i32[INPUT.lock]).toBe(LOCK_HELD);
  expect(acquireLock(i32)).toBe(0); // already held
  releaseLock(i32);
  expect(i32[INPUT.lock]).toBe(LOCK_FREE);
  expect(acquireLock(i32)).toBe(1);
});
