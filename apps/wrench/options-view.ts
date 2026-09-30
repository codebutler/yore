// The Options dialog's body — widgets only. index.ts opens it in the
// toolkit dialog (`customDialog`) and stores what comes back.

import {
  Box,
  Button,
  Checkbox,
  FormRow,
  Input,
  Label,
  SectionHeader,
  foregroundColor as fg,
  type Widget,
} from "../../sdk/gui/toolkit.ts";
import { GRID_MAX, GRID_MIN, normalizeSettings, type WrenchSettings } from "./settings.ts";
import { formatShortcut } from "../../sdk/gui/shortcuts.ts";
import { SAVE_CHORD } from "../../sdk/wren/language/keys.ts";

export interface OptionsBody {
  readonly body: Widget;
  /** The settings as the dialog currently shows them. */
  value(): WrenchSettings;
}

export function optionsDialogBody(initial: WrenchSettings, onResetLayout: () => void): OptionsBody {
  let current = initial;
  const size = new Input({ bare: true })
    .type("number")
    .numericBounds({ min: GRID_MIN, max: GRID_MAX, step: 1 })
    .w(64)
    .value(String(initial.gridSize))
    .ariaLabel("Grid size");
  size.onInput((raw) => {
    current = normalizeSettings({ ...current, gridSize: raw.trim() === "" ? NaN : Number(raw) });
  });
  const show = new Checkbox("Show grid", initial.showGrid);
  show.onChange((checked) => {
    current = { ...current, showGrid: checked };
  });
  const snap = new Checkbox("Snap controls to grid", initial.snapToGrid);
  snap.onChange((checked) => {
    current = { ...current, snapToGrid: checked };
  });
  const startup = new Checkbox(
    "Show the New Project dialog at startup",
    initial.showNewProjectDialog,
  );
  startup.onChange((checked) => {
    current = { ...current, showNewProjectDialog: checked };
  });
  const formatOnSave = new Checkbox(
    `Format code on save (${formatShortcut(SAVE_CHORD)})`,
    initial.formatOnSave,
  );
  formatOnSave.onChange((checked) => {
    current = { ...current, formatOnSave: checked };
  });
  const head = (text: string) => new SectionHeader(text).divider().mT(4);
  const body = new Box()
    .flexCol()
    .gap(8)
    .minW(280)
    .children([
      head("Form grid"),
      new FormRow("Grid size", [size, new Label("pixels").foreground(fg(0.7))], {
        labelWidth: 80,
        labelAlign: "left",
        gap: 8,
        align: "center",
      }),
      show,
      snap,
      head("Editor"),
      formatOnSave,
      head("Startup"),
      startup,
      head("Docking"),
      new Box()
        .flexRow()
        .items("center")
        .gap(8)
        .children([
          new Button("Reset Layout").onClick(onResetLayout),
          new Label("Put the panels back where they started.").foreground(fg(0.7)).size(12),
        ]),
    ]);
  return { body, value: () => current };
}
