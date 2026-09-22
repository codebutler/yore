// Wrench designer store — everything reviewable without a widget: the
// document signal, selection (a computed filtered against live ids — derive,
// don't prune), the armed tool, the DesignSurface item list, and the commit
// of every designer gesture into form-model. Headless-importable (bun test).
//
// DesignSurface retains a control's wrapper by ITEM OBJECT IDENTITY, and the
// item carries its geometry, so a fresh item per gesture would dispose and
// rebuild the control widget on every move. The store therefore owns one
// mutable item per control id and updates its fields in place after a commit,
// publishing a new ARRAY of the same objects — the retained wrapper is simply
// repositioned.

import { computed, signal, type ReadSignal, type Signal } from "../../../sdk/gui/reactive.ts";
import type {
  DesignChange,
  DesignItem,
  DesignSize,
  DesignTool,
} from "../../../sdk/gui/design-surface-geom.ts";
import { controlType } from "./controls/registry.ts";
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

export interface WrenchDesignItem extends DesignItem {
  /** The live spec (replaced on every commit; the item object itself stays). */
  control: ControlSpec;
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

export function createWrenchStore(initial: FormDoc): WrenchStore {
  const doc = signal<FormDoc>(initial);
  const selection = signal<string[]>([]);
  const tool = signal<DesignTool>({ kind: "pointer" });
  const items = signal<readonly WrenchDesignItem[]>([]);
  const retained = new Map<string, WrenchDesignItem>();
  const editListeners = new Set<(doc: FormDoc) => void>();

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

  function commit(next: FormDoc): void {
    if (next === doc.get()) return;
    doc.set(next);
    syncItems(next);
    for (const fn of editListeners) fn(next);
  }

  const selected = computed(() => {
    const ids = selection.get();
    return doc.get().controls.filter((c) => ids.includes(c.id));
  });

  return {
    doc,
    selection,
    selected,
    tool,
    items,
    formSize: computed(() => ({ width: doc.get().form.width, height: doc.get().form.height })),
    formName: computed(() => doc.get().form.name),
    status: computed(() => selectionLabel(doc.get(), selection.get())),
    applyChange(change) {
      const current = doc.get();
      if (change.type === "create") {
        const added = addControl(current, change.token, {
          rect: change.dragged
            ? { x: change.x, y: change.y, width: change.width, height: change.height }
            : { x: change.x, y: change.y },
        });
        commit(added.doc);
        selection.set([added.control.id]);
        tool.set({ kind: "pointer" });
      } else if (change.type === "move") {
        commit(moveControls(current, change.ids, change.dx, change.dy));
      } else if (change.type === "resize") {
        commit(resizeControl(current, change.id, change));
      } else if (change.type === "resizeSurface") {
        commit(setFormProp(setFormProp(current, "width", change.width), "height", change.height));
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
      const ids = selected.get().map((c) => c.id);
      if (!ids.length) return;
      commit(deleteControls(doc.get(), ids));
      selection.set([]);
    },
    selectAll() {
      selection.set(doc.get().controls.map((c) => c.id));
    },
    load(next) {
      doc.set(next);
      syncItems(next);
      selection.set([]);
      tool.set({ kind: "pointer" });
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
