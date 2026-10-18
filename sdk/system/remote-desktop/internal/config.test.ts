import { expect, test } from "bun:test";
import {
  bindDesktopRemoteInput,
  desktopRemoteInput,
  remoteDesktopInputActive,
} from "../../../platform/desktop-remote-input.ts";
import { enabled, setEnabled } from "./config.ts";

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
    expect(desktopRemoteInput()!.pointer({ type: "down", x: 1, y: 1 })).toBe(true);
    expect(enabled.get()).toBe(true);
    expect(remoteDesktopInputActive()).toBe(false);
    expect(() =>
      desktopRemoteInput()!.key({
        kind: "down",
        key: "A",
        code: "KeyA",
        keyCode: 65,
        location: 0,
        repeat: false,
        composing: false,
        modifiers: { ctrl: false, alt: false, shift: false, meta: false },
      }),
    ).toThrow("test key failure");
    expect(remoteDesktopInputActive()).toBe(false);
  } finally {
    release();
    setEnabled(false);
  }
  expect(enabled.get()).toBe(false);
});
