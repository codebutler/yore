import { fixturePromise } from "../../../std/testing/promise.ts";
import { describe, expect, test } from "bun:test";
import { Window } from "../../../gui/toolkit.ts";
import {
  applyWindowDocumentDirty,
  clearWindowPolicyState,
  getWindowCloseAction,
  getWindowClosePrompt,
  getWindowHistory,
  getWindowRevert,
  isWindowDocumentEdited,
  setWindowClosePrompt,
  setWindowCloseAction,
  setWindowDocumentDirtyApplier,
  setWindowDocumentEdited,
  setWindowHistory,
  setWindowRevert,
} from "./window-policy-state.ts";

describe("window policy state", () => {
  test("stores document policies by semantic window identity", () => {
    const window = new Window({ frame: { name: "document" } });
    const history = {
      canUndo: () => true,
      undo: () => {},
      canRedo: () => false,
      redo: () => {},
    };
    const revert = { enabled: () => true };
    const prompt = () => fixturePromise(() => true);

    setWindowHistory(window, history);
    setWindowRevert(window, revert);
    setWindowClosePrompt(window, prompt);

    expect(getWindowHistory(window)).toBe(history);
    expect(getWindowRevert(window)).toBe(revert);
    expect(getWindowClosePrompt(window)).toBe(prompt);
  });

  test("clearing policy state drops every document policy", () => {
    const window = new Window({ frame: { name: "document" } });
    setWindowHistory(window, {
      canUndo: () => true,
      undo: () => {},
      canRedo: () => false,
      redo: () => {},
    });
    setWindowRevert(window, { enabled: () => true });
    setWindowClosePrompt(window, () => fixturePromise(() => true));
    setWindowCloseAction(window, () => {});
    setWindowDocumentEdited(window, true);
    setWindowDocumentDirtyApplier(window, () => fixturePromise(() => undefined));
    clearWindowPolicyState(window);

    expect(getWindowHistory(window)).toBeNull();
    expect(getWindowRevert(window)).toBeNull();
    expect(getWindowClosePrompt(window)).toBeNull();
    expect(getWindowCloseAction(window)).toBeNull();
    expect(isWindowDocumentEdited(window)).toBe(false);
    expect(applyWindowDocumentDirty(window)).toBeNull();
  });

  test("keeps document dirty bookkeeping off the renderer-owned window", async () => {
    const window = new Window({ frame: { name: "document" } });
    let applied = 0;

    setWindowDocumentEdited(window, true);
    setWindowDocumentDirtyApplier(window, () => {
      return fixturePromise(() => {
        applied++;
      });
    });

    expect(isWindowDocumentEdited(window)).toBe(true);
    await applyWindowDocumentDirty(window);
    expect(applied).toBe(1);
    expect(window).not.toHaveProperty("_documentEdited");
    expect(window).not.toHaveProperty("_documentApplyDirty");
  });
});
