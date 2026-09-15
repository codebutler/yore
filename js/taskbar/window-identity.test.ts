import { expect, test } from "bun:test";
import { Window } from "../../sdk/gui/widgets/window.ts";
import { taskButtonControlId, taskButtonIdentity } from "./window-identity.ts";

test("a task button's control id is keyed on the window's frame identity", () => {
  const win = new Window({ frame: { name: "notes", label: "Notes", width: 640, height: 420 } });
  // The window-effects host resolves its minimize target by this exact id.
  expect(taskButtonControlId(win)).toBe(`yore-task-button-${win.frameId()}`);
  // Content id and frame id are distinct; keying on the content id is the bug.
  expect(String(win.frameId())).not.toBe(taskButtonIdentity(win));
});
