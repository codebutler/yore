import type { HistoryLabel } from "../../sdk/lib/history.ts";
import { itemAt } from "../../sdk/std/array.ts";
// Wrench project store — everything about the PROJECT that is reviewable
// without a widget: one form store (store.ts) per form, the modules' code,
// the project's name/description/startup object, the document well's open
// tabs, and which form the Properties/Outline/Toolbox panels
// are showing. Headless-importable.
//
// Each form keeps its own WrenchStore — its own selection, designer items and
// undo history — exactly as a one-form project did; the project assembles
// their documents. The panels follow the ACTIVE form through `followStore`, a
// WrenchStore whose every member reads the active form's store, so switching
// forms needs no panel rebuild.
//
// Project-level changes (add / remove a form or module, rename a module,
// Project Properties) are not undo steps — VB6's are not either; removing
// asks first (index.ts). A project may have no forms at all — modules only,
// its startup `Main.run()`, its windows built in code: then the panels
// follow a VACANT store (a blank form no one edits, read only) and show
// their empty states, which read `hasForms`.

import type { RecordUnit } from "../../sdk/wren/runtime/record-model.ts";
import {
  libraryControlsOf,
  projectControls,
} from "../../sdk/wren/runtime/controls/project-controls.ts";
import type { Library, ResolvedLibraries } from "../../sdk/wren/runtime/libraries.ts";
import { packImport } from "./library-watch.ts";
import type { ControlRegistry } from "../../sdk/wren/runtime/controls/registry.ts";
import {
  batch,
  computed,
  root,
  signal,
  untrack,
  type ReadSignal,
  type Signal,
} from "../../sdk/std/signal.ts";
import {
  ensureMember,
  findClass,
  outline,
  type Caret,
  type ProcedureKind,
} from "../../sdk/wren/runtime/code-model.ts";
import {
  PROJECT_VERSION,
  addForm as addFormTo,
  addModule as addModuleTo,
  addTest as addTestTo,
  addRecord as addRecordTo,
  addUserControl as addUserControlTo,
  recordById,
  removeRecord as removeRecordFrom,
  renameRecord as renameRecordIn,
  setRecordSpec as withRecordSpec,
  userControlById,
  formById,
  moduleById,
  projectNames,
  removeForm as removeFormFrom,
  removeModule as removeModuleFrom,
  renameModule as renameModuleIn,
  removeTest as removeTestFrom,
  renameTest as renameTestIn,
  serializeProject,
  isResourceName,
  SNAPSHOT_PREFIX,
  setModuleCode as withModuleCode,
  setTestCode as withTestCode,
  testById,
  setProjectInfo,
  shareProject,
  type ModuleDoc,
  type ProjectDoc,
  type ProjectInfo,
  type ProjectResource,
} from "../../sdk/wren/runtime/project-model.ts";
import { trayKind } from "../../sdk/wren/runtime/tray-model.ts";
import { blankForm } from "../../sdk/wren/runtime/form-model.ts";
import {
  createWrenchStore,
  type EditInfo,
  type WrenchStore,
  type WrenchStoreOptions,
} from "./store.ts";

function resourceFromBytes(name: string, bytes: Uint8Array, asText: boolean): ProjectResource {
  if (asText) {
    try {
      return { name, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
    } catch {
      // An imported file with invalid UTF-8 remains a binary resource.
    }
  }
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 32768)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  return { name, base64: btoa(binary) };
}

/** The project window itself; editor windows have keys of their own. */
export const MAIN_WINDOW = "main";
export const PROJECT_PREFERENCES_TAB = "preferences:project";

/** A tab in the document well: a form's designer, a form's or module's
 *  code, a Record editor, an embedded resource, or a read-only class
 *  declaration. */
export interface ProjectTab {
  readonly id: string;
  readonly kind: "design" | "code" | "record" | "decl" | "resource" | "preferences" | "data";
  /** The form, module, or Record it shows; a declaration's class name or resource's name. */
  readonly unit: string;
  /** Store component id for a default-data tab. */
  readonly item?: string;
}

export function designTabId(formId: string): string {
  return `design:${formId}`;
}
export function codeTabId(unitId: string): string {
  return `code:${unitId}`;
}
export function recordTabId(unitId: string): string {
  return `record:${unitId}`;
}
export function declTabId(className: string): string {
  return `decl:${className}`;
}
export function resourceTabId(name: string): string {
  return `resource:${name}`;
}
/** A tray item's editor tab (its kind's `#trayEditor`). */
export function trayEditorTabId(formId: string, itemId: string): string {
  return `data:${formId}:${itemId}`;
}
export function parseTabId(id: string): ProjectTab | null {
  const at = id.indexOf(":");
  const kind = id.slice(0, at);
  if (
    kind !== "design" &&
    kind !== "code" &&
    kind !== "record" &&
    kind !== "decl" &&
    kind !== "resource" &&
    kind !== "data" &&
    kind !== "preferences"
  )
    return null;
  if (kind === "data") {
    const split = id.indexOf(":", at + 1);
    if (split < 0 || split === id.length - 1) return null;
    return { id, kind, unit: id.slice(at + 1, split), item: id.slice(split + 1) };
  }
  return { id, kind, unit: id.slice(at + 1) };
}

/** What a project's renames go through (refactor.ts's WrenchRefactor). */
export interface RenameEngine {
  /** A control, command, popup, or the form itself (objectId ""). */
  renameObject(formId: string, objectId: string, name: string): string | null;
  renameModule(moduleId: string, name: string): string | null;
}

export interface FormEntry {
  readonly id: string;
  readonly store: WrenchStore;
  /** A form, or a UserControl's surface (F15): both are designed with a
   *  form store. */
  readonly kind: "form" | "usercontrol";
}

export interface ProjectStore {
  /** The whole project, assembled from the form stores. */
  readonly project: ReadSignal<ProjectDoc>;
  readonly forms: ReadSignal<readonly FormEntry[]>;
  /** The project's UserControls (F15), each with its designer store. */
  readonly userControls: ReadSignal<readonly FormEntry[]>;
  readonly modules: ReadSignal<readonly ModuleDoc[]>;
  /** The project's test files: a module's shape, run by Run Tests, left
   *  out of a made app. */
  readonly tests: ReadSignal<readonly ModuleDoc[]>;
  /** The project's Records (F16 § 3). */
  readonly records: ReadSignal<readonly RecordUnit[]>;
  readonly info: ReadSignal<ProjectInfo>;
  /** The project's libraries as the library watch last resolved them
   *  (F15.5: their UserControls are control types); the view sets it. */
  readonly libraries: Signal<ResolvedLibraries | null>;
  /** The Controls packs (F15.5), as the folder watch last read them: the
   *  view sets it. */
  readonly packs: Signal<readonly Library[]>;
  /** The libraries whose UserControls a form can place: the imported ones,
   *  then the packs it does not import. */
  readonly placeable: ReadSignal<readonly Library[]>;
  /** The control types the project can use (F15): the Toolbox's, its
   *  UserControls and its libraries'. */
  readonly controls: ReadSignal<ControlRegistry>;
  /** A form's or UserControl's store. */
  storeOf(formId: string): WrenchStore | undefined;
  /** The form (or UserControl) the panels show: the last one whose tab was
   *  active. */
  readonly activeForm: ReadSignal<string>;
  /** The active form's store, and a store that always forwards to it. With
   *  no forms, a vacant read-only store no document keeps. */
  readonly active: ReadSignal<WrenchStore>;
  /** Whether the project has a form or a UserControl to design (a
   *  modules-only project has none). */
  readonly hasForms: ReadSignal<boolean>;
  readonly follow: WrenchStore;

  // ── Document well ────────────────────────────────────────────────────
  readonly tabs: ReadSignal<readonly ProjectTab[]>;
  /** The tab in front: the front window's active tab. Writing an id
   *  activates it in its window and brings that window to the front. */
  readonly activeTab: Signal<string | null>;
  /** The tabs of one window (`MAIN_WINDOW`, or an editor window's key). */
  tabsIn(win: string): ReadSignal<readonly ProjectTab[]>;
  /** One window's active tab — what that window's document layout binds. */
  activeIn(win: string): Signal<string | null>;
  /** The window the user last worked in. */
  readonly frontWindow: ReadSignal<string>;
  focusWindow(win: string): undefined;
  /** A tab dropped into another window: its record moves there. */
  moveTabToWindow(tabId: string, win: string): undefined;
  /** An editor window closed: its tabs come back to the main window. */
  windowClosed(win: string): undefined;
  /** Open (or bring forward) a form's designer / a form's or module's code. */
  openDesign(formId: string): undefined;
  openCode(unitId: string): undefined;
  openRecord(recordId: string): undefined;
  /** A tray item's editor tab, when its kind declares one (`#trayEditor`). */
  openTrayEditor(formId: string, itemId: string): undefined;
  /** An embedded resource's editor tab. */
  openResource(name: string): undefined;
  openPreferences(): undefined;
  /** A class's read-only declaration tab. */
  openDeclaration(className: string): undefined;
  closeTab(tabId: string): undefined;
  /** Reopen stored tab ids (a saved layout) whose source still exists.
   *  Declarations are not reopened. Returns the ids opened; none opened
   *  changes nothing. */
  restoreTabs(ids: readonly string[]): string[];

  // ── Project edits ────────────────────────────────────────────────────
  addForm(): string;
  addModule(): string;
  /** A new test file, its code tab opened; its id (nothing while running
   *  or read-only). */
  addTest(): string;
  /** A new, empty Record; its id (nothing while running or read-only). */
  addRecord(): string;
  removeRecord(recordId: string): undefined;
  /** Renames a Record: null, or why it cannot be. */
  renameRecord(recordId: string, name: string): string | null;
  /** A Record's fields and rules, as its editor leaves them. */
  setRecordSpec(
    recordId: string,
    fields: RecordUnit["fields"],
    rules: RecordUnit["rules"],
  ): undefined;
  addUserControl(): string;
  /** Make UserControl (F15.4): the planned project — form `formId`'s new
   *  document recorded as one step `label` in its history, and UserControl
   *  `unitId` added. Refused (a message) as removeForm is. */
  applyMadeUserControl(
    next: ProjectDoc,
    formId: string,
    unitId: string,
    label: string,
  ): string | null;
  /** Put a UserControl back with its document (an undone removal, a redo). */
  putUserControl(unitId: string, doc: ProjectDoc["userControls"][number]["doc"]): undefined;
  /** Refused (a message) while the program runs or the copy is read only. */
  removeForm(formId: string): string | null;
  removeModule(moduleId: string): undefined;
  removeTest(testId: string): undefined;
  /** Rename a test file (name and class line): null, or why it cannot be. */
  renameTest(testId: string, name: string): string | null;
  testCode(testId: string): ReadSignal<string>;
  /** A test file's code; editable while the program runs, as a module's is. */
  setTestCode(testId: string, code: string): undefined;
  /** Refused (a message) as removeForm is. Its placed instances stay, drawn
   *  as placeholders. */
  removeUserControl(id: string): string | null;
  /** The message to show when the name is refused. Through the rename
   *  engine when one is set, so every reference follows. */
  renameModule(moduleId: string, name: string): string | null;
  /** Rename the module itself (name and class line), not its references:
   *  the engine's model half. */
  applyModuleRename(moduleId: string, name: string): string | null;
  /** The rename engine (refactor.ts) the forms' (Name) rows and the
   *  modules' renames go through; null renames the object alone. */
  setRenameEngine(engine: RenameEngine | null): undefined;
  moduleCode(moduleId: string): ReadSignal<string>;
  setModuleCode(moduleId: string, code: string): undefined;
  /** Add Procedure on a module: find or insert a member on its class. */
  addModuleProcedure(
    moduleId: string,
    kind: ProcedureKind,
    name: string,
    params?: readonly string[],
  ): Caret | null;
  setInfo(info: Partial<ProjectInfo>): undefined;
  /** Replace an embedded resource's bytes and save them with the project.
   *  Null, or why not. A test snapshot (`snapshots/…`) may change while the
   *  program runs (tests run beside it; the program never reads them). */
  setResource(name: string, bytes: Uint8Array): string | null;
  /** Add a resource: a plain file name, or a test snapshot's
   *  `snapshots/<name>`. Null, or why not. */
  addResource(name: string, bytes: Uint8Array): string | null;
  /** Remove a resource. Null, or why not (read only; the program is
   *  running, unless it is a test snapshot). */
  removeResource(name: string): string | null;

  /** True while a Run is live: forms and the project's shape are locked;
   *  code (forms' and modules') stays editable for Edit and Continue. */
  readonly running: Signal<boolean>;
  /** True while nothing may be edited, code included (a YoreLink peer with
   *  no verified host). */
  readonly readOnly: Signal<boolean>;
  /** Replace the project wholesale (open): not a user edit. */
  load(project: ProjectDoc): undefined;
  /** Revert to ▸ / Restore a saved version: the window history (the active
   *  form's) has just recorded the step, so that form takes its document as
   *  the step's change; every other form that differs records a "Restore"
   *  step of its own (undo is per form). Nothing is cleared. */
  restore(project: ProjectDoc, label: HistoryLabel): undefined;
  /** Take the project as the shared session now has it: every form store is
   *  reconciled in place (store.applySynced), forms that arrived get stores,
   *  forms that went drop theirs and their tabs. Nothing else is reset. */
  applySynced(project: ProjectDoc, info?: { remote?: boolean }): undefined;
  snapshot(): ProjectDoc;
  serialize(): string;
  /** Fires after every change, with the new project and what kind it was
   *  (store.ts EditInfo): a preview, or one from the shared session. */
  onEdit(fn: (project: ProjectDoc, info: EditInfo) => void): () => void;
  /** Fires when another person's change is about to come in, before anything
   *  here can see it: whose the project is follows from that. */
  onRemote(fn: () => void): () => void;
  /** Another person's change is about to come in. */
  remoteComing(): undefined;
}

const READ_ONLY = "This copy is read-only until the host is back.";

/** A project store's options: its forms' stores', and its file. */
export interface ProjectStoreOptions extends WrenchStoreOptions {
  /** The project's file, which its relative imports are relative to. */
  readonly filePath?: () => string;
}

export function createProjectStore(
  initial: ProjectDoc,
  options: ProjectStoreOptions = {},
): ProjectStore {
  /** Every designed unit: the forms, then the UserControls. */
  const entries = signal<readonly FormEntry[]>([]);
  const formEntries = computed(() => entries.get().filter((e) => e.kind === "form"));
  const userControlEntries = computed(() => entries.get().filter((e) => e.kind === "usercontrol"));
  const modules = signal<readonly ModuleDoc[]>(initial.modules);
  const tests = signal<readonly ModuleDoc[]>(initial.tests);
  const records = signal<readonly RecordUnit[]>(initial.records);
  const resources = signal<ProjectDoc["resources"]>(initial.resources);
  const info = signal<ProjectInfo>(initial.project);
  const tabs = signal<readonly ProjectTab[]>([]);
  const lastForm = signal<string>(initial.forms[0]?.id ?? "");
  // Which window each tab is in (absent: the main window), the window the
  // user last worked in, and each window's active tab.
  const placement = signal<ReadonlyMap<string, string>>(new Map());
  const front = signal(MAIN_WINDOW);
  const actives = new Map<string, Signal<string | null>>();
  const windowOf = (tabId: string) => untrack(() => placement.get()).get(tabId) ?? MAIN_WINDOW;
  // Each window's layout writes its own (a tab click): a form's tab also
  // makes that form the one the panels keep showing behind a module's tab.
  function activeIn(win: string): Signal<string | null> {
    let active = actives.get(win);
    if (!active) {
      const raw = signal<string | null>(null);
      active = {
        get: () => raw.get(),
        set(id) {
          raw.set(id);
          const tab = parseTabId(id ?? "");
          if (tab && untrack(() => entries.get()).some((e) => e.id === tab.unit))
            lastForm.set(tab.unit);
        },
      };
      actives.set(win, active);
    }
    return active;
  }
  const activeTab: Signal<string | null> = {
    get: () => activeIn(front.get()).get(),
    set(id) {
      if (id === null) {
        activeIn(untrack(() => front.get())).set(null);
        return;
      }
      const win = windowOf(id);
      front.set(win);
      activeIn(win).set(id);
    },
  };
  const windowTabs = new Map<string, ReadSignal<readonly ProjectTab[]>>();
  function tabsIn(win: string): ReadSignal<readonly ProjectTab[]> {
    let list = windowTabs.get(win);
    if (!list) {
      // Owned by the store, not by whichever view asked first: a view that is
      // disposed (a reload into this store) must not take the list with it.
      list = root(() =>
        computed(() => {
          const where = placement.get();
          return tabs.get().filter((tab) => (where.get(tab.id) ?? MAIN_WINDOW) === win);
        }),
      );
      windowTabs.set(win, list);
    }
    return list;
  }
  /** Forget tabs that left, clearing a window's active tab when it went. */
  function forgetTabs(removed: readonly string[]): void {
    if (!removed.length) return;
    const where = new Map(untrack(() => placement.get()));
    for (const id of removed) {
      const win = where.get(id) ?? MAIN_WINDOW;
      if (untrack(() => activeIn(win).get()) === id) activeIn(win).set(null);
      where.delete(id);
    }
    placement.set(where);
  }
  const listeners = new Set<(project: ProjectDoc, info: EditInfo) => void>();
  const unlistens = new Map<string, () => void>();
  const runningFlag = signal(false);
  const readOnlyFlag = signal(false);
  const remoteListeners = new Set<() => void>();
  function remoteComing(): undefined {
    for (const fn of remoteListeners) fn();
  }
  // While applySynced reconciles several form stores, their own edits are
  // reported once, together.
  let batching = false;
  let renameEngine: RenameEngine | null = null;

  /** The last UserControls list assemble made: kept while no UserControl
   *  changed, so everything keyed on it (the project's control registry,
   *  projectControls) survives an edit to a form. */
  let lastUserControls: ProjectDoc["userControls"] = [];
  function assembledUserControls(): ProjectDoc["userControls"] {
    const next = userControlEntries.get().map((e) => ({ id: e.id, doc: e.store.doc.get() }));
    const same =
      next.length === lastUserControls.length &&
      next.every((u, i) => {
        const previous = lastUserControls[i];
        return previous !== undefined && u.id === previous.id && u.doc === previous.doc;
      });
    if (!same) lastUserControls = next;
    return lastUserControls;
  }

  function assemble(): ProjectDoc {
    return {
      version: PROJECT_VERSION,
      project: info.get(),
      forms: formEntries.get().map((e) => ({ id: e.id, doc: e.store.doc.get() })),
      modules: modules.get(),
      tests: tests.get(),
      userControls: assembledUserControls(),
      records: records.get(),
      ...(resources.get()?.length ? { resources: resources.get() } : {}),
    };
  }
  // Reads every form store's document, so it follows each commit.
  const project = computed(assemble);
  const libraries = signal<ResolvedLibraries | null>(null);
  const packs = signal<readonly Library[]>([]);
  /** Every library a form can place a UserControl from: those it imports,
   *  then the Controls packs it does not. */
  const placeable = computed((): readonly Library[] => {
    const resolved = libraries.get();
    const imported = [...(resolved?.libraries.values() ?? [])];
    return [...imported, ...packs.get().filter((p) => !resolved?.libraries.has(p.path))];
  });
  const libraryUnits = computed(() => {
    const resolved = libraries.get();
    const extra = placeable.get().filter((p) => !resolved?.libraries.has(p.path));
    const imported = libraryControlsOf(resolved);
    return extra.length ? [...imported, ...extra.flatMap((p) => p.controls)] : imported;
  });
  const controls = computed(() => projectControls(project.get(), libraryUnits.get()));

  function emit(kind: EditInfo = {}): void {
    const next = untrack(assemble);
    for (const fn of listeners) fn(next, kind);
  }

  function makeStore(
    id: string,
    doc: ProjectDoc["forms"][number]["doc"],
    kind: FormEntry["kind"] = "form",
  ): FormEntry {
    const store = createWrenchStore(doc, {
      ...options,
      // A project is one Wren module: the other forms' names, their
      // controls, and the modules are taken.
      projectNames: () => projectNames(untrack(assemble), id),
      recordNames: () => records.get().map((record) => record.name),
      // The control types the project can use (F15).
      controls: () => untrack(() => controls.get()),
      // A pack's UserControl brings its import (F15.5).
      libraryImport: (type) =>
        packImport(
          untrack(assemble),
          options.filePath?.() ?? "",
          id,
          type,
          untrack(() => placeable.get()),
        ),
      rename: () => {
        const engine = renameEngine;
        return engine ? (objectId, name) => engine.renameObject(id, objectId, name) : null;
      },
    });
    store.running.set(runningFlag.get());
    store.readOnly.set(readOnlyFlag.get());
    unlistens.set(
      id,
      store.onEdit((_doc, kind) => {
        if (!batching) emit(kind);
      }),
    );
    return { id, store, kind };
  }

  /** Each unit of `p` designed with a store: the forms, then the UserControls. */
  const unitsOf = (p: ProjectDoc) => [
    ...p.forms.map((f) => ({ ...f, kind: "form" as const })),
    ...p.userControls.map((u) => ({ ...u, kind: "usercontrol" as const })),
  ];

  function dropStore(id: string): void {
    unlistens.get(id)?.();
    unlistens.delete(id);
  }

  entries.set(unitsOf(initial).map((u) => makeStore(u.id, u.doc, u.kind)));

  // What the panels follow when there is no form: a blank form in no
  // project, read only, so nothing done to it lands anywhere.
  const vacant = createWrenchStore(blankForm(), options);
  vacant.readOnly.set(true);
  const hasForms = computed(() => entries.get().length > 0);

  /** Start with the startup form's designer open (or the first form's); a
   *  project with no forms starts on the code of the module that declares
   *  Main (or the first module). */
  function openInitialTabs(p: ProjectDoc): void {
    placement.set(new Map());
    front.set(MAIN_WINDOW);
    const first = formById(p, p.project.startup) ?? itemAt(p.forms, 0);
    if (!first) {
      const main =
        p.modules.find((m) => findClass(outline(m.code), "Main")) ?? itemAt(p.modules, 0);
      tabs.set(main ? [{ id: codeTabId(main.id), kind: "code", unit: main.id }] : []);
      activeTab.set(main ? codeTabId(main.id) : null);
      return;
    }
    tabs.set([{ id: designTabId(first.id), kind: "design", unit: first.id }]);
    activeTab.set(designTabId(first.id));
    lastForm.set(first.id);
  }
  openInitialTabs(initial);

  const storeOf = (formId: string) => entries.get().find((e) => e.id === formId)?.store;
  /** Whether a form's tray item has an editor tab: its kind declares one. */
  const hasTrayEditor = (formId: string, itemId: string): boolean => {
    const item = storeOf(formId)
      ?.doc.get()
      .tray?.find((t) => t.id === itemId);
    return !!item && trayKind(item.kind)?.editor !== undefined;
  };

  // The panels' form: a form tab's form when one is active, else the last.
  const activeForm = computed(() => {
    const tab = parseTabId(activeTab.get() ?? "");
    const ids = entries.get().map((e) => e.id);
    if (tab && ids.includes(tab.unit)) return tab.unit;
    const last = lastForm.get();
    return ids.includes(last) ? last : (itemAt(ids, 0) ?? "");
  });
  const active = computed(
    () => storeOf(activeForm.get()) ?? itemAt(entries.get(), 0)?.store ?? vacant,
  );

  function open(tab: ProjectTab): void {
    if (!tabs.get().some((t) => t.id === tab.id)) tabs.set([...tabs.get(), tab]);
    activeTab.set(tab.id);
    if (entries.get().some((e) => e.id === tab.unit)) lastForm.set(tab.unit);
  }

  function closeTabsOf(unit: string): void {
    const left = tabs.get().filter((t) => t.kind === "resource" || t.unit !== unit);
    if (left.length === tabs.get().length) return;
    const removed = tabs
      .get()
      .filter((t) => t.kind !== "resource" && t.unit === unit)
      .map((t) => t.id);
    tabs.set(left);
    forgetTabs(removed);
  }
  function closeResourceTab(name: string): void {
    const id = resourceTabId(name);
    if (!tabs.get().some((tab) => tab.id === id)) return;
    tabs.set(tabs.get().filter((tab) => tab.id !== id));
    forgetTabs([id]);
  }

  const followStore = createFollowStore(active);

  /** Bring the forms, modules and info to `next` without a reset: a kept
   *  form's store takes its document through `update`; new forms get stores;
   *  gone forms and modules lose their stores and tabs. Reported once. */
  function reconcile(
    next: ProjectDoc,
    update: (store: WrenchStore, doc: ProjectDoc["forms"][number]["doc"], id: string) => void,
  ): void {
    batching = true;
    try {
      const before = new Map(untrack(() => entries.get()).map((e) => [e.id, e]));
      const units = unitsOf(next);
      const kept: FormEntry[] = units.map((f) => {
        const had = before.get(f.id);
        if (!had) return makeStore(f.id, f.doc, f.kind);
        update(had.store, f.doc, f.id);
        return had;
      });
      for (const id of before.keys())
        if (!units.some((f) => f.id === id)) {
          closeTabsOf(id);
          dropStore(id);
        }
      for (const m of untrack(() => modules.get()))
        if (!next.modules.some((n) => n.id === m.id)) closeTabsOf(m.id);
      for (const t of untrack(() => tests.get()))
        if (!next.tests.some((n) => n.id === t.id)) closeTabsOf(t.id);
      for (const record of untrack(() => records.get()))
        if (!next.records.some((nextRecord) => nextRecord.id === record.id)) closeTabsOf(record.id);
      for (const resource of untrack(() => resources.get()) ?? [])
        if (!next.resources?.some((nextResource) => nextResource.name === resource.name))
          closeResourceTab(resource.name);
      entries.set(kept);
      if (!kept.some((e) => e.id === untrack(() => lastForm.get())))
        lastForm.set(kept[0]?.id ?? "");
      modules.set(next.modules);
      tests.set(next.tests);
      records.set(next.records);
      resources.set(next.resources);
      info.set(next.project);
      if (!untrack(() => tabs.get()).length) openInitialTabs(next);
    } finally {
      batching = false;
    }
  }

  function applyModuleRename(moduleId: string, name: string): string | null {
    if (readOnlyFlag.get()) return READ_ONLY;
    if (runningFlag.get()) return "The program is running. End it to change the project.";
    try {
      const next = renameModuleIn(untrack(assemble), moduleId, name, options.reservedNames);
      if (next !== untrack(assemble)) editProject(next);
      return null;
    } catch (err) {
      return (err as Error).message;
    }
  }

  function editProject(next: ProjectDoc): void {
    modules.set(next.modules);
    tests.set(next.tests);
    records.set(next.records);
    resources.set(next.resources);
    info.set(next.project);
    emit();
  }

  return {
    project,
    forms: formEntries,
    userControls: userControlEntries,
    modules,
    tests,
    records,
    info,
    libraries,
    packs,
    placeable,
    controls,
    storeOf,
    activeForm,
    active,
    hasForms,
    follow: followStore,

    tabs,
    activeTab,
    tabsIn,
    activeIn,
    frontWindow: front,
    focusWindow: (win) => {
      front.set(win);
    },
    moveTabToWindow(tabId, win) {
      if (!tabs.get().some((t) => t.id === tabId)) return;
      const where = new Map(placement.get());
      if (win === MAIN_WINDOW) where.delete(tabId);
      else where.set(tabId, win);
      placement.set(where);
      front.set(win);
      activeIn(win).set(tabId);
    },
    windowClosed(win) {
      if (win === MAIN_WINDOW) return;
      const where = new Map(placement.get());
      for (const [id, home] of where) if (home === win) where.delete(id);
      placement.set(where);
      actives.delete(win);
      windowTabs.delete(win);
      if (front.get() === win) front.set(MAIN_WINDOW);
    },
    openDesign: (formId) => {
      open({ id: designTabId(formId), kind: "design", unit: formId });
    },
    openCode: (unitId) => {
      open({ id: codeTabId(unitId), kind: "code", unit: unitId });
    },
    openPreferences: () => {
      open({ id: PROJECT_PREFERENCES_TAB, kind: "preferences", unit: "project" });
    },
    openTrayEditor: (formId, itemId) => {
      if (hasTrayEditor(formId, itemId))
        open({ id: trayEditorTabId(formId, itemId), kind: "data", unit: formId, item: itemId });
    },
    openRecord: (recordId) => {
      if (records.get().some((record) => record.id === recordId))
        open({ id: recordTabId(recordId), kind: "record", unit: recordId });
    },
    openResource: (name) => {
      if (resources.get()?.some((resource) => resource.name === name))
        open({ id: resourceTabId(name), kind: "resource", unit: name });
    },
    openDeclaration: (className) => {
      open({ id: declTabId(className), kind: "decl", unit: className });
    },
    restoreTabs(ids) {
      const known = new Set([
        ...untrack(() => entries.get()).map((e) => e.id),
        ...untrack(() => modules.get()).map((m) => m.id),
        ...untrack(() => tests.get()).map((t) => t.id),
        ...untrack(() => records.get()).map((r) => r.id),
      ]);
      const resourceNames = new Set(untrack(() => resources.get())?.map((r) => r.name) ?? []);
      const reopen: ProjectTab[] = [];
      for (const id of ids) {
        const tab = parseTabId(id);
        if (!tab || tab.kind === "decl") continue;
        if (
          tab.kind === "resource"
            ? !resourceNames.has(tab.unit)
            : tab.kind !== "preferences" && !known.has(tab.unit)
        )
          continue;
        if (tab.kind === "design" && !untrack(() => entries.get()).some((e) => e.id === tab.unit))
          continue;
        if (tab.kind === "record" && !untrack(() => records.get()).some((r) => r.id === tab.unit))
          continue;
        if (tab.kind === "data" && !hasTrayEditor(tab.unit, tab.item ?? "")) continue;
        if (!reopen.some((t) => t.id === id)) reopen.push(tab);
      }
      if (!reopen.length) return [];
      const keep = new Set(reopen.map((t) => t.id));
      const removed = untrack(() => tabs.get())
        .map((t) => t.id)
        .filter((id) => !keep.has(id));
      tabs.set(reopen);
      forgetTabs(removed);
      front.set(MAIN_WINDOW);
      const first = reopen[0];
      if (first === undefined) return [];
      activeTab.set(first.id);
      const form = reopen.find((t) => untrack(() => entries.get()).some((e) => e.id === t.unit));
      if (form) lastForm.set(form.unit);
      return reopen.map((t) => t.id);
    },
    closeTab(tabId) {
      const left = tabs.get().filter((t) => t.id !== tabId);
      if (left.length === tabs.get().length) return;
      tabs.set(left);
      // The document layout picks the next tab — a neighbour in the closed
      // tab's own group — and writes it back.
      forgetTabs([tabId]);
    },

    addForm() {
      if (runningFlag.get() || readOnlyFlag.get()) return "";
      const { project: next, id } = addFormTo(untrack(assemble));
      const form = formById(next, id);
      if (!form) throw new TypeError(`Added form is missing: ${id}`);
      entries.set([...entries.get(), makeStore(id, form.doc)]);
      emit();
      open({ id: designTabId(id), kind: "design", unit: id });
      return id;
    },
    addUserControl() {
      if (runningFlag.get() || readOnlyFlag.get()) return "";
      const { project: next, id } = addUserControlTo(untrack(assemble));
      const userControl = userControlById(next, id);
      if (!userControl) throw new TypeError(`Added user control is missing: ${id}`);
      entries.set([...entries.get(), makeStore(id, userControl.doc, "usercontrol")]);
      emit();
      open({ id: designTabId(id), kind: "design", unit: id });
      return id;
    },
    applyMadeUserControl(next, formId, unitId, label) {
      if (readOnlyFlag.get()) return READ_ONLY;
      if (runningFlag.get()) return "The program is running. End it to change the project.";
      const store = storeOf(formId);
      const formDoc = next.forms.find((f) => f.id === formId)?.doc;
      const unit = next.userControls.find((u) => u.id === unitId);
      if (!store || !formDoc || !unit) return "That form or UserControl is not in the plan.";
      batching = true;
      try {
        entries.set([...entries.get(), makeStore(unitId, unit.doc, "usercontrol")]);
        store.history.record(label);
        store.restore(formDoc);
      } finally {
        batching = false;
      }
      emit();
      return null;
    },
    putUserControl(unitId, doc) {
      if (entries.get().some((e) => e.id === unitId)) return;
      entries.set([...entries.get(), makeStore(unitId, doc, "usercontrol")]);
      emit();
    },
    removeUserControl(id) {
      if (readOnlyFlag.get()) return READ_ONLY;
      if (runningFlag.get()) return "The program is running. End it to change the project.";
      if (!userControlById(untrack(assemble), id)) return null;
      closeTabsOf(id);
      dropStore(id);
      entries.set(entries.get().filter((e) => e.id !== id));
      if (lastForm.get() === id) lastForm.set(entries.get()[0]?.id ?? "");
      emit();
      return null;
    },
    addModule() {
      if (runningFlag.get() || readOnlyFlag.get()) return "";
      const { project: next, id } = addModuleTo(untrack(assemble));
      editProject(next);
      open({ id: codeTabId(id), kind: "code", unit: id });
      return id;
    },
    addTest() {
      if (runningFlag.get() || readOnlyFlag.get()) return "";
      const { project: next, id } = addTestTo(untrack(assemble));
      editProject(next);
      open({ id: codeTabId(id), kind: "code", unit: id });
      return id;
    },
    removeForm(formId) {
      if (readOnlyFlag.get()) return READ_ONLY;
      if (runningFlag.get()) return "The program is running. End it to change the project.";
      const next = removeFormFrom(untrack(assemble), formId);
      closeTabsOf(formId);
      dropStore(formId);
      entries.set(entries.get().filter((e) => e.id !== formId));
      if (lastForm.get() === formId) lastForm.set(entries.get()[0]?.id ?? "");
      editProject(next);
      return null;
    },
    addRecord() {
      if (runningFlag.get() || readOnlyFlag.get()) return "";
      const { project: next, id } = addRecordTo(untrack(assemble));
      editProject(next);
      return id;
    },
    removeRecord(recordId) {
      if (runningFlag.get() || readOnlyFlag.get()) return;
      closeTabsOf(recordId);
      editProject(removeRecordFrom(untrack(assemble), recordId));
    },
    renameRecord(recordId, name) {
      if (readOnlyFlag.get()) return READ_ONLY;
      if (runningFlag.get()) return "The program is running. End it to change the project.";
      try {
        const next = renameRecordIn(untrack(assemble), recordId, name, options.reservedNames);
        if (next !== untrack(assemble)) editProject(next);
        return null;
      } catch (err) {
        return (err as Error).message;
      }
    },
    setRecordSpec(recordId, fields, rules) {
      if (runningFlag.get() || readOnlyFlag.get()) return;
      if (!recordById(untrack(assemble), recordId)) return;
      editProject(withRecordSpec(untrack(assemble), recordId, fields, rules));
    },
    removeModule(moduleId) {
      if (runningFlag.get() || readOnlyFlag.get()) return;
      closeTabsOf(moduleId);
      editProject(removeModuleFrom(untrack(assemble), moduleId));
    },
    removeTest(testId) {
      if (runningFlag.get() || readOnlyFlag.get()) return;
      closeTabsOf(testId);
      editProject(removeTestFrom(untrack(assemble), testId));
    },
    renameTest(testId, name) {
      if (readOnlyFlag.get()) return READ_ONLY;
      if (runningFlag.get()) return "The program is running. End it to change the project.";
      try {
        const next = renameTestIn(untrack(assemble), testId, name, options.reservedNames);
        if (next !== untrack(assemble)) editProject(next);
        return null;
      } catch (err) {
        return (err as Error).message;
      }
    },
    testCode: (testId) => computed(() => tests.get().find((t) => t.id === testId)?.code ?? ""),
    // Code stays editable while the program runs (Edit and Continue).
    setTestCode(testId, code) {
      if (readOnlyFlag.get()) return;
      const current = untrack(assemble);
      if (!testById(current, testId)) return;
      const next = withTestCode(current, testId, code);
      if (next !== current) editProject(next);
    },
    setRenameEngine(engine) {
      renameEngine = engine;
    },
    renameModule(moduleId, name) {
      if (renameEngine) return renameEngine.renameModule(moduleId, name);
      return applyModuleRename(moduleId, name);
    },
    applyModuleRename,
    moduleCode: (moduleId) =>
      computed(() => modules.get().find((m) => m.id === moduleId)?.code ?? ""),
    // Code stays editable while the program runs (Edit and Continue).
    setModuleCode(moduleId, code) {
      if (readOnlyFlag.get()) return;
      const current = untrack(assemble);
      const next = withModuleCode(current, moduleId, code);
      if (next !== current) editProject(next);
    },
    addModuleProcedure(moduleId, kind, name, params = []) {
      if (readOnlyFlag.get()) return null;
      const mod = moduleById(untrack(assemble), moduleId);
      if (!mod) return null;
      const edit = ensureMember(mod.code, mod.name, kind, name, params);
      editProject(withModuleCode(untrack(assemble), moduleId, edit.source));
      return edit.caret;
    },
    setInfo(change) {
      if (readOnlyFlag.get()) return;
      const current = untrack(assemble);
      const next = setProjectInfo(current, change);
      if (next !== current) editProject(next);
    },
    addResource(name, bytes) {
      if (readOnlyFlag.get()) return READ_ONLY;
      const snapshot = name.startsWith(SNAPSHOT_PREFIX);
      if (runningFlag.get() && !snapshot)
        return "The program is running. End it to add a resource.";
      const current = untrack(assemble);
      if ((current.resources ?? []).some((r) => r.name === name))
        return `A resource named ${name} already exists.`;
      // A plain file name, or a snapshot one folder down (snapshots/x.png).
      const parts = snapshot ? name.slice(SNAPSHOT_PREFIX.length) : name;
      if (
        !isResourceName(name) ||
        parts.includes("/") ||
        Array.from(name).some((char) => char.charCodeAt(0) < 32)
      )
        return "Choose a plain resource file name.";
      if (bytes.length > 8 * 1024 * 1024) return "Resource exceeds 8 MiB.";
      editProject({
        ...current,
        resources: [
          ...(current.resources ?? []),
          resourceFromBytes(name, bytes, name.toLowerCase().endsWith(".md")),
        ],
      });
      return null;
    },
    removeResource(name) {
      if (readOnlyFlag.get()) return READ_ONLY;
      if (runningFlag.get() && !name.startsWith(SNAPSHOT_PREFIX))
        return "The program is running. End it to remove a resource.";
      const current = untrack(assemble);
      editProject({ ...current, resources: current.resources?.filter((r) => r.name !== name) });
      closeResourceTab(name);
      return null;
    },
    setResource(name, bytes) {
      if (readOnlyFlag.get()) return READ_ONLY;
      if (runningFlag.get() && !name.startsWith(SNAPSHOT_PREFIX))
        return "The program is running. End it to change a resource.";
      const current = untrack(assemble);
      const resources = current.resources ?? [];
      const previous = resources.find((resource) => resource.name === name);
      if (!previous) return `There is no resource named ${name}.`;
      const replacement = resourceFromBytes(name, bytes, previous.text !== undefined);
      if (previous.text === replacement.text && previous.base64 === replacement.base64) return null;
      editProject({
        ...current,
        resources: resources.map((resource) => (resource.name === name ? replacement : resource)),
      });
      return null;
    },

    running: {
      get: () => runningFlag.get(),
      set(on) {
        runningFlag.set(on);
        vacant.running.set(on);
        for (const e of untrack(() => entries.get())) e.store.running.set(on);
      },
    },
    readOnly: {
      get: () => readOnlyFlag.get(),
      set(on) {
        readOnlyFlag.set(on);
        for (const e of untrack(() => entries.get())) e.store.readOnly.set(on);
      },
    },
    applySynced(incoming, kind = {}) {
      const current = untrack(assemble);
      const next = shareProject(current, incoming);
      if (next === current) return;
      if (kind.remote) remoteComing();
      // Nothing sees a project that is half the one before.
      batch(() => {
        reconcile(next, (store, doc) => {
          store.applySynced(doc, kind);
        });
      });
      emit({ synced: true, ...kind });
    },
    load(next) {
      // Reconcile by id: a form that is still there keeps its store (and the
      // designer bound to it); new forms get stores; gone ones drop theirs.
      const before = new Map(untrack(() => entries.get()).map((e) => [e.id, e]));
      const designed = unitsOf(next);
      const kept: FormEntry[] = designed.map((f) => {
        const had = before.get(f.id);
        if (!had) return makeStore(f.id, f.doc, f.kind);
        had.store.load(f.doc);
        return had;
      });
      for (const id of before.keys()) if (!designed.some((f) => f.id === id)) dropStore(id);
      entries.set(kept);
      modules.set(next.modules);
      tests.set(next.tests);
      records.set(next.records);
      resources.set(next.resources);
      info.set(next.project);
      const units = new Set([
        ...designed.map((f) => f.id),
        ...next.modules.map((m) => m.id),
        ...next.tests.map((t) => t.id),
        ...next.records.map((r) => r.id),
      ]);
      const left = tabs.get().filter((t) => units.has(t.unit));
      if (left.length) {
        const removed = tabs
          .get()
          .filter((t) => !units.has(t.unit))
          .map((t) => t.id);
        tabs.set(left);
        forgetTabs(removed);
        if (!left.some((t) => t.id === activeTab.get())) activeTab.set(left[0]?.id ?? null);
      } else openInitialTabs(next);
    },
    restore(next, label) {
      if (runningFlag.get() || readOnlyFlag.get()) return;
      const recorded = untrack(() => activeForm.get());
      reconcile(next, (store, doc, id) => {
        if (store.doc.get() === doc) return;
        if (id !== recorded) store.history.record(label);
        store.restore(doc);
      });
      emit();
    },
    snapshot: () => untrack(assemble),
    serialize: () => serializeProject(untrack(assemble)),
    onEdit(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    remoteComing,
    onRemote(fn) {
      remoteListeners.add(fn);
      return () => {
        remoteListeners.delete(fn);
      };
    },
  };
}

/** A WrenchStore that always means the active form's: every signal reads
 *  (and every setter and command goes to) whichever store `active` holds
 *  when it is read, so a panel bound once follows the form the user is
 *  working on. */
export function createFollowStore(active: ReadSignal<WrenchStore>): WrenchStore {
  const s = () => active.get();
  const read = <T>(pick: (store: WrenchStore) => ReadSignal<T>): ReadSignal<T> => ({
    get: () => pick(s()).get(),
  });
  const write = <T>(pick: (store: WrenchStore) => Signal<T>): Signal<T> => ({
    get: () => pick(s()).get(),
    set: (value) => {
      // Signal's public void contract permits incidental returns. This
      // adapter forwards them while resolving the active signal at call time.
      const destination: { set(value: T): unknown } = pick(untrack(s));
      return destination.set(value);
    },
  });
  const now = () => untrack(s);
  return {
    doc: read((x) => x.doc),
    selection: write((x) => x.selection),
    selected: read((x) => x.selected),
    tool: write((x) => x.tool),
    sticky: read((x) => x.sticky),
    items: read((x) => x.items),
    formSize: read((x) => x.formSize),
    formName: read((x) => x.formName),
    status: read((x) => x.status),
    history: {
      canUndo: () => now().history.canUndo(),
      canRedo: () => now().history.canRedo(),
      undo: () => now().history.undo(),
      redo: () => now().history.redo(),
      sync: () => {
        now().history.sync();
      },
      timeline: () => s().history.timeline(),
      jumpTo: (position) => {
        now().history.jumpTo(position);
      },
      subscribe: (fn) => now().history.subscribe(fn),
      record: (label) => {
        now().history.record(label);
      },
    },
    editorEpoch: read((x) => x.editorEpoch),
    sections: read((x) => x.sections),
    values: read((x) => x.values),
    mixed: read((x) => x.mixed),
    defaults: read((x) => x.defaults),
    propertyKey: write((x) => x.propertyKey),
    propertySpec: read((x) => x.propertySpec),
    objects: read((x) => x.objects),
    selectedObject: read((x) => x.selectedObject),
    selectedTray: read((x) => x.selectedTray),
    selectObject: (value) => {
      now().selectObject(value);
    },
    addTrayItem: (kind, name) => now().addTrayItem(kind, name),
    setTrayData: (id, rows) => now().setTrayData(id, rows),
    bound: read((x) => x.bound),
    bindFormula: (key, formula, twoWay) => now().bindFormula(key, formula, twoWay),
    moveBinding: (fromId, fromKey, toId, toKey, formula, twoWay) =>
      now().moveBinding(fromId, fromKey, toId, toKey, formula, twoWay),
    unbind: (key) => now().unbind(key),
    setSpec: (key, value) => now().setSpec(key, value),
    connectToStore: (key, value, storeName, selection) =>
      now().connectToStore(key, value, storeName, selection),
    setFormulaText: (objectId, key, text, label) =>
      now().setFormulaText(objectId, key, text, label),
    editProperty: (edit) => now().editProperty(edit),
    setMobileOverride: (key, enabled) => now().setMobileOverride(key, enabled),
    hasMobileOverride: (key) => now().hasMobileOverride(key),
    setStateLook: (state, on) => now().setStateLook(state, on),
    hasStateLook: (state) => now().hasStateLook(state),
    typeToEditKey: () => now().typeToEditKey(),
    applyChange: (change) => {
      now().applyChange(change);
    },
    resizeForm: (width, height) => {
      now().resizeForm(width, height);
    },
    hugContents: (id, axes) => {
      now().hugContents(id, axes);
    },
    layoutChanged: () => {
      now().layoutChanged();
    },
    setLaidOut: (fn) => {
      now().setLaidOut(fn);
    },
    lockTool: (type) => {
      now().lockTool(type);
    },
    armCreate: (type, sticky) => {
      now().armCreate(type, sticky);
    },
    pointerTool: () => {
      now().pointerTool();
    },
    deleteSelection: () => {
      now().deleteSelection();
    },
    selectAll: () => {
      now().selectAll();
    },
    selectionOrder: read((x) => x.selectionOrder),
    clipboardVersion: read((x) => x.clipboardVersion),
    copy: () => now().copy(),
    cut: () => now().cut(),
    paste: () => now().paste(),
    canPaste: () => now().canPaste(),
    duplicate: () => now().duplicate(),
    wrapSelection: (direction) => now().wrapSelection(direction),
    bringToFront: () => now().bringToFront(),
    sendToBack: () => now().sendToBack(),
    format: (id) => now().format(id),
    formatEnabled: (id) => now().formatEnabled(id),
    nudge: (key) => now().nudge(key),
    commands: read((x) => x.commands),
    addCommand: (parent, index) => now().addCommand(parent, index),
    deleteCommands: (ids) => now().deleteCommands(ids),
    moveCommand: (id, parent, index) => now().moveCommand(id, parent, index),
    stepCommand: (id, step) => now().stepCommand(id, step),
    canStepCommand: (id, step) => now().canStepCommand(id, step),
    setCommandProp: (id, key, value) => now().setCommandProp(id, key, value),
    setCommandBind: (id, key, formula) => now().setCommandBind(id, key, formula),
    ensureCommandHandler: (id) => now().ensureCommandHandler(id),
    titleCommands: read((x) => x.titleCommands),
    setTitleCommands: (names) => now().setTitleCommands(names),
    toolbar: read((x) => x.toolbar),
    setToolbar: (spec) => now().setToolbar(spec),
    popups: read((x) => x.popups),
    addPopup: () => now().addPopup(),
    setPopupItems: (id, items) => now().setPopupItems(id, items),
    renamePopup: (id, name) => now().renamePopup(id, name),
    deletePopup: (id) => now().deletePopup(id),
    selectOnly: (id) => {
      now().selectOnly(id);
    },
    outline: read((x) => x.outline),
    renameObject: (id, name) => now().renameObject(id, name),
    applyRename: (change, label) => now().applyRename(change, label),
    selectOutline: (ids, focus) => {
      now().selectOutline(ids, focus);
    },
    placeInStack: (ids, index, parent) => now().placeInStack(ids, index, parent),
    previewFormSize: (size) => {
      now().previewFormSize(size);
    },
    setDesignFlag: (id, flag, on) => now().setDesignFlag(id, flag, on),
    load: (doc) => {
      now().load(doc);
    },
    snapshot: () => now().snapshot(),
    serialize: () => now().serialize(),
    code: read((x) => x.code),
    eventObjects: read((x) => x.eventObjects),
    setCode: (code) => {
      now().setCode(code);
    },
    ensureHandler: (object, event) => now().ensureHandler(object, event),
    newHandler: (event, name) => now().newHandler(event, name),
    addControlBelow: (type, name) => now().addControlBelow(type, name),
    setObjectProperty: (id, key, value) => now().setObjectProperty(id, key, value),
    setTabIndex: (id, index) => now().setTabIndex(id, index),
    addProcedure: (kind, name, params) => now().addProcedure(kind, name, params),
    running: write((x) => x.running),
    readOnly: write((x) => x.readOnly),
    applySynced: (doc, kind) => {
      now().applySynced(doc, kind);
    },
    useSharedHistory: (history) => {
      now().useSharedHistory(history);
    },
    restore: (doc) => {
      now().restore(doc);
    },
    onEdit: (fn) => now().onEdit(fn),
  };
}
