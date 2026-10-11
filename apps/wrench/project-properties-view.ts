// Project Preferences tab. Valid edits are reported as they are made so the
// project store's normal autosave can persist them.
//
// General, Run Targets, Manifest, Document and Scripting settings. Make App
// stamps the manifest and selected run target onto the app.

import {
  Box,
  FormRow,
  Input,
  Select,
  TabbedPane,
  TextArea,
  Button,
  Checkbox,
  DataTable,
  Toolbar,
  computed,
  dangerColor,
  each,
  foregroundColor as fg,
  signal,
  transparentColor,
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

type PropertiesTab = "general" | "run-targets" | "manifest" | "document" | "scripting";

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
  rowKey: string;
  id: string;
  label: string;
  kind: AppEntry["kind"];
  category: string;
  startup: string;
}

const NOTE_WIDTH = 560;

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
  const startupChoices = computed(() => [
    ...forms.get(),
    ...(mainReady || current.startup === STARTUP_MAIN
      ? [{ value: STARTUP_MAIN, label: STARTUP_MAIN }]
      : []),
  ]);
  const choose = new Select()
    .bindEntries(startupChoices)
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

  // ── Run targets and manifest ─────────────────────────────────────────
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

  let nextEntryKey = 0;
  const entryRows = signal<readonly EntryRow[]>(
    current.app.entries.map((entry) => ({ ...entry, rowKey: String(++nextEntryKey) })),
  );
  const isGame = computed(() => app.get().entries.some((entry) => entry.kind === "game"));
  const selectedEntry = signal<string | null>(entryRows.get()[0]?.rowKey ?? null);
  const syncEntries = () =>
    setApp({
      entries: entryRows.get().map(({ id, label, kind, category, startup }) => ({
        id,
        label,
        kind,
        category,
        startup,
      })),
    });
  const entryInput = (entry: EntryRow, key: "id" | "label" | "category", label: string) =>
    new Input({ bare: true })
      .value(entry[key])
      .ariaLabel(label)
      .wFull()
      .h(18)
      .padX(0)
      .padY(0)
      .border(transparentColor())
      .background(transparentColor())
      .onInput((value) => {
        entry[key] = value.trim();
        syncEntries();
      });
  const entryCells = new Map<string, readonly Widget[]>();
  const RUN_MODE_LABELS: Record<AppEntry["kind"], string> = {
    app: "Window",
    terminal: "Terminal",
    game: "Game",
    wallpaper: "Wallpaper",
    saver: "Screensaver",
  };
  const LISTINGS = [
    { value: "app", label: "Apps" },
    { value: "game", label: "Games" },
    { value: "wallpaper", label: "Wallpaper" },
    { value: "saver", label: "Screensavers" },
    { value: "hidden", label: "Hidden" },
    { value: "game-beta", label: "Games/Beta" },
  ];
  const cellsForEntry = (entry: EntryRow): readonly Widget[] => {
    const known = entryCells.get(entry.rowKey);
    if (known) return known;
    const entryKind = signal(entry.kind);
    const entryCategory = signal(entry.category);
    const entryStartup = signal(entry.startup);
    const cells: readonly Widget[] = [
      entryInput(entry, "id", "Run target ID"),
      entryInput(entry, "label", "Run target label"),
      new Select()
        .entries(APP_KINDS.map((value) => ({ value, label: RUN_MODE_LABELS[value] })))
        .bindValue(entryKind)
        .wFull()
        .ariaLabel("Run mode")
        .onChange((value) => {
          entry.kind = APP_KINDS.find((kind) => kind === value) ?? "app";
          entryKind.set(entry.kind);
          syncEntries();
        }),
      new Select()
        .entries([
          ...LISTINGS,
          ...(LISTINGS.some((item) => item.value === entry.category)
            ? []
            : [{ value: entry.category, label: entry.category }]),
        ])
        .bindValue(entryCategory)
        .wFull()
        .ariaLabel("Listed in")
        .onChange((value) => {
          entry.category = value;
          entryCategory.set(value);
          syncEntries();
        }),
      new Select()
        .bindEntries(startupChoices)
        .bindValue(entryStartup)
        .wFull()
        .ariaLabel("Run target startup object")
        .onChange((value) => {
          entry.startup = value;
          entryStartup.set(value);
          syncEntries();
        }),
    ];
    entryCells.set(entry.rowKey, cells);
    return cells;
  };
  const entryTable = new DataTable()
    .columns([
      { id: "id", header: "ID", width: 80, sortable: false, resizable: false },
      { id: "label", header: "Name", width: 95, sortable: false, resizable: false },
      { id: "kind", header: "Run mode", width: 100, sortable: false, resizable: false },
      { id: "category", header: "Listed in", width: 110, sortable: false, resizable: false },
      { id: "startup", header: "Starts at", width: 100, sortable: false, resizable: false },
    ])
    .bindData(
      computed(() =>
        entryRows.get().map((entry) => ({
          id: entry.rowKey,
          cells: cellsForEntry(entry),
          selected: selectedEntry.get() === entry.rowKey,
        })),
      ),
    )
    .onRowClick(({ id }) => selectedEntry.set(id))
    .rowSelection()
    .empty("No run targets")
    .h(150)
    .flexNone();
  const addEntry = () => {
    const used = new Set(entryRows.get().map((entry) => entry.id));
    let number = 1;
    while (used.has(`target-${number}`)) number++;
    const rowKey = String(++nextEntryKey);
    entryRows.set([
      ...entryRows.get(),
      {
        rowKey,
        id: `target-${number}`,
        label: `Target ${number}`,
        kind: "wallpaper",
        category: "wallpaper",
        startup: current.startup,
      },
    ]);
    selectedEntry.set(rowKey);
    syncEntries();
  };
  const removeEntry = () => {
    const key = selectedEntry.get();
    if (!key) return;
    const remaining = entryRows.get().filter((row) => row.rowKey !== key);
    entryCells.delete(key);
    entryRows.set(remaining);
    selectedEntry.set(remaining[0]?.rowKey ?? null);
    syncEntries();
  };
  const entryTool = (label: string, icon: string, run: () => void) =>
    new Button().look("tool").icon(icon).tooltip(label).ariaLabel(label).onClick(run);
  const entryToolbar = new Toolbar()
    .flexNone()
    .ariaLabel("Run targets")
    .children([
      entryTool("Add Run Target", "plus", addEntry),
      entryTool("Remove Run Target", "minus", removeEntry).bindEnabled(
        computed(() => selectedEntry.get() !== null),
      ),
      ...(onRunEntry
        ? [
            entryTool("Preview Run Target", "play", () => {
              const row = entryRows.get().find((entry) => entry.rowKey === selectedEntry.get());
              if (row) onRunEntry(row.id);
            }).bindEnabled(computed(() => selectedEntry.get() !== null)),
          ]
        : []),
    ]);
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
  const error = () =>
    new Text("")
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
      error(),
    ]);
  const runTargetsTab = new Box()
    .flexCol()
    .gap(0)
    .children([
      entryToolbar,
      entryTable,
      new Box()
        .p(10)
        .children([row("Pointer", pointerChoice)])
        .bindVisible(isGame),
      new Box().p(10).children([error()]),
    ]);
  const manifestTab = new Box()
    .flexCol()
    .gap(10)
    .children([
      row("Launched again", launchChoice),
      row("Close to tray", toTray),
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
      error(),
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
        "A shared document's invite opens with the app's URL scheme (Manifest ▸ URL scheme). Everyone who opens it gets a window of the document form; theirs is read only until you are connected.",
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
      { value: "run-targets", label: "Run Targets" },
      { value: "manifest", label: "Manifest" },
      { value: "document", label: "Document" },
      { value: "scripting", label: "Scripting" },
    ],
    { variant: "connected" },
  )
    .bindValue(tab)
    .onChange((value) => tab.set(value))
    .pane("general", general)
    .pane("run-targets", runTargetsTab)
    .pane("manifest", manifestTab)
    .pane("document", documentTab)
    .pane("scripting", scriptingTab);
  tabs.grow().minH(0);
  tabs.panes.p(0).grow().minH(0).scrollY();
  general.p(10);
  manifestTab.p(10);
  documentTab.p(10);
  scriptingTab.p(10);
  const body = new Box().flexCol().grow().minW(0).minH(0).children([tabs]);
  return { body, value: () => current, problem };
}
