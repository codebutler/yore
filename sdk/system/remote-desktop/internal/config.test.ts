import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import {
  bindDesktopRemoteInput,
  desktopRemoteInput,
  remoteDesktopInputActive,
} from "../../../platform/desktop-remote-input.ts";
import {
  access,
  allowPointerLock,
  allowResize,
  audioEnabled,
  clipboardSync,
  DEFAULT_MAX_VIEWERS,
  enabled,
  maxViewers,
  setAllowPointerLock,
  setAllowResize,
  setAudioEnabled,
  setClipboardSync,
  setEnabled,
  setMaxViewers,
} from "./config.ts";

test("remote widget actions cannot persist their own sharing permission", () => {
  const release = bindDesktopRemoteInput({
    pointer: () => {
      expect(remoteDesktopInputActive()).toBe(true);
      expect(setEnabled(false)).toBe(false);
      return true;
    },
    wheel: () => false,
    key: () => {
      throw new Error("test key failure");
    },
    text: () => {},
    preedit: () => {},
    cancelComposition: () => {},
    cancel: () => {},
  });
  try {
    expect(setEnabled(true)).toBe(true);
    expect(enabled.get()).toBe(true);
    expect(
      requireFixture(
        desktopRemoteInput(),
        "config.test.ts:28: expected desktopRemoteInput()",
      ).pointer({ type: "down", x: 1, y: 1 }),
    ).toBe(true);
    expect(enabled.get()).toBe(true);
    expect(remoteDesktopInputActive()).toBe(false);
    expect(() => {
      requireFixture(desktopRemoteInput(), "config.test.ts:32: expected desktopRemoteInput()").key({
        kind: "down",
        key: "A",
        code: "KeyA",
        keyCode: 65,
        location: 0,
        repeat: false,
        composing: false,
        modifiers: { ctrl: false, alt: false, shift: false, meta: false },
      });
    }).toThrow("test key failure");
    expect(remoteDesktopInputActive()).toBe(false);
  } finally {
    release();
    setEnabled(false);
  }
  expect(enabled.get()).toBe(false);
});

test("trust and block are per requester, and a viewer cannot change either", () => {
  const key = "a".repeat(64);
  expect(access.decide(key, "view")).toBe("ask");
  expect(access.trust(key, "Ada", "view")).toBe(true);
  expect(access.decide(key, "view")).toBe("trusted");
  expect(access.decide(key, "control")).toBe("ask");
  expect(access.trust(key, "Ada", "control")).toBe(true);
  expect(access.state.get().trusted).toEqual([
    { pubkey: key, name: "Ada", grants: ["view", "control"] },
  ]);
  expect(access.block(key, "Ada")).toBe(true);
  expect(access.decide(key, "view")).toBe("blocked");
  expect(access.state.get().trusted).toEqual([]);
  expect(access.block("not a key", "x")).toBe(false);
  const release = bindDesktopRemoteInput({
    pointer: () => {
      expect(access.forget(key)).toBe(false);
      expect(access.trust("b".repeat(64), "Eve", "view")).toBe(false);
      return true;
    },
    wheel: () => false,
    key: () => false,
    text: () => {},
    preedit: () => {},
    cancelComposition: () => {},
    cancel: () => {},
  });
  try {
    requireFixture(
      desktopRemoteInput(),
      "config.test.ts:79: expected desktopRemoteInput()",
    ).pointer({ type: "down", x: 1, y: 1 });
  } finally {
    release();
  }
  expect(access.decide(key, "view")).toBe("blocked");
  expect(access.forget(key)).toBe(true);
  expect(access.decide(key, "view")).toBe("ask");
  expect(access.state.get()).toEqual({ trusted: [], blocked: [] });
});

test("Phase 7 host policies validate bounds and cannot be altered by remote input", () => {
  expect(setMaxViewers(0)).toBe(false);
  expect(setMaxViewers(9)).toBe(false);
  expect(setMaxViewers(2)).toBe(true);
  expect(maxViewers.get()).toBe(2);
  expect(setClipboardSync("bidirectional")).toBe(true);
  expect(clipboardSync.get()).toBe("bidirectional");
  expect(setAllowResize(true)).toBe(true);
  expect(allowResize.get()).toBe(true);
  expect(setAudioEnabled(true)).toBe(true);
  expect(audioEnabled.get()).toBe(true);
  expect(setAllowPointerLock(false)).toBe(true);
  expect(allowPointerLock.get()).toBe(false);

  const release = bindDesktopRemoteInput({
    pointer: () => {
      expect(setClipboardSync("off")).toBe(false);
      expect(setMaxViewers(8)).toBe(false);
      expect(setAllowResize(false)).toBe(false);
      expect(setAudioEnabled(false)).toBe(false);
      expect(setAllowPointerLock(true)).toBe(false);
      return true;
    },
    wheel: () => false,
    key: () => {},
    text: () => {},
    preedit: () => {},
    cancelComposition: () => {},
    cancel: () => {},
  });
  try {
    requireFixture(desktopRemoteInput(), "config.test.ts: expected desktopRemoteInput()").pointer({
      type: "down",
      x: 1,
      y: 1,
    });
    expect(clipboardSync.get()).toBe("bidirectional");
    expect(maxViewers.get()).toBe(2);
    expect(allowResize.get()).toBe(true);
    expect(audioEnabled.get()).toBe(true);
    expect(allowPointerLock.get()).toBe(false);
  } finally {
    release();
    setClipboardSync("off");
    setMaxViewers(DEFAULT_MAX_VIEWERS);
    setAllowResize(false);
    setAudioEnabled(false);
    setAllowPointerLock(true);
  }
});
