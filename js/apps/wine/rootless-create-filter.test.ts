import { describe, expect, test } from "bun:test";
import { acceptGuestCreate } from "./rootless-create-filter.ts";

describe("acceptGuestCreate", () => {
  test("accepts a normal overlapped dialog (PuTTY-sized)", () => {
    expect(
      acceptGuestCreate({
        style: 0x16cf0000, // WS_OVERLAPPEDWINDOW-ish
        exstyle: 0x100,
        w: 660,
        h: 424,
        title: "PuTTY Configuration",
      }),
    ).toBe(true);
  });

  test("rejects WS_CHILD", () => {
    expect(acceptGuestCreate({ style: 0x40000000, exstyle: 0, w: 100, h: 100 })).toBe(false);
  });

  test("rejects 1×1 chrome", () => {
    expect(acceptGuestCreate({ style: 0, exstyle: 0, w: 1, h: 1 })).toBe(false);
  });

  test("accepts a zero-size popup — Wine sizes menus after creation", () => {
    expect(acceptGuestCreate({ style: 0x80000000, exstyle: 0, w: 0, h: 0, title: "" })).toBe(true);
  });

  test("rejects tiny untitled tool windows (ghost shells)", () => {
    expect(
      acceptGuestCreate({
        style: 0x80000000, // WS_POPUP, no caption
        exstyle: 0x80, // WS_EX_TOOLWINDOW
        w: 32,
        h: 32,
        title: "",
      }),
    ).toBe(false);
  });

  test("rejects tiny no-activate helpers", () => {
    expect(
      acceptGuestCreate({
        style: 0x80000000,
        exstyle: 0x08000000, // WS_EX_NOACTIVATE
        w: 16,
        h: 16,
      }),
    ).toBe(false);
  });

  test("keeps a titled tool window that looks like a real popup", () => {
    expect(
      acceptGuestCreate({
        style: 0x00c00000, // WS_CAPTION
        exstyle: 0x80,
        w: 180,
        h: 120,
        title: "Tip",
      }),
    ).toBe(true);
  });
});
