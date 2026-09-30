// The Project Properties dialog's body — widgets only. index.ts opens it in
// the toolkit dialog (`customDialog`) on the IDE window and applies what
// comes back through the project store.
//
// Two tabs: General (name, description, the startup object) and App (G3:
// what a made app is to the system — the files it opens, its URL scheme,
// its New ▸ rows and the disc packages it needs). The App tab's fields are
// stamped onto the app by Make App.

import {
  Box,
  FormRow,
  GhostButton,
  Input,
  Label,
  Select,
  TabbedPane,
  TextArea,
  Button,
  Checkbox,
  computed,
  dangerColor,
  each,
  foregroundColor as fg,
  signal,
  type ReadSignal,
  type Widget,
} from "../../sdk/gui/toolkit.ts";
import {
  STARTUP_MAIN,
  appSpecProblem,
  hasMainRun,
  joinList,
  splitExts,
  splitList,
  type AppCreate,
  type AppSpec,
  type ProjectDoc,
  type ProjectInfo,
} from "../../sdk/wren/runtime/project-model.ts";

export interface ProjectPropertiesBody {
  readonly body: Widget;
  /** The properties as the dialog currently shows them. */
  value(): ProjectInfo;
  /** Why the properties cannot be applied (an App field), or null. */
  readonly problem: ReadSignal<string | null>;
}

type PropertiesTab = "general" | "app";

/** One New ▸ row being edited: the row keeps its identity while its fields
 *  are typed into. */
interface CreateRow {
  label: string;
  type: string;
  defaultName: string;
}

const NOTE_WIDTH = 420;
/** The App tab's height with one New ▸ row: the sheet's steady size. */
const PANES_HEIGHT = 400;

/** Name (Program.title; blank = the file's name), Description, the Startup
 *  Object (a form, or `Main.run()` when a module declares it), and the App
 *  tab. */
export function projectPropertiesBody(
  project: ProjectDoc,
  fileTitle: string,
): ProjectPropertiesBody {
  let current: ProjectInfo = project.project;
  const row = (label: string, control: Widget) =>
    new FormRow(label, control, { labelWidth: 110, labelAlign: "left", gap: 8, align: "center" });
  const note = (text: string) => new Label(text).size(12).color(fg(0.6)).maxW(NOTE_WIDTH).preWrap();

  // ── General ──────────────────────────────────────────────────────────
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
  const general = new Box()
    .flexCol()
    .gap(10)
    .children([
      row("Project Name", name),
      row("Description", description),
      row("Startup Object", choose),
      note(
        mainReady
          ? "Main.run() starts the program from a module; it shows a form, or builds its windows in code."
          : "To start from code instead of a form, add a module that declares class Main with static run().",
      ),
    ]);

  // ── App ──────────────────────────────────────────────────────────────
  const app = signal<AppSpec>(current.app);
  const setApp = (change: Partial<AppSpec>) => {
    app.set({ ...app.get(), ...change });
    current = { ...current, app: app.get() };
  };
  const scheme = new Input()
    .w(240)
    .value(current.app.scheme)
    .placeholder("none")
    .ariaLabel("URL scheme");
  scheme.onInput((raw) => setApp({ scheme: raw.trim().toLowerCase() }));
  const opens = new Input()
    .w(240)
    .value(joinList(current.app.opens))
    .placeholder("note, sticky")
    .ariaLabel("File types it opens");
  opens.onInput((raw) => setApp({ opens: splitList(raw) }));
  const exts = new Input()
    .w(240)
    .value(joinList(current.app.openExts))
    .placeholder("txt, md")
    .ariaLabel("File extensions it opens");
  exts.onInput((raw) => setApp({ openExts: splitExts(raw) }));
  const packages = new Input()
    .w(240)
    .value(joinList(current.app.packages))
    .placeholder("none")
    .ariaLabel("Disc packages it needs");
  packages.onInput((raw) => setApp({ packages: splitList(raw) }));

  const launch = signal<string>(current.app.launch);
  const launchChoice = new Select()
    .options([
      { value: "raise", label: "Bring its windows forward" },
      { value: "new-window", label: "Open a new window" },
    ])
    .bindValue(launch)
    .w(240)
    .ariaLabel("Launching it while it runs")
    .onChange((value) => {
      launch.set(value);
      setApp({ launch: value === "new-window" ? "new-window" : "raise" });
    });
  const toTray = new Checkbox(
    "Closing a window keeps it running while its tray icon is up",
    current.app.closeToTray,
  )
    .m(0)
    .onChange((on) => setApp({ closeToTray: on }));

  const rows = signal<readonly CreateRow[]>(current.app.creates.map((c) => ({ ...c })));
  const syncCreates = () =>
    setApp({
      creates: rows.get().map((r): AppCreate => ({ ...r })),
    });
  const field = (
    r: CreateRow,
    key: keyof CreateRow,
    width: number,
    label: string,
    hint: string,
  ) => {
    const input = new Input().w(width).value(r[key]).placeholder(hint).ariaLabel(label);
    input.onInput((raw) => {
      r[key] = raw.trim();
      syncCreates();
    });
    return input;
  };
  const createList = each(rows, (r) =>
    new Box()
      .flexRow()
      .gap(6)
      .children([
        field(r, "label", 120, "New menu label", "Sticky Note"),
        field(r, "type", 80, "File type", "note"),
        field(r, "defaultName", 120, "New file name", "Untitled note"),
        new GhostButton()
          .icon("close")
          .tooltip("Remove this row")
          .ariaLabel("Remove this row")
          .onClick(() => {
            rows.set(rows.get().filter((x) => x !== r));
            syncCreates();
          }),
      ]),
  )
    .flexCol()
    .gap(4);
  const addCreate = new Button("Add Row").alignSelf("start").onClick(() => {
    const type = app.get().opens[0] ?? "";
    rows.set([...rows.get(), { label: "", type, defaultName: "" }]);
    syncCreates();
  });
  const problem = computed(() => appSpecProblem(app.get()));
  const error = new Label("")
    .size(12)
    .color(dangerColor())
    .maxW(NOTE_WIDTH)
    .preWrap()
    .bindText(computed(() => problem.get() ?? ""))
    .bindVisible(computed(() => problem.get() !== null));
  const appTab = new Box()
    .flexCol()
    .gap(10)
    .children([
      note(
        "What the app does for the desktop once Make App has made it. Its program hears each one through Program.onOpen and Program.onUrl.",
      ),
      row("Opens types", opens),
      row("Opens files", exts),
      row("URL scheme", scheme),
      note("A URL like scheme:new reaches the app's Program.onUrl; with no scheme, none does."),
      new FormRow("New menu", new Box().flexCol().gap(6).children([createList, addCreate]), {
        labelWidth: 110,
        labelAlign: "left",
        gap: 8,
        align: "start",
      }),
      row("Disc packages", packages),
      row("Launched again", launchChoice),
      row("Close to tray", toTray),
      error,
    ]);

  const tab = signal<PropertiesTab>("general");
  const tabs = new TabbedPane<PropertiesTab>(
    [
      { value: "general", label: "General" },
      { value: "app", label: "App" },
    ],
    { variant: "connected" },
  )
    .bindValue(tab)
    .onChange((value) => tab.set(value))
    .pane("general", general)
    .pane("app", appTab);
  // A dialog body has no height of its own to grow into: the panes take
  // their content's, at least the taller (App) tab's, so switching tabs
  // does not resize the sheet.
  tabs.panes.p(10).flexNone().minH(PANES_HEIGHT);
  const body = new Box().flexCol().minW(460).children([tabs, tabs.panes]);
  return { body, value: () => current, problem };
}
