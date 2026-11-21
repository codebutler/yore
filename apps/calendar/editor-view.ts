// Calendar event-editor view — a scrollable toolkit form over the
// Delete · Cancel · Save action row.

import {
  Box,
  Button,
  Spacer,
  Text,
  accentColor as accent,
  foregroundColor as fg,
  dangerColor as danger,
  windowColor as bgWindow,
  type Window,
  type Widget,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type MountedView } from "../../sdk/gui/view.ts";

export interface CalendarEditorViewOpts {
  form: Widget;
  isNew: boolean;
  attendeeCopy?: boolean;
  readOnly?: { name: string; host: string; fetchedAt: number };
  conflict?: boolean;
  onChoose?: () => unknown;
  onRsvp?: (status: "accepted" | "declined") => unknown;
  onSave: () => unknown;
  onCancel: () => unknown;
  onDelete: () => unknown;
}

export type CalendarEditorViewHandle = MountedView<CalendarEditorViewControls>;

interface CalendarEditorViewControls {
  root: Window;
  setDeleteEnabled: (on: boolean) => void;
}

function calendarEditorView(
  window: Window,
  opts: CalendarEditorViewOpts,
): CalendarEditorViewControls {
  const formHost = new Box().flexCol().grow().minH(0).minW(0).scroll();
  if (opts.readOnly)
    formHost.child(
      new Text(
        `From ${opts.readOnly.name}, published by ${opts.readOnly.host} · as of ${new Date(opts.readOnly.fetchedAt).toLocaleString()}`,
      )
        .size(12)
        .p(8)
        .background(accent(0.12)),
    );
  if (opts.conflict)
    formHost.child(
      new Box()
        .flexRow()
        .items("center")
        .gap(6)
        .p(8)
        .background(accent(0.12))
        .children([
          new Button("Changed on two desktops — Choose…").onClick(() => opts.onChoose?.()),
        ]),
    );
  formHost.child(opts.form);

  const deleteBtn = new Button("Delete")
    .foreground(danger())
    .enabled(!opts.isNew && !opts.attendeeCopy && !opts.readOnly)
    .onClick(() => opts.onDelete());
  const cancelBtn = new Button("Cancel").onClick(() => opts.onCancel());
  const saveBtn = new Button("Save").onClick(() => opts.onSave());
  const rsvp = opts.attendeeCopy
    ? new Box()
        .flexRow()
        .gap(4)
        .children([
          new Button("Accept").onClick(() => opts.onRsvp?.("accepted")),
          new Button("Decline").onClick(() => opts.onRsvp?.("declined")),
        ])
    : new Box();
  const actions = new Box()
    .flexRow()
    .items("center")
    .gap(4)
    .p(8)
    .borderTop(accent(0.3))
    .children(
      opts.readOnly
        ? [new Spacer(), new Button("Close").onClick(() => opts.onCancel())]
        : [deleteBtn, rsvp, new Spacer(), cancelBtn, saveBtn],
    );

  // Escape closes the editor without saving (matches the classic key handler).
  window.onKey((k) => {
    if (k.key === "Escape") {
      opts.onCancel();
      k.consume();
      return;
    }
  });

  const root = window;
  root.flexCol().fill().background(bgWindow()).foreground(fg()).children([formHost, actions]);

  return {
    root,
    setDeleteEnabled: (on) => void deleteBtn.enabled(on),
  };
}

export function buildCalendarEditorView(
  window: Window,
  opts: CalendarEditorViewOpts,
): CalendarEditorViewHandle {
  return mountView(window, () => calendarEditorView(window, opts));
}
