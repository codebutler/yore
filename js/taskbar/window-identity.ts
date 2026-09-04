import type { Window } from "../../sdk/gui/toolkit.ts";

export function taskButtonIdentity(win: Window): string {
  return String(win.id);
}

export function taskButtonControlId(win: Window): string {
  return `yore-task-button-${taskButtonIdentity(win)}`;
}
