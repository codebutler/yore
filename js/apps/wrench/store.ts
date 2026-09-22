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

import { computed, signal, type ReadSignal, type Signal } from "../../../sdk/gui/reactive.ts";
import type {
  DesignChange,
  DesignItem,
  DesignSize,
  DesignTool,
} from "../../../sdk/gui/design-surface-geom.ts";
import type { PropertyEdit, PropertySection, PropertyValues } from "../../../sdk/gui/toolkit.ts";
import { createHistory } from "../../undo-history.ts";
import { controlType, type PropSpec } from "./controls/registry.ts";
import {
  addControl,
  deleteControls,
  moveControls,
  resizeControl,
  selectionLabel,
  serializeForm,
  setFormProp,
  type ControlSpec,
  type FormDoc,
} from "./form-model.ts";
import {
  applyPropertyEdit,
  sectionsFor,
  sectionsSignature,
  specsFor,
  typeToEditKey,
  valuesFor,
  type PropsView,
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

export interface WrenchStore {
  readonly doc: ReadSignal<FormDoc>;
  /** Written by DesignSurface; may briefly hold ids that no longer exist. */
  readonly selection: Signal<string[]>;
  /** The selection resolved against live controls, in z-order. */
  readonly selected: ReadSignal<readonly ControlSpec[]>;
  readonly tool: Signal<DesignTool>;
  readonly items: ReadSignal<readonly WrenchDesignItem[]>;
  readonly formSize: ReadSignal<DesignSize>;
  readonly formName: ReadSignal<string>;
  /** The status-bar readout. */
  readonly status: ReadSignal<string>;
  readonly history: WrenchHistory;
  /** Bumped when undo/redo discards an in-progress property draft. */
  readonly editorEpoch: ReadSignal<number>;

  // ── Properties window ────────────────────────────────────────────────
  readonly propsView: Signal<PropsView>;
  /** The PropertyGrid's sections — memoized on the selection's SIGNATURE so a
   *  same-type selection change is a values-only push (no row rebuild). */
  readonly sections: ReadSignal<readonly PropertySection[]>;
  readonly values: ReadSignal<PropertyValues>;
  readonly mixed: ReadSignal<ReadonlySet<string>>;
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

  /** Commit one DesignSurface gesture. A create returns the tool to pointer. */
  applyChange(change: DesignChange): void;
  /** Arm click-to-place / draw-to-size for a registry type. */
  armCreate(type: string): void;
  pointerTool(): void;
  deleteSelection(): void;
  selectAll(): void;
  /** Replace the document wholesale (open, revert); clears the selection and
   *  does NOT count as a user edit. */
  load(doc: FormDoc): void;
  snapshot(): FormDoc;
  serialize(): string;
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
  | { type: "delete" }
  | { type: "select-all" }
  | { type: "pointer" }
  | { type: "undo" }
  | { type: "redo" }
  /** A printable key with nothing focused that wants it: type-to-edit. */
  | { type: "type"; text: string };

/** Typing always wins: nothing here fires while a text field or a control
 *  that owns its own keys has the input — that is what keeps Delete, ⌘A and
 *  undo from reaching the designer while a property field is being edited. */
export function wrenchKeyCommand(event: WrenchKey): WrenchKeyCommand | null {
  if (event.inText || event.inLocalControl || event.alt) return null;
  const mod = event.ctrl || event.meta;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (mod && key === "z") return { type: event.shift ? "redo" : "undo" };
  if (mod && key === "y") return { type: "redo" };
  if (mod && key === "a" && !event.shift) return { type: "select-all" };
  if (mod) return null;
  if (key === "Delete" || key === "Backspace") return { type: "delete" };
  if (key === "Escape") return { type: "pointer" };
  if (event.key.length === 1 && event.key !== " ") return { type: "type", text: event.key };
  return null;
}

export function createWrenchStore(initial: FormDoc): WrenchStore {
  const doc = signal<FormDoc>(initial);
  const selection = signal<string[]>([]);
  const tool = signal<DesignTool>({ kind: "pointer" });
  const items = signal<readonly WrenchDesignItem[]>([]);
  const retained = new Map<string, WrenchDesignItem>();
  const editListeners = new Set<(doc: FormDoc) => void>();
  const propsView = signal<PropsView>("alphabetic"); // VB6 opens Alphabetic
  const propertyKey = signal<string | null>(null);

  function syncItems(next: FormDoc): void {
    const keep = new Set<string>();
    const list = next.controls.map((control) => {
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
          control,
        };
        retained.set(control.id, item);
      } else {
        item.x = control.x;
        item.y = control.y;
        item.width = control.width;
        item.height = control.height;
        item.control = control;
      }
      return item;
    });
    for (const id of retained.keys()) if (!keep.has(id)) retained.delete(id);
    items.set(list);
  }
  syncItems(initial);

  /** Publish a new document as a user edit (render, save, dirty). */
  function commit(next: FormDoc): void {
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
    restore: (snapshot) => commit(snapshot),
    max: UNDO_MAX,
  });
  history.sync();

  /** Record the current document as the state an undo returns to, then apply. */
  function record(next: FormDoc): void {
    if (next === doc.get()) return;
    history.record();
    commit(next);
  }

  const selected = computed(() => {
    const ids = selection.get();
    return doc.get().controls.filter((c) => ids.includes(c.id));
  });
  const selectedIds = computed(() => selected.get().map((c) => c.id));

  // ── Properties window ────────────────────────────────────────────────
  const sectionCache = new Map<string, readonly PropertySection[]>();
  const sections = computed(() => {
    const ids = selectedIds.get();
    const view = propsView.get();
    const key = sectionsSignature(doc.get(), ids, view);
    let built = sectionCache.get(key);
    if (!built) {
      built = sectionsFor(specsFor(doc.get(), ids), view);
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

    propsView,
    sections,
    values: computed(() => gridState.get().values),
    mixed: computed(() => gridState.get().mixed),
    propertyKey,
    propertySpec,
    objects,
    selectedObject,
    selectObject(value) {
      if (value === MULTI_OBJECT) return;
      selection.set(value ? [value] : []);
    },
    editProperty({ key, value, phase }) {
      const ids = selectedIds.get();
      if (editBase && editBase.key !== key) editBase = null;
      if (phase === "preview") {
        editBase ??= { key, doc: doc.get() };
        try {
          commit(applyPropertyEdit(doc.get(), ids, key, value, "preview"));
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
        next = applyPropertyEdit(base, ids, key, value);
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
          rect: change.dragged
            ? { x: change.x, y: change.y, width: change.width, height: change.height }
            : { x: change.x, y: change.y },
        });
        record(added.doc);
        selection.set([added.control.id]);
        tool.set({ kind: "pointer" });
      } else if (change.type === "move") {
        record(moveControls(current, change.ids, change.dx, change.dy));
      } else if (change.type === "resize") {
        record(resizeControl(current, change.id, change));
      } else if (change.type === "resizeSurface") {
        record(setFormProp(setFormProp(current, "width", change.width), "height", change.height));
      }
    },
    armCreate(type) {
      controlType(type); // throws on an unknown type
      tool.set({ kind: "create", token: type });
    },
    pointerTool() {
      tool.set({ kind: "pointer" });
    },
    deleteSelection() {
      const ids = selectedIds.get();
      if (!ids.length) return;
      record(deleteControls(doc.get(), ids));
      selection.set([]);
    },
    selectAll() {
      selection.set(doc.get().controls.map((c) => c.id));
    },
    load(next) {
      editBase = null;
      // Clear first: the toolbar's Undo/Redo read the stacks when doc changes.
      history.clear();
      doc.set(next);
      syncItems(next);
      selection.set([]);
      tool.set({ kind: "pointer" });
      history.sync();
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
