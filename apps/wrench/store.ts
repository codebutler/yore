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
//
// In a YoreLink session (collab-sync.ts) two more doors open: applySynced
// takes a document another peer (or this peer's own undo) produced — shared
// structurally, never followNames'd again, never a step — and
// useSharedHistory swaps the snapshot history for a Y.UndoManager-backed one,
// because restoring a snapshot would clobber what the other peers did since.
// Listeners learn which kind each change was (EditInfo): a Properties preview
// is reported but is not shared until its commit.

import {
  formatShortcut,
  shortcutPlatform,
  standardChord,
  type ShortcutPlatform,
  type StandardCommand,
} from "../../sdk/gui/shortcuts.ts";
import { computed, signal, type ReadSignal, type Signal } from "../../sdk/std/signal.ts";
import type {
  DesignChange,
  DesignFlow,
  DesignItem,
  DesignSize,
  DesignTool,
} from "../../sdk/gui/design-surface-geom.ts";
import type {
  PropertyBinding,
  PropertyEdit,
  PropertySection,
  PropertyValue,
  PropertyValues,
} from "../../sdk/gui/toolkit.ts";
import { createHistory, type HistoryLabel, type HistoryTimeline } from "../../sdk/lib/history.ts";
import { itemAt } from "../../sdk/std/array.ts";
import { propertyAt } from "../../sdk/std/record.ts";
import { FORMAT_COMMANDS } from "./format.ts";
import { wrapControls, type BoxDirection, type MeasuredControl } from "./wrap.ts";
import {
  FORM_OBJECT,
  ensureMember,
  findClass,
  handlerParams,
  outline,
  renameFormClass,
  suggestedHandlerName,
  type Caret,
  type EventObject,
  type ProcedureKind,
} from "../../sdk/wren/runtime/code-model.ts";
import { eventObjects } from "../../sdk/wren/runtime/prelude.ts";
import {
  STATE_LABELS,
  stateDebug,
  stateField,
  type StateName,
} from "../../sdk/wren/runtime/state-looks.ts";
import { ensureImports, typeClassNames } from "../../sdk/wren/language/type-imports.ts";
import { importInsertion } from "../../sdk/wren/language/imports.ts";
import { tokenize } from "../../sdk/wren/outline.ts";
import {
  BUILTIN_CONTROLS,
  controlShape,
  type ControlRegistry,
  type PropSpec,
} from "../../sdk/wren/runtime/controls/registry.ts";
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
  addTrayItem as addTrayItemIn,
  controlById as controlIn,
  flowOfControl,
  removeTrayItems,
  renameTrayItem,
  setBind,
  setSpec as setSpecIn,
  setTrayField,
  setTrayHandler,
  trayItemById,
  isFlowed,
  isLocked,
  moveControls,
  outlineTree,
  parentMap,
  placeInStack,
  renameControl,
  renameForm,
  reparentControls,
  setDesignFlag,
  setProp,
  setMobileOverride as setMobileValue,
  removeMobileOverride as removeMobileValue,
  setStateLook as setStateLookIn,
  fitHuggingBoxes,
  resizeControl,
  selectionLabel,
  sendToBack,
  serializeForm,
  setCode as withCode,
  setTabIndex as setTabIndexIn,
  setFormProp,
  setFormHandler,
  setHandler,
  shareForm,
  validateControlName,
  type ControlSpec,
  type DesignFlag,
  type WindowDoc,
  type CommandSpec,
  type FormToolbarSpec,
  type OutlineEntry,
  type PopupSpec,
  type ProjectNames,
} from "../../sdk/wren/runtime/form-model.ts";
import {
  addCommand,
  addPopup as addPopupIn,
  commandById,
  deleteCommands,
  deletePopup as deletePopupIn,
  findCommand,
  moveCommand,
  popupById,
  renamePopup as renamePopupIn,
  setCommandBind,
  setCommandProp,
  setPopupItems as setPopupItemsIn,
  setToolbar as setToolbarIn,
  stepCommand,
  stepTarget,
  type CommandPropKey,
  type CommandStep,
} from "../../sdk/wren/runtime/command-model.ts";
import { SIZING_KEY, axisMode, modesOf, type Axis } from "../../sdk/wren/runtime/layout.ts";
import {
  CODE_ACTIONS_CHORD,
  FORMAT_DOCUMENT_CHORD,
  GO_TO_FILE_SYMBOL_CHORD,
  GO_TO_SYMBOL_CHORD,
  SAVE_CHORD,
} from "../../sdk/wren/language/keys.ts";
import {
  applyPropertyEdit,
  basePropertyKey,
  canOverrideOnMobile,
  defaultsFor,
  mobileKeysFor,
  parseStatePropertyKey,
  sharedStates,
  stateFieldSpec,
  storedMobileValue,
  sectionsFor,
  sectionsSignature,
  specsFor,
  typeToEditKey,
  valuesFor,
  applyTrayEdit,
  eventOfKey,
  traySignature,
  traySpecsFor,
  trayValuesFor,
  trayDefaultsFor,
  type LaidOut,
} from "./props.ts";
import { trayKind, trayRowWith } from "../../sdk/wren/runtime/tray-model.ts";
import {
  REPEATER_ITEMS_KEY,
  REPEATER_SELECTED_KEY,
  cellTemplatesOf,
} from "../../sdk/wren/runtime/repeater-model.ts";
import {
  parseSpecFormulaKey,
  specOf,
  withSpecFormula,
  type DesignJson,
} from "../../sdk/wren/runtime/spec-model.ts";

export const UNDO_MAX = 100;
const PREVIEW: EditInfo = { preview: true };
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

/** A grid's child spans its stored Column Span (a bad one the surface reads
 *  as one); a control in any other flow has none. */
function spanIn(
  doc: WindowDoc,
  control: ControlSpec,
  parent: string | undefined,
): number | undefined {
  const stored = control.props.colSpan;
  return parent !== undefined &&
    typeof stored === "number" &&
    flowOfControl(controlIn(doc, parent))?.direction === "grid"
    ? stored
    : undefined;
}

/** The flow a control lays its children out in on the designer (none for a
 *  Toolbar, which lays them out itself, or a control that does not flow). */
function designFlowOf(control: ControlSpec): DesignFlow | undefined {
  return controlShape(control.type).ownFlow ? undefined : (flowOfControl(control) ?? undefined);
}

/** The items of the mobile preview: the base items placed, sized and flowed
 *  as the mobile document (`withMobileOverrides`) has them, and not editable. */
export function mobilePreviewItems(
  items: readonly WrenchDesignItem[],
  mobile: WindowDoc,
): readonly WrenchDesignItem[] {
  const controls = new Map(mobile.controls.map((control) => [control.id, control]));
  const parents = parentMap(mobile.controls);
  return items.map((item) => {
    const control = controls.get(item.id) ?? item.control;
    const flow = designFlowOf(control);
    const span = spanIn(mobile, control, parents.get(control.id) ?? undefined);
    return {
      ...item,
      span,
      x: control.x,
      y: control.y,
      width: control.width,
      height: control.height,
      sizing: modesOf(control.props),
      flow,
      control,
      hidden: offSurface(control),
      locked: true,
      resizable: false,
    };
  });
}

/** Whether a control stays off the design surface: hidden with the
 *  Outline's eye, or its Visible row is off (in the shown variant, so a
 *  phone-only control is drawn in the mobile preview and not on the
 *  desktop form). The Outline still lists it and Properties edits it. A
 *  Visible bound to a formula is drawn: its value is the run's. */
export function offSurface(control: ControlSpec): boolean {
  return control.hidden === true || (control.props.visible === false && !control.binds?.visible);
}

/** The form's undo history, named steps included (the History panel reads
 *  it through setWindowHistory). Solo it is a snapshot history; in a
 *  YoreLink session a Y.UndoManager-backed one (useSharedHistory) — the same
 *  object either way, so the panel follows the swap. */
export interface WrenchHistory {
  canUndo(): boolean;
  canRedo(): boolean;
  undo(): boolean;
  redo(): boolean;
  /** Adopt the current document as the baseline (after load/revert). */
  sync(): undefined;
  timeline(): HistoryTimeline;
  /** Apply exactly `position` steps. */
  jumpTo(position: number): undefined;
  subscribe(fn: () => void): () => void;
  /** Record one step BEFORE a change the shared chrome makes (Restore). */
  record(label?: HistoryLabel): undefined;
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
  /** The project's other form and module class names (a project is one
   *  Wren module, so those are project-wide; controls, commands and popups
   *  belong to their form). Read at edit time. */
  readonly projectNames?: () => ProjectNames;
  /** Record classes in this project, for a Store component's Of picker. */
  readonly recordNames?: () => readonly string[];
  /** The project's rename engine (refactor.ts): the (Name) row, the
   *  Outline's F2 and a command's or popup's Name go through it, so every code
   *  reference follows — the form's, other forms' and modules'. Read at
   *  edit time; null (or absent) renames the object here. The engine returns
   *  a refusal, or null when done. */
  readonly rename?: () => ((objectId: string, name: string) => string | null) | null;
  /** The control types the project can use (F15): read at edit time. The
   *  project store always gives it; absent, the Toolbox's alone. */
  readonly controls?: () => ControlRegistry;
  /** The import a placed `type` needs in this form's code (F15.5: one from
   *  a Controls pack or a library the form does not import for it yet), or
   *  null; placing it adds the import to the code. Like a handler stub's,
   *  the line is code: undoing the placement leaves it. */
  readonly libraryImport?: (type: string) => { path: string; name: string } | null;
}

/** The designer's half of a rename the engine planned and has already
 *  applied to the code: an object's (or the form's, objectId "") new name,
 *  and a method whose shared-handler assignments follow it. */
export interface ModelRename {
  readonly objectId?: string;
  readonly name?: string;
  readonly method?: { readonly from: string; readonly to: string };
  /** A UserControl renamed (F15): the controls placing it take its new name
   *  as their type. */
  readonly retype?: { readonly from: string; readonly to: string };
}

/** The words besides command names a toolbar arrangement may hold. */
const TOOLBAR_RULES: readonly string[] = ["separator", "space", "flexible-space"];

/** Throws a readable reason when a name in a toolbar, title list or popup is
 *  neither one of `rules` nor a command of the form. A name the list already
 *  holds (`had`) is kept even when no command has it — a hand-edited file may
 *  name one — so the list can still be edited; only a new unknown name is
 *  refused. */
function requireCommandNames(
  doc: WindowDoc,
  names: readonly string[],
  rules: readonly string[],
  had: readonly string[],
) {
  const known = new Set(doc.commands.map((c) => c.name));
  for (const name of names)
    if (!rules.includes(name) && !known.has(name) && !had.includes(name))
      throw new Error(`There is no command named "${name}" on this form.`);
}

/** Every Events-row and command Handler assignment of `from` repointed to `to`. */
export function repointHandlers(doc: WindowDoc, from: string, to: string): WindowDoc {
  let changed = false;
  const wasChanged = () => changed;
  const repoint = (handlers: Readonly<Record<string, string>>) => {
    changed = true;
    return Object.fromEntries(
      Object.entries(handlers).map(([event, method]) => [event, method === from ? to : method]),
    );
  };
  const wires = (h: Readonly<Record<string, string>> | undefined): h is Record<string, string> =>
    !!h && Object.values(h).includes(from);
  const form = wires(doc.form.handlers)
    ? { ...doc.form, handlers: repoint(doc.form.handlers) }
    : doc.form;
  const controls = doc.controls.map((c) =>
    wires(c.handlers) ? { ...c, handlers: repoint(c.handlers) } : c,
  );
  const commands = doc.commands.map((m) => {
    if (m.handler !== from) return m;
    changed = true;
    return { ...m, handler: to };
  });
  return wasChanged() ? { ...doc, form, controls, commands } : doc;
}

/** A click operation may omit dimensions: the control registry chooses its
 * default size. Drag operations retain the complete rectangle of DesignChange. */
export type WrenchDesignChange =
  | DesignChange
  | (Omit<Extract<DesignChange, { type: "create" }>, "dragged" | "width" | "height"> & {
      dragged: false;
      width?: number;
      height?: number;
    });

export interface WrenchStore {
  readonly doc: ReadSignal<WindowDoc>;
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
  readonly mixed: ReadSignal<readonly string[]>;
  /** Each row's value on a fresh object of the selection's type; the grid
   *  bolds what differs. */
  readonly defaults: ReadSignal<PropertyValues>;
  /** The grid's selected row; kept across object changes (sticky). */
  readonly propertyKey: Signal<string | null>;
  /** The selected row's spec (label + description), if any. */
  readonly propertySpec: ReadSignal<PropSpec | null>;
  /** Object selector rows: the form first, then every control, then every
   *  component in the tray. */
  readonly objects: ReadSignal<readonly ObjectOption[]>;
  /** The object selector's value: the single selected id (a control's or
   *  a tray item's), or "" (form). */
  readonly selectedObject: ReadSignal<string>;
  /** The selected tray item (F16 § 4), or null. A chip is selected like a
   *  control — Properties shows its rows — but never together with one: a
   *  control pick clears it, and picking a chip clears the surface. */
  readonly selectedTray: ReadSignal<string | null>;
  selectObject(value: string): undefined;
  /** A new component of `kind` at the end of the tray (one step), selected;
   *  its id, or null while the form is locked. */
  addTrayItem(kind: string, name?: string): string | null;
  /** Replace a Store component's starting rows as one undoable edit. */
  /** Keep a tray item's default data (rows of its record row's Record) in
   *  the prop its kind's editor declares (`#trayEditor(data = …)`). */
  setTrayData(id: string, rows: readonly Readonly<Record<string, unknown>>[]): string | null;
  /** The selected control's bound rows (F16 § 5), by row key; empty for
   *  the form, a multi-selection or a tray item. */
  readonly bound: ReadSignal<readonly PropertyBinding[]>;
  /** Bind the selected control's row to a formula (one step: `Bind Text ←
   *  …`, `Rebind …`, `Make Text two-way`); a refusal, or null. */
  bindFormula(key: string, formula: string, twoWay: boolean): string | null;
  /** A cord's target end dragged to another control (F16 § 8.4): the
   *  binding leaves `from`'s row and lands on `to`'s, one step. */
  moveBinding(
    fromId: string,
    fromKey: string,
    toId: string,
    toKey: string,
    formula: string,
    twoWay: boolean,
  ): string | null;
  /** Unbind the selected control's row (its value goes back to the
   *  default); one step. */
  unbind(key: string): string | null;
  /** Commit one edit of the selected control's structured design property
   *  (`@wren-spec`) `key`, as one step. */
  setSpec(key: string, value: DesignJson): string | null;
  /** Set the selected control's spec `key` (one that shows a Record's
   *  fields) and bind its Items and Selected to a tray Store, in one step. */
  /** Lay a control's spec out and bind its Items to a tray item's rows, and
   *  its Selected to the item's `selection` cell when it has one. */
  connectToStore(
    key: string,
    value: DesignJson,
    storeName: string,
    selection: string | null,
  ): string | null;
  /** Rewrite one formula (the rename engine's half: a control or tray item
   *  renamed): a control's bound row, or a tray item's `formula` / `value`;
   *  one step. */
  setFormulaText(objectId: string, key: string, text: string, label: string): string | null;
  /** Apply one PropertyGrid edit (preview/commit/cancel). Returns the message
   *  to show when the value was rejected (the document is put back). */
  editProperty(edit: PropertyEdit): string | null;
  /** Add or remove the selected form/control's opt-in mobile row. */
  setMobileOverride(key: string, enabled: boolean): string | null;
  hasMobileOverride(key: string): boolean;
  /** Give the selected controls a look for `state` (Hover, Pressed, Selected,
   *  Focused) or take it away; one undo step. Null when done, else why not. */
  setStateLook(state: StateName, on: boolean): string | null;
  /** Whether every selected control has a look for `state`. */
  hasStateLook(state: StateName): boolean;
  /** The row type-to-edit should land on for the current selection. */
  typeToEditKey(): string | null;

  /** Commit one DesignSurface gesture. A create returns the tool to pointer
   *  unless the tool is sticky. */
  applyChange(change: WrenchDesignChange): undefined;
  /** The form artboard's resize handles committed a size (one undo step). */
  resizeForm(width: number, height: number): undefined;
  /** A resize handle was double-clicked: those axes Hug their content (one
   *  undo step). */
  hugContents(id: string, axes: readonly Axis[]): undefined;
  /** Where the designer lays a control out (its Hug/Fill size; null before
   *  it is on screen). Set by the form's designer; null when it closes. */
  setLaidOut(fn: MeasuredControl | null): undefined;
  /** The designer laid the controls out again: the Properties Width/Height of
   *  a Hug or Fill control re-read their laid-out size. */
  layoutChanged(): undefined;
  /** Keep the armed Toolbox tool for repeated placements (a double-click). */
  lockTool(type: string): undefined;
  /** Arm click-to-place / draw-to-size for a registry type. `sticky` keeps
   *  it armed for repeated placements until Escape or the pointer tool. */
  armCreate(type: string, sticky?: boolean): undefined;
  pointerTool(): undefined;
  deleteSelection(): undefined;
  selectAll(): undefined;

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
  wrapSelection(direction: BoxDirection): boolean;
  bringToFront(): boolean;
  sendToBack(): boolean;
  format(id: FormatCommandId): boolean;
  formatEnabled(id: FormatCommandId): boolean;
  nudge(key: NudgeKey): boolean;
  /** Point the grid's selection at one control (a right-click on an
   *  unselected control selects it first). */
  selectOnly(id: string): undefined;

  // ── Outline panel ────────────────────────────────────────────────────
  /** The controls as a tree, each level bottom-first (array/z-order). */
  readonly outline: ReadSignal<readonly OutlineEntry[]>;
  /** Rename the form ("") or a control through the (Name) row's funnel:
   *  the same validation, handler/class rename in code, and one undo step.
   *  Returns the message to show when the name is refused. */
  renameObject(id: string, name: string): string | null;
  /** Apply the model half of an engine-planned rename as one named step
   *  (the code is already renamed); a refusal, or null. */
  applyRename(change: ModelRename, label: string): string | null;
  /** Apply the Outline's multi-selection. The form ("") is never selected
   *  together with controls: when `focus` (the row the gesture acted on) is
   *  the form it is selected alone, otherwise it drops out of `ids`. */
  selectOutline(ids: readonly string[], focus: string): undefined;
  /** Move controls, as one block keeping their relative order, to `index`
   *  among their container's other controls (0 = bottom); one step. With
   *  `parent` ("" = the form) they first move into that container, keeping
   *  where they are on the form as far as it fits. */
  placeInStack(ids: readonly string[], index: number, parent?: string): boolean;
  /** While the form's resize handle drags: show the controls where their
   *  anchors would put them at that size (null ends the preview). */
  previewFormSize(size: { width: number; height: number } | null): undefined;
  /** The Outline's per-control lock / eye; one step. */
  setDesignFlag(id: string, flag: DesignFlag, on: boolean): boolean;
  /** Replace the document wholesale (open, revert); clears the selection and
   *  does NOT count as a user edit. */
  load(doc: WindowDoc): undefined;
  /** Revert to ▸ / the History panel's Restore: take `doc` as the change of
   *  the step the chrome has just recorded — no step of its own, and the
   *  history is kept (load would clear it). */
  restore(doc: WindowDoc): undefined;
  snapshot(): WindowDoc;
  serialize(): string;
  // ── Code (F4) ────────────────────────────────────────────────────────
  readonly code: ReadSignal<string>;
  /** Objects code can handle events of: `Form`, then every control, then
   *  every command — each with its wiring. */
  readonly eventObjects: ReadSignal<readonly EventObject[]>;
  /** A user edit in the code editor (not a model undo step). */
  setCode(code: string): undefined;
  /** The method `object`'s `event` runs (the form, a control or a
   *  command, by name): written when it is not yet, and wired first — to a new
   *  method named after the object and the event — when nothing is (one
   *  step). The caret for its body, or null while the document is
   *  read-only. */
  ensureHandler(object: string, event: string): Caret | null;
  /** Events row ▸ New handler…: wire `event` of every selected control (or
   *  of the form, with none selected) to a new method `name(e as …)` and
   *  write it, in one step. The caret for its body, or the message to show
   *  when refused. */
  newHandler(event: string, name: string): { caret: Caret } | { error: string };
  /** The same for a script (`Wrench.addControl`): `name` may be left out
   *  (the Toolbox's next name, `button3`). The control's id and name, or the
   *  message to show when refused. */
  addControlBelow(type: string, name?: string): { id: string; name: string } | { error: string };
  /** Set one property of the form ("") or a control, as the Properties
   *  window's commit does (the same checks, one named step), without
   *  touching the selection. `name` renames through the rename engine. The
   *  refusal, or null. */
  setObjectProperty(id: string, key: string, value: PropertyValue): string | null;
  /** Tab-order view: give a control the next place in the Tab order (one
   *  undo step). */
  setTabIndex(id: string, index: number): boolean;
  /** Add Procedure: find or insert a member on the form's class. */
  addProcedure(kind: ProcedureKind, name: string, params?: readonly string[]): Caret | null;
  /** True while a Run is live: every edit is refused. */
  readonly running: Signal<boolean>;
  /** True while this copy may not be edited at all, code included (a
   *  YoreLink peer with no verified host). */
  readonly readOnly: Signal<boolean>;
  /** Take a document that arrived from the shared session (a peer's edit, an
   *  undo of this peer's own step): reconciled in place, keeping every
   *  unchanged object; not an undo step; handlers are not renamed again (the
   *  code arrived with it). A Properties preview in flight is dropped when
   *  the form or its controls changed under it. */
  applySynced(doc: WindowDoc, info?: { remote?: boolean }): undefined;
  /** Undo/redo through a shared history while a session is live (a
   *  Y.UndoManager over this form); null goes back to the snapshot history.
   *  Either way the old steps are dropped: they would restore documents
   *  from before the switch. */
  useSharedHistory(history: SharedHistory | null): undefined;

  // ── Commands (each edit one named History step) ──────────────────────
  /** The form's commands, top-level first (a command's submenu follows it). */
  readonly commands: ReadSignal<readonly CommandSpec[]>;
  /** Add a command at `index` among `parent`'s children (null = the top
   *  level), filed under `group` when one is given — all one step. Returns
   *  the new command's id, or null when the form is read-only. */
  addCommand(parent: string | null, index: number, group?: string): string | null;
  /** Delete commands with their submenus; the toolbar, title list and popups
   *  forget them in the same step. */
  deleteCommands(ids: readonly string[]): boolean;
  /** Move a command (and its submenu) to `index` among `parent`'s children,
   *  filed under `group` when one is given — all one step, so one Undo
   *  restores both the place and the group. */
  moveCommand(id: string, parent: string | null, index: number, group?: string): boolean;
  /** Move Up / Move Down / Indent / Outdent. */
  stepCommand(id: string, step: CommandStep): boolean;
  canStepCommand(id: string, step: CommandStep): boolean;
  /** Set one property of a command; the message to show when it is refused. */
  setCommandProp(id: string, key: CommandPropKey, value: string | boolean | null): string | null;
  /** Bind a command's Enabled, Checked, Text or Icon to a formula (null
   *  unbinds), one step; the message to show when it is refused. */
  setCommandBind(id: string, key: string, formula: string | null): string | null;
  /** The method the command's Run runs: its Handler, written when it is not
   *  yet — and wired first to a new method when it has none (one step). The
   *  caret for its body. */
  ensureCommandHandler(id: string): Caret | null;
  /** The command names the form's title palette lists, in order (`"separator"`
   *  entries too). */
  readonly titleCommands: ReadSignal<readonly string[]>;
  /** Replace the title list (one "Title List" step); false when unchanged or
   *  the form is read-only or running. Throws a readable reason when a name
   *  is neither `"separator"` nor one of the form's commands. */
  setTitleCommands(names: readonly string[]): boolean;
  /** The form's toolbar: its default arrangement and label style. */
  readonly toolbar: ReadSignal<FormToolbarSpec>;
  /** Replace the toolbar (one "Toolbar" step); false when unchanged or the
   *  form is read-only or running. Throws a readable reason when the labels
   *  are not a label style, or an entry is neither a toolbar rule
   *  (`"separator"`, `"space"`, `"flexible-space"`) nor one of the form's
   *  commands. */
  setToolbar(spec: FormToolbarSpec): boolean;
  /** The form's popup menus. */
  readonly popups: ReadSignal<readonly PopupSpec[]>;
  /** Add an empty popup (one step); its id, or null when the form is
   *  read-only. */
  addPopup(): string | null;
  /** Replace a popup's items (one "Edit Popup" step); false when unchanged.
   *  Throws a readable reason when an item is neither `"separator"` nor one
   *  of the form's commands. */
  setPopupItems(id: string, items: readonly string[]): boolean;
  /** Rename a popup; the rename engine carries every code reference along.
   *  The message to show when refused, or null. */
  renamePopup(id: string, name: string): string | null;
  deletePopup(id: string): boolean;

  /** Fires after every mutation with the new document. `info` says what kind:
   *  a Properties preview (not a step, not yet committed), or a document
   *  that arrived from the shared session (`remote` when another peer made
   *  it). */
  onEdit(fn: (doc: WindowDoc, info: EditInfo) => void): () => void;
}

export interface EditInfo {
  /** A PropertyGrid preview, or the revert of one: not committed. */
  readonly preview?: boolean;
  /** Came from the shared session (applySynced), not from this store. */
  readonly synced?: boolean;
  /** Made by another peer. */
  readonly remote?: boolean;
}

/** The history a live session undoes through (sdk/net/yorelink/internal/y-history.ts). */
export interface SharedHistory {
  /** Name the next step (called just before the change is published). */
  record(label?: HistoryLabel): void;
  undo(): boolean;
  redo(): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
  timeline(): HistoryTimeline;
  jumpTo(position: number): boolean;
  subscribe(fn: () => void): () => void;
}

export interface WrenchKey {
  readonly key: string;
  /** The physical key: ⌥⇧F types "Ï" on a Mac, and is still KeyF. */
  readonly code?: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly inText: boolean;
  readonly inLocalControl?: boolean;
}

/** The keys the designer answers itself, not through a command: the arrow
 *  nudges, Escape back to the pointer, and type-to-edit. Every other key of
 *  Wrench's is a window command's (`WRENCH_SHORTCUTS`). */
export type WrenchKeyCommand =
  | { type: "pointer" }
  | ({ type: "nudge" } & NudgeKey)
  /** A printable key with nothing focused that wants it: type-to-edit. */
  | { type: "type"; text: string };

const ARROWS: Readonly<Record<string, { dx: number; dy: number }>> = {
  ArrowLeft: { dx: -1, dy: 0 },
  ArrowRight: { dx: 1, dy: 0 },
  ArrowUp: { dx: 0, dy: -1 },
  ArrowDown: { dx: 0, dy: 1 },
};

/** The key that runs each of Wrench's commands (`wrench.<name>`, or every
 *  Wren editor's `code.<name>`), in the toolkit keymap's chord syntax
 *  (`formatShortcut` turns it into "Shift+F5"). The commands take their
 *  chords from here, and tooltips their hints. VB6's keys where it had them:
 *  F5 Start, F7 / Shift+F7 View Code / Object, Ctrl+Shift+F2 Last Position,
 *  F8 Step Into, Shift+F8 Step Over, Ctrl+Shift+F8 Step Out, Ctrl+F8 Run To
 *  Cursor, F9 Toggle Breakpoint, Ctrl+Shift+F9 Clear All Breakpoints,
 *  Ctrl+F9 Set Next Statement, Shift+F9 Quick Watch, Ctrl+Break Break,
 *  Ctrl+J / Ctrl+K Bring to Front / Send to Back. A second key a command also
 *  takes is in `WRENCH_ALSO`. */
export const WRENCH_SHORTCUTS: Readonly<Record<string, string>> = {
  run: "f5",
  restart: "shift+f5",
  "view-code": "f7",
  "show-bindings": "ctrl+alt+b",
  "view-object": "shift+f7",
  "go-to-definition": "f12",
  "last-position": "ctrl+shift+f2",
  "find-references": "shift+f12",
  "rename-symbol": "f2",
  "next-problem": "alt+f8",
  "previous-problem": "alt+shift+f8",
  "code-actions": CODE_ACTIONS_CHORD,
  "format-document": FORMAT_DOCUMENT_CHORD,
  "go-to-symbol": GO_TO_SYMBOL_CHORD,
  "go-to-file-symbol": GO_TO_FILE_SYMBOL_CHORD,
  save: SAVE_CHORD,
  "debug-break": "ctrl+pause",
  "debug-step-into": "f8",
  "debug-step-over": "shift+f8",
  "debug-step-out": "ctrl+shift+f8",
  "debug-run-to-cursor": "ctrl+f8",
  "debug-set-next": "ctrl+f9",
  "debug-toggle-breakpoint": "f9",
  "debug-clear-breakpoints": "ctrl+shift+f9",
  "debug-quick-watch": "shift+f9",
  duplicate: "mod+d",
  "bring-front": "mod+j",
  "split-right": "mod+\\",
  "run-tests": "mod+;",
  "send-back": "mod+k",
  delete: "delete",
};

/** The second keys some commands also take; menus and tooltips teach the
 *  first. VS / VS Code's steps beside VB6's (F11 is the browser's
 *  full-screen key and F10/F11 macOS system keys, so they may never
 *  arrive); Ctrl+Break arrives as "Cancel" in Chromium; a Mac's Delete key
 *  is Backspace (⌫), and the other keyboard's Delete works too. */
const WRENCH_ALSO: Readonly<Record<string, readonly string[]>> = {
  "debug-step-into": ["f11"],
  "debug-step-over": ["f10"],
  "debug-step-out": ["shift+f11"],
  "debug-break": ["ctrl+cancel"],
};

/** The desktop's standard editing commands, whose hints are the platform's
 *  (Redo is ⇧⌘Z on a Mac, Ctrl+Y elsewhere). The window's `edit.*` commands
 *  run them; Print… is Wrench's own command on the standard key. */
const STANDARD_COMMANDS: readonly StandardCommand[] = [
  "undo",
  "redo",
  "cut",
  "copy",
  "paste",
  "select-all",
  "print",
];

/** The chord for a command on this platform — a standard editing command's,
 *  or Wrench's own from `WRENCH_SHORTCUTS` — or null. */
export function wrenchShortcut(
  command: string,
  on: ShortcutPlatform = shortcutPlatform(),
): string | null {
  if ((STANDARD_COMMANDS as readonly string[]).includes(command))
    return standardChord(command as StandardCommand, on);
  // A Mac keyboard's Delete key is Backspace (⌫).
  if (command === "delete" && on === "mac") return "backspace";
  return propertyAt(WRENCH_SHORTCUTS, command) ?? null;
}

/** Every chord a command runs on, the one its hint shows first. */
export function wrenchChords(command: string, on: ShortcutPlatform = shortcutPlatform()): string[] {
  const first = wrenchShortcut(command, on);
  if (first === null) return [];
  const rest =
    command === "delete"
      ? [first === "delete" ? "backspace" : "delete"]
      : (WRENCH_ALSO[command] ?? []);
  return [first, ...rest];
}

/** Every command with a key hint (the round-trip test walks these). */
export function wrenchShortcutCommands(): readonly string[] {
  return [...STANDARD_COMMANDS, ...Object.keys(WRENCH_SHORTCUTS)];
}

/** The designer's own keys (`WrenchKeyCommand`), or null. Typing always
 *  wins: nothing here fires while a text field or a control that uses the
 *  keys itself has them. */
export function wrenchKeyCommand(event: WrenchKey): WrenchKeyCommand | null {
  if (event.inText || event.alt || event.inLocalControl) return null;
  const mod = event.ctrl || event.meta;
  const arrow = propertyAt(ARROWS, event.key);
  // Arrows: grid step; Ctrl/⌘ 1 px; Shift resizes (VB6's designer keys).
  if (arrow) return { type: "nudge", ...arrow, ctrl: mod, shift: event.shift };
  if (mod) return null;
  if (event.key === "Escape") return { type: "pointer" };
  if (event.key.length === 1 && event.key !== " ") return { type: "type", text: event.key };
  return null;
}

/** `next` with its code following any name change since `prev`: handlers of
 *  a renamed control, and the class line of a renamed form. An edit that set
 *  its own code is left alone. */
/** A Properties commit's step name: "Text → OK" (an enum shows its
 *  option's label; long or multi-line text is cut short). */
/** The axes a DesignSurface handle sizes. */
function handleAxesOf(handle: string): Axis[] {
  const axes: Axis[] = [];
  if (handle !== "n" && handle !== "s") axes.push("width");
  if (handle !== "e" && handle !== "w") axes.push("height");
  return axes;
}

// Imported property values intentionally retain native String conversion.
function propertyText(value: unknown): string {
  return String(value);
}

export function propertyStepName(spec: PropSpec | undefined, value: unknown): string {
  if (!spec) return "Edit";
  // The sizing modes live in the Width / Height rows: "Width → Fill".
  const label =
    spec.key === "widthSizing" ? "Width" : spec.key === "heightSizing" ? "Height" : spec.label;
  let shown =
    spec.kind === "enum"
      ? (spec.options.find((o) => o.value === String(value))?.label ?? String(value))
      : spec.kind === "boolean"
        ? value
          ? "True"
          : "False"
        : propertyText(value ?? "");
  shown = shown.replace(/\s+/g, " ").trim();
  if (shown.length > 24) shown = shown.slice(0, 23) + "…";
  return `${label} → ${shown || "(none)"}`;
}

/** A state look's edit as an undo step: "Hover Background → accent@0.28"
 *  (an emptied field is "Reset Hover Background"). */
function stateStepName(
  { state, field }: { state: StateName; field: string },
  value: unknown,
): string {
  const label = `${STATE_LABELS[state]} ${stateField(field)?.label ?? field}`;
  if (value === "") return `Reset ${label}`;
  const fieldSpec = stateField(field);
  if (!fieldSpec) throw new TypeError(`Unknown state look field: ${field}`);
  const spec = stateFieldSpec(state, fieldSpec);
  return `${STATE_LABELS[state]} ${propertyStepName(spec, value)}`;
}

/** A rename in the designer carries into the code what it names: the
 *  form's class. (A control's handlers are methods like any other: their
 *  names do not follow the control's.) */
export function followNames(prev: WindowDoc, next: WindowDoc): WindowDoc {
  if (next === prev || next.code !== prev.code) return next;
  if (prev.form.name === next.form.name) return next;
  const code = renameFormClass(next.code, prev.form.name, next.form.name);
  return code === next.code ? next : { ...next, code };
}

/** Wire `event` of `object` (the form, or a control or command by name)
 *  to `method`. */
export function wireEvent(
  types: ControlRegistry,
  doc: WindowDoc,
  object: string,
  event: string,
  method: string,
): WindowDoc {
  if (object === FORM_OBJECT) return setFormHandler(doc, event, method);
  const control = doc.controls.find((c) => c.name === object);
  if (control) return setHandler(types, doc, [control.id], event, method);
  const item = doc.commands.find((m) => m.name === object);
  if (item) return setCommandProp(doc, item.id, "handler", method);
  const tray = doc.tray?.find((t) => t.name === object);
  return tray ? setTrayHandler(doc, tray.id, event, method) : doc;
}

/** `base`, or `base2`, `base3`… — the first name no member of the form's
 *  class has. */
export function freeMethodName(doc: WindowDoc, base: string): string {
  const taken = new Set(
    findClass(outline(doc.code), doc.form.name)?.members.map((m) => m.name) ?? [],
  );
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}${String(n)}`)) n++;
  return `${base}${String(n)}`;
}

/** The handler `name` in the form's class, written when it is not yet —
 *  taking the event (`name(e as PressSample(of Button))`), with the imports
 *  its type names. An existing method is only found: its head and the
 *  imports are left alone. */
export function writeHandler(
  doc: WindowDoc,
  name: string,
  sample: string | null,
  extra: readonly string[] = [],
): { source: string; caret: Caret } {
  const params = handlerParams(sample, extra);
  const found = ensureMember(doc.code, doc.form.name, "method", name, params);
  if (found.source === doc.code) return found;
  const imported = ensureImports(doc.code, sample ? typeClassNames(sample) : []);
  return ensureMember(imported, doc.form.name, "method", name, params);
}

/** The stub type for a handler of `event` on the controls `ids`: their
 *  event's class, with their type when they share one; untyped when their
 *  events pass different classes. */
function sharedSample(
  types: ControlRegistry,
  doc: WindowDoc,
  ids: readonly string[],
  event: string,
): string | null {
  const samples = new Set<string | null>();
  for (const o of eventObjects(types, doc))
    if (
      doc.controls.some((c) => ids.includes(c.id) && c.name === o.name) &&
      o.events.includes(event)
    )
      samples.add(o.samples[event] ?? null);
  if (samples.size === 1) return samples.values().next().value ?? null;
  const classes = new Set([...samples].map((x) => x?.replace(/\(of .*\)$/, "") ?? null));
  return classes.size === 1 ? (classes.values().next().value ?? null) : null;
}

export function createWrenchStore(
  initial: WindowDoc,
  options: WrenchStoreOptions = {},
): WrenchStore {
  const clipboard = options.clipboard ?? memoryClipboard();
  const gridStep = options.grid ?? (() => GRID);
  const types = options.controls ?? (() => BUILTIN_CONTROLS);
  /** `next` (a control of `type` just added) with the import it needs. */
  const withImport = (next: WindowDoc, type: string): WindowDoc => {
    const needed = options.libraryImport?.(type);
    if (!needed) return next;
    const code = next.code;
    const at = importInsertion(code, tokenize(code), needed.path, needed.name);
    return { ...next, code: code.slice(0, at.start) + at.text + code.slice(at.end) };
  };
  const snapOn = options.snap ?? (() => true);
  const reservedNames = options.reservedNames;
  /** The project's other form and module names: what renaming the form
   *  checks against (controls, commands and popups check only their form). */
  const elsewhere = (): ProjectNames => options.projectNames?.() ?? new Map();
  const doc = signal<WindowDoc>(initial);
  const selection = signal<string[]>([]);
  const tool = signal<DesignTool>({ kind: "pointer" });
  const sticky = signal(false);
  const items = signal<readonly WrenchDesignItem[]>([]);
  const retained = new Map<string, WrenchDesignItem>();
  const editListeners = new Set<(doc: WindowDoc, info: EditInfo) => void>();
  const propertyKey = signal<string | null>(null);
  const running = signal(false);
  const readOnly = signal(false);
  let shared: SharedHistory | null = null;

  // The form size an Artboard drag is previewing; the items show the
  // anchored layout at that size without it being a document yet.
  let previewSize: { width: number; height: number } | null = null;
  function shown(next: WindowDoc): WindowDoc {
    return previewSize
      ? setFormProp(setFormProp(next, "width", previewSize.width), "height", previewSize.height)
      : next;
  }
  function syncItems(committed: WindowDoc): void {
    const next = shown(committed);
    const keep = new Set<string>();
    const parents = parentMap(next.controls);
    const list = next.controls.map((control) => {
      const parent = parents.get(control.id) ?? undefined;
      // Whether it takes dropped controls is the registry's to say: a
      // UserControl does only when it has slots (F15.6).
      // A control whose columns take designed cells takes drops only in
      // those cells (their slots, which the surface makes containers of its
      // own): dropped anywhere else on it, a control lands on the form.
      const container =
        types().type(control.type).container === true && !cellTemplatesOf(control.type);
      // A Toolbar lays its controls out itself: the designer gives its
      // widget as the slot they flow in (view.ts), not a flow box of its own.
      const flow = designFlowOf(control);
      const slot = parent === undefined ? undefined : (control.slot ?? undefined);
      const sizing = modesOf(control.props);
      const span = spanIn(next, control, parent);
      // Every control can be sized by hand: a handle makes its axis Fixed.
      const resizable = true;
      keep.add(control.id);
      const min = controlShape(control.type).minSize;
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
          resizable,
          locked: isLocked(next, control),
          hidden: offSurface(control),
          ...(parent ? { parent } : {}),
          ...(slot !== undefined ? { slot } : {}),
          ...(container ? { container } : {}),
          ...(flow ? { flow } : {}),
          sizing,
          ...(span !== undefined ? { span } : {}),
          control,
        };
        retained.set(control.id, item);
      } else {
        item.x = control.x;
        item.y = control.y;
        item.width = control.width;
        item.height = control.height;
        item.locked = isLocked(next, control);
        item.hidden = offSurface(control);
        item.parent = parent;
        item.slot = slot;
        item.container = container || undefined;
        item.flow = flow;
        item.sizing = sizing;
        item.span = span;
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
  function commit(proposed: WindowDoc, info: EditInfo = {}): void {
    const current = doc.get();
    if (readOnly.get()) return;
    if (
      running.get() &&
      (proposed.form !== current.form ||
        proposed.controls !== current.controls ||
        proposed.tray !== current.tray)
    )
      return;
    // A hugging Frame or Box follows the controls placed in it.
    const next = fitHuggingBoxes(followNames(doc.get(), proposed));
    if (next === doc.get()) return;
    publish(next, info);
  }

  /** Show `next` and tell the listeners (the funnel under commit and
   *  applySynced). */
  function publish(next: WindowDoc, info: EditInfo): void {
    doc.set(next);
    syncItems(next);
    const live = new Set(next.controls.map((c) => c.id));
    if (selection.get().some((id) => !live.has(id)))
      selection.set(selection.get().filter((id) => live.has(id)));
    for (const fn of editListeners) fn(next, info);
  }

  const history = createHistory<WindowDoc>({
    snapshot: () => doc.get(),
    // The code editor owns code undo: restore the model around the live code.
    restore: (snapshot) => {
      commit({ ...snapshot, code: doc.get().code });
    },
    max: UNDO_MAX,
  });
  history.sync();

  // The History panel subscribes once; the engine under it may change.
  const historyListeners = new Set<() => void>();
  const notifyHistory = () => {
    for (const fn of historyListeners) fn();
  };
  history.subscribe(() => {
    if (!shared) notifyHistory();
  });
  let unsubscribeShared: (() => void) | null = null;

  /** Record the current document as the state an undo returns to, then
   *  apply. `label` names the step in the History panel. */
  function record(next: WindowDoc, label: HistoryLabel): void {
    // A Run refuses the commit; recording first would leave a phantom step.
    if (next === doc.get() || running.get() || readOnly.get()) return;
    if (shared) shared.record(label);
    else history.record(label);
    commit(next);
  }

  /** "button1", or "3 controls". */
  function namesOf(ids: readonly string[], d: WindowDoc = doc.get()): string {
    if (ids.length === 1) {
      const id = ids[0];
      return id === undefined ? "control" : (controlIn(d, id)?.name ?? "control");
    }
    return `${String(ids.length)} controls`;
  }

  /** Record a command, toolbar or popup edit as one named step; false when
   *  nothing changed. */
  function recordCommands(next: WindowDoc, label: string): boolean {
    if (next === doc.get() || running.get() || readOnly.get()) return false;
    record(next, label);
    return true;
  }
  const commandName = (id: string) => {
    const item = commandById(doc.get(), id);
    return item ? item.name : "";
  };

  const selected = computed(() => {
    const ids = selection.get();
    return doc.get().controls.filter((c) => ids.includes(c.id));
  });
  const selectedIds = computed(() => selected.get().map((c) => c.id));
  // The chip the user picked; derived null while a control is selected or
  // once the item is gone (a delete, an undo, a peer's edit).
  const trayPick = signal<string | null>(null);
  const selectedTray = computed(() => {
    const id = trayPick.get();
    if (id === null || selection.get().length) return null;
    return trayItemById(doc.get(), id) ? id : null;
  });
  const trayItem = () => {
    const id = selectedTray.get();
    return id === null ? undefined : trayItemById(doc.get(), id);
  };
  const selectionOrder = computed<readonly string[]>(() => {
    const live = new Set(doc.get().controls.map((c) => c.id));
    return selection.get().filter((id) => live.has(id));
  });

  /** Record `next` as one step and select `ids` (paste, duplicate). */
  function recordAndSelect(next: WindowDoc, ids: string[], verb: string): boolean {
    if (next === doc.get()) return false;
    record(next, `${verb} ${namesOf(ids, next)}`);
    selection.set(ids);
    return true;
  }

  // ── Properties window ────────────────────────────────────────────────
  const sectionCache = new Map<string, readonly PropertySection[]>();
  const sections = computed(() => {
    const ids = selectedIds.get();
    const item = trayItem();
    const key = item
      ? traySignature(doc.get(), item, options.recordNames?.())
      : sectionsSignature(doc.get(), ids);
    let built = sectionCache.get(key);
    if (!built) {
      built = sectionsFor(
        item
          ? traySpecsFor(doc.get(), item, options.recordNames?.())
          : specsFor(types(), doc.get(), ids),
        item ? undefined : mobileKeysFor(doc.get(), ids),
        item ? undefined : sharedStates(doc.get(), ids),
        !item && ids.length === 1,
      );
      sectionCache.set(key, built);
    }
    return built;
  });
  // Bumped when an edit is rejected or cancelled with the document unchanged,
  // so the grid re-seeds its editors from the (unchanged) values.
  const refresh = signal(0);
  const layoutTick = signal(0);
  let measured: MeasuredControl | undefined;
  const laidOut: LaidOut = (id) => {
    const rect = measured?.(id);
    return rect?.width !== undefined && rect.height !== undefined
      ? { width: rect.width, height: rect.height }
      : null;
  };
  const gridState = computed(() => {
    refresh.get();
    layoutTick.get();
    const item = trayItem();
    if (item) return { values: trayValuesFor(doc.get(), item), mixed: [] };
    return valuesFor(types(), doc.get(), selectedIds.get(), laidOut);
  });
  const currentSpecs = () => {
    const item = trayItem();
    return item
      ? traySpecsFor(doc.get(), item, options.recordNames?.())
      : specsFor(types(), doc.get(), selectedIds.get());
  };
  const propertySpec = computed(() => {
    const key = propertyKey.get();
    if (key === null) return null;
    return currentSpecs().find((p) => p.key === (basePropertyKey(key) ?? key)) ?? null;
  });
  const objects = computed<readonly ObjectOption[]>(() => {
    const d = doc.get();
    const count = selectedIds.get().length;
    return [
      // A multi-selection is no single object; the selector says so.
      ...(count > 1 ? [{ value: MULTI_OBJECT, label: `(${String(count)} controls)` }] : []),
      { value: "", label: `${d.form.name}  ${d.form.userControl ? "UserControl" : "Window"}` },
      ...d.controls.map((c) => ({
        value: c.id,
        label: `${c.name}  ${controlShape(c.type).label}`,
      })),
      ...(d.tray ?? []).map((t) => ({ value: t.id, label: `${t.name}  ${t.kind}` })),
    ];
  });
  const selectedObject = computed(() => {
    const tray = selectedTray.get();
    if (tray !== null) return tray;
    const ids = selectedIds.get();
    return ids.length > 1 ? MULTI_OBJECT : (ids[0] ?? "");
  });

  // Property edit in flight: the document as it was before the first preview.
  let editBase: { key: string; doc: WindowDoc } | null = null;
  // Bumped after undo/redo so a drafted field drops its keystrokes. The grid
  // skips values echoes while drafting; without this the field would keep the
  // preview and a later commit would write it back.
  const editorEpoch = signal(0);

  /** Drop an in-flight property preview without recording a step. */
  function dropPreview(): void {
    if (!editBase) return;
    const base = editBase.doc;
    editBase = null;
    commit(base, PREVIEW);
    refresh.set(refresh.get() + 1);
  }

  function historyStep(step: () => boolean): boolean {
    dropPreview();
    const restored = step();
    editorEpoch.set(editorEpoch.get() + 1);
    return restored;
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
    status: computed(() => {
      layoutTick.get();
      return selectionLabel(doc.get(), selection.get(), laidOut);
    }),
    editorEpoch,
    history: {
      canUndo: () => (shared ? shared.canUndo() : history.canUndo()),
      canRedo: () => (shared ? shared.canRedo() : history.canRedo()),
      // A preview is not a step. Undo/redo first put the last commit back, so
      // the live preview is not what lands on the redo stack.
      undo: () => historyStep(() => (shared ? shared.undo() : history.undo())),
      redo: () => historyStep(() => (shared ? shared.redo() : history.redo())),
      sync: () => {
        history.sync();
      },
      timeline: () => (shared ? shared.timeline() : history.timeline()),
      jumpTo(position) {
        historyStep(() => (shared ? shared.jumpTo(position) : history.jumpTo(position)));
      },
      subscribe(fn) {
        historyListeners.add(fn);
        return () => {
          historyListeners.delete(fn);
        };
      },
      record(label) {
        if (shared) shared.record(label);
        else history.record(label);
      },
    },

    sections,
    values: computed(() => gridState.get().values),
    mixed: computed(() => gridState.get().mixed),
    defaults: computed(() => {
      const item = trayItem();
      return item
        ? trayDefaultsFor(doc.get(), item)
        : defaultsFor(types(), doc.get(), selectedIds.get());
    }),
    propertyKey,
    propertySpec,
    objects,
    selectedObject,
    selectedTray,
    selectObject(value) {
      if (value === MULTI_OBJECT) return;
      if (value && trayItemById(doc.get(), value)) {
        selection.set([]);
        trayPick.set(value);
        return;
      }
      trayPick.set(null);
      selection.set(value ? [value] : []);
    },
    bound: computed<readonly PropertyBinding[]>(() => {
      const selectedControls = selected.get();
      const only = itemAt(selectedControls, 0);
      const more = selectedControls.slice(1);
      if (!only || more.length) return [];
      return Object.entries(only.binds ?? {}).map(([key, b]) =>
        b.twoWay ? { key, formula: b.formula, twoWay: true } : { key, formula: b.formula },
      );
    }),
    bindFormula(key, formula, twoWay) {
      if (readOnly.get() || running.get())
        return "The program is running. End it to edit the form.";
      const selectedControls = selected.get();
      const only = itemAt(selectedControls, 0);
      const more = selectedControls.slice(1);
      if (!only || more.length) return "Select one control to bind.";
      const text = formula.trim();
      if (!text) return "Write a formula, or Unbind the row.";
      const spec = specsFor(types(), doc.get(), [only.id]).find((p) => p.key === key);
      if (!spec || spec.kind === "readonly" || eventOfKey(key) !== null || key === "name")
        return `${spec?.label ?? key} cannot hold a formula.`;
      dropPreview();
      const was = only.binds?.[key];
      const next = setBind(
        doc.get(),
        only.id,
        key,
        twoWay ? { formula: text, twoWay: true } : { formula: text },
      );
      const label = !was
        ? `Bind ${spec.label} ${twoWay ? "↔" : "←"} ${text}`
        : was.formula !== text
          ? `Rebind ${spec.label} ${twoWay ? "↔" : "←"} ${text}`
          : twoWay
            ? `Make ${spec.label} two-way`
            : `Make ${spec.label} one-way`;
      record(next, label);
      return null;
    },
    moveBinding(fromId, fromKey, toId, toKey, formula, twoWay) {
      if (readOnly.get() || running.get())
        return "The program is running. End it to edit the form.";
      const text = formula.trim();
      if (!text) return "Write a formula, or Unbind the row.";
      const to = controlIn(doc.get(), toId);
      if (!to) return "That control is gone.";
      const spec = specsFor(types(), doc.get(), [toId]).find((p) => p.key === toKey);
      if (!spec || spec.kind === "readonly" || eventOfKey(toKey) !== null || toKey === "name")
        return `${spec?.label ?? toKey} cannot hold a formula.`;
      dropPreview();
      const moved = setBind(
        setBind(doc.get(), fromId, fromKey, null),
        toId,
        toKey,
        twoWay ? { formula: text, twoWay: true } : { formula: text },
      );
      record(moved, `Rebind ${to.name}.${spec.label} ${twoWay ? "↔" : "←"} ${text}`);
      selection.set([toId]);
      return null;
    },
    unbind(key) {
      if (readOnly.get() || running.get())
        return "The program is running. End it to edit the form.";
      const selectedControls = selected.get();
      const only = itemAt(selectedControls, 0);
      const more = selectedControls.slice(1);
      if (!only || more.length || !only.binds?.[key]) return null;
      dropPreview();
      const spec = specsFor(types(), doc.get(), [only.id]).find((p) => p.key === key);
      record(setBind(doc.get(), only.id, key, null), `Unbind ${spec?.label ?? key}`);
      return null;
    },
    setSpec(key, value) {
      const [only, ...more] = selected.get();
      const spec = only && !more.length ? specOf(only.type, key) : null;
      if (!only || !spec) return `Select one control with ${key}.`;
      if (running.get() || readOnly.get()) return "End the run to edit the form.";
      record(setSpecIn(doc.get(), only.id, key, value), `Edit ${only.name} ${spec.label}`);
      return null;
    },
    connectToStore(key, value, storeName, selection) {
      const [only, ...more] = selected.get();
      if (!only || more.length || !specOf(only.type, key)) return `Select one control with ${key}.`;
      if (running.get() || readOnly.get()) return "End the run to edit the form.";
      dropPreview();
      let next = setSpecIn(doc.get(), only.id, key, value);
      next = setBind(next, only.id, REPEATER_ITEMS_KEY, { formula: storeName });
      if (selection !== null)
        next = setBind(next, only.id, REPEATER_SELECTED_KEY, {
          formula: `${storeName}.${selection}`,
          twoWay: true,
        });
      record(next, `Connect ${only.name} to ${storeName}`);
      return null;
    },
    setFormulaText(objectId, key, text, label) {
      if (readOnly.get()) return "This copy is read-only until the host is back.";
      if (running.get()) return "The program is running. End it to edit the form.";
      dropPreview();
      const d = doc.get();
      const control = controlIn(d, objectId);
      let next: WindowDoc;
      if (control) {
        // A formula a structured design property holds (a column's cell).
        const inSpec = parseSpecFormulaKey(key);
        const spec = inSpec ? specOf(control.type, inSpec.spec) : null;
        const held = spec ? control.specs?.[spec.key] : undefined;
        if (inSpec && spec && held !== undefined) {
          const value = withSpecFormula(spec, held, key, text);
          record(setSpecIn(d, objectId, spec.key, value), label);
          return null;
        }
        const was = control.binds?.[key];
        if (!was) return `${control.name} has no formula on ${key}.`;
        next = setBind(
          d,
          objectId,
          key,
          was.twoWay ? { formula: text, twoWay: true } : { formula: text },
        );
      } else {
        const item = trayItemById(d, objectId);
        if (!item) return `No object ${objectId}.`;
        const role = trayKind(item.kind)?.rows.find((r) => r.key === key)?.role;
        if (role !== "formula" && role !== "expression") return `${key} is not a formula row.`;
        next = setTrayField(d, objectId, key, text);
      }
      record(next, label);
      return null;
    },
    addTrayItem(kind, name) {
      if (readOnly.get() || running.get() || !trayKind(kind)) return null;
      dropPreview();
      const added = addTrayItemIn(doc.get(), kind, name ? { name } : {});
      record(added.doc, `Add ${added.item.name}`);
      selection.set([]);
      trayPick.set(added.item.id);
      return added.item.id;
    },
    setTrayData(id, rows) {
      if (readOnly.get()) return "This project is read-only.";
      if (running.get()) return "The program is running. End it to edit the form.";
      const item = trayItemById(doc.get(), id);
      const kind = item ? trayKind(item.kind) : undefined;
      // Default data is rows of the Record a record row names (a Store's
      // Of), kept where its editor declares (a Store's `initial`).
      if (!item || !kind?.editorData || !trayRowWith(kind, "record"))
        return "Select a component that keeps a Record's rows.";
      dropPreview();
      record(
        setTrayField(doc.get(), id, kind.editorData, JSON.stringify(rows)),
        `Edit ${item.name} data`,
      );
      return null;
    },
    editProperty({ key, value, phase }) {
      if (readOnly.get()) {
        refresh.set(refresh.get() + 1);
        return null;
      }
      if (running.get()) {
        refresh.set(refresh.get() + 1);
        return phase === "commit" ? "The program is running. End it to edit the form." : null;
      }
      const ids = selectedIds.get();
      if (editBase && editBase.key !== key) editBase = null;
      const item = trayItem();
      if (item) {
        // A tray item's row: the same preview → one-step gesture.
        if (phase === "preview") {
          editBase ??= { key, doc: doc.get() };
          try {
            commit(
              applyTrayEdit(doc.get(), item, key, value, "preview", options.recordNames?.()),
              PREVIEW,
            );
          } catch {
            // A half-typed value that does not parse yet is not an error.
          }
          return null;
        }
        const base = editBase?.doc ?? doc.get();
        editBase = null;
        commit(base, PREVIEW);
        if (phase === "cancel") {
          refresh.set(refresh.get() + 1);
          return null;
        }
        if (key === "name") {
          const refusal = this.renameObject(item.id, String(value));
          if (refusal) refresh.set(refresh.get() + 1);
          return refusal;
        }
        let next: WindowDoc;
        try {
          next = applyTrayEdit(base, item, key, value, "commit", options.recordNames?.());
        } catch (err) {
          refresh.set(refresh.get() + 1);
          return (err as Error).message;
        }
        record(
          next,
          propertyStepName(
            traySpecsFor(base, item, options.recordNames?.()).find((p) => p.key === key),
            value,
          ),
        );
        return null;
      }
      if (phase === "preview") {
        editBase ??= { key, doc: doc.get() };
        try {
          commit(
            applyPropertyEdit(
              types(),
              doc.get(),
              ids,
              key,
              value,
              "preview",
              reservedNames,
              elsewhere(),
              laidOut,
            ),
            PREVIEW,
          );
        } catch {
          // A half-typed value that does not parse yet is not an error.
        }
        return null;
      }
      const base = editBase?.doc ?? doc.get();
      editBase = null;
      if (phase === "cancel") {
        commit(base, PREVIEW);
        refresh.set(refresh.get() + 1);
        return null;
      }
      const engine = key === "name" && ids.length <= 1 ? options.rename?.() : null;
      if (engine) {
        // The rename engine renames the object and every reference to it.
        commit(base, PREVIEW);
        const refusal = engine(ids[0] ?? "", String(value));
        if (refusal) refresh.set(refresh.get() + 1);
        return refusal;
      }
      let next: WindowDoc;
      try {
        next = applyPropertyEdit(
          types(),
          base,
          ids,
          key,
          value,
          "commit",
          reservedNames,
          elsewhere(),
          laidOut,
        );
      } catch (err) {
        commit(base, PREVIEW);
        refresh.set(refresh.get() + 1);
        return (err as Error).message;
      }
      // One step: rewind to where the gesture started, record, land the value.
      commit(base, PREVIEW);
      const stateKey = parseStatePropertyKey(key);
      if (stateKey)
        stateDebug(
          `edit ${stateKey.state}.${stateKey.field} = ${JSON.stringify(value)} on ${ids.join(",")}`,
        );
      record(
        next,
        stateKey
          ? stateStepName(stateKey, value)
          : `${basePropertyKey(key) === null ? "" : "Mobile "}${propertyStepName(
              specsFor(types(), base, ids).find((p) => p.key === (basePropertyKey(key) ?? key)),
              value,
            )}`,
      );
      return null;
    },
    setStateLook(state, on) {
      if (readOnly.get()) return "This project is read-only.";
      if (running.get()) return "The program is running. End it to edit the form.";
      const ids = selectedIds.get();
      if (trayItem() || !ids.length) return "Select a control.";
      const current = doc.get();
      let next = current;
      for (const id of ids) next = setStateLookIn(next, id, state, on);
      if (next !== current) {
        stateDebug(`${on ? "add" : "remove"} ${state} look on ${ids.join(",")}`);
        record(next, `${on ? "Add" : "Remove"} ${STATE_LABELS[state]} Look`);
      }
      return null;
    },
    hasStateLook(state) {
      return sharedStates(doc.get(), selectedIds.get()).includes(state);
    },
    setMobileOverride(key, enabled) {
      if (readOnly.get()) return "This project is read-only.";
      if (running.get()) return "The program is running. End it to edit the form.";
      if (trayItem()) return "Select a form or control.";
      const ids = selectedIds.get();
      if (ids.length > 1) return "Select one control.";
      const baseKey = basePropertyKey(key) ?? key;
      const spec = specsFor(types(), doc.get(), ids).find((candidate) => candidate.key === baseKey);
      if (!spec || !canOverrideOnMobile(spec)) return "This property cannot vary on mobile.";
      const id = itemAt(ids, 0) ?? null;
      const current = doc.get();
      if (enabled && id !== null && controlIn(current, id)?.binds?.[baseKey])
        return "A bound property cannot have a mobile override.";
      let next: WindowDoc;
      if (enabled) {
        if (this.hasMobileOverride(baseKey)) return null;
        const control = id === null ? null : (controlIn(current, id) ?? null);
        next = setMobileValue(current, id, baseKey, storedMobileValue(current, control, baseKey));
      } else {
        next = removeMobileValue(current, id, baseKey);
        if (baseKey === "width") next = removeMobileValue(next, id, "widthSizing");
        if (baseKey === "height") next = removeMobileValue(next, id, "heightSizing");
      }
      if (next !== current) record(next, `${enabled ? "Add" : "Remove"} Mobile ${spec.label}`);
      return null;
    },
    hasMobileOverride(key) {
      return mobileKeysFor(doc.get(), selectedIds.get()).has(basePropertyKey(key) ?? key);
    },
    typeToEditKey() {
      return typeToEditKey(currentSpecs(), propertyKey.get());
    },

    applyChange(change) {
      const current = doc.get();
      switch (change.type) {
        case "create": {
          const added = addControl(current, change.token, {
            parent: change.parent ?? null,
            ...(change.slot !== undefined ? { slot: change.slot } : {}),
            // A click places it at its type's size (a UserControl's is its
            // surface's, which only the registry knows).
            rect: change.dragged
              ? { x: change.x, y: change.y, width: change.width, height: change.height }
              : { x: change.x, y: change.y, ...types().type(change.token).defaultSize },
          });
          // A drawn size is explicit; a click keeps the control's default sizing.
          const placedDoc = change.dragged
            ? setProp(
                setProp(added.doc, added.control.id, "widthSizing", "fixed"),
                added.control.id,
                "heightSizing",
                "fixed",
              )
            : added.doc;
          // A UserControl from a pack it does not import yet brings its import (F15.5).
          record(
            withImport(
              change.index === undefined
                ? placedDoc
                : placeInStack(placedDoc, [added.control.id], change.index),
              change.token,
            ),
            `Add ${added.control.name}`,
          );
          selection.set([added.control.id]);
          if (!sticky.get()) tool.set({ kind: "pointer" });
          break;
        }
        case "move": {
          const positions = change.positions;
          let next =
            change.parent !== undefined
              ? reparentControls(
                  current,
                  change.ids,
                  change.parent,
                  positions ? 0 : change.dx,
                  positions ? 0 : change.dy,
                  change.slot,
                )
              : moveControls(current, change.ids, change.dx, change.dy);
          if (positions)
            next = applyRects(
              next,
              positions.flatMap((p) => {
                const c = controlIn(next, p.id);
                return c ? [{ id: p.id, x: p.x, y: p.y, width: c.width, height: c.height }] : [];
              }),
            );
          if (change.index !== undefined) next = placeInStack(next, change.ids, change.index);
          record(next, `Move ${namesOf(change.ids)}`);
          break;
        }
        case "resize": {
          const control = controlIn(current, change.id);
          let next = resizeControl(
            current,
            change.id,
            control && isFlowed(current, change.id)
              ? { ...change, x: control.x, y: control.y }
              : change,
          );
          for (const axis of handleAxesOf(change.handle))
            if (control && axisMode(control.props, axis) !== "fixed")
              next = setProp(next, change.id, SIZING_KEY[axis], "fixed");
          record(next, `Resize ${namesOf([change.id])}`);
          break;
        }
        default:
          throw new TypeError(`Unknown Wrench change: ${String(change)}`);
      }
    },
    setLaidOut(fn) {
      measured = fn ?? undefined;
      layoutTick.set(layoutTick.get() + 1);
    },
    layoutChanged() {
      layoutTick.set(layoutTick.get() + 1);
    },
    hugContents(id, axes) {
      if (readOnly.get() || running.get()) return;
      const current = doc.get();
      const control = controlIn(current, id);
      if (!control) return;
      let next = current;
      for (const axis of axes)
        if (axisMode(control.props, axis) !== "hug")
          next = setProp(next, id, SIZING_KEY[axis], "hug");
      if (next === current) return;
      const what = axes.length === 2 ? "Size" : axes[0] === "width" ? "Width" : "Height";
      record(next, `${what} → Hug: ${control.name}`);
    },
    resizeForm(width, height) {
      record(
        setFormProp(setFormProp(doc.get(), "width", width), "height", height),
        `Resize ${doc.get().form.name}`,
      );
    },
    armCreate(type, keep = false) {
      if (!types().has(type)) throw new Error(`Unknown control type "${type}"`);
      sticky.set(keep);
      tool.set({ kind: "create", token: type });
    },
    lockTool(type) {
      if (!types().has(type)) throw new Error(`Unknown control type "${type}"`);
      sticky.set(true);
      tool.set({ kind: "create", token: type });
    },
    pointerTool() {
      sticky.set(false);
      tool.set({ kind: "pointer" });
    },
    deleteSelection() {
      const item = trayItem();
      if (item) {
        record(removeTrayItems(doc.get(), [item.id]), `Delete ${item.name}`);
        trayPick.set(null);
        return;
      }
      const ids = selectedIds.get();
      if (!ids.length) return;
      record(deleteControls(doc.get(), ids), `Delete ${namesOf(ids)}`);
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
      record(deleteControls(doc.get(), ids), `Cut ${namesOf(ids)}`);
      selection.set([]);
      return true;
    },
    // A reactive read: a Paste command re-checks when the clipboard changes.
    canPaste: () => {
      clipboard.changed.get();
      return (clipboard.get()?.controls.length ?? 0) > 0;
    },
    paste() {
      const payload = clipboard.get();
      if (!payload) return false;
      // VB6 pastes into the selected container (a Frame), else the form.
      const selectedControls = selected.get();
      const only = itemAt(selectedControls, 0);
      const more = selectedControls.slice(1);
      const into =
        only && !more.length && types().type(only.type).container === true ? only.id : null;
      const pasted = pasteControls(doc.get(), payload, gridStep(), into);
      return recordAndSelect(pasted.doc, pasted.ids, "Paste");
    },
    duplicate() {
      const out = duplicateControls(doc.get(), selectedIds.get(), gridStep());
      return recordAndSelect(out.doc, out.ids, "Duplicate");
    },
    wrapSelection(direction) {
      if (running.get() || readOnly.get()) return false;
      const wrapped = wrapControls(doc.get(), selectedIds.get(), direction, measured);
      if (!wrapped) return false;
      record(wrapped.doc, `Wrap in ${direction === "row" ? "Horizontal" : "Vertical"} Box`);
      selection.set([wrapped.id]);
      return true;
    },
    bringToFront() {
      const next = bringToFront(doc.get(), selectedIds.get());
      if (next === doc.get()) return false;
      record(next, `Bring ${namesOf(selectedIds.get())} to Front`);
      return true;
    },
    sendToBack() {
      const next = sendToBack(doc.get(), selectedIds.get());
      if (next === doc.get()) return false;
      record(next, `Send ${namesOf(selectedIds.get())} to Back`);
      return true;
    },
    format(id) {
      const next = applyFormat(doc.get(), selectionOrder.get(), id, gridStep());
      if (next === doc.get()) return false;
      record(next, FORMAT_COMMANDS.find((c) => c.id === id)?.tooltip ?? "Format");
      return true;
    },
    formatEnabled: (id) => formatEnabled(doc.get(), selectionOrder.get(), id),
    nudge(key) {
      const ids = selectionOrder.get();
      if (!ids.length) return false;
      // A held arrow is many steps, like any key repeat in VB6.
      record(
        nudgeControls(doc.get(), ids, snapOn() ? key : { ...key, ctrl: true }, gridStep()),
        `Nudge ${namesOf(ids)}`,
      );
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
      if (readOnly.get()) return "This copy is read-only until the host is back.";
      if (running.get()) return "The program is running. End it to edit the form.";
      const engine = options.rename?.();
      if (engine) return engine(id, name);
      // A Properties preview in flight is not part of this step.
      dropPreview();
      const tray = id ? trayItemById(doc.get(), id) : undefined;
      let next: WindowDoc;
      try {
        next = tray
          ? renameTrayItem(doc.get(), id, name)
          : applyPropertyEdit(
              types(),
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
      const old = tray ? tray.name : id ? controlIn(doc.get(), id)?.name : doc.get().form.name;
      record(next, `Rename ${String(old)} → ${name}`);
      return null;
    },
    applyRename({ objectId, name, method, retype }, label) {
      if (readOnly.get()) return "This copy is read-only until the host is back.";
      if (running.get()) return "The program is running. End it to edit the form.";
      dropPreview();
      let next = doc.get();
      try {
        if (objectId !== undefined && name !== undefined) {
          if (objectId === "") next = renameForm(next, name, reservedNames, elsewhere());
          else if (controlIn(next, objectId)) next = renameControl(next, objectId, name);
          else if (commandById(next, objectId)) next = setCommandProp(next, objectId, "name", name);
          else if (popupById(next, objectId)) next = renamePopupIn(next, objectId, name);
          else if (trayItemById(next, objectId)) next = renameTrayItem(next, objectId, name);
        }
        if (method) next = repointHandlers(next, method.from, method.to);
        if (retype)
          next = {
            ...next,
            controls: next.controls.map((c) =>
              c.type === retype.from ? { ...c, type: retype.to } : c,
            ),
          };
      } catch (err) {
        return (err as Error).message;
      }
      record(next, label);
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
          const firstMoving = moving[0];
          if (firstMoving === undefined) throw new Error("Moving control list is empty");
          const from = origin(parents.get(firstMoving) ?? null);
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
      const into = parent ? controlIn(doc.get(), parent)?.name : doc.get().form.name;
      record(
        next,
        base !== doc.get()
          ? `Move ${namesOf(ids)} into ${String(into)}`
          : `Reorder ${namesOf(ids)}`,
      );
      return true;
    },
    setDesignFlag(id, flag, on) {
      const next = setDesignFlag(doc.get(), id, flag, on);
      if (next === doc.get() || running.get()) return false;
      const verb = flag === "locked" ? (on ? "Lock" : "Unlock") : on ? "Hide" : "Show";
      record(next, `${verb} ${namesOf([id])}`);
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
    eventObjects: computed(() => eventObjects(types(), doc.get())),
    setCode(code) {
      commit(withCode(doc.get(), code));
    },
    ensureHandler(object, event) {
      if (readOnly.get()) return null;
      const d = doc.get();
      const target = eventObjects(types(), d).find((o) => o.name === object);
      if (!target?.events.includes(event)) return null;
      const sample = target.samples[event] ?? null;
      const wired = target.wired[event];
      // Wired: open that method, writing it when it is not yet (code).
      if (wired) {
        const edit = writeHandler(d, wired, sample, target.extra);
        if (edit.source !== d.code) commit(withCode(d, edit.source));
        return edit.caret;
      }
      // Not wired: a new method and its wiring, one step.
      if (running.get()) return null;
      dropPreview();
      const name = freeMethodName(d, suggestedHandlerName(object, event));
      const edit = writeHandler(d, name, sample, target.extra);
      record(
        withCode(wireEvent(types(), d, object, event, name), edit.source),
        `${object} ${event} → ${name}`,
      );
      return edit.caret;
    },
    setTabIndex(id, index) {
      const next = setTabIndexIn(doc.get(), id, index);
      if (next === doc.get()) return false;
      record(next, `Tab Order ${namesOf([id])} → ${String(index)}`);
      return true;
    },
    newHandler(event, name) {
      if (readOnly.get() || running.get())
        return { error: "The program is running. End it to edit the form." };
      dropPreview();
      const d = doc.get();
      const ids = selectedIds.get();
      const tray = trayItem();
      let next: WindowDoc;
      try {
        next = tray
          ? setTrayHandler(d, tray.id, event, name)
          : ids.length
            ? setHandler(types(), d, ids, event, name)
            : setFormHandler(d, event, name);
      } catch (err) {
        return { error: (err as Error).message };
      }
      const sample = tray
        ? (trayKind(tray.kind)?.events.find((e) => e.name === event)?.sample ?? null)
        : ids.length
          ? sharedSample(types(), d, ids, event)
          : (eventObjects(types(), d)[0]?.samples[event] ?? null);
      // The extras a row's control passes (F16 § 6.4), when every selected
      // control is in a Repeater and they agree.
      const extras = new Set(
        ids.map((id) =>
          JSON.stringify(
            eventObjects(types(), d).find((o) =>
              doc.get().controls.some((c) => c.id === id && c.name === o.name),
            )?.extra ?? null,
          ),
        ),
      );
      const onlyExtra = [...extras][0];
      const extra =
        !tray && ids.length && extras.size === 1 && onlyExtra !== undefined
          ? (JSON.parse(onlyExtra) as string[] | null)
          : null;
      // The wiring and the method it runs are one step.
      const edit = writeHandler(next, name, sample, extra ?? []);
      record(withCode(next, edit.source), `${event} → ${name}`);
      return { caret: edit.caret };
    },
    addControlBelow(type, name) {
      if (readOnly.get() || running.get())
        return { error: "The program is running. End it to edit the form." };
      dropPreview();
      const current = doc.get();
      const refused = name === undefined ? null : validateControlName(current, name);
      if (refused) return { error: refused };
      // Below every control on the form itself, at the grid's first column;
      // the form grows to hold it.
      const bottom = current.controls
        .filter((c) => !c.parent)
        .reduce((y, c) => Math.max(y, c.y + c.height), 0);
      const y = bottom + 10;
      const size = types().type(type).defaultSize;
      const height = y + size.height + 10;
      const base =
        current.form.height < height ? { ...current, form: { ...current.form, height } } : current;
      const added = addControl(base, type, {
        rect: { x: 10, y, ...size },
        ...(name ? { name } : {}),
      });
      record(withImport(added.doc, type), `Add ${added.control.name}`);
      selection.set([added.control.id]);
      return { id: added.control.id, name: added.control.name };
    },
    setObjectProperty(id, key, value) {
      if (readOnly.get() || running.get())
        return "The program is running. End it to edit the form.";
      if (key === "name") return this.renameObject(id, String(value));
      dropPreview();
      const base = doc.get();
      const tray = id ? trayItemById(base, id) : undefined;
      if (tray) {
        const specs = traySpecsFor(base, tray, options.recordNames?.());
        const spec = specs.find((p) => p.key === key);
        if (!spec)
          return `${tray.name} has no property ${key}. Its properties are ${specs.map((p) => p.key).join(", ")}.`;
        let next: WindowDoc;
        try {
          next = applyTrayEdit(base, tray, key, value, "commit", options.recordNames?.());
        } catch (err) {
          return (err as Error).message;
        }
        record(next, propertyStepName(spec, value));
        return null;
      }
      const ids = id ? [id] : [];
      const spec = specsFor(types(), base, ids).find((p) => p.key === key);
      if (!spec) {
        const keys = specsFor(types(), base, ids).map((p) => p.key);
        return `${id ? (base.controls.find((c) => c.id === id)?.name ?? id) : base.form.name} has no property ${key}. Its properties are ${keys.join(", ")}.`;
      }
      let next: WindowDoc;
      try {
        next = applyPropertyEdit(
          types(),
          base,
          ids,
          key,
          value,
          "commit",
          reservedNames,
          elsewhere(),
          laidOut,
        );
      } catch (err) {
        return (err as Error).message;
      }
      record(next, propertyStepName(spec, value));
      return null;
    },
    addProcedure(kind, name, params = []) {
      if (readOnly.get()) return null;
      const d = doc.get();
      const edit = ensureMember(d.code, d.form.name, kind, name, params);
      commit(withCode(d, edit.source));
      return edit.caret;
    },
    running,
    readOnly,
    applySynced(next, info = {}) {
      // A preview in flight is measured against the document it started from.
      const base = editBase?.doc ?? doc.get();
      const merged = shareForm(base, next);
      if (merged === base) return;
      if (editBase && merged.form === base.form && merged.controls === base.controls) {
        // Only the code changed: the preview carries on over the new code.
        editBase = { key: editBase.key, doc: merged };
        publish({ ...doc.get(), code: merged.code }, { synced: true, ...info });
        return;
      }
      if (editBase) {
        editBase = null;
        refresh.set(refresh.get() + 1);
        editorEpoch.set(editorEpoch.get() + 1);
      }
      publish(merged, { synced: true, ...info });
    },
    useSharedHistory(next) {
      dropPreview();
      unsubscribeShared?.();
      unsubscribeShared = next ? next.subscribe(notifyHistory) : null;
      shared = next;
      // The old steps would restore documents from before the switch.
      history.clear(next ? "Collaboration started" : "Collaboration ended");
      history.sync();
      editorEpoch.set(editorEpoch.get() + 1);
      notifyHistory();
    },
    restore(next) {
      // The chrome recorded the Restore step already (restoreDocumentVersion):
      // apply it as that step's change — no second step, and no clear().
      if (readOnly.get() || running.get()) return;
      editBase = null;
      if (next === doc.get()) return;
      publish(next, {});
    },

    commands: computed(() => doc.get().commands),
    addCommand(parent, index, group) {
      if (running.get()) return null;
      const added = addCommand(doc.get(), { parent, index });
      const filed = group ? setCommandProp(added.doc, added.item.id, "group", group) : added.doc;
      return recordCommands(filed, `Add Command ${added.item.name}`) ? added.item.id : null;
    },
    deleteCommands(ids) {
      const names = ids.map(commandName).filter(Boolean);
      return recordCommands(
        deleteCommands(doc.get(), ids),
        names.length === 1
          ? `Delete ${String(names[0])}`
          : `Delete ${String(names.length)} commands`,
      );
    },
    moveCommand(id, parent, index, group) {
      const filed = group === undefined ? doc.get() : setCommandProp(doc.get(), id, "group", group);
      const moved = moveCommand(filed, id, parent, index);
      // Named by what changed: a drop that only files it in a group is that.
      const name = commandName(id);
      const label = moved !== filed ? `Move ${name}` : `${name} Group → ${group ?? ""}`;
      return recordCommands(moved, label);
    },
    stepCommand(id, step) {
      const verb = { up: "Move up", down: "Move down", indent: "Indent", outdent: "Outdent" }[step];
      return recordCommands(stepCommand(doc.get(), id, step), `${verb} ${commandName(id)}`);
    },
    canStepCommand: (id, step) => stepTarget(doc.get(), id, step) !== null,
    setCommandProp(id, key, value) {
      if (running.get()) return "The program is running. End it to edit the form.";
      if (readOnly.get()) return "This copy is read-only until the host is back.";
      const item = commandById(doc.get(), id);
      if (!item) return null;
      const engine = options.rename?.();
      if (engine && key === "name" && item.name !== value) return engine(id, String(value));
      let next: WindowDoc;
      try {
        next = setCommandProp(doc.get(), id, key, value);
      } catch (err) {
        return (err as Error).message;
      }
      // A Text edit that carries the command's suggested name along is a
      // rename too: the text lands as its own step, then the engine renames
      // the command and every reference to it.
      const followed = commandById(next, id)?.name;
      if (engine && key !== "name" && followed !== undefined && followed !== item.name) {
        // Record the text on the old document. `next` already renamed the
        // toolbar, title list and popups, so restoring only the command name
        // there would leave those references dangling on refusal or Undo.
        const previous = doc.get();
        const kept: WindowDoc = {
          ...previous,
          commands: previous.commands.map((m) => {
            if (m.id !== id) return m;
            const renamed = commandById(next, id);
            if (!renamed) throw new TypeError(`Renamed command is missing: ${id}`);
            return { ...m, text: renamed.text };
          }),
        };
        recordCommands(
          kept,
          `${item.name} ${key.charAt(0).toUpperCase()}${key.slice(1)} → ${String(value)}`,
        );
        return engine(id, followed);
      }
      // As stored, not as typed: a shortcut is its chord, shown as a hint.
      const stored = commandById(next, id)?.[key] ?? value;
      const shown =
        stored === "" || stored === null
          ? "(none)"
          : key === "shortcut"
            ? formatShortcut(String(stored))
            : String(stored);
      recordCommands(
        next,
        key === "name"
          ? `Rename ${item.name} → ${shown}`
          : `${item.name} ${key.charAt(0).toUpperCase()}${key.slice(1)} → ${shown}`,
      );
      return null;
    },
    setCommandBind(id, key, formula) {
      if (running.get()) return "The program is running. End it to edit the form.";
      if (readOnly.get()) return "This copy is read-only until the host is back.";
      const item = commandById(doc.get(), id);
      if (!item) return null;
      let next: WindowDoc;
      try {
        next = setCommandBind(doc.get(), id, key, formula);
      } catch (err) {
        return (err as Error).message;
      }
      const row = `${item.name}.${key.charAt(0).toUpperCase()}${key.slice(1)}`;
      recordCommands(next, formula?.trim() ? `Bind ${row}` : `Unbind ${row}`);
      return null;
    },
    ensureCommandHandler(id) {
      // A peer with no verified host may not write a handler stub.
      if (readOnly.get()) return null;
      const d = doc.get();
      const item = findCommand(d.commands, id)?.item;
      if (!item || !item.name) return null;
      if (item.handler) {
        const edit = writeHandler(d, item.handler, "CommandRunEvent");
        if (edit.source !== d.code) commit(withCode(d, edit.source));
        return edit.caret;
      }
      if (running.get()) return null;
      const name = freeMethodName(d, suggestedHandlerName(item.name, "Run"));
      const edit = writeHandler(d, name, "CommandRunEvent");
      const wired = setCommandProp(d, id, "handler", name);
      record(withCode(wired, edit.source), `${item.name} Run → ${name}`);
      return edit.caret;
    },
    titleCommands: computed(() => doc.get().titleCommands),
    setTitleCommands(names) {
      const current = doc.get();
      requireCommandNames(current, names, ["separator"], current.titleCommands);
      const same =
        current.titleCommands.length === names.length &&
        current.titleCommands.every((n, i) => n === names[i]);
      if (same) return false;
      return recordCommands({ ...current, titleCommands: names.slice() }, "Title List");
    },
    toolbar: computed(() => doc.get().toolbar),
    setToolbar(spec) {
      requireCommandNames(doc.get(), spec.entries, TOOLBAR_RULES, doc.get().toolbar.entries);
      return recordCommands(setToolbarIn(doc.get(), spec), "Toolbar");
    },
    popups: computed(() => doc.get().popups),
    addPopup() {
      if (running.get()) return null;
      const added = addPopupIn(doc.get());
      return recordCommands(added.doc, `Add Popup ${added.popup.name}`) ? added.popup.id : null;
    },
    setPopupItems(id, items) {
      const popup = popupById(doc.get(), id);
      if (!popup) return false;
      requireCommandNames(doc.get(), items, ["separator"], popup.items);
      return recordCommands(setPopupItemsIn(doc.get(), id, items), `Edit Popup ${popup.name}`);
    },
    renamePopup(id, name) {
      if (running.get()) return "The program is running. End it to edit the form.";
      if (readOnly.get()) return "This copy is read-only until the host is back.";
      const popup = popupById(doc.get(), id);
      if (!popup || popup.name === name) return null;
      const engine = options.rename?.();
      if (engine) return engine(id, name);
      let next: WindowDoc;
      try {
        next = renamePopupIn(doc.get(), id, name);
      } catch (err) {
        return (err as Error).message;
      }
      recordCommands(next, `Rename ${popup.name} → ${name}`);
      return null;
    },
    deletePopup(id) {
      const popup = popupById(doc.get(), id);
      return popup ? recordCommands(deletePopupIn(doc.get(), id), `Delete ${popup.name}`) : false;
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
