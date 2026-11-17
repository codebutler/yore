// The designer editors a control's structured design property opens
// (`@wren-spec` + `@wren-editor <id>`), by editor id — never by the widget's
// name. A control whose widget declares an editor gets its button in the
// Properties panel; one whose editor can lay a spec out from a Record's
// fields also gets Connect Store….

import type { Window } from "../../sdk/gui/toolkit.ts";
import type { RecordField } from "../../sdk/wren/runtime/record-model.ts";
import type { DesignJson } from "../../sdk/wren/runtime/spec-model.ts";
import { tableColumnsEditor } from "./data-table-editor.ts";

export interface DesignerEditor {
  /** The Properties button that opens it ("Edit Columns and Rows…"). */
  readonly label: string;
  /** Edit a control's spec value: the new value, or null when cancelled. */
  edit(name: string, value: DesignJson, parent: Window): Promise<DesignJson | null>;
  /** The spec value that shows a Record's fields (Connect Store…), from the
   *  previous one (`preserve`: keep what the user set for fields that stay). */
  fromRecord?(fields: readonly RecordField[], previous: DesignJson, preserve: boolean): DesignJson;
}

/** The registered editors, by `@wren-editor` id. */
export const DESIGNER_EDITORS: Readonly<Record<string, DesignerEditor>> = {
  "table-columns": tableColumnsEditor,
};
