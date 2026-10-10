// A Store component's starting rows, edited by the Record's fields rather
// than as the JSON kept in the form document.
import {
  Box,
  Button,
  DataTable,
  Input,
  Select,
  Text,
  Toolbar,
  computed,
  dangerColor,
  signal,
  transparentColor,
  type Widget,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { customDialog } from "../../sdk/system/dialog.ts";
import type { RecordField } from "../../sdk/wren/runtime/record-model.ts";
import type { ProjectStore } from "./project-store.ts";
import type { WrenchStore } from "./store.ts";

interface DraftRow {
  id: string;
  values: Record<string, string>;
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

export async function openStoreEditor(
  project: ProjectStore,
  form: WrenchStore,
  itemId: string,
  parent: Window,
  onRejected: (message: string) => void,
): Promise<void> {
  const item = form.doc.get().tray?.find((entry) => entry.id === itemId);
  if (item?.kind !== "Store") return;
  const record = project.records.get().find((entry) => entry.name === item.of);
  if (!record) {
    onRejected("Choose one of the project's Records in this Store's Of property first.");
    return;
  }
  let initial: Record<string, unknown>[] = [];
  try {
    const parsed: unknown = JSON.parse(
      typeof item.props.initial === "string" ? item.props.initial : "[]",
    );
    if (
      !Array.isArray(parsed) ||
      parsed.some((row) => !row || typeof row !== "object" || Array.isArray(row))
    )
      throw new Error("bad rows");
    initial = parsed as Record<string, unknown>[];
  } catch {
    onRejected(`${item.name}'s default data is not a list of records.`);
    return;
  }
  let nextId = 0;
  const rows = signal<DraftRow[]>(
    initial.map((data) => ({
      id: String(++nextId),
      values: Object.fromEntries(
        record.fields.map((field) => [
          field.name,
          data[field.name] === undefined ? newValue(field) : cellText(data[field.name], field.type),
        ]),
      ),
    })),
  );
  const selected = signal<string | null>(rows.get()[0]?.id ?? null);
  const problem = signal("");
  let dialog: ReturnType<typeof customDialog> | null = null;
  let currentData: Record<string, unknown>[] = [];
  const validate = (): void => {
    try {
      currentData = rows
        .get()
        .map((row) =>
          Object.fromEntries(
            record.fields.map((field) => [
              field.name,
              parseCell(field, row.values[field.name] ?? ""),
            ]),
          ),
        );
      problem.set("");
      dialog?.setPrimaryEnabled(true);
    } catch (error) {
      problem.set((error as Error).message);
      dialog?.setPrimaryEnabled(false);
    }
  };
  const cells = new Map<string, readonly Widget[]>();
  const cellsFor = (row: DraftRow): readonly Widget[] => {
    const known = cells.get(row.id);
    if (known) return known;
    const built = record.fields.map((field): Widget => {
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
    .columns(
      record.fields.map((field) => ({
        id: field.name,
        header: field.name,
        width: Math.max(120, Math.floor(680 / Math.max(1, record.fields.length))),
        sortable: false,
      })),
    )
    .bindData(
      computed(() =>
        rows.get().map((row) => ({
          id: row.id,
          cells: cellsFor(row),
          selected: selected.get() === row.id,
        })),
      ),
    )
    .onRowClick(({ id }) => selected.set(id))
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
          values: Object.fromEntries(record.fields.map((field) => [field.name, newValue(field)])),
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
    .w(700)
    .h(380)
    .children([
      toolbar,
      table,
      new Text("")
        .bindText(problem)
        .bindVisible(computed(() => problem.get() !== ""))
        .foreground(dangerColor()),
    ]);
  dialog = customDialog({
    title: `${item.name} — Store Editor`,
    body,
    okLabel: "Save Data",
    parent,
    growBody: true,
    resize: { width: 740, height: 480, minWidth: 480, minHeight: 320 },
  });
  validate();
  if ((await dialog.result()) !== true) return;
  const refused = form.setStoreInitial(itemId, currentData);
  if (refused) onRejected(refused);
}
