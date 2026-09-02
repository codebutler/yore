// Calendar event-editor view — a scrollable toolkit form over the
// Delete · Cancel · Save action row.

import {
  RWindow as Window,
  RBox as Box,
  Button,
  Spacer,
  accentColor as accent,
  foregroundColor as fg,
  dangerColor as danger,
  windowColor as bgWindow,
  type WindowChrome,
  type RWidget as Widget,
} from "../../../sdk/gui/toolkit.ts";
import { mountView } from "../../../sdk/gui/view.ts";

export interface CalendarEditorViewOpts {
  form: Widget;
  isNew: boolean;
  onSave: () => void;
  onCancel: () => void;
  onDelete: () => void;
}

export interface CalendarEditorViewHandle {
  root: Window;
  dispose(): void;
  setDeleteEnabled: (on: boolean) => void;
}

function calendarEditorView(
  chrome: WindowChrome,
  opts: CalendarEditorViewOpts,
): Omit<CalendarEditorViewHandle, "dispose"> {
  const formHost = new Box().flexCol().grow().minH(0).minW(0).scroll().child(opts.form);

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
    .bg(bgWindow())
    .color(fg())
    .children([formHost, actions]);

  return {
    root,
    setDeleteEnabled: (on) => void deleteBtn.disabled(!on),
  };
}

export function buildCalendarEditorView(
  chrome: WindowChrome,
  opts: CalendarEditorViewOpts,
): CalendarEditorViewHandle {
  return mountView(chrome, () => calendarEditorView(chrome, opts));
}
