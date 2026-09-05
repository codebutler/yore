import { describe, expect, test } from "bun:test";
import { windowHandle } from "../../sdk/platform/window.ts";
import {
  applyWindowDocumentDirty,
  clearWindowPolicyState,
  getWindowClosePrompt,
  getWindowHistory,
  getWindowRevert,
  isWindowDocumentEdited,
  setWindowClosePrompt,
  setWindowDocumentDirtyApplier,
  setWindowDocumentEdited,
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

  test("clearing policy state drops every document policy", () => {
    const handle = windowHandle({});
    setWindowHistory(handle, {
      canUndo: () => true,
      undo: () => {},
      canRedo: () => false,
      redo: () => {},
    });
    setWindowRevert(handle, { enabled: () => true });
    setWindowClosePrompt(handle, async () => true);
    setWindowDocumentEdited(handle, true);
    setWindowDocumentDirtyApplier(handle, async () => undefined);
    clearWindowPolicyState(handle);

    expect(getWindowHistory(handle)).toBeNull();
    expect(getWindowRevert(handle)).toBeNull();
    expect(getWindowClosePrompt(handle)).toBeNull();
    expect(isWindowDocumentEdited(handle)).toBe(false);
    expect(applyWindowDocumentDirty(handle)).toBeNull();
  });

  test("keeps document dirty bookkeeping off the renderer-owned window", async () => {
    const nativeWindow = {};
    const handle = windowHandle(nativeWindow);
    let applied = 0;

    setWindowDocumentEdited(handle, true);
    setWindowDocumentDirtyApplier(handle, async () => {
      applied++;
    });

    expect(isWindowDocumentEdited(handle)).toBe(true);
    await applyWindowDocumentDirty(handle);
    expect(applied).toBe(1);
    expect(nativeWindow).not.toHaveProperty("_documentEdited");
    expect(nativeWindow).not.toHaveProperty("_documentApplyDirty");
  });
});
