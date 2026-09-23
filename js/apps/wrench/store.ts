// Wrench designer store — everything reviewable without a widget: the
// document signal, selection (a computed filtered against live ids — derive,
// don't prune), the armed tool, the DesignSurface item list, the Properties
// window's sections/values, the undo history, and the commit of every
// designer gesture and property edit into form-model. Headless-importable.
//
// DesignSurface retains a control's wrapper by ITEM OBJECT IDENTITY, and the
// item carries its geometry, so a fresh item per gesture would dispose and
// rebuild the control widget on every move. The store therefore owns one
// mutable item per control id and updates its fields in place after a commit,
// publishing a new ARRAY of the same objects — the retained wrapper is simply
// repositioned.
//
// Undo is one snapshot per user step over the immutable document: a designer
// gesture, a property commit, a delete. A property edit that PREVIEWS
// (dragging a number, arrowing through colours) writes straight to the
// document without recording; its commit rewinds to the pre-gesture document,
// records that as the step, and applies the final value — so one step, landing
// where the user started. A cancel just rewinds. Undo/redo restore through the
// same funnel as an edit (save + dirty), never through `load`.
//
// Code is NOT part of the model's undo: the code editor keeps CodeMirror's own
// history (focus decides which undo a key drives). So an undo restores the
// snapshot's form and controls around the LIVE code, and every commit lets
// the code follow a name change — a renamed control's `Old_Event` handlers
// and a renamed form's class line — whether the rename came from Properties,
// an undo, or a redo. While a Run is live the document is read-only.

import { computed, signal, type ReadSignal, type Signal } from "../../../sdk/gui/reactive.ts";
import type {
  DesignChange,
  DesignItem,
  DesignSize,
  DesignTool,
} from "../../../sdk/gui/design-surface-geom.ts";
import type { PropertyEdit, PropertySection, PropertyValues } from "../../../sdk/gui/toolkit.ts";
import { createHistory } from "../../undo-history.ts";
import {
  ensureHandler as ensureHandlerIn,
  ensureMember,
  renameFormClass,
  renameHandlers,
  type Caret,
  type EventObject,
  type ProcedureKind,
} from "./code-model.ts";
import { eventObjects } from "./prelude.ts";
import { controlType, type PropSpec } from "./controls/registry.ts";
import {
  copyControls,
  duplicateControls,
  pasteControls,
  type ClipboardPayload,
} from "./clipboard.ts";
import {
  applyFormat,
  formatEnabled,
  nudgeControls,
  type FormatCommandId,
  type NudgeKey,
} from "./format.ts";
import {
  GRID,
  absoluteRect,
  addControl,
  bringToFront,
  deleteControls,
  applyRects,
  controlById as controlIn,
  flowOfControl,
  isContainerType,
  isFlowed,
  isLocked,
  moveControls,
  outlineTree,
  parentMap,
  placeInStack,
  reparentControls,
  setDesignFlag,
  resizeControl,
  selectionLabel,
  sendToBack,
  serializeForm,
  setCode as withCode,
  setTabIndex as setTabIndexIn,
  setFormProp,
  type ControlSpec,
  type DesignFlag,
  type FormDoc,
  type MenuItemSpec,
  type OutlineEntry,
  type ProjectNames,
} from "./form-model.ts";
import {
  addMenuItem,
  deleteMenuItems,
  findMenu,
  menuById,
  moveMenuItem,
  namedMenus,
  setMenuProp as setMenuPropIn,
  stepMenuItem,
  stepTarget,
  type MenuPropKey,
  type MenuStep,
} from "./menu-model.ts";
import { flexOf, flowedSizeKeys } from "./layout.ts";
import {
  applyPropertyEdit,
  defaultsFor,
  sectionsFor,
  sectionsSignature,
  specsFor,
  typeToEditKey,
  valuesFor,
} from "./props.ts";

export const UNDO_MAX = 100;
/** The Object selector's value while several controls are selected. */
export const MULTI_OBJECT = "*multi";

export interface ObjectOption {
  /** "" is the form. */
  readonly value: string;
  readonly label: string;
}

export interface WrenchDesignItem extends DesignItem {
  /** The live spec (replaced on every commit; the item object itself stays). */
  control: ControlSpec;
}

export interface WrenchHistory {
  canUndo(): boolean;
  canRedo(): boolean;
  undo(): boolean;
  redo(): boolean;
  /** Adopt the current document as the baseline (after load/revert). */
  sync(): void;
}

/** Where Copy puts controls and Paste reads them. The app owns ONE for all
 *  its windows so a paste can land in another open project. */
export interface WrenchClipboard {
  get(): ClipboardPayload | null;
  set(payload: ClipboardPayload): void;
  /** Bumped on every set, so a Paste button can re-check. */
  readonly changed: ReadSignal<number>;
}

export function memoryClipboard(): WrenchClipboard {
  let payload: ClipboardPayload | null = null;
  const changed = signal(0);
  return {
    changed,
    get: () => payload,
    set(next) {
      payload = next;
      changed.set(changed.get() + 1);
    },
  };
}

export interface WrenchStoreOptions {
  readonly clipboard?: WrenchClipboard;
  /** The designer grid step (Options); read at command time. */
  readonly grid?: () => number;
  /** Whether nudges move by the grid (Options ▸ Snap to Grid); off, an
   *  arrow moves one pixel, as Ctrl+arrow always does. */
  readonly snap?: () => boolean;
  /** Names code already means something else by, beyond the fixed list in
   *  form-model (the scripting system's per-app classes: Text, Mail…). */
  readonly reservedNames?: ReadonlySet<string>;
  /** Names the rest of the project uses (other forms, their controls,
   *  modules): a project is one Wren module, so a name is project-wide.
   *  Read at edit time. */
  readonly projectNames?: () => ProjectNames;
}

export interface WrenchStore {
  readonly doc: ReadSignal<FormDoc>;
  /** Written by DesignSurface; may briefly hold ids that no longer exist. */
  readonly selection: Signal<string[]>;
  /** The selection resolved against live controls, in z-order. */
  readonly selected: ReadSignal<readonly ControlSpec[]>;
  readonly tool: Signal<DesignTool>;
  /** A double-clicked Toolbox tool stays armed after each placement. */
  readonly sticky: ReadSignal<boolean>;
  readonly items: ReadSignal<readonly WrenchDesignItem[]>;
  readonly formSize: ReadSignal<DesignSize>;
  readonly formName: ReadSignal<string>;
  /** The status-bar readout. */
  readonly status: ReadSignal<string>;
  readonly history: WrenchHistory;
  /** Bumped when undo/redo discards an in-progress property draft. */
  readonly editorEpoch: ReadSignal<number>;

  // ── Properties window ────────────────────────────────────────────────
  /** The PropertyGrid's sections — memoized on the selection's SIGNATURE so a
   *  same-type selection change is a values-only push (no row rebuild). */
  readonly sections: ReadSignal<readonly PropertySection[]>;
  readonly values: ReadSignal<PropertyValues>;
  readonly mixed: ReadSignal<ReadonlySet<string>>;
  /** Each row's value on a fresh object of the selection's type; the grid
   *  bolds what differs. */
  readonly defaults: ReadSignal<PropertyValues>;
  /** The grid's selected row; kept across object changes (sticky). */
  readonly propertyKey: Signal<string | null>;
  /** The selected row's spec (label + description), if any. */
  readonly propertySpec: ReadSignal<PropSpec | null>;
  /** Object selector rows: the form first, then every control. */
  readonly objects: ReadSignal<readonly ObjectOption[]>;
  /** The object selector's value: the single selected id, or "" (form). */
  readonly selectedObject: ReadSignal<string>;
  selectObject(value: string): void;
  /** Apply one PropertyGrid edit (preview/commit/cancel). Returns the message
   *  to show when the value was rejected (the document is put back). */
  editProperty(edit: PropertyEdit): string | null;
  /** The row type-to-edit should land on for the current selection. */
  typeToEditKey(): string | null;

  /** Commit one DesignSurface gesture. A create returns the tool to pointer
   *  unless the tool is sticky. */
  applyChange(change: DesignChange): void;
  /** The form artboard's resize handles committed a size (one undo step). */
  resizeForm(width: number, height: number): void;
  /** Form Layout: the run window opens here (StartUpPosition becomes
   *  Manual); one undo step. */
  placeForm(left: number, top: number): void;
  /** Keep the armed Toolbox tool for repeated placements (a double-click). */
  lockTool(type: string): void;
  /** Arm click-to-place / draw-to-size for a registry type. `sticky` keeps
   *  it armed for repeated placements until Escape or the pointer tool. */
  armCreate(type: string, sticky?: boolean): void;
  pointerTool(): void;
  deleteSelection(): void;
  selectAll(): void;

  // ── Edit / Format (each one undo step) ─────────────────────────────────
  /** The selection in the order the user picked it (Format's reference is
   *  the first), filtered to live controls. */
  readonly selectionOrder: ReadSignal<readonly string[]>;
  /** Changes whenever the shared clipboard does (Paste enablement). */
  readonly clipboardVersion: ReadSignal<number>;
  copy(): boolean;
  cut(): boolean;
  paste(): boolean;
  canPaste(): boolean;
  duplicate(): boolean;
  bringToFront(): boolean;
  sendToBack(): boolean;
  format(id: FormatCommandId): boolean;
  formatEnabled(id: FormatCommandId): boolean;
  nudge(key: NudgeKey): boolean;
  /** Point the grid's selection at one control (a right-click on an
   *  unselected control selects it first). */
  selectOnly(id: string): void;

  // ── Outline panel ────────────────────────────────────────────────────
  /** The controls as a tree, each level bottom-first (array/z-order). */
  readonly outline: ReadSignal<readonly OutlineEntry[]>;
  /** Rename the form ("") or a control through the (Name) row's funnel:
   *  the same validation, handler/class rename in code, and one undo step.
   *  Returns the message to show when the name is refused. */
  renameObject(id: string, name: string): string | null;
  /** Apply the Outline's multi-selection. The form ("") is never selected
   *  together with controls: when `focus` (the row the gesture acted on) is
   *  the form it is selected alone, otherwise it drops out of `ids`. */
  selectOutline(ids: readonly string[], focus: string): void;
  /** Move controls, as one block keeping their relative order, to `index`
   *  among their container's other controls (0 = bottom); one step. With
   *  `parent` ("" = the form) they first move into that container, keeping
   *  where they are on the form as far as it fits. */
  placeInStack(ids: readonly string[], index: number, parent?: string): boolean;
  /** While the form's resize handle drags: show the controls where their
   *  anchors would put them at that size (null ends the preview). */
  previewFormSize(size: { width: number; height: number } | null): void;
  /** The Outline's per-control lock / eye; one step. */
  setDesignFlag(id: string, flag: DesignFlag, on: boolean): boolean;
  /** Replace the document wholesale (open, revert); clears the selection and
   *  does NOT count as a user edit. */
  load(doc: FormDoc): void;
  snapshot(): FormDoc;
  serialize(): string;
  // ── Code (F4) ────────────────────────────────────────────────────────
  readonly code: ReadSignal<string>;
  /** Objects code can handle events of: `Form`, then every control. */
  readonly eventObjects: ReadSignal<readonly EventObject[]>;
  /** A user edit in the code editor (not a model undo step). */
  setCode(code: string): void;
  /** Find or insert `<Object>_<Event>()`; the caret for its body, or null
   *  while the document is read-only. */
  ensureHandler(object: string, event: string): Caret | null;
  /** Tab-order view: give a control the next place in the Tab order (one
   *  undo step). */
  setTabIndex(id: string, index: number): boolean;
  /** Add Procedure: find or insert a member on the form's class. */
  addProcedure(kind: ProcedureKind, name: string, params?: readonly string[]): Caret | null;
  /** True while a Run is live: every edit is refused. */
  readonly running: Signal<boolean>;

  // ── Menus (F6; each edit one named History step) ─────────────────────
  /** The form's titlebar menu, top-level items first. */
  readonly menus: ReadSignal<readonly MenuItemSpec[]>;
  /** Add an item (or a separator) at `index` among `parent`'s children
   *  (null = the top level). Returns the new item's id, or null when the
   *  form is read-only. */
  addMenu(parent: string | null, index: number, separator?: boolean): string | null;
  /** Delete items with their submenus. */
  deleteMenus(ids: readonly string[]): boolean;
  /** Move an item (and its submenu) to `index` among `parent`'s children. */
  moveMenu(id: string, parent: string | null, index: number): boolean;
  /** Move Up / Move Down / Indent / Outdent. */
  stepMenu(id: string, step: MenuStep): boolean;
  canStepMenu(id: string, step: MenuStep): boolean;
  /** Set one property of an item; the message to show when it is refused. */
  setMenuProp(id: string, key: MenuPropKey, value: string | boolean | null): string | null;
  /** Find or insert the method that handles the item's Click — its Handler
   *  when set, else `<Name>_Click(event)`; the caret for its body. */
  ensureMenuHandler(id: string): Caret | null;

  /** Fires after every user-originated mutation with the new document. */
  onEdit(fn: (doc: FormDoc) => void): () => void;
}

export interface WrenchKey {
  readonly key: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly inText: boolean;
  readonly inLocalControl?: boolean;
}

export type WrenchKeyCommand =
  | { type: "run" }
  | { type: "restart" }
  | { type: "view-code" }
  | { type: "view-object" }
  | { type: "delete" }
  | { type: "select-all" }
  | { type: "pointer" }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "copy" }
  | { type: "cut" }
  | { type: "paste" }
  | { type: "duplicate" }
  | { type: "bring-front" }
  | { type: "send-back" }
  | { type: "print" }
  | { type: DebugCommand }
  | ({ type: "nudge" } & NudgeKey)
  /** A printable key with nothing focused that wants it: type-to-edit. */
  | { type: "type"; text: string };

/** The debugger's commands (F18), from VB6's own keys. */
export type DebugCommand =
  | "debug-break"
  | "debug-step-into"
  | "debug-step-over"
  | "debug-step-out"
  | "debug-run-to-cursor"
  | "debug-set-next"
  | "debug-toggle-breakpoint"
  | "debug-clear-breakpoints"
  | "debug-quick-watch";

/** VB6's debugging keys: F8 Step Into, Shift+F8 Step Over, Ctrl+Shift+F8
 *  Step Out, Ctrl+F8 Run To Cursor, F9 Toggle Breakpoint, Ctrl+Shift+F9
 *  Clear All Breakpoints, Ctrl+F9 Set Next Statement, Shift+F9 Quick Watch,
 *  Ctrl+Break Break. They work from anywhere, the code editor included. */
function debugKey(event: WrenchKey): DebugCommand | null {
  if (event.alt || event.meta) return null;
  const { ctrl, shift } = event;
  // Ctrl+Break arrives as "Cancel" (Chromium) or "Pause".
  if (ctrl && (event.key === "Cancel" || event.key === "Pause")) return "debug-break";
  if (event.key === "F8") {
    if (ctrl && shift) return "debug-step-out";
    if (ctrl) return "debug-run-to-cursor";
    return shift ? "debug-step-over" : "debug-step-into";
  }
  if (event.key === "F9") {
    if (ctrl && shift) return "debug-clear-breakpoints";
    if (ctrl) return "debug-set-next";
    return shift ? "debug-quick-watch" : "debug-toggle-breakpoint";
  }
  return null;
}

const ARROWS: Readonly<Record<string, { dx: number; dy: number }>> = {
  ArrowLeft: { dx: -1, dy: 0 },
  ArrowRight: { dx: 1, dy: 0 },
  ArrowUp: { dx: 0, dy: -1 },
  ArrowDown: { dx: 0, dy: 1 },
};

/** Typing always wins: nothing here fires while a text field has the input —
 *  that is what keeps Delete, ⌘A and undo from reaching the designer while a
 *  property field is being edited. A control that owns only some keys (the
 *  Properties grid's row navigation) still passes the project's undo and redo
 *  through, as the toolkit keymap passes every chord; the rest wait. */
export function wrenchKeyCommand(event: WrenchKey): WrenchKeyCommand | null {
  // VB6's function keys work from anywhere, the code editor included:
  // F5 Start, Shift+F5 Restart, F7 View Code, Shift+F7 View Object.
  if (!event.ctrl && !event.meta && !event.alt) {
    if (event.key === "F5") return { type: event.shift ? "restart" : "run" };
    if (event.key === "F7") return { type: event.shift ? "view-object" : "view-code" };
    // (VB6's F2 Object Browser is not bound: F2 is the desktop's own Run…
    // shortcut, and an app must not take a system key.)
  }
  const debug = debugKey(event);
  if (debug) return { type: debug };
  // Print… (Ctrl/⌘+P) from anywhere too: the browser's own print of the
  // whole desktop is never what the user means in Wrench.
  if ((event.ctrl || event.meta) && !event.alt && !event.shift && event.key.toLowerCase() === "p")
    return { type: "print" };
  if (event.inText || event.alt) return null;
  const mod = event.ctrl || event.meta;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (mod && key === "z") return { type: event.shift ? "redo" : "undo" };
  if (mod && key === "y") return { type: "redo" };
  if (event.inLocalControl) return null;
  if (mod && key === "a" && !event.shift) return { type: "select-all" };
  if (mod && !event.shift) {
    if (key === "c") return { type: "copy" };
    if (key === "x") return { type: "cut" };
    if (key === "v") return { type: "paste" };
    if (key === "d") return { type: "duplicate" };
    // VB6's own chords: Ctrl+J Bring to Front, Ctrl+K Send to Back.
    if (key === "j") return { type: "bring-front" };
    if (key === "k") return { type: "send-back" };
  }
  const arrow = ARROWS[event.key];
  // Arrows: grid step; Ctrl/⌘ 1 px; Shift resizes (VB6's designer keys).
  if (arrow) return { type: "nudge", ...arrow, ctrl: mod, shift: event.shift };
  if (mod) return null;
  if (key === "Delete" || key === "Backspace") return { type: "delete" };
  if (key === "Escape") return { type: "pointer" };
  if (event.key.length === 1 && event.key !== " ") return { type: "type", text: event.key };
  return null;
}

/** `next` with its code following any name change since `prev`: handlers of
 *  a renamed control, and the class line of a renamed form. An edit that set
 *  its own code is left alone. */
export function followNames(prev: FormDoc, next: FormDoc): FormDoc {
  if (next === prev || next.code !== prev.code) return next;
  let code = next.code;
  const renamed = (before: readonly { id: string; name: string }[], after: typeof before) => {
    const old = new Map(before.map((o) => [o.id, o.name]));
    for (const o of after) {
      const was = old.get(o.id);
      if (was !== undefined && was !== o.name)
        code = renameHandlers(code, prev.form.name, was, o.name);
    }
  };
  renamed(prev.controls, next.controls);
  if (prev.menus !== next.menus) renamed(namedMenus(prev.menus), namedMenus(next.menus));
  if (prev.form.name !== next.form.name)
    code = renameFormClass(code, prev.form.name, next.form.name);
  return code === next.code ? next : { ...next, code };
}

export function createWrenchStore(initial: FormDoc, options: WrenchStoreOptions = {}): WrenchStore {
  const clipboard = options.clipboard ?? memoryClipboard();
  const gridStep = options.grid ?? (() => GRID);
  const snapOn = options.snap ?? (() => true);
  const reservedNames = options.reservedNames;
  /** Names the rest of the project uses — what a menu item checks against
   *  (menu-model adds the form's own items and controls itself). */
  const projectElsewhere = (): ProjectNames => options.projectNames?.() ?? new Map();
  /** …plus this form's menu items: what a control's name checks against. */
  const elsewhere = (): ProjectNames => {
    const out = new Map(projectElsewhere());
    const d = doc.get();
    for (const m of namedMenus(d.menus)) out.set(m.name, `a menu item on ${d.form.name}`);
    return out;
  };
  const taken = (): ReadonlySet<string> => new Set(elsewhere().keys());
  const doc = signal<FormDoc>(initial);
  const selection = signal<string[]>([]);
  const tool = signal<DesignTool>({ kind: "pointer" });
  const sticky = signal(false);
  const items = signal<readonly WrenchDesignItem[]>([]);
  const retained = new Map<string, WrenchDesignItem>();
  const editListeners = new Set<(doc: FormDoc) => void>();
  const propertyKey = signal<string | null>(null);
  const running = signal(false);

  // The form size an Artboard drag is previewing; the items show the
  // anchored layout at that size without it being a document yet.
  let previewSize: { width: number; height: number } | null = null;
  function shown(next: FormDoc): FormDoc {
    return previewSize
      ? setFormProp(setFormProp(next, "width", previewSize.width), "height", previewSize.height)
      : next;
  }
  function syncItems(committed: FormDoc): void {
    const next = shown(committed);
    const keep = new Set<string>();
    const parents = parentMap(next.controls);
    const list = next.controls.map((control) => {
      const parent = parents.get(control.id) ?? undefined;
      const container = isContainerType(control.type);
      const flow = flowOfControl(control) ?? undefined;
      const parentFlow = parent ? flowOfControl(controlIn(next, parent)) : null;
      const flex = parentFlow ? flexOf(control.props, parentFlow) : undefined;
      // In a Row/Column a Fill control has no size of its own to drag.
      const keeps = parentFlow ? flowedSizeKeys(control.props, parentFlow) : null;
      const resizable = controlType(control.type).visual && (!keeps || keeps.width || keeps.height);
      keep.add(control.id);
      const min = controlType(control.type).minSize;
      let item = retained.get(control.id);
      if (!item) {
        item = {
          id: control.id,
          x: control.x,
          y: control.y,
          width: control.width,
          height: control.height,
          minWidth: min.width,
          minHeight: min.height,
          // A component (Timer) is one fixed-size tile.
          resizable,
          locked: isLocked(next, control),
          hidden: control.hidden === true,
          ...(parent ? { parent } : {}),
          ...(container ? { container } : {}),
          ...(flow ? { flow } : {}),
          ...(flex ? { flex } : {}),
          control,
        };
        retained.set(control.id, item);
      } else {
        item.x = control.x;
        item.y = control.y;
        item.width = control.width;
        item.height = control.height;
        item.locked = isLocked(next, control);
        item.hidden = control.hidden === true;
        item.parent = parent;
        item.flow = flow;
        item.flex = flex;
        item.resizable = resizable;
        item.control = control;
      }
      return item;
    });
    for (const id of retained.keys()) if (!keep.has(id)) retained.delete(id);
    items.set(list);
  }
  syncItems(initial);

  /** Publish a new document as a user edit (render, save, dirty). While the
   *  program runs only the code may change (Edit and Continue); the form and
   *  its controls stay as the program was started with them. */
  function commit(proposed: FormDoc): void {
    const current = doc.get();
    if (running.get() && (proposed.form !== current.form || proposed.controls !== current.controls))
      return;
    const next = followNames(doc.get(), proposed);
    if (next === doc.get()) return;
    doc.set(next);
    syncItems(next);
    const live = new Set(next.controls.map((c) => c.id));
    if (selection.get().some((id) => !live.has(id)))
      selection.set(selection.get().filter((id) => live.has(id)));
    for (const fn of editListeners) fn(next);
  }

  const history = createHistory<FormDoc>({
    snapshot: () => doc.get(),
    // The code editor owns code undo: restore the model around the live code.
    restore: (snapshot) => commit({ ...snapshot, code: doc.get().code }),
    max: UNDO_MAX,
  });
  history.sync();

  /** Record the current document as the state an undo returns to, then
   *  apply. `label` names the step in the History panel. */
  function record(next: FormDoc, label?: string): void {
    // A Run refuses the commit; recording first would leave a phantom step.
    if (next === doc.get() || running.get()) return;
    history.record(label);
    commit(next);
  }

  /** Record a menu edit as one named step; false when nothing changed. */
  function recordMenu(next: FormDoc, label: string): boolean {
    if (next === doc.get() || running.get()) return false;
    record(next, label);
    return true;
  }
  const menuName = (id: string) => {
    const item = menuById(doc.get(), id);
    return !item ? "" : item.separator ? "separator" : item.name;
  };

  const selected = computed(() => {
    const ids = selection.get();
    return doc.get().controls.filter((c) => ids.includes(c.id));
  });
  const selectedIds = computed(() => selected.get().map((c) => c.id));
  const selectionOrder = computed<readonly string[]>(() => {
    const live = new Set(doc.get().controls.map((c) => c.id));
    return selection.get().filter((id) => live.has(id));
  });

  /** Record `next` as one step and select `ids` (paste, duplicate). */
  function recordAndSelect(next: FormDoc, ids: string[]): boolean {
    if (next === doc.get()) return false;
    record(next);
    selection.set(ids);
    return true;
  }

  // ── Properties window ────────────────────────────────────────────────
  const sectionCache = new Map<string, readonly PropertySection[]>();
  const sections = computed(() => {
    const ids = selectedIds.get();
    const key = sectionsSignature(doc.get(), ids);
    let built = sectionCache.get(key);
    if (!built) {
      built = sectionsFor(specsFor(doc.get(), ids));
      sectionCache.set(key, built);
    }
    return built;
  });
  // Bumped when an edit is rejected or cancelled with the document unchanged,
  // so the grid re-seeds its editors from the (unchanged) values.
  const refresh = signal(0);
  const gridState = computed(() => {
    refresh.get();
    return valuesFor(doc.get(), selectedIds.get());
  });
  const propertySpec = computed(() => {
    const key = propertyKey.get();
    if (key === null) return null;
    return specsFor(doc.get(), selectedIds.get()).find((p) => p.key === key) ?? null;
  });
  const objects = computed<readonly ObjectOption[]>(() => {
    const d = doc.get();
    const count = selectedIds.get().length;
    return [
      // A multi-selection is no single object; the selector says so.
      ...(count > 1 ? [{ value: MULTI_OBJECT, label: `(${count} controls)` }] : []),
      { value: "", label: `${d.form.name}  Form` },
      ...d.controls.map((c) => ({
        value: c.id,
        label: `${c.name}  ${controlType(c.type).label}`,
      })),
    ];
  });
  const selectedObject = computed(() => {
    const ids = selectedIds.get();
    return ids.length > 1 ? MULTI_OBJECT : (ids[0] ?? "");
  });

  // Property edit in flight: the document as it was before the first preview.
  let editBase: { key: string; doc: FormDoc } | null = null;
  // Bumped after undo/redo so a drafted field drops its keystrokes. The grid
  // skips values echoes while drafting; without this the field would keep the
  // preview and a later commit would write it back.
  const editorEpoch = signal(0);

  /** Drop an in-flight property preview without recording a step. */
  function dropPreview(): void {
    if (!editBase) return;
    const base = editBase.doc;
    editBase = null;
    commit(base);
    refresh.set(refresh.get() + 1);
  }

  return {
    doc,
    selection,
    selected,
    tool,
    sticky,
    items,
    formSize: computed(() => ({ width: doc.get().form.width, height: doc.get().form.height })),
    formName: computed(() => doc.get().form.name),
    status: computed(() => selectionLabel(doc.get(), selection.get())),
    editorEpoch,
    history: {
      canUndo: () => history.canUndo(),
      canRedo: () => history.canRedo(),
      // A preview is not a step. Undo/redo first put the last commit back, so
      // the live preview is not what lands on the redo stack.
      undo: () => {
        dropPreview();
        const restored = history.undo();
        editorEpoch.set(editorEpoch.get() + 1);
        return restored;
      },
      redo: () => {
        dropPreview();
        const restored = history.redo();
        editorEpoch.set(editorEpoch.get() + 1);
        return restored;
      },
      sync: () => history.sync(),
    },

    sections,
    values: computed(() => gridState.get().values),
    mixed: computed(() => gridState.get().mixed),
    defaults: computed(() => defaultsFor(doc.get(), selectedIds.get())),
    propertyKey,
    propertySpec,
    objects,
    selectedObject,
    selectObject(value) {
      if (value === MULTI_OBJECT) return;
      selection.set(value ? [value] : []);
    },
    editProperty({ key, value, phase }) {
      if (running.get()) {
        refresh.set(refresh.get() + 1);
        return phase === "commit" ? "The program is running. End it to edit the form." : null;
      }
      const ids = selectedIds.get();
      if (editBase && editBase.key !== key) editBase = null;
      if (phase === "preview") {
        editBase ??= { key, doc: doc.get() };
        try {
          commit(
            applyPropertyEdit(doc.get(), ids, key, value, "preview", reservedNames, elsewhere()),
          );
        } catch {
          // A half-typed value that does not parse yet is not an error.
        }
        return null;
      }
      const base = editBase?.doc ?? doc.get();
      editBase = null;
      if (phase === "cancel") {
        commit(base);
        refresh.set(refresh.get() + 1);
        return null;
      }
      let next: FormDoc;
      try {
        next = applyPropertyEdit(base, ids, key, value, "commit", reservedNames, elsewhere());
      } catch (err) {
        commit(base);
        refresh.set(refresh.get() + 1);
        return (err as Error).message;
      }
      // One step: rewind to where the gesture started, record, land the value.
      commit(base);
      record(next);
      return null;
    },
    typeToEditKey() {
      return typeToEditKey(specsFor(doc.get(), selectedIds.get()), propertyKey.get());
    },

    applyChange(change) {
      const current = doc.get();
      if (change.type === "create") {
        const added = addControl(current, change.token, {
          taken: taken(),
          parent: change.parent ?? null,
          rect: change.dragged
            ? { x: change.x, y: change.y, width: change.width, height: change.height }
            : { x: change.x, y: change.y },
        });
        // Drawn into a Row/Column: at its place among the controls there.
        record(
          change.index === undefined
            ? added.doc
            : placeInStack(added.doc, [added.control.id], change.index),
        );
        selection.set([added.control.id]);
        if (!sticky.get()) tool.set({ kind: "pointer" });
      } else if (change.type === "move") {
        // Dropped into (or out of) a container: its frame, and on top there.
        const positions = change.positions;
        let next =
          change.parent !== undefined
            ? reparentControls(
                current,
                change.ids,
                change.parent,
                positions ? 0 : change.dx,
                positions ? 0 : change.dy,
              )
            : moveControls(current, change.ids, change.dx, change.dy);
        // Out of a Row/Column: where each was laid out, in the new frame.
        if (positions)
          next = applyRects(
            next,
            positions.flatMap((p) => {
              const c = controlIn(next, p.id);
              return c ? [{ id: p.id, x: p.x, y: p.y, width: c.width, height: c.height }] : [];
            }),
          );
        // Into (or within) a Row/Column: its place among the controls there.
        if (change.index !== undefined) next = placeInStack(next, change.ids, change.index);
        record(next);
      } else if (change.type === "resize") {
        // A control in a Row/Column keeps its (meaningless) Left/Top.
        const control = controlIn(current, change.id);
        record(
          resizeControl(
            current,
            change.id,
            control && isFlowed(current, change.id)
              ? { ...change, x: control.x, y: control.y }
              : change,
          ),
        );
      }
    },
    resizeForm(width, height) {
      record(setFormProp(setFormProp(doc.get(), "width", width), "height", height));
    },
    placeForm(left, top) {
      const at = (n: number) => Math.max(0, Math.round(n));
      record(
        setFormProp(
          setFormProp(setFormProp(doc.get(), "left", at(left)), "top", at(top)),
          "startPosition",
          "manual",
        ),
      );
    },
    armCreate(type, keep = false) {
      controlType(type); // throws on an unknown type
      sticky.set(keep);
      tool.set({ kind: "create", token: type });
    },
    lockTool(type) {
      controlType(type);
      sticky.set(true);
      tool.set({ kind: "create", token: type });
    },
    pointerTool() {
      sticky.set(false);
      tool.set({ kind: "pointer" });
    },
    deleteSelection() {
      const ids = selectedIds.get();
      if (!ids.length) return;
      record(deleteControls(doc.get(), ids));
      selection.set([]);
    },
    selectAll() {
      // What is on the surface: a hidden control is not swept up (and then
      // deleted) by Select All.
      selection.set(
        doc
          .get()
          .controls.filter((c) => !c.hidden)
          .map((c) => c.id),
      );
    },

    selectionOrder,
    clipboardVersion: clipboard.changed,
    copy() {
      const payload = copyControls(doc.get(), selectedIds.get());
      if (!payload) return false;
      clipboard.set(payload);
      return true;
    },
    cut() {
      const ids = selectedIds.get();
      const payload = copyControls(doc.get(), ids);
      if (!payload) return false;
      clipboard.set(payload);
      record(deleteControls(doc.get(), ids));
      selection.set([]);
      return true;
    },
    canPaste: () => (clipboard.get()?.controls.length ?? 0) > 0,
    paste() {
      const payload = clipboard.get();
      if (!payload) return false;
      // VB6 pastes into the selected container (a Frame), else the form.
      const [only, ...more] = selected.get();
      const into = only && !more.length && isContainerType(only.type) ? only.id : null;
      const pasted = pasteControls(doc.get(), payload, gridStep(), taken(), into);
      return recordAndSelect(pasted.doc, pasted.ids);
    },
    duplicate() {
      const out = duplicateControls(doc.get(), selectedIds.get(), gridStep(), taken());
      return recordAndSelect(out.doc, out.ids);
    },
    bringToFront() {
      const next = bringToFront(doc.get(), selectedIds.get());
      if (next === doc.get()) return false;
      record(next);
      return true;
    },
    sendToBack() {
      const next = sendToBack(doc.get(), selectedIds.get());
      if (next === doc.get()) return false;
      record(next);
      return true;
    },
    format(id) {
      const next = applyFormat(doc.get(), selectionOrder.get(), id, gridStep());
      if (next === doc.get()) return false;
      record(next);
      return true;
    },
    formatEnabled: (id) => formatEnabled(doc.get(), selectionOrder.get(), id),
    nudge(key) {
      const ids = selectionOrder.get();
      if (!ids.length) return false;
      // A held arrow is many steps, like any key repeat in VB6.
      record(nudgeControls(doc.get(), ids, snapOn() ? key : { ...key, ctrl: true }, gridStep()));
      return true;
    },
    selectOnly(id) {
      if (!selection.get().includes(id)) selection.set([id]);
    },
    outline: computed(() => {
      const controls = doc.get().controls;
      const parents = parentMap(controls);
      return outlineTree(controls, (c) => parents.get(c.id) ?? null);
    }),
    renameObject(id, name) {
      if (running.get()) return "The program is running. End it to edit the form.";
      // A Properties preview in flight is not part of this step.
      dropPreview();
      let next: FormDoc;
      try {
        next = applyPropertyEdit(
          doc.get(),
          id ? [id] : [],
          "name",
          name,
          "commit",
          reservedNames,
          elsewhere(),
        );
      } catch (err) {
        return (err as Error).message;
      }
      record(next);
      return null;
    },
    selectOutline(ids, focus) {
      if (focus === "") {
        selection.set([]);
        return;
      }
      const live = new Set(doc.get().controls.map((c) => c.id));
      selection.set(ids.filter((id) => live.has(id)));
    },
    previewFormSize(size) {
      previewSize = size;
      syncItems(doc.get());
    },
    placeInStack(ids, index, parent) {
      let base = doc.get();
      if (parent !== undefined) {
        const target = parent === "" ? null : parent;
        const parents = parentMap(base.controls);
        const moving = ids.filter((id) => (parents.get(id) ?? null) !== target);
        if (moving.length) {
          // Keep each control where it is on the form: shift it by the old
          // container's origin minus the new one's.
          const origin = (id: string | null) => (id ? absoluteRect(base, id) : null);
          const from = origin(parents.get(moving[0]!) ?? null);
          const to = origin(target);
          const moved = reparentControls(
            base,
            moving,
            target,
            (from?.x ?? 0) - (to?.x ?? 0),
            (from?.y ?? 0) - (to?.y ?? 0),
          );
          if (moved === base) return false;
          base = moved;
        }
      }
      const next = placeInStack(base, ids, index);
      if (next === doc.get() || running.get()) return false;
      record(next);
      return true;
    },
    setDesignFlag(id, flag, on) {
      const next = setDesignFlag(doc.get(), id, flag, on);
      if (next === doc.get() || running.get()) return false;
      record(next);
      return true;
    },
    load(next) {
      editBase = null;
      // Clear first: the toolbar's Undo/Redo read the stacks when doc changes.
      history.clear();
      doc.set(next);
      syncItems(next);
      selection.set([]);
      sticky.set(false);
      tool.set({ kind: "pointer" });
      history.sync();
    },
    code: computed(() => doc.get().code),
    eventObjects: computed(() => eventObjects(doc.get().controls, doc.get().menus)),
    setCode(code) {
      commit(withCode(doc.get(), code));
    },
    ensureHandler(object, event) {
      const d = doc.get();
      const target = eventObjects(d.controls, d.menus).find((o) => o.name === object);
      const params = target?.params?.[event] ?? [];
      const edit = ensureHandlerIn(d.code, d.form.name, object, event, params);
      commit(withCode(d, edit.source));
      return edit.caret;
    },
    setTabIndex(id, index) {
      const next = setTabIndexIn(doc.get(), id, index);
      if (next === doc.get()) return false;
      record(next);
      return true;
    },
    addProcedure(kind, name, params = []) {
      const d = doc.get();
      const edit = ensureMember(d.code, d.form.name, kind, name, params);
      commit(withCode(d, edit.source));
      return edit.caret;
    },
    running,

    menus: computed(() => doc.get().menus),
    addMenu(parent, index, separator = false) {
      if (running.get()) return null;
      const added = addMenuItem(doc.get(), {
        parent,
        index,
        separator,
        reserved: reservedNames,
        elsewhere: projectElsewhere(),
      });
      const label = separator ? "Add separator" : `Add menu item ${added.item.name}`;
      return recordMenu(added.doc, label) ? added.item.id : null;
    },
    deleteMenus(ids) {
      const names = ids.map(menuName).filter(Boolean);
      return recordMenu(
        deleteMenuItems(doc.get(), ids),
        names.length === 1 ? `Delete ${names[0]}` : `Delete ${names.length} menu items`,
      );
    },
    moveMenu(id, parent, index) {
      return recordMenu(moveMenuItem(doc.get(), id, parent, index), `Move ${menuName(id)}`);
    },
    stepMenu(id, step) {
      const verb = { up: "Move up", down: "Move down", indent: "Indent", outdent: "Outdent" }[step];
      return recordMenu(stepMenuItem(doc.get(), id, step), `${verb} ${menuName(id)}`);
    },
    canStepMenu: (id, step) => stepTarget(doc.get(), id, step) !== null,
    setMenuProp(id, key, value) {
      if (running.get()) return "The program is running. End it to edit the form.";
      const item = menuById(doc.get(), id);
      if (!item) return null;
      let next: FormDoc;
      try {
        next = setMenuPropIn(doc.get(), id, key, value, {
          reserved: reservedNames,
          elsewhere: projectElsewhere(),
        });
      } catch (err) {
        return (err as Error).message;
      }
      const shown = key === "name" ? String(value) : JSON.stringify(value);
      recordMenu(
        next,
        key === "name"
          ? `Rename ${item.name} → ${shown}`
          : `${item.name} ${key[0]!.toUpperCase()}${key.slice(1)} → ${shown}`,
      );
      return null;
    },
    ensureMenuHandler(id) {
      const d = doc.get();
      const item = findMenu(d.menus, id)?.item;
      if (!item || item.separator) return null;
      const edit = item.handler
        ? ensureMember(d.code, d.form.name, "method", item.handler, ["event"])
        : ensureHandlerIn(d.code, d.form.name, item.name, "Click", ["event"]);
      commit(withCode(d, edit.source));
      return edit.caret;
    },
    snapshot: () => doc.get(),
    serialize: () => serializeForm(doc.get()),
    onEdit(fn) {
      editListeners.add(fn);
      return () => {
        editListeners.delete(fn);
      };
    },
  };
}
