import { expect, test } from "bun:test";
import { Window } from "../../../sdk/gui/toolkit.ts";
import { RecordingRenderer } from "../../../sdk/gui/widget-kernel.ts";
import { isTaskbarLead } from "../../../shell/taskbar/window-identity.ts";
import { applyStickyPin, stickyPinFlags } from "./pin-policy.ts";

test("stickyPinFlags pairs pin state with task-button visibility", () => {
  expect(stickyPinFlags(true)).toEqual({ pinned: true, taskButtonHidden: true });
  expect(stickyPinFlags(false)).toEqual({ pinned: false, taskButtonHidden: false });
});

test("applyStickyPin restores taskbar and switcher membership when unpinning", () => {
  const win = new Window({
    frame: { name: "sticky:1", label: "Welcome", sticky: true, noTaskButton: true },
  });
  const mounted = win.mount(new RecordingRenderer(), "desktop");
  expect(win.showsInTaskbar()).toBe(false);
  expect(isTaskbarLead(win)).toBe(false);

  applyStickyPin(win, false);
  expect(win.isPinned()).toBe(false);
  expect(win.showsInTaskbar()).toBe(true);
  expect(isTaskbarLead(win)).toBe(true);

  applyStickyPin(win, true);
  expect(win.isPinned()).toBe(true);
  expect(win.showsInTaskbar()).toBe(false);
  expect(isTaskbarLead(win)).toBe(false);
  mounted.dispose();
});
