// Project Preferences tab. Valid edits are reported as they are made so the
// project store's normal autosave can persist them.
//
// General, App, Document and Scripting settings. The App tab's fields are
// stamped onto the app by Make App.

import {
  Box,
  FormRow,
  Input,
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
  Text,
} from "../../sdk/gui/toolkit.ts";
import {
  APP_KINDS,
  STARTUP_MAIN,
  appSpecProblem,
  hasMainRun,
  joinList,
  splitExts,
  splitList,
  type AppCreate,
  type AppEntry,
  type AppEvent,
  type AppVerb,
  type AppSpec,
  type DocumentSpec,
  type ProjectDoc,
  type ProjectInfo,
  EXPORT_FORMATS,
} from "../../sdk/wren/runtime/project-model.ts";
import {
  PARAM_TYPES,
  formatParams,
  parseParams,
  type AppParam,
} from "../../sdk/wren/runtime/params.ts";

export interface ProjectPropertiesBody {
  readonly body: Widget;
  /** The properties as the dialog currently shows them. */
  value(): ProjectInfo;
  /** Why the properties cannot be applied (an App field), or null. */
  readonly problem: ReadSignal<string | null>;
}

type PropertiesTab = "general" | "app" | "document" | "scripting";

/** A verb or event row being edited: its fields as typed, so a half-typed
 *  parameter list stays in its box until it reads. */
interface ScriptRow {
  name: string;
  description: string;
  params: string;
  returns: string;
}

/** One New ▸ row being edited: the row keeps its identity while its fields
 *  are typed into. */
interface CreateRow {
  label: string;
  type: string;
  defaultName: string;
}

interface EntryRow {
  id: string;
  label: string;
  kind: AppEntry["kind"];
  category: string;
  startup: string;
}

const NOTE_WIDTH = 560;
/** The App tab's height with one New ▸ row: the sheet's steady size. */
const PANES_HEIGHT = 400;

/** Name (Program.title; blank = the file's name), Description, the Startup
 *  Object (a form, or `Main.run()` when a module declares it), and the App
 *  tab. */
export function projectPropertiesBody(
  project: ProjectDoc,
  fileTitle: string,
  onChange?: (value: ProjectInfo) => void,
  onRunEntry?: (id: string | null) => void,
  formChoices?: ReadSignal<readonly { value: string; label: string }[]>,
): ProjectPropertiesBody {
  let current: ProjectInfo = project.project;
  const forms =
    formChoices ??
    signal(project.forms.map((form) => ({ value: form.id, label: form.doc.form.name })));
  let queued = false;
  const changed = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (problem.get() === null) onChange?.(current);
    });
  };
  const row = (label: string, control: Widget) =>
    new FormRow(label, control, { labelWidth: 110, labelAlign: "left", gap: 8, align: "center" });
  const note = (text: string) =>
    new Text(text).size(12).foreground(fg(0.6)).maxW(NOTE_WIDTH).preWrap();

  // ── General ──────────────────────────────────────────────────────────
  const name = new Input()
    .w(240)
    .value(current.name)
    .placeholder(fileTitle)
    .ariaLabel("Project name");
  name.onInput((raw) => {
    current = { ...current, name: raw.trim() };
    changed();
  });
  const description = new TextArea()
    .w(240)
    .h(64)
    .value(current.description)
    .ariaLabel("Project description");
  description.onInput((raw) => {
    current = { ...current, description: raw };
    changed();
  });
  const mainReady = hasMainRun(project);
  const startup = signal(current.startup);
  const choose = new Select()
    .bindEntries(
      computed(() => [
        ...forms.get(),
        // Offered once a module declares it, so it can never be a dead choice.
        ...(mainReady || current.startup === STARTUP_MAIN
          ? [{ value: STARTUP_MAIN, label: STARTUP_MAIN }]
          : []),
      ]),
    )
    .bindValue(startup)
    .w(240)
    .ariaLabel("Startup object")
    .onChange((value) => {
      startup.set(value);
      current = { ...current, startup: value };
      changed();
    });
  const checkTypes = new Checkbox(
    "Check types while running in Wrench",
    current.checkTypes === true,
  )
    .m(0)
    .onChange((on) => {
      current = { ...current, checkTypes: on };
      changed();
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
      checkTypes,
      note(
        "Each annotated parameter and result is tested as the program runs (as Contact, as List(of Item)): a value that does not fit stops it with a TypeError at that call. A made app never checks.",
      ),
    ]);

  // ── App ──────────────────────────────────────────────────────────────
  const app = signal<AppSpec>(current.app);
  const setApp = (change: Partial<AppSpec>) => {
    app.set({ ...app.get(), ...change });
    current = { ...current, app: app.get() };
    changed();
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

  // What it is to the desktop (G5): a game, wallpaper or screensaver shows
  // its startup form full-desktop once made.
  const kind = signal<string>(current.app.kind);
  const kindChoice = new Select()
    .entries([
      { value: "app", label: "App (in windows)" },
      { value: "terminal", label: "Terminal app" },
      { value: "game", label: "Game (the whole screen)" },
      { value: "wallpaper", label: "Wallpaper (behind the windows)" },
      { value: "saver", label: "Screensaver" },
    ])
    .bindValue(kind)
    .w(240)
    .ariaLabel("What it is to the desktop")
    .onChange((value) => {
      kind.set(value);
      setApp({ kind: APP_KINDS.find((k) => k === value) ?? "app" });
    });

  // A game on the desktop takes the pointer, or leaves it to the windows
  // beneath it and watches it with Screen.onPointer (B4).
  const pointer = signal<string>(current.app.pointer);
  const pointerChoice = new Select()
    .entries([
      { value: "own", label: "The game's (it is on top)" },
      { value: "desktop", label: "The desktop's (Screen.onPointer)" },
    ])
    .bindValue(pointer)
    .w(240)
    .ariaLabel("Who gets the pointer while the game plays")
    .onChange((value) => {
      pointer.set(value);
      setApp({ pointer: value === "desktop" ? "desktop" : "own" });
    });
  const isGame = computed(() => kind.get() === "game");

  const launch = signal<string>(current.app.launch);
  const launchChoice = new Select()
    .entries([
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

  const entryRows = signal<readonly EntryRow[]>(current.app.entries.map((entry) => ({ ...entry })));
  const syncEntries = () => setApp({ entries: entryRows.get().map((entry) => ({ ...entry })) });
  const entryInput = (
    entry: EntryRow,
    key: "id" | "label" | "category",
    label: string,
    width: number,
  ) =>
    new Input()
      .w(width)
      .value(entry[key])
      .ariaLabel(label)
      .onInput((value) => {
        entry[key] = value.trim();
        syncEntries();
      });
  const entryList = each(entryRows, (entry) => {
    const entryKind = signal(entry.kind);
    const entryStartup = signal(entry.startup);
    const desktop = computed(
      () =>
        entryKind.get() === "game" ||
        entryKind.get() === "wallpaper" ||
        entryKind.get() === "saver",
    );
    return new Box()
      .flexCol()
      .gap(5)
      .children([
        new Box()
          .flexRow()
          .gap(6)
          .children([
            entryInput(entry, "id", "Run target ID", 110),
            entryInput(entry, "label", "Run target label", 150),
            new Button()
              .look("ghost")
              .icon("close")
              .tooltip("Remove run target")
              .ariaLabel("Remove run target")
              .onClick(() => {
                entryRows.set(entryRows.get().filter((row) => row !== entry));
                syncEntries();
              }),
          ]),
        new Box()
          .flexRow()
          .gap(6)
          .children([
            new Select()
              .entries(APP_KINDS.map((value) => ({ value, label: value })))
              .bindValue(entryKind)
              .w(110)
              .ariaLabel("Run target type")
              .onChange((value) => {
                entry.kind = APP_KINDS.find((kind) => kind === value) ?? "app";
                entryKind.set(entry.kind);
                syncEntries();
              }),
            entryInput(entry, "category", "Run target category", 150),
            new Select()
              .bindEntries(forms)
              .bindValue(entryStartup)
              .w(150)
              .ariaLabel("Run target startup form")
              .onChange((value) => {
                entry.startup = value;
                entryStartup.set(value);
                syncEntries();
              }),
          ]),
        ...(onRunEntry
          ? [
              new Button()
                .alignSelf("start")
                .bindText(
                  computed(() => (desktop.get() ? "Preview on Desktop" : "Preview in Window")),
                )
                .onClick(() => onRunEntry(entry.id)),
            ]
          : []),
      ]);
  })
    .flexCol()
    .gap(10);
  const addEntry = new Button("Add Run Target").alignSelf("start").onClick(() => {
    const used = new Set(entryRows.get().map((entry) => entry.id));
    let number = 1;
    while (used.has(`target-${number}`)) number++;
    entryRows.set([
      ...entryRows.get(),
      {
        id: `target-${number}`,
        label: `Target ${number}`,
        kind: "game",
        category: "wallpaper",
        startup: current.startup,
      },
    ]);
    syncEntries();
  });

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
        new Button()
          .look("ghost")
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
  // ── Scripting: verbs other programs call, events it sends ────────────
  const verbRows = signal<readonly ScriptRow[]>(
    current.app.verbs.map((v) => ({
      name: v.name,
      description: v.description,
      params: formatParams(v.args),
      returns: v.returns,
    })),
  );
  const eventRows = signal<readonly ScriptRow[]>(
    current.app.events.map((e) => ({
      name: e.name,
      description: e.description,
      params: formatParams(e.payload),
      returns: "void",
    })),
  );
  const paramsProblem = signal<string | null>(null);
  const syncScripting = () => {
    let bad: string | null = null;
    const read = (row: ScriptRow): AppParam[] => {
      const parsed = parseParams(row.params);
      if (typeof parsed === "string") {
        bad ??= `${row.name || "A row"}: ${parsed}`;
        return [];
      }
      return parsed;
    };
    setApp({
      verbs: verbRows.get().map(
        (r): AppVerb => ({
          name: r.name,
          description: r.description,
          args: read(r),
          returns: r.returns as AppVerb["returns"],
        }),
      ),
      events: eventRows
        .get()
        .map((r): AppEvent => ({ name: r.name, description: r.description, payload: read(r) })),
    });
    paramsProblem.set(bad);
  };
  const scriptField = (
    r: ScriptRow,
    key: "name" | "description" | "params",
    width: number,
    label: string,
    hint: string,
  ) => {
    const input = new Input().w(width).value(r[key]).placeholder(hint).ariaLabel(label);
    input.onInput((raw) => {
      r[key] = key === "description" ? raw : raw.trim();
      syncScripting();
    });
    return input;
  };
  const removeRow = (list: typeof verbRows, r: ScriptRow) =>
    new Button()
      .look("ghost")
      .icon("close")
      .tooltip("Remove this row")
      .ariaLabel("Remove this row")
      .onClick(() => {
        list.set(list.get().filter((x) => x !== r));
        syncScripting();
      });
  const verbList = each(verbRows, (r) => {
    const returns = signal(r.returns);
    return new Box()
      .flexRow()
      .gap(6)
      .children([
        scriptField(r, "name", 90, "Verb name", "newNote"),
        scriptField(r, "params", 130, "Verb arguments", "text: string"),
        new Select()
          .entries([
            { value: "void", label: "returns nothing" },
            ...PARAM_TYPES.map((t) => ({ value: t, label: `returns ${t}` })),
          ])
          .bindValue(returns)
          .w(130)
          .ariaLabel("What the verb answers")
          .onChange((value) => {
            returns.set(value);
            r.returns = value;
            syncScripting();
          }),
        scriptField(r, "description", 150, "Verb description", "What it does"),
        removeRow(verbRows, r),
      ]);
  })
    .flexCol()
    .gap(4);
  const eventList = each(eventRows, (r) =>
    new Box()
      .flexRow()
      .gap(6)
      .children([
        scriptField(r, "name", 90, "Event name", "saved"),
        scriptField(r, "params", 130, "Event payload", "path: string"),
        scriptField(r, "description", 256, "Event description", "When it happens"),
        removeRow(eventRows, r),
      ]),
  )
    .flexCol()
    .gap(4);
  const addRow = (label: string, list: typeof verbRows) =>
    new Button(label).alignSelf("start").onClick(() => {
      list.set([...list.get(), { name: "", description: "", params: "", returns: "void" }]);
      syncScripting();
    });
  const block = (label: string, content: Widget) =>
    new FormRow(label, content, { labelWidth: 70, labelAlign: "left", gap: 8, align: "start" });

  const problem = computed(() => paramsProblem.get() ?? appSpecProblem(app.get()));
  const error = new Text("")
    .size(12)
    .foreground(dangerColor())
    .maxW(NOTE_WIDTH)
    .preWrap()
    .bindText(computed(() => problem.get() ?? ""))
    .bindVisible(computed(() => problem.get() !== null));
  const scriptingError = new Text("")
    .size(12)
    .foreground(dangerColor())
    .maxW(NOTE_WIDTH)
    .preWrap()
    .bindText(computed(() => problem.get() ?? ""))
    .bindVisible(computed(() => problem.get() !== null));
  const scriptingTab = new Box()
    .flexCol()
    .gap(10)
    .children([
      note(
        "Verbs are what other programs may ask the app: Apps.tell(app, verb, args) runs its class Verbs's static method of that name, with args a Map. Events are topics it sends with Bus.emit.",
      ),
      block(
        "Verbs",
        new Box()
          .flexCol()
          .gap(6)
          .children([verbList, addRow("Add Verb", verbRows)]),
      ),
      block(
        "Events",
        new Box()
          .flexCol()
          .gap(6)
          .children([eventList, addRow("Add Event", eventRows)]),
      ),
      scriptingError,
    ]);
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
      row("Type", kindChoice),
      note(
        "A terminal app runs in the calling terminal, or opens a new Terminal window from the desktop. Games, wallpapers and screensavers show their startup form on the desktop.",
      ),
      row("Pointer", pointerChoice).bindVisible(isGame),
      ...(onRunEntry
        ? [
            new Button("Preview on Desktop")
              .alignSelf("start")
              .bindVisible(
                computed(
                  () =>
                    entryRows.get().length === 0 &&
                    (kind.get() === "game" || kind.get() === "wallpaper" || kind.get() === "saver"),
                ),
              )
              .onClick(() => onRunEntry(null)),
          ]
        : []),
      row(
        "Run targets",
        new Box()
          .flexCol()
          .gap(6)
          .children([
            note(
              "Each target chooses a startup form and preview placement. Its category is saved for projects that register several built-in apps.",
            ),
            entryList,
            addEntry,
          ]),
      ),
      row("Launched again", launchChoice),
      row("Close to tray", toTray),
      error,
    ]);

  // ── Document (G7) ────────────────────────────────────────────────────
  // A document app: one window per file, each a copy of the document form,
  // with the desktop's drafts, Save…, recent files and close prompt.
  const docSpec = computed(() => app.get().document);
  const hasDoc = computed(() => docSpec.get() !== null);
  const setDoc = (change: Partial<DocumentSpec>) => {
    const doc = app.get().document;
    if (doc) setApp({ document: { ...doc, ...change } });
  };
  const docFormChoice = signal(current.app.document?.form ?? "");
  const docForm = new Select()
    .bindEntries(computed(() => [{ value: "", label: "None: not a document app" }, ...forms.get()]))
    .bindValue(docFormChoice)
    .w(240)
    .ariaLabel("Document form")
    .onChange((value) => {
      docFormChoice.set(value);
      if (!value) return setApp({ document: null });
      const doc = app.get().document;
      if (doc) return setDoc({ form: value });
      const title = current.name || fileTitle;
      setApp({
        document: {
          form: value,
          label: title,
          type:
            title
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "-")
              .replace(/^-+|-+$/g, "") || "doc",
          icon: "",
          content: "text",
          share: false,
          exports: [],
        },
      });
      docLabel.value(app.get().document?.label ?? "");
      docType.value(app.get().document?.type ?? "");
    });
  const docLabel = new Input()
    .w(240)
    .value(current.app.document?.label ?? "")
    .ariaLabel("Documents folder name")
    .bindEnabled(hasDoc);
  docLabel.onInput((raw) => setDoc({ label: raw.trim() }));
  const docType = new Input()
    .w(240)
    .value(current.app.document?.type ?? "")
    .placeholder("jot")
    .ariaLabel("Document file type")
    .bindEnabled(hasDoc);
  docType.onInput((raw) => setDoc({ type: raw.trim().toLowerCase() }));
  const docIcon = new Input()
    .w(240)
    .value(current.app.document?.icon ?? "")
    .placeholder("the app's")
    .ariaLabel("Document icon")
    .bindEnabled(hasDoc);
  docIcon.onInput((raw) => setDoc({ icon: raw.trim().replace(/^px-/, "") }));
  const docContent = signal<string>(current.app.document?.content ?? "text");
  const docContentChoice = new Select()
    .entries([
      { value: "text", label: "Text" },
      { value: "json", label: "A Map or List (saved as JSON)" },
    ])
    .bindValue(docContent)
    .w(240)
    .ariaLabel("Document content")
    .bindEnabled(hasDoc)
    .onChange((value) => {
      docContent.set(value);
      setDoc({ content: value === "json" ? "json" : "text" });
    });
  // The document menu's Export ▸ rows: the program's Exports.<format>(value)
  // answers each (a text document is its own text, Markdown and PDF).
  const EXPORT_LABELS: Record<(typeof EXPORT_FORMATS)[number], string> = {
    pdf: "PDF",
    md: "Markdown",
    txt: "Plain Text",
    html: "Web Page",
    csv: "CSV",
    svg: "SVG",
  };
  const docExports = new Box()
    .flexRow()
    .wrap()
    .gap(12)
    .maxW(NOTE_WIDTH)
    .children(
      EXPORT_FORMATS.map((format) =>
        new Checkbox(EXPORT_LABELS[format], current.app.document?.exports.includes(format) ?? false)
          .m(0)
          .bindEnabled(hasDoc)
          .onChange((on) => {
            const was = app.get().document?.exports ?? [];
            const next = on ? [...was, format] : was.filter((f) => f !== format);
            setDoc({ exports: EXPORT_FORMATS.filter((f) => next.includes(f)) });
          }),
      ),
    );
  // The document menu's YoreLink… row: a document shared live (G7.3).
  const docShare = new Checkbox(
    "Share documents live: YoreLink… in the title menu, and this.document.share()",
    current.app.document?.share ?? false,
  )
    .m(0)
    .bindEnabled(hasDoc)
    .onChange((on) => setDoc({ share: on }));
  const documentTab = new Box()
    .flexCol()
    .gap(10)
    .children([
      note(
        "A document app opens one window per file, each a copy of its document form. The desktop gives it drafts, Save…, rename, recent files and the close prompt. The form reads its file as this.document.",
      ),
      row("Document form", docForm),
      row("Folder name", docLabel),
      note(
        "New files are drafts in Library/<name>/Drafts until Save… keeps them in Documents/<name>.",
      ),
      row("File type", docType),
      row("File icon", docIcon),
      row("Content", docContentChoice),
      note(
        "this.document.value is the file's text, or a Map or List; this.document.set(value, label) replaces it as one Undo step and saves it.",
      ),
      row("Export", docExports),
      row("YoreLink", docShare),
      note(
        "Each format is a row of the document menu's Export. A class Exports answers it: static html(value) returns the file's text. A text document is its own plain text, Markdown and PDF.",
      ),
      note(
        "A shared document's invite opens with the app's URL scheme (App ▸ Scheme). Everyone who opens it gets a window of the document form; theirs is read only until you are connected.",
      ),
      new Text("")
        .size(12)
        .foreground(dangerColor())
        .maxW(NOTE_WIDTH)
        .preWrap()
        .bindText(computed(() => problem.get() ?? "")),
    ]);

  const tab = signal<PropertiesTab>("general");
  const tabs = new TabbedPane<PropertiesTab>(
    [
      { value: "general", label: "General" },
      { value: "app", label: "App" },
      { value: "document", label: "Document" },
      { value: "scripting", label: "Scripting" },
    ],
    { variant: "connected" },
  )
    .bindValue(tab)
    .onChange((value) => tab.set(value))
    .pane("general", general)
    .pane("app", appTab)
    .pane("document", documentTab)
    .pane("scripting", scriptingTab);
  // Keep a steady page height when switching tabs, with scrolling for the
  // longer settings pages. TabbedPane contributes this size to the dialog.
  tabs.panes.p(10).flexNone().h(PANES_HEIGHT).scrollY();
  const body = new Box().flexCol().minW(0).children([tabs]);
  return { body, value: () => current, problem };
}
