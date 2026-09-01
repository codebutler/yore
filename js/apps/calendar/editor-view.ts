// Calendar event-editor view — a scrollable toolkit form over the
// Delete · Cancel · Save action row.

import {
  Window,
  Box,
  Button,
  Spacer,
  accent,
  fg,
  rDanger,
  type WindowChrome,
  type Widget,
} from "../../../sdk/gui/toolkit.ts";

export interface CalendarEditorViewOpts {
  form: Widget;
  isNew: boolean;
  onSave: () => void;
  onCancel: () => void;
  onDelete: () => void;
}

export interface CalendarEditorViewHandle {
  root: Window;
  setDeleteEnabled: (on: boolean) => void;
}

export function buildCalendarEditorView(
  chrome: WindowChrome,
  opts: CalendarEditorViewOpts,
): CalendarEditorViewHandle {
  const formHost = new Box().flexCol().grow().minH(0).minW(0).scroll().child(opts.form);

  const deleteBtn = new Button("Delete")
    .color(rDanger())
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
    setDeleteEnabled: (on) => void deleteBtn.disabled(!on),
  };
}
