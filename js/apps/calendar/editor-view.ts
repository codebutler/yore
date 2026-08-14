// Calendar event-editor view — the toolkit chrome for ONE editor window: a
// scrollable form host (filled by the calendar-editor-window.ts driver — the
// whole event form is irreducibly-DOM: date/time/checkbox/radio/custom-select/
// chips widgets the toolkit doesn't model) over an actions row (Delete · Cancel
// · Save). All collect/save/delete/invite logic lives in index.ts. Zero app CSS.

import {
  Window,
  Box,
  Button,
  Spacer,
  accent,
  fg,
  danger,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import type { Host } from "../../../sdk/platform/dom.ts";

export interface CalendarEditorViewOpts {
  isNew: boolean;
  onSave: () => void;
  onCancel: () => void;
  onDelete: () => void;
}

export interface CalendarEditorViewHandle {
  root: Window;
  /** Hand the scrollable form host to the driver. */
  withFormHost: (fn: (el: Host) => void) => void;
  setDeleteEnabled: (on: boolean) => void;
}

export function buildCalendarEditorView(
  chrome: WindowChrome,
  opts: CalendarEditorViewOpts,
): CalendarEditorViewHandle {
  const formHost = new Box().flexCol().grow().minH(0).minW(0).scroll();

  const deleteBtn = new Button("Delete")
    .color(danger())
    .disabled(opts.isNew)
    .onClick(() => opts.onDelete());
  const cancelBtn = new Button("Cancel").onClick(() => opts.onCancel());
  const saveBtn = new Button("Save").onClick(() => opts.onSave());
  const actions = new Box()
    .flexRow()
    .items("center")
    .gap(4)
    .p(8)
    .borderTop(accent(0.3))
    .children([deleteBtn, new Spacer(), cancelBtn, saveBtn]);

  // Escape closes the editor without saving (matches the classic key handler).
  chrome.onKey((k) => {
    if (k.key === "Escape") {
      opts.onCancel();
      return true;
    }
    return false;
  });

  const root = new Window(chrome)
    .flexCol()
    .fill()
    .bg("var(--bg-window)")
    .color(fg())
    .children([formHost, actions]);

  return {
    root,
    withFormHost: (fn) => formHost.hostEl(fn),
    setDeleteEnabled: (on) => void deleteBtn.disabled(!on),
  };
}
