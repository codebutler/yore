// The Project Properties dialog's body — widgets only. index.ts opens it in
// the toolkit dialog (`customDialog`) on the IDE window and applies what
// comes back through the project store.

import {
  Box,
  FormRow,
  Input,
  Label,
  Select,
  TextArea,
  foregroundColor as fg,
  signal,
  type Widget,
} from "../../sdk/gui/toolkit.ts";
import {
  STARTUP_MAIN,
  hasMainRun,
  type ProjectDoc,
  type ProjectInfo,
} from "../../sdk/wren/runtime/project-model.ts";

export interface ProjectPropertiesBody {
  readonly body: Widget;
  /** The properties as the dialog currently shows them. */
  value(): ProjectInfo;
}

/** Name (Program.title; blank = the file's name), Description, and the
 *  Startup Object: a form, or `Main.run()` when a module declares it. */
export function projectPropertiesBody(
  project: ProjectDoc,
  fileTitle: string,
): ProjectPropertiesBody {
  let current: ProjectInfo = project.project;
  const name = new Input()
    .w(240)
    .value(current.name)
    .placeholder(fileTitle)
    .ariaLabel("Project name");
  name.onInput((raw) => {
    current = { ...current, name: raw.trim() };
  });
  const description = new TextArea()
    .w(240)
    .h(64)
    .value(current.description)
    .ariaLabel("Project description");
  description.onInput((raw) => {
    current = { ...current, description: raw };
  });
  const mainReady = hasMainRun(project);
  const startup = signal(current.startup);
  const choose = new Select()
    .options([
      ...project.forms.map((f) => ({ value: f.id, label: f.doc.form.name })),
      // Offered once a module declares it, so it can never be a dead choice.
      ...(mainReady || current.startup === STARTUP_MAIN
        ? [{ value: STARTUP_MAIN, label: STARTUP_MAIN }]
        : []),
    ])
    .bindValue(startup)
    .w(240)
    .ariaLabel("Startup object")
    .onChange((value) => {
      startup.set(value);
      current = { ...current, startup: value };
    });
  const row = (label: string, control: Widget) =>
    new FormRow(label, control, { labelWidth: 110, labelAlign: "left", gap: 8, align: "center" });
  const body = new Box()
    .flexCol()
    .gap(10)
    .minW(380)
    .children([
      row("Project Name", name),
      row("Description", description),
      row("Startup Object", choose),
      new Label(
        mainReady
          ? "Main.run() starts the program from a module; it shows a form, or builds its windows in code."
          : "To start from code instead of a form, add a module that declares class Main with static run().",
      )
        .size(12)
        .color(fg(0.6))
        .maxW(380)
        .preWrap(),
    ]);
  return { body, value: () => current };
}
