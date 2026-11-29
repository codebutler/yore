// A tray item's default data (the record-data designer editor, a kind's
// `#trayEditor(id = "record-data", data = …)`: a Store's): rows of the
// Record its record row names, edited by the Record's fields rather than as
// the JSON kept in the prop its kind declares (a Store's `initial`).
import { isUnknownArray } from "../../sdk/std/array.ts";
import {
  Box,
  Button,
  DataTable,
  Input,
  Select,
  Text,
  Toolbar,
  computed,
  effect,
  untrack,
  dangerColor,
  signal,
  transparentColor,
  type Widget,
} from "../../sdk/gui/toolkit.ts";
import type { RecordField } from "../../sdk/wren/runtime/record-model.ts";
import {
  trayKind,
  trayRowValue,
  trayRowWith,
  type TrayItemSpec,
} from "../../sdk/wren/runtime/tray-model.ts";
import type { ProjectStore } from "./project-store.ts";
import type { WrenchStore } from "./store.ts";

interface DraftRow {
  id: string;
  values: Record<string, string>;
}

function isInitialRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function cellText(value: unknown, type: string): string {
  if (type === "String") return typeof value === "string" ? value : "";
  return value === undefined ? "" : JSON.stringify(value);
}

function newValue(field: RecordField): string {
  if (field.default !== undefined) {
    try {
      return cellText(JSON.parse(field.default), field.type);
    } catch {
      return field.type === "String" ? field.default.replace(/^"|"$/g, "") : field.default;
    }
  }
  if (field.type === "String") return "";
  if (field.type === "Bool") return "false";
  if (field.type === "Num") return "0";
  if (field.type.startsWith("List(")) return "[]";
  if (field.type.startsWith("Map(")) return "{}";
  return "";
}

function parseCell(field: RecordField, text: string): unknown {
  if (field.type === "String") return text;
  if (field.type === "Bool") return text === "true";
  if (field.type === "Num") {
    const value = Number(text);
    if (!text.trim() || !Number.isFinite(value)) throw new Error(`${field.name} needs a number.`);
    return value;
  }
  try {
    const value: unknown = JSON.parse(text);
    if (field.type.startsWith("List(") && !Array.isArray(value))
      throw new Error(`${field.name} needs a list.`);
    if (
      field.type.startsWith("Map(") &&
      (typeof value !== "object" || value === null || Array.isArray(value))
    )
      throw new Error(`${field.name} needs a map.`);
    return value;
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(`${field.name} needs a valid value.`);
    throw error;
  }
}

/** The Record an item's record row names (a Store's Of), or "" when it
 *  has none. */
function recordNameOf(item: TrayItemSpec | undefined): string {
  const row = item ? trayRowWith(trayKind(item.kind), "record") : null;
  const name = item && row ? trayRowValue(item, row.key) : null;
  return typeof name === "string" ? name : "";
}

export function recordDataView(project: ProjectStore, form: WrenchStore, itemId: string): Widget {
  let record = project.records
    .get()
    .find(
      (entry) =>
        entry.name === recordNameOf(form.doc.get().tray?.find((item) => item.id === itemId)),
    );
  // Schema changes may remove this item's Record while a retained row callback runs.
  function currentRecord() {
    if (!record) throw new TypeError("This tray item no longer has a Record schema");
    return record;
  }
  let nextId = 0;
  let saved = "";
  const rows = signal<DraftRow[]>([]);
  const available = signal(false);
  const locked = computed(
    () => project.running.get() || project.readOnly.get() || !available.get(),
  );
  const selected = signal<string | null>(rows.get()[0]?.id ?? null);
  const problem = signal("");
  let currentData: Record<string, unknown>[] = [];
  const validate = (): void => {
    if (!record || locked.get()) return;
    try {
      currentData = rows
        .get()
        .map((row) =>
          Object.fromEntries(
            currentRecord().fields.map((field) => [
              field.name,
              parseCell(field, row.values[field.name] ?? ""),
            ]),
          ),
        );
      problem.set("");
      const serialized = JSON.stringify(currentData);
      if (serialized !== saved) {
        const previous = saved;
        saved = serialized;
        const refused = form.setTrayData(itemId, currentData);
        if (refused) {
          saved = previous;
          problem.set(refused);
        }
      }
    } catch (error) {
      problem.set((error as Error).message);
    }
  };
  const cells = new Map<string, readonly Widget[]>();
  const cellsFor = (row: DraftRow): readonly Widget[] => {
    const known = cells.get(row.id);
    if (known) return known;
    const built = currentRecord().fields.map((field): Widget => {
      if (field.type === "Bool")
        return new Select([
          { value: "false", label: "False" },
          { value: "true", label: "True" },
        ])
          .value(row.values[field.name] ?? "false")
          .ariaLabel(field.name)
          .wFull()
          .onChange((value) => {
            row.values[field.name] = value;
            validate();
          });
      return new Input({ bare: true })
        .value(row.values[field.name] ?? "")
        .ariaLabel(field.name)
        .wFull()
        .h(18)
        .padX(0)
        .padY(0)
        .border(transparentColor())
        .background(transparentColor())
        .onInput((value) => {
          row.values[field.name] = value;
          validate();
        });
    });
    cells.set(row.id, built);
    return built;
  };
  const table = new DataTable()
    .bindData(
      computed(() =>
        rows.get().map((row) => ({
          id: row.id,
          cells: cellsFor(row),
          selected: selected.get() === row.id,
        })),
      ),
    )
    .onRowClick(({ id }) => {
      selected.set(id);
    })
    .rowSelection()
    .empty("No starting rows")
    .grow()
    .minH(0);
  const tool = (label: string, icon: string, run: () => void) =>
    new Button().look("tool").icon(icon).tooltip(label).ariaLabel(label).onClick(run);
  const toolbar = new Toolbar()
    .flexNone()
    .ariaLabel("Store Editor")
    .children([
      tool("Add Row", "plus", () => {
        const row: DraftRow = {
          id: String(++nextId),
          values: Object.fromEntries(
            currentRecord().fields.map((field) => [field.name, newValue(field)]),
          ),
        };
        rows.set([...rows.get(), row]);
        selected.set(row.id);
        validate();
      }),
      tool("Remove Row", "trash", () => {
        const id = selected.get();
        const remaining = rows.get().filter((row) => row.id !== id);
        cells.delete(id ?? "");
        rows.set(remaining);
        selected.set(remaining[0]?.id ?? null);
        validate();
      }).bindEnabled(computed(() => selected.get() !== null)),
    ]);
  const body = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .children([
      new Box().flexCol().grow().minH(0).bindInert(locked).children([toolbar, table]),
      new Text("")
        .bindText(problem)
        .bindVisible(computed(() => problem.get() !== ""))
        .foreground(dangerColor()),
    ]);
  // Own writes keep the current cell alive. Undo, reload, and Record schema
  // changes refresh the grid from the project instead of retaining stale rows.
  effect(() => {
    const item = form.doc.get().tray?.find((entry) => entry.id === itemId);
    const recordRow = item ? trayRowWith(trayKind(item.kind), "record") : null;
    const nextRecord = project.records.get().find((entry) => entry.name === recordNameOf(item));
    const dataKey = item ? trayKind(item.kind)?.editorData : undefined;
    const stored = item && dataKey ? item.props[dataKey] : undefined;
    const initial = typeof stored === "string" ? stored : "[]";
    untrack(() => {
      available.set(!!item && !!recordRow && !!nextRecord);
      if (!item || !recordRow || !nextRecord) {
        problem.set(
          item
            ? `Choose a Record in this ${item.kind}'s ${recordRow?.label ?? "record"} property.`
            : `This component has been removed.`,
        );
        rows.set([]);
        saved = "";
        return;
      }
      if (saved === initial && record === nextRecord) return;
      record = nextRecord;
      saved = initial;
      cells.clear();
      table.columns(
        record.fields.map((field) => ({
          id: field.name,
          header: field.name,
          width: Math.max(120, Math.floor(680 / Math.max(1, currentRecord().fields.length))),
          sortable: false,
        })),
      );
      try {
        const data: unknown = JSON.parse(initial);
        if (!isUnknownArray(data) || !data.every(isInitialRecord)) throw new Error("bad rows");
        rows.set(
          data.map((data) => ({
            id: String(++nextId),
            values: Object.fromEntries(
              currentRecord().fields.map((field) => [
                field.name,
                data[field.name] === undefined
                  ? newValue(field)
                  : cellText(data[field.name], field.type),
              ]),
            ),
          })),
        );
        selected.set(rows.get()[0]?.id ?? null);
        problem.set("");
      } catch {
        rows.set([]);
        available.set(false);
        problem.set(`${item.name}'s default data is not a list of records.`);
      }
    });
  });
  return body;
}
