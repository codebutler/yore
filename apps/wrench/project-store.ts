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
// asks first (index.ts). A project keeps at least one form, so the panels
// always have a form to show; `Main.run()` can still be the startup object.

import {
  computed,
  root,
  signal,
  untrack,
  type ReadSignal,
  type Signal,
} from "../../sdk/std/signal.ts";
import { ensureMember, type Caret, type ProcedureKind } from "../../sdk/wren/runtime/code-model.ts";
import {
  PROJECT_VERSION,
  addForm as addFormTo,
  addModule as addModuleTo,
  formById,
  moduleById,
  projectNames,
  removeForm as removeFormFrom,
  removeModule as removeModuleFrom,
  renameModule as renameModuleIn,
  serializeProject,
  setModuleCode as withModuleCode,
  setProjectInfo,
  shareProject,
  type ModuleDoc,
  type ProjectDoc,
  type ProjectInfo,
} from "../../sdk/wren/runtime/project-model.ts";
import {
  createWrenchStore,
  type EditInfo,
  type WrenchStore,
  type WrenchStoreOptions,
} from "./store.ts";

/** The project window itself; editor windows have keys of their own. */
export const MAIN_WINDOW = "main";

/** A tab in the document well: a form's designer, a form's or module's
 *  code, or the read-only declaration of a class with no user source (the
 *  Wren language service's). The id is `design:<formId>`, `code:<unitId>` or
 *  `decl:<ClassName>`. */
export interface ProjectTab {
  readonly id: string;
  readonly kind: "design" | "code" | "decl";
  /** The form or module it shows; a declaration's class name. */
  readonly unit: string;
}

export function designTabId(formId: string): string {
  return `design:${formId}`;
}
export function codeTabId(unitId: string): string {
  return `code:${unitId}`;
}
export function declTabId(className: string): string {
  return `decl:${className}`;
}
export function parseTabId(id: string): ProjectTab | null {
  const at = id.indexOf(":");
  const kind = id.slice(0, at);
  if (kind !== "design" && kind !== "code" && kind !== "decl") return null;
  return { id, kind, unit: id.slice(at + 1) };
}

/** What a project's renames go through (refactor.ts's WrenchRefactor). */
export interface RenameEngine {
  /** A control, a menu item, or the form itself (objectId ""). */
  renameObject(formId: string, objectId: string, name: string): string | null;
  renameModule(moduleId: string, name: string): string | null;
}

export interface FormEntry {
  readonly id: string;
  readonly store: WrenchStore;
}

export interface ProjectStore {
  /** The whole project, assembled from the form stores. */
  readonly project: ReadSignal<ProjectDoc>;
  readonly forms: ReadSignal<readonly FormEntry[]>;
  readonly modules: ReadSignal<readonly ModuleDoc[]>;
  readonly info: ReadSignal<ProjectInfo>;
  storeOf(formId: string): WrenchStore | undefined;
  /** The form the panels show: the last form whose tab was active. */
  readonly activeForm: ReadSignal<string>;
  /** The active form's store, and a store that always forwards to it. */
  readonly active: ReadSignal<WrenchStore>;
  readonly follow: WrenchStore;

  // ── Document well ────────────────────────────────────────────────────
  readonly tabs: ReadSignal<readonly ProjectTab[]>;
  /** The tab in front: the front window's active tab. Writing an id
   *  activates it in its window and brings that window to the front. */
  readonly activeTab: Signal<string | null>;
  /** The tabs of one window (`MAIN_WINDOW`, or an editor window's key). */
  tabsIn(window: string): ReadSignal<readonly ProjectTab[]>;
  /** One window's active tab — what that window's document layout binds. */
  activeIn(window: string): Signal<string | null>;
  /** The window the user last worked in. */
  readonly frontWindow: ReadSignal<string>;
  focusWindow(window: string): void;
  /** A tab dropped into another window: its record moves there. */
  moveTabToWindow(tabId: string, window: string): void;
  /** An editor window closed: its tabs come back to the main window. */
  windowClosed(window: string): void;
  /** Open (or bring forward) a form's designer / a form's or module's code. */
  openDesign(formId: string): void;
  openCode(unitId: string): void;
  /** A class's read-only declaration tab. */
  openDeclaration(className: string): void;
  closeTab(tabId: string): void;
  /** Reopen stored tab ids (a saved layout): the design and code tabs whose
   *  form or module still exists, replacing the open ones. Declarations are
   *  not reopened. Returns the ids opened; none opened changes nothing. */
  restoreTabs(ids: readonly string[]): string[];

  // ── Project edits ────────────────────────────────────────────────────
  addForm(): string;
  addModule(): string;
  /** Refused (a message) when it is the project's last form. */
  removeForm(formId: string): string | null;
  removeModule(moduleId: string): void;
  /** The message to show when the name is refused. Through the rename
   *  engine when one is set, so every reference follows. */
  renameModule(moduleId: string, name: string): string | null;
  /** Rename the module itself (name and class line), not its references:
   *  the engine's model half. */
  applyModuleRename(moduleId: string, name: string): string | null;
  /** The rename engine (refactor.ts) the forms' (Name) rows and the
   *  modules' renames go through; null renames the object alone. */
  setRenameEngine(engine: RenameEngine | null): void;
  moduleCode(moduleId: string): ReadSignal<string>;
  setModuleCode(moduleId: string, code: string): void;
  /** Add Procedure on a module: find or insert a member on its class. */
  addModuleProcedure(
    moduleId: string,
    kind: ProcedureKind,
    name: string,
    params?: readonly string[],
  ): Caret | null;
  setInfo(info: Partial<ProjectInfo>): void;

  /** True while a Run is live: forms and the project's shape are locked;
   *  code (forms' and modules') stays editable for Edit and Continue. */
  readonly running: Signal<boolean>;
  /** True while nothing may be edited, code included (a YoreLink peer with
   *  no verified host). */
  readonly readOnly: Signal<boolean>;
  /** Replace the project wholesale (open): not a user edit. */
  load(project: ProjectDoc): void;
  /** Revert to ▸ / Restore a saved version: the window history (the active
   *  form's) has just recorded the step, so that form takes its document as
   *  the step's change; every other form that differs records a "Restore"
   *  step of its own (undo is per form). Nothing is cleared. */
  restore(project: ProjectDoc, label: string): void;
  /** Take the project as the shared session now has it: every form store is
   *  reconciled in place (store.applySynced), forms that arrived get stores,
   *  forms that went drop theirs and their tabs. Nothing else is reset. */
  applySynced(project: ProjectDoc, info?: { remote?: boolean }): void;
  snapshot(): ProjectDoc;
  serialize(): string;
  /** Fires after every change, with the new project and what kind it was
   *  (store.ts EditInfo): a preview, or one from the shared session. */
  onEdit(fn: (project: ProjectDoc, info: EditInfo) => void): () => void;
}

const READ_ONLY = "This copy is read only until the host is back.";

export function createProjectStore(
  initial: ProjectDoc,
  options: WrenchStoreOptions = {},
): ProjectStore {
  const entries = signal<readonly FormEntry[]>([]);
  const modules = signal<readonly ModuleDoc[]>(initial.modules);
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
  function activeIn(window: string): Signal<string | null> {
    let active = actives.get(window);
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
      actives.set(window, active);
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
      const window = windowOf(id);
      front.set(window);
      activeIn(window).set(id);
    },
  };
  const windowTabs = new Map<string, ReadSignal<readonly ProjectTab[]>>();
  function tabsIn(window: string): ReadSignal<readonly ProjectTab[]> {
    let list = windowTabs.get(window);
    if (!list) {
      // Owned by the store, not by whichever view asked first: a view that is
      // disposed (a reload into this store) must not take the list with it.
      list = root(() =>
        computed(() => {
          const where = placement.get();
          return tabs.get().filter((tab) => (where.get(tab.id) ?? MAIN_WINDOW) === window);
        }),
      );
      windowTabs.set(window, list);
    }
    return list;
  }
  /** Forget tabs that left, clearing a window's active tab when it went. */
  function forgetTabs(removed: readonly string[]): void {
    if (!removed.length) return;
    const where = new Map(untrack(() => placement.get()));
    for (const id of removed) {
      const window = where.get(id) ?? MAIN_WINDOW;
      if (untrack(() => activeIn(window).get()) === id) activeIn(window).set(null);
      where.delete(id);
    }
    placement.set(where);
  }
  const listeners = new Set<(project: ProjectDoc, info: EditInfo) => void>();
  const unlistens = new Map<string, () => void>();
  const runningFlag = signal(false);
  const readOnlyFlag = signal(false);
  // While applySynced reconciles several form stores, their own edits are
  // reported once, together.
  let batching = false;
  let renameEngine: RenameEngine | null = null;

  function assemble(): ProjectDoc {
    return {
      version: PROJECT_VERSION,
      project: info.get(),
      forms: entries.get().map((e) => ({ id: e.id, doc: e.store.doc.get() })),
      modules: modules.get(),
    };
  }
  // Reads every form store's document, so it follows each commit.
  const project = computed(assemble);

  function emit(kind: EditInfo = {}): void {
    const next = untrack(assemble);
    for (const fn of listeners) fn(next, kind);
  }

  function makeStore(id: string, doc: ProjectDoc["forms"][number]["doc"]): FormEntry {
    const store = createWrenchStore(doc, {
      ...options,
      // A project is one Wren module: the other forms' names, their
      // controls, and the modules are taken.
      projectNames: () => projectNames(untrack(assemble), id),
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
    return { id, store };
  }

  function dropStore(id: string): void {
    unlistens.get(id)?.();
    unlistens.delete(id);
  }

  entries.set(initial.forms.map((f) => makeStore(f.id, f.doc)));

  /** Start with the startup form's designer open (or the first form's). */
  function openInitialTabs(p: ProjectDoc): void {
    placement.set(new Map());
    front.set(MAIN_WINDOW);
    const first = formById(p, p.project.startup) ?? p.forms[0];
    if (!first) {
      tabs.set([]);
      activeTab.set(null);
      return;
    }
    tabs.set([{ id: designTabId(first.id), kind: "design", unit: first.id }]);
    activeTab.set(designTabId(first.id));
    lastForm.set(first.id);
  }
  openInitialTabs(initial);

  const storeOf = (formId: string) => entries.get().find((e) => e.id === formId)?.store;

  // The panels' form: a form tab's form when one is active, else the last.
  const activeForm = computed(() => {
    const tab = parseTabId(activeTab.get() ?? "");
    const ids = entries.get().map((e) => e.id);
    if (tab && ids.includes(tab.unit)) return tab.unit;
    const last = lastForm.get();
    return ids.includes(last) ? last : (ids[0] ?? "");
  });
  const active = computed(() => storeOf(activeForm.get()) ?? entries.get()[0]!.store);

  function open(tab: ProjectTab): void {
    if (!tabs.get().some((t) => t.id === tab.id)) tabs.set([...tabs.get(), tab]);
    activeTab.set(tab.id);
    if (entries.get().some((e) => e.id === tab.unit)) lastForm.set(tab.unit);
  }

  function closeTabsOf(unit: string): void {
    const left = tabs.get().filter((t) => t.unit !== unit);
    if (left.length === tabs.get().length) return;
    const removed = tabs
      .get()
      .filter((t) => t.unit === unit)
      .map((t) => t.id);
    tabs.set(left);
    forgetTabs(removed);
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
      const kept: FormEntry[] = next.forms.map((f) => {
        const had = before.get(f.id);
        if (!had) return makeStore(f.id, f.doc);
        update(had.store, f.doc, f.id);
        return had;
      });
      for (const id of before.keys())
        if (!next.forms.some((f) => f.id === id)) {
          closeTabsOf(id);
          dropStore(id);
        }
      for (const m of untrack(() => modules.get()))
        if (!next.modules.some((n) => n.id === m.id)) closeTabsOf(m.id);
      entries.set(kept);
      if (!kept.some((e) => e.id === untrack(() => lastForm.get()))) lastForm.set(kept[0]!.id);
      modules.set(next.modules);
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
    info.set(next.project);
    emit();
  }

  return {
    project,
    forms: entries,
    modules,
    info,
    storeOf,
    activeForm,
    active,
    follow: followStore,

    tabs,
    activeTab,
    tabsIn,
    activeIn,
    frontWindow: front,
    focusWindow: (window) => front.set(window),
    moveTabToWindow(tabId, window) {
      if (!tabs.get().some((t) => t.id === tabId)) return;
      const where = new Map(placement.get());
      if (window === MAIN_WINDOW) where.delete(tabId);
      else where.set(tabId, window);
      placement.set(where);
      front.set(window);
      activeIn(window).set(tabId);
    },
    windowClosed(window) {
      if (window === MAIN_WINDOW) return;
      const where = new Map(placement.get());
      for (const [id, home] of where) if (home === window) where.delete(id);
      placement.set(where);
      actives.delete(window);
      windowTabs.delete(window);
      if (front.get() === window) front.set(MAIN_WINDOW);
    },
    openDesign: (formId) => open({ id: designTabId(formId), kind: "design", unit: formId }),
    openCode: (unitId) => open({ id: codeTabId(unitId), kind: "code", unit: unitId }),
    openDeclaration: (className) =>
      open({ id: declTabId(className), kind: "decl", unit: className }),
    restoreTabs(ids) {
      const known = new Set([
        ...untrack(() => entries.get()).map((e) => e.id),
        ...untrack(() => modules.get()).map((m) => m.id),
      ]);
      const reopen: ProjectTab[] = [];
      for (const id of ids) {
        const tab = parseTabId(id);
        if (!tab || tab.kind === "decl" || !known.has(tab.unit)) continue;
        if (tab.kind === "design" && !untrack(() => entries.get()).some((e) => e.id === tab.unit))
          continue;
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
      activeTab.set(reopen[0]!.id);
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
      const form = formById(next, id)!;
      entries.set([...entries.get(), makeStore(id, form.doc)]);
      emit();
      open({ id: designTabId(id), kind: "design", unit: id });
      return id;
    },
    addModule() {
      if (runningFlag.get() || readOnlyFlag.get()) return "";
      const { project: next, id } = addModuleTo(untrack(assemble));
      editProject(next);
      open({ id: codeTabId(id), kind: "code", unit: id });
      return id;
    },
    removeForm(formId) {
      if (readOnlyFlag.get()) return READ_ONLY;
      if (runningFlag.get()) return "The program is running. End it to change the project.";
      if (entries.get().length <= 1) return "A project keeps at least one form.";
      const next = removeFormFrom(untrack(assemble), formId);
      closeTabsOf(formId);
      dropStore(formId);
      entries.set(entries.get().filter((e) => e.id !== formId));
      if (lastForm.get() === formId) lastForm.set(entries.get()[0]!.id);
      editProject(next);
      return null;
    },
    removeModule(moduleId) {
      if (runningFlag.get() || readOnlyFlag.get()) return;
      closeTabsOf(moduleId);
      editProject(removeModuleFrom(untrack(assemble), moduleId));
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

    running: {
      get: () => runningFlag.get(),
      set(on) {
        runningFlag.set(on);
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
      reconcile(next, (store, doc) => store.applySynced(doc, kind));
      emit({ synced: true, ...kind });
    },
    load(next) {
      // Reconcile by id: a form that is still there keeps its store (and the
      // designer bound to it); new forms get stores; gone ones drop theirs.
      const before = new Map(untrack(() => entries.get()).map((e) => [e.id, e]));
      const kept: FormEntry[] = next.forms.map((f) => {
        const had = before.get(f.id);
        if (!had) return makeStore(f.id, f.doc);
        had.store.load(f.doc);
        return had;
      });
      for (const id of before.keys()) if (!next.forms.some((f) => f.id === id)) dropStore(id);
      entries.set(kept);
      modules.set(next.modules);
      info.set(next.project);
      const units = new Set([...next.forms.map((f) => f.id), ...next.modules.map((m) => m.id)]);
      const left = tabs.get().filter((t) => units.has(t.unit));
      if (left.length) {
        const removed = tabs
          .get()
          .filter((t) => !units.has(t.unit))
          .map((t) => t.id);
        tabs.set(left);
        forgetTabs(removed);
        if (!left.some((t) => t.id === activeTab.get())) activeTab.set(left[0]!.id);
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
    set: (value) => pick(untrack(s)).set(value),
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
      sync: () => now().history.sync(),
      timeline: () => s().history.timeline(),
      jumpTo: (position) => now().history.jumpTo(position),
      subscribe: (fn) => now().history.subscribe(fn),
      record: (label) => now().history.record(label),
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
    selectObject: (value) => now().selectObject(value),
    editProperty: (edit) => now().editProperty(edit),
    typeToEditKey: () => now().typeToEditKey(),
    applyChange: (change) => now().applyChange(change),
    resizeForm: (width, height) => now().resizeForm(width, height),
    hugContents: (id, axes) => now().hugContents(id, axes),
    layoutChanged: () => now().layoutChanged(),
    setLaidOut: (fn) => now().setLaidOut(fn),
    lockTool: (type) => now().lockTool(type),
    armCreate: (type, sticky) => now().armCreate(type, sticky),
    pointerTool: () => now().pointerTool(),
    deleteSelection: () => now().deleteSelection(),
    selectAll: () => now().selectAll(),
    selectionOrder: read((x) => x.selectionOrder),
    clipboardVersion: read((x) => x.clipboardVersion),
    copy: () => now().copy(),
    cut: () => now().cut(),
    paste: () => now().paste(),
    canPaste: () => now().canPaste(),
    duplicate: () => now().duplicate(),
    bringToFront: () => now().bringToFront(),
    sendToBack: () => now().sendToBack(),
    format: (id) => now().format(id),
    formatEnabled: (id) => now().formatEnabled(id),
    nudge: (key) => now().nudge(key),
    menus: read((x) => x.menus),
    addMenu: (parent, index, separator) => now().addMenu(parent, index, separator),
    deleteMenus: (ids) => now().deleteMenus(ids),
    moveMenu: (id, parent, index) => now().moveMenu(id, parent, index),
    stepMenu: (id, step) => now().stepMenu(id, step),
    canStepMenu: (id, step) => now().canStepMenu(id, step),
    setMenuProp: (id, key, value) => now().setMenuProp(id, key, value),
    ensureMenuHandler: (id) => now().ensureMenuHandler(id),
    selectOnly: (id) => now().selectOnly(id),
    outline: read((x) => x.outline),
    renameObject: (id, name) => now().renameObject(id, name),
    applyRename: (change, label) => now().applyRename(change, label),
    selectOutline: (ids, focus) => now().selectOutline(ids, focus),
    placeInStack: (ids, index, parent) => now().placeInStack(ids, index, parent),
    previewFormSize: (size) => now().previewFormSize(size),
    setDesignFlag: (id, flag, on) => now().setDesignFlag(id, flag, on),
    load: (doc) => now().load(doc),
    snapshot: () => now().snapshot(),
    serialize: () => now().serialize(),
    code: read((x) => x.code),
    eventObjects: read((x) => x.eventObjects),
    setCode: (code) => now().setCode(code),
    ensureHandler: (object, event) => now().ensureHandler(object, event),
    newHandler: (event, name) => now().newHandler(event, name),
    addNamedControl: (type, name) => now().addNamedControl(type, name),
    setTabIndex: (id, index) => now().setTabIndex(id, index),
    addProcedure: (kind, name, params) => now().addProcedure(kind, name, params),
    running: write((x) => x.running),
    readOnly: write((x) => x.readOnly),
    applySynced: (doc, kind) => now().applySynced(doc, kind),
    useSharedHistory: (history) => now().useSharedHistory(history),
    restore: (doc) => now().restore(doc),
    onEdit: (fn) => now().onEdit(fn),
  };
}
