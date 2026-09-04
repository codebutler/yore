import { describe, expect, test } from "bun:test";
import { windowHandle } from "../../sdk/platform/window.ts";
import {
  clearWindowPolicyState,
  getWindowClosePrompt,
  getWindowDocumentClickTimer,
  getWindowHistory,
  getWindowRevert,
  setWindowClosePrompt,
  setWindowDocumentClickTimer,
  setWindowHistory,
  setWindowRevert,
} from "./window-policy-state.ts";

describe("window policy state", () => {
  test("stores document policies by opaque window handle", () => {
    const handle = windowHandle({});
    const history = {
      canUndo: () => true,
      undo: () => {},
      canRedo: () => false,
      redo: () => {},
    };
    const revert = { enabled: () => true };
    const prompt = async () => true;

    setWindowHistory(handle, history);
    setWindowRevert(handle, revert);
    setWindowClosePrompt(handle, prompt);

    expect(getWindowHistory(handle)).toBe(history);
    expect(getWindowRevert(handle)).toBe(revert);
    expect(getWindowClosePrompt(handle)).toBe(prompt);
  });

  test("clearing policy state cancels its document-menu timer", async () => {
    const handle = windowHandle({});
    let opened = false;
    const timer = setTimeout(() => {
      opened = true;
    }, 0);
    setWindowDocumentClickTimer(handle, timer);
    clearWindowPolicyState(handle);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(opened).toBe(false);
    expect(getWindowDocumentClickTimer(handle)).toBeNull();
    expect(getWindowHistory(handle)).toBeNull();
    expect(getWindowRevert(handle)).toBeNull();
    expect(getWindowClosePrompt(handle)).toBeNull();
  });
});
