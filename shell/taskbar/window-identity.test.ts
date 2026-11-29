import { expect, test } from "bun:test";
import { Window } from "../../sdk/gui/toolkit.ts";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { isTaskbarLead, taskButtonControlId, taskButtonIdentity } from "./window-identity.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";

test("a task button's control id is keyed on the window's frame identity", () => {
  const win = new Window({ frame: { name: "notes", label: "Notes", width: 640, height: 420 } });
  // The window-effects host resolves its minimize target by this exact id.
  expect(taskButtonControlId(win)).toBe(`yore-task-button-${String(windowSystem(win).frameId())}`);
  // Content id and frame id are distinct; keying on the content id is the bug.
  expect(String(windowSystem(win).frameId())).not.toBe(taskButtonIdentity(win));
});

function mountWin(frame: NonNullable<ConstructorParameters<typeof Window>[0]>["frame"]) {
  const win = new Window({ frame });
  const mounted = win.mount(new RecordingRenderer(), "desktop");
  return {
    win,
    dispose: () => {
      mounted.dispose();
    },
  };
}

test("ordinary windows stay on the taskbar and mobile switcher", () => {
  const { win, dispose } = mountWin({ name: "Calc", label: "Calc" });
  expect(windowSystem(win).showsInTaskbar()).toBe(true);
  expect(isTaskbarLead(win)).toBe(true);
  dispose();
});

test("pinned stickies stay off the taskbar and mobile switcher", () => {
  const { win, dispose } = mountWin({
    name: "sticky:1",
    label: "Welcome",
    sticky: true,
    noTaskButton: true,
  });
  expect(windowSystem(win).showsInTaskbar()).toBe(false);
  expect(isTaskbarLead(win)).toBe(false);
  dispose();
});

test("utility windows with no task button stay off the list", () => {
  const { win, dispose } = mountWin({ name: "Properties", noTaskButton: true });
  expect(windowSystem(win).showsInTaskbar()).toBe(false);
  expect(isTaskbarLead(win)).toBe(false);
  dispose();
});

test("closed windows leave the list", () => {
  const { win, dispose } = mountWin({ name: "Calc" });
  windowSystem(win).applyFrameState({ closed: true });
  expect(isTaskbarLead(win)).toBe(false);
  dispose();
});

test("off-desktop windows leave the list", () => {
  const { win, dispose } = mountWin({ name: "Calc" });
  windowSystem(win).applyFrameState({ offDesktop: true });
  expect(isTaskbarLead(win)).toBe(false);
  dispose();
});
