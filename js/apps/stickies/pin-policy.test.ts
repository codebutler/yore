import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Window } from "../../../sdk/gui/toolkit.ts";
import { RecordingRenderer } from "../../../sdk/gui/widget-kernel.ts";
import { isTaskbarLead } from "../../taskbar/window-identity.ts";
import { stickyPinFlags } from "./pin-policy.ts";

test("stickyPinFlags pairs pin state with task-button visibility", () => {
  expect(stickyPinFlags(true)).toEqual({ pinned: true, taskButtonHidden: true });
  expect(stickyPinFlags(false)).toEqual({ pinned: false, taskButtonHidden: false });
});

test("unpinning a mounted sticky restores taskbar and switcher membership", () => {
  const win = new Window({
    frame: { name: "sticky:1", label: "Welcome", sticky: true, noTaskButton: true },
  });
  const mounted = win.mount(new RecordingRenderer(), "desktop");
  expect(win.showsInTaskbar()).toBe(false);
  expect(isTaskbarLead(win)).toBe(false);

  win.applyFrameState(stickyPinFlags(false));
  expect(win.isPinned()).toBe(false);
  expect(win.showsInTaskbar()).toBe(true);
  expect(isTaskbarLead(win)).toBe(true);

  win.applyFrameState(stickyPinFlags(true));
  expect(win.isPinned()).toBe(true);
  expect(win.showsInTaskbar()).toBe(false);
  expect(isTaskbarLead(win)).toBe(false);
  mounted.dispose();
});

test("applyPinned applies stickyPinFlags so the live pin path cannot drift", () => {
  const src = readFileSync(new URL("./stickies-window.ts", import.meta.url), "utf8");
  expect(src).toContain("stickyPinFlags(pinned)");
});
