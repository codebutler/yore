import { afterEach, describe, expect, test } from "bun:test";
import { Window } from "../../../gui/toolkit.ts";
import { windowSystem } from "../../../gui/internal/window-system.ts";
import { recordingWindowEnvironment } from "../../../gui/test-environment.ts";
import { bindMobileHost } from "../../../platform/mobile.ts";
import { resolveDialogMountPresentation, sheetIsReachableOn } from "./sheet-reachability.ts";

describe("sheet reachability", () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  function mountWindow(): Window {
    const host = recordingWindowEnvironment(1024, 720);
    const win = new Window().title("Owner");
    const root = host.environment.mount(win);
    host.scheduler.flush();
    windowSystem(win).applyFrameState({ visible: true });
    cleanups.push(() => {
      win.dispose();
      root.dispose();
    });
    return win;
  }

  test("reachable mounted visible window accepts a sheet", () => {
    const win = mountWindow();
    expect(sheetIsReachableOn(win)).toBe(true);
    expect(resolveDialogMountPresentation({ sheet: true, owner: win })).toEqual({ sheet: win });
  });

  test("unmounted window degrades to modal", () => {
    const win = new Window().title("Unmounted");
    expect(sheetIsReachableOn(win)).toBe(false);
    expect(resolveDialogMountPresentation({ sheet: true, owner: win })).toEqual({ modal: true });
  });

  test("minimized window degrades to modal", () => {
    const win = mountWindow();
    windowSystem(win).applyFrameState({ minimized: true });
    expect(sheetIsReachableOn(win)).toBe(false);
    expect(resolveDialogMountPresentation({ sheet: true, owner: win })).toEqual({ modal: true });
  });

  test("hidden window degrades to modal", () => {
    const win = mountWindow();
    windowSystem(win).applyFrameState({ visible: false });
    expect(sheetIsReachableOn(win)).toBe(false);
    expect(resolveDialogMountPresentation({ sheet: true, owner: win })).toEqual({ modal: true });
  });

  test("window on another workspace degrades to modal", () => {
    const win = mountWindow();
    windowSystem(win).applyFrameState({ offDesktop: true });
    expect(sheetIsReachableOn(win)).toBe(false);
    expect(resolveDialogMountPresentation({ sheet: true, owner: win })).toEqual({ modal: true });
  });

  test("closed window degrades to modal", () => {
    const win = mountWindow();
    windowSystem(win).applyFrameState({ closed: true });
    expect(sheetIsReachableOn(win)).toBe(false);
    expect(resolveDialogMountPresentation({ sheet: true, owner: win })).toEqual({ modal: true });
  });

  test("mobile layout degrades sheets to modal", () => {
    const win = mountWindow();
    cleanups.push(
      bindMobileHost({
        initializeShell: () => true,
        coarsePointer: () => true,
      }),
    );
    expect(sheetIsReachableOn(win)).toBe(false);
    expect(resolveDialogMountPresentation({ sheet: true, owner: win })).toEqual({ modal: true });
  });

  test("plain window request returns empty presentation options", () => {
    const win = mountWindow();
    expect(resolveDialogMountPresentation({ owner: win })).toEqual({});
    expect(resolveDialogMountPresentation({ modal: true })).toEqual({ modal: true });
    expect(resolveDialogMountPresentation({ sheet: true, owner: null })).toEqual({ modal: true });
  });
});
