import { propertyAt } from "../../sdk/std/record.ts";
// The "table-columns" designer editor: a table's layout spec (its columns,
// where its rows come from and its static rows), opened for any control whose
// widget declares `@wren-editor table-columns` on a `@wren-spec`. The draft
// stays local until OK; the form store records the whole change as one undo
// step.

import {
  Box,
  Button,
  Checkbox,
  Input,
  Select,
  Text,
  computed,
  each,
  signal,
  type DataTableDesign,
  type DataTableDesignColumn,
  type DataTableDesignRow,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { customDialog } from "../../sdk/system/dialog.ts";
import type { RecordField } from "../../sdk/wren/runtime/record-model.ts";
import type { DesignJson } from "../../sdk/wren/runtime/spec-model.ts";
import type { SpecEditor } from "./designer-editors.ts";

/** Use a Record's fields as the initial view of a Store-backed table. */
export function tableForRecord(
  fields: readonly RecordField[],
  previous: DataTableDesign,
  preserveColumns: boolean,
): DataTableDesign {
  const old = new Map(previous.columns.map((column) => [column.id, column]));
  return {
    ...previous,
    source: "items",
    columns: fields.map((field) => {
      const kept = preserveColumns ? old.get(field.name) : undefined;
      return {
        id: field.name,
        header: kept?.header ?? field.name,
        cell: kept?.cell ?? `item.${field.name}.value`,
        ...(kept?.sort ? { sort: kept.sort } : {}),
        width: kept?.width ?? 160,
        align: kept?.align ?? "left",
        sortable: kept?.sortable ?? true,
        ...(field.type === "Num" ? { valueType: "number" as const } : {}),
        ...(kept?.template ? { template: true } : {}),
      };
    }),
  };
}

export interface ColumnDraft {
  readonly id: string;
  header: string;
  cell: string;
  sort: string;
  width: string;
  align: "left" | "center" | "right";
  sortable: boolean;
  valueType: "text" | "number";
  /** Its cells are designed (controls placed in the column's cell on the
   *  form), not a Cell formula's text. */
  template: boolean;
}

export interface RowDraft {
  readonly id: string;
  readonly cells: Record<string, string>;
}

const nextId = (prefix: string, used: readonly string[]): string => {
  const all = new Set(used);
  let i = 1;
  while (all.has(`${prefix}${String(i)}`)) i++;
  return `${prefix}${String(i)}`;
};

export async function editDataTable(
  name: string,
  initial: DataTableDesign,
  parent: Window,
): Promise<DataTableDesign | null> {
  const source = signal(initial.source);
  let persistKey = initial.persistKey ?? "";
  const columns = signal<ColumnDraft[]>(
    initial.columns.map((c) => ({
      ...c,
      cell: c.cell ?? "",
      sort: c.sort ?? "",
      width: String(c.width),
      valueType: c.valueType ?? "text",
      template: c.template === true,
    })),
  );
  const rows = signal<RowDraft[]>(
    initial.rows.map((r) => ({
      id: r.id,
      cells: Object.fromEntries(
        Object.entries(r.cells).map(([key, value]) => [key, String(value)]),
      ),
    })),
  );
  const problem = signal("");
  let dialog: ReturnType<typeof customDialog> | undefined;
  const validate = () => {
    const list = columns.get();
    let error = "";
    if (!list.length) error = "Add at least one column.";
    else if (list.some((c) => !c.header.trim())) error = "Every column needs a header.";
    else if (list.some((c) => !Number.isFinite(Number(c.width)) || Number(c.width) < 24))
      error = "Column widths must be at least 24 pixels.";
    else if (source.get() === "items" && list.some((c) => !c.template && !c.cell.trim()))
      error = "Every column needs a Cell formula or a designed cell for an Items source.";
    else if (
      source.get() === "static" &&
      list.some(
        (c) =>
          c.valueType === "number" &&
          rows.get().some((r) => {
            const value = propertyAt(r.cells, c.id);
            return value !== undefined && value !== "" && !Number.isFinite(Number(value));
          }),
      )
    )
      error = "Numeric columns need numbers in every filled cell.";
    problem.set(error);
    dialog?.setPrimaryEnabled(!error);
  };
  const field = (label: string, value: string, width: number, change: (value: string) => void) =>
    new Box()
      .flexCol()
      .gap(2)
      .children([
        new Text(label).size(11),
        new Input()
          .value(value)
          .w(width)
          .ariaLabel(label)
          .onInput((text) => {
            change(text);
            validate();
          }),
      ]);
  const reorder = <T>(list: T[], item: T, delta: number): T[] => {
    const at = list.indexOf(item);
    const to = at + delta;
    if (to < 0 || to >= list.length) return list;
    const next = [...list];
    next.splice(at, 1);
    next.splice(to, 0, item);
    return next;
  };
  const columnRows = each(columns, (column) => {
    const align = new Select()
      .entries([
        { value: "left", label: "Left" },
        { value: "center", label: "Center" },
        { value: "right", label: "Right" },
      ])
      .value(column.align)
      .w(90)
      .onChange((value) => {
        column.align = value as ColumnDraft["align"];
      });
    const valueType = new Select()
      .entries([
        { value: "text", label: "Text" },
        { value: "number", label: "Number" },
      ])
      .value(column.valueType)
      .w(85)
      .onChange((value) => {
        column.valueType = value as ColumnDraft["valueType"];
        validate();
      });
    return new Box()
      .flexCol()
      .gap(5)
      .children([
        new Box()
          .flexRow()
          .gap(6)
          .children([
            field("Header", column.header, 130, (value) => (column.header = value)),
            field("Cell formula · item", column.cell, 255, (value) => (column.cell = value)),
            field("Sort by (optional)", column.sort, 255, (value) => (column.sort = value)),
          ]),
        new Box()
          .flexRow()
          .items("end")
          .gap(6)
          .children([
            field("Width", column.width, 60, (value) => (column.width = value)),
            new Box()
              .flexCol()
              .gap(2)
              .children([new Text("Align").size(11), align]),
            new Box()
              .flexCol()
              .gap(2)
              .children([new Text("Cells").size(11), valueType]),
            new Checkbox("Sort", column.sortable).onChange((value) => {
              column.sortable = value;
            }),
            // A designed cell: its controls are placed in the column's first
            // cell on the form (Items only: the cells are built per item).
            new Checkbox("Designed cell", column.template)
              .tooltip("Place controls in this column's cell on the form; each item gets a copy")
              .bindVisible(computed(() => source.get() === "items"))
              .onChange((value) => {
                column.template = value;
                validate();
              }),
            new Button("↑").ariaLabel(`Move ${column.header} column up`).onClick(() => {
              columns.set(reorder(columns.get(), column, -1));
            }),
            new Button("↓").ariaLabel(`Move ${column.header} column down`).onClick(() => {
              columns.set(reorder(columns.get(), column, 1));
            }),
            new Button("×").ariaLabel(`Remove ${column.header} column`).onClick(() => {
              columns.set(columns.get().filter((c) => c !== column));
              validate();
            }),
          ]),
      ]);
  })
    .flexCol()
    .gap(6);
  const staticRows = each(rows, (row) =>
    new Box()
      .flexRow()
      .items("center")
      .gap(5)
      .children([
        each(columns, (column) =>
          field(column.header || column.id, row.cells[column.id] ?? "", 115, (value) => {
            row.cells[column.id] = value;
            validate();
          }),
        )
          .flexRow()
          .gap(5)
          .scrollX(),
        new Button("↑").ariaLabel("Move row up").onClick(() => {
          rows.set(reorder(rows.get(), row, -1));
        }),
        new Button("↓").ariaLabel("Move row down").onClick(() => {
          rows.set(reorder(rows.get(), row, 1));
        }),
        new Button("×").ariaLabel("Remove row").onClick(() => {
          rows.set(rows.get().filter((r) => r !== row));
        }),
      ]),
  )
    .flexCol()
    .gap(6);
  const sourceSelect = new Select()
    .entries([
      { value: "static", label: "Static rows" },
      { value: "items", label: "Items binding" },
    ])
    .bindValue(source)
    .w(180)
    .ariaLabel("Table source")
    .onChange((value) => {
      source.set(value as DataTableDesign["source"]);
      validate();
    });
  dialog = customDialog({
    title: `${name} — Table`,
    body: new Box()
      .flexCol()
      .gap(10)
      .w(830)
      .h(390)
      .scrollY()
      .children([
        new Box()
          .flexRow()
          .items("center")
          .gap(8)
          .children([
            new Text("Source"),
            sourceSelect,
            new Text(
              "Items uses the binding in Properties; each column reads item and index.",
            ).size(12),
          ]),
        field("Remember layout as (optional)", persistKey, 240, (value) => (persistKey = value)),
        new Text("Columns").weight("bold"),
        columnRows,
        new Button("Add Column").onClick(() => {
          const list = columns.get();
          const id = nextId(
            "column",
            list.map((c) => c.id),
          );
          columns.set([
            ...list,
            {
              id,
              header: "Column",
              cell: "",
              sort: "",
              width: "120",
              align: "left",
              sortable: true,
              valueType: "text",
              template: false,
            },
          ]);
          validate();
        }),
        new Box()
          .flexCol()
          .gap(6)
          .bindVisible(computed(() => source.get() === "static"))
          .children([
            new Text("Rows").weight("bold"),
            staticRows,
            new Button("Add Row").onClick(() => {
              const list = rows.get();
              rows.set([
                ...list,
                {
                  id: nextId(
                    "row",
                    list.map((r) => r.id),
                  ),
                  cells: {},
                },
              ]);
            }),
          ]),
        new Text("").bindText(problem).bindVisible(computed(() => !!problem.get())),
      ]),
    okLabel: "Apply",
    parent,
  });
  validate();
  if ((await dialog.result()) !== true) return null;
  return designFromDrafts(source.get(), persistKey, columns.get(), rows.get());
}

/** The table layout the editor's drafts make: trimmed text, numbers where a
 *  column holds them, and a designed cell only for an Items source (static
 *  rows have no item for a template to show). */
export function designFromDrafts(
  source: DataTableDesign["source"],
  persistKey: string,
  columns: readonly ColumnDraft[],
  rows: readonly RowDraft[],
): DataTableDesign {
  const resultColumns: DataTableDesignColumn[] = columns.map((c) => ({
    id: c.id,
    header: c.header.trim(),
    ...(c.cell.trim() ? { cell: c.cell.trim() } : {}),
    ...(c.sort.trim() ? { sort: c.sort.trim() } : {}),
    width: Math.round(Number(c.width)),
    align: c.align,
    sortable: c.sortable,
    ...(c.valueType === "number" ? { valueType: "number" as const } : {}),
    ...(c.template && source === "items" ? { template: true } : {}),
  }));
  const resultRows: DataTableDesignRow[] = rows.map((row) => ({
    id: row.id,
    cells: Object.fromEntries(
      resultColumns.map((column) => {
        const text = row.cells[column.id] ?? "";
        return [column.id, column.valueType === "number" && text !== "" ? Number(text) : text];
      }),
    ),
  }));
  return {
    source,
    ...(persistKey.trim() ? { persistKey: persistKey.trim() } : {}),
    columns: resultColumns,
    rows: resultRows,
  };
}

/** A stored spec value as the table layout it is: the form reader checked it
 *  against the spec's schema (the generated metadata of DataTableDesign). */
const asDesign = (value: DesignJson): DataTableDesign => value as unknown as DataTableDesign;
const asJson = (value: DataTableDesign): DesignJson => value as unknown as DesignJson;

/** The editor a `@wren-editor table-columns` spec opens. */
export const tableColumnsEditor: SpecEditor = {
  label: "Edit Columns and Rows…",
  async edit(name, value, parent) {
    const next = await editDataTable(name, asDesign(value), parent);
    return next ? asJson(next) : null;
  },
  fromRecord: (fields, previous, preserve) =>
    asJson(tableForRecord(fields, asDesign(previous), preserve)),
};
