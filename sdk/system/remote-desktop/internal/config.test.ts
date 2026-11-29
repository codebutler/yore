import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import {
  bindDesktopRemoteInput,
  desktopRemoteInput,
  remoteDesktopInputActive,
} from "../../../platform/desktop-remote-input.ts";
import { access, enabled, setEnabled } from "./config.ts";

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
