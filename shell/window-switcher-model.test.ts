import { describe, expect, test } from "bun:test";
import {
  firstIndex,
  releasesHold,
  stepIndex,
  switcherTrigger,
  type SwitcherKey,
} from "./window-switcher-model.ts";

const key = (k: Partial<SwitcherKey> & Pick<SwitcherKey, "key">): SwitcherKey => ({
  code: "",
  shift: false,
  alt: false,
  ctrl: false,
  meta: false,
  ...k,
});

describe("switcherTrigger", () => {
  test("Option+Tab on a Mac holds Alt", () => {
    expect(switcherTrigger(key({ key: "Tab", code: "Tab", alt: true }), "mac")).toEqual({
      hold: "alt",
      direction: 1,
    });
    expect(
      switcherTrigger(key({ key: "Tab", code: "Tab", alt: true, shift: true }), "mac"),
    ).toEqual({ hold: "alt", direction: -1 });
  });

  test("Alt+Tab elsewhere is the OS's, not ours", () => {
    expect(switcherTrigger(key({ key: "Tab", code: "Tab", alt: true }), "other")).toBeNull();
  });

  test("Alt+Tab is ours where the desktop is the computer's own", () => {
    const alt = key({ key: "Tab", code: "Tab", alt: true });
    expect(switcherTrigger(alt, "other", true)).toEqual({ hold: "alt", direction: 1 });
    expect(switcherTrigger({ ...alt, key: "ISO_Left_Tab", shift: true }, "other", true)).toEqual({
      hold: "alt",
      direction: -1,
    });
    expect(switcherTrigger({ ...alt, ctrl: true }, "other", true)).toBeNull();
  });

  test("Tab with other modifiers stays focus traversal", () => {
    for (const mods of [{ ctrl: true }, { meta: true }, { alt: true, ctrl: true }, {}]) {
      expect(switcherTrigger(key({ key: "Tab", code: "Tab", ...mods }), "mac")).toBeNull();
    }
  });

  test("⌘` on a Mac, Ctrl+` elsewhere; Shift reverses by physical key", () => {
    expect(switcherTrigger(key({ key: "`", code: "Backquote", meta: true }), "mac")).toEqual({
      hold: "meta",
      direction: 1,
    });
    expect(
      switcherTrigger(key({ key: "~", code: "Backquote", meta: true, shift: true }), "mac"),
    ).toEqual({ hold: "meta", direction: -1 });
    expect(switcherTrigger(key({ key: "`", code: "Backquote", ctrl: true }), "other")).toEqual({
      hold: "ctrl",
      direction: 1,
    });
    expect(switcherTrigger(key({ key: "`", code: "Backquote", ctrl: true }), "mac")).toBeNull();
    expect(switcherTrigger(key({ key: "`", code: "Backquote", meta: true }), "other")).toBeNull();
    expect(switcherTrigger(key({ key: "`", code: "Backquote" }), "mac")).toBeNull();
  });
});

test("releasesHold names the held modifier's key", () => {
  expect(releasesHold("Alt", "alt")).toBe(true);
  expect(releasesHold("Meta", "meta")).toBe(true);
  expect(releasesHold("Control", "ctrl")).toBe(true);
  expect(releasesHold("Shift", "alt")).toBe(false);
  expect(releasesHold("Tab", "alt")).toBe(false);
});

describe("stepping", () => {
  test("the first press picks the previous window, Shift the least recent", () => {
    expect(firstIndex(1, 4)).toBe(1);
    expect(firstIndex(-1, 4)).toBe(3);
    expect(firstIndex(1, 1)).toBe(0);
    expect(firstIndex(-1, 0)).toBe(0);
  });

  test("from the desktop (nothing active) the first press picks the most recent", () => {
    expect(firstIndex(1, 4, false)).toBe(0);
    expect(firstIndex(-1, 4, false)).toBe(3);
  });

  test("steps wrap round both ends", () => {
    expect(stepIndex(3, 1, 4)).toBe(0);
    expect(stepIndex(0, -1, 4)).toBe(3);
    expect(stepIndex(1, 1, 4)).toBe(2);
    expect(stepIndex(0, 1, 0)).toBe(0);
  });
});
