// The designer editors Wrench opens by a declared id — never by a widget's
// or a tray kind's name. A control's structured design property opens a
// spec editor (`@wren-spec` + `@wren-editor <id>`): its button in the
// Properties panel, and Connect Store… when it can lay a spec out from a
// Record's fields. A tray item opens a tray editor (`#trayEditor = "<id>"`
// on its kind's class): a document tab of its own, reached from its chip's
// menu and the Properties panel.

import type { Window, Widget } from "../../sdk/gui/toolkit.ts";
import type { RecordField } from "../../sdk/wren/runtime/record-model.ts";
import type { DesignJson } from "../../sdk/wren/runtime/spec-model.ts";
import { tableColumnsEditor } from "./data-table-editor.ts";
import type { ProjectStore } from "./project-store.ts";
import type { WrenchStore } from "./store.ts";
import { recordDataView } from "./store-editor.ts";

/** Edits a control's structured design property in a dialog. */
export interface SpecEditor {
  /** The Properties button that opens it ("Edit Columns and Rows…"). */
  readonly label: string;
  /** Edit a control's spec value: the new value, or null when cancelled. */
  edit(name: string, value: DesignJson, parent: Window): Promise<DesignJson | null>;
  /** The spec value that shows a Record's fields (Connect Store…), from the
   *  previous one (`preserve`: keep what the user set for fields that stay). */
  readonly fromRecord?: (
    fields: readonly RecordField[],
    previous: DesignJson,
    preserve: boolean,
  ) => DesignJson;
}

/** Edits one tray item in a document tab. */
export interface TrayEditor {
  /** The menu row and Properties button that open it ("Edit Default Data…"). */
  readonly label: string;
  /** The tab's title after the item's (`Form1.todos [Default Data]`). */
  readonly tab: string;
  readonly icon: string;
  /** The tab's content for the item of `form`. */
  view(project: ProjectStore, form: WrenchStore, itemId: string): Widget;
}

export type DesignerEditor = SpecEditor | TrayEditor;

/** The registered editors, by their declared id. */
export const DESIGNER_EDITORS: Readonly<Record<string, DesignerEditor>> = {
  "table-columns": tableColumnsEditor,
  // A tray item's default data: rows of the Record its record row names
  // (a Store's Of), kept as JSON in the prop its kind declares (`#trayEditor(data = …)`).
  "record-data": {
    label: "Edit Default Data…",
    tab: "Default Data",
    icon: "card-text",
    view: recordDataView,
  },
};

/** The spec editor registered as `id`, or null. */
export function specEditor(id: string | undefined): SpecEditor | null {
  const editor = id === undefined ? undefined : DESIGNER_EDITORS[id];
  return editor && "edit" in editor ? editor : null;
}

/** The tray editor registered as `id`, or null. */
export function trayEditor(id: string | undefined): TrayEditor | null {
  const editor = id === undefined ? undefined : DESIGNER_EDITORS[id];
  return editor && "view" in editor ? editor : null;
}
