import { describe, expect, test } from "bun:test";
import { isPhoneClass } from "./mobile.ts";

describe("isPhoneClass", () => {
  test("fine pointer is never mobile, however small the screen", () => {
    expect(isPhoneClass(false, 320)).toBe(false);
  });
  test("phones are mobile", () => {
    expect(isPhoneClass(true, 375)).toBe(true);
    expect(isPhoneClass(true, 440)).toBe(true);
  });
  test("tablets stay on the desktop shell", () => {
    expect(isPhoneClass(true, 744)).toBe(false); // iPad mini
    expect(isPhoneClass(true, 1024)).toBe(false); // iPad Pro 12.9"
  });
  test("unreadable screen size falls back to touch-means-mobile", () => {
    expect(isPhoneClass(true, 0)).toBe(true);
  });
});
