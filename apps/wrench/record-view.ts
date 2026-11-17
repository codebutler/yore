// A Record's document pane. Fields and validation rules are edited as rows,
// with one control per value; the project store receives a complete snapshot.
import {
  Box,
  Button,
  DataTable,
  Input,
  Select,
  TabbedPane,
  Text,
  Toolbar,
  computed,
  dangerColor,
  each,
  signal,
  transparentColor,
  type Widget,
} from "../../sdk/gui/toolkit.ts";
import { parseFields, parseRules } from "../../sdk/wren/runtime/record-model.ts";
import {
  formatRecordCondition,
  parseRecordCondition,
  type RecordCheck,
  type RecordCondition,
} from "./record-conditions.ts";
import type { ProjectStore } from "./project-store.ts";

interface FieldRow {
  id: string;
  name: string;
  type: string;
  defaultValue: string;
  hasDefault: boolean;
}
interface RuleRow {
  id: string;
  when: string;
  message: string;
  custom: ReturnType<typeof signal<boolean>>;
  join: "all" | "any";
  conditions: ReturnType<typeof signal<RecordCondition[]>>;
}

export function recordView(project: ProjectStore, id: string): Widget {
  const record = project.records.get().find((item) => item.id === id);
  if (!record) throw new TypeError(`Cannot edit a missing record: ${id}`);
  let rowSeq = 0;
  const nextRowId = () => String(++rowSeq);
  const fields = signal<FieldRow[]>(
    record.fields.map((f) => ({
      id: nextRowId(),
      name: f.name,
      type: f.type,
      defaultValue: f.default ?? "",
      hasDefault: f.default !== undefined,
    })),
  );
  const rules = signal<RuleRow[]>(
    record.rules.map((r) => {
      const visual = parseRecordCondition(r.when);
      return {
        id: nextRowId(),
        when: r.when,
        message: r.message,
        custom: signal(visual === null),
        join: visual?.join ?? "any",
        conditions: signal(visual?.conditions ?? []),
      };
    }),
  );
  const problem = signal("");
  const selectedField = signal<string | null>(fields.get()[0]?.id ?? null);
  const selectedRule = signal<string | null>(rules.get()[0]?.id ?? null);
  const locked = computed(() => project.running.get() || project.readOnly.get());
  const updateField = (row: FieldRow, patch: Partial<FieldRow>) => {
    Object.assign(row, patch);
    persist();
  };
  const updateRule = (row: RuleRow, patch: Partial<RuleRow>) => {
    Object.assign(row, patch);
    persist();
  };
  const fieldInput = (value: string, label: string) =>
    new Input({ bare: true })
      .value(value)
      .ariaLabel(label)
      .wFull()
      .h(18)
      .padX(0)
      .padY(0)
      .border(transparentColor())
      .background(transparentColor());
  const fieldCells = new Map<string, readonly Widget[]>();
  const cellsForField = (row: FieldRow): readonly Widget[] => {
    const known = fieldCells.get(row.id);
    if (known) return known;
    const cells: readonly Widget[] = [
      fieldInput(row.name, "Field name").onInput((value) => {
        updateField(row, { name: value });
      }),
      fieldInput(row.type, "Field type").onInput((value) => {
        updateField(row, { type: value });
      }),
      fieldInput(row.defaultValue, "Field starting value").onInput((value) => {
        updateField(row, { defaultValue: value, hasDefault: value.trim() !== "" });
      }),
    ];
    fieldCells.set(row.id, cells);
    return cells;
  };
  const fieldsTable = new DataTable()
    .columns([
      { id: "name", header: "Name", width: 150, sortable: false, resizable: false },
      { id: "type", header: "Type", width: 150, sortable: false, resizable: false },
      { id: "default", header: "Starting value", width: 190, sortable: false, resizable: false },
    ])
    .bindData(
      computed(() =>
        fields.get().map((row) => ({
          id: row.id,
          cells: cellsForField(row),
          selected: selectedField.get() === row.id,
        })),
      ),
    )
    .onRowClick(({ id }) => {
      selectedField.set(id);
    })
    .rowSelection()
    .empty("No fields")
    .bindInert(locked);
  const conditionRow = (row: RuleRow, condition: RecordCondition): Widget =>
    new Box()
      .flexRow()
      .items("center")
      .gap(6)
      .children([
        new Input()
          .value(condition.field)
          .placeholder("Field")
          .ariaLabel("Condition field")
          .w(140)
          .onInput((value) => {
            condition.field = value;
            persist();
          }),
        new Select([
          { value: "not-empty", label: "is not blank" },
          { value: "empty", label: "is blank" },
          { value: "contains", label: "contains" },
          { value: "equals", label: "equals" },
          { value: "not-equals", label: "does not equal" },
        ])
          .value(condition.check)
          .ariaLabel("Condition check")
          .w(150)
          .onChange((value) => {
            condition.check = value as RecordCheck;
            persist();
          }),
        new Input()
          .value(condition.value)
          .placeholder("Value, if needed")
          .ariaLabel("Condition value")
          .grow()
          .onInput((value) => {
            condition.value = value;
            persist();
          }),
        new Button("Remove condition").onClick(() => {
          row.conditions.set(row.conditions.get().filter((item) => item !== condition));
          persist();
        }),
      ]);
  const ruleCells = new Map<string, readonly Widget[]>();
  const cellsForRule = (row: RuleRow): readonly Widget[] => {
    const known = ruleCells.get(row.id);
    if (known) return known;
    const cells: readonly Widget[] = [
      fieldInput(row.message, "Rule message").onInput((value) => {
        updateRule(row, { message: value });
      }),
      new Text().bindText(
        computed(() =>
          row.custom.get()
            ? "Custom condition"
            : `${String(row.conditions.get().length)} condition${row.conditions.get().length === 1 ? "" : "s"}`,
        ),
      ),
    ];
    ruleCells.set(row.id, cells);
    return cells;
  };
  const rulesTable = new DataTable()
    .columns([
      {
        id: "message",
        header: "Message when false",
        width: 335,
        sortable: false,
        resizable: false,
      },
      { id: "conditions", header: "Checks", width: 155, sortable: false, resizable: false },
    ])
    .bindData(
      computed(() =>
        rules.get().map((row) => ({
          id: row.id,
          cells: cellsForRule(row),
          selected: selectedRule.get() === row.id,
        })),
      ),
    )
    .onRowClick(({ id }) => {
      selectedRule.set(id);
    })
    .rowSelection()
    .empty("No validation rules")
    .h(120)
    .flexNone()
    .bindInert(locked);
  const ruleDetails = (row: RuleRow): Widget =>
    new Box()
      .flexCol()
      .gap(4)
      .bindVisible(computed(() => selectedRule.get() === row.id))
      .children([
        new Box()
          .flexCol()
          .gap(4)
          .bindVisible(computed(() => row.custom.get()))
          .children([
            new Text("This rule has a custom condition and will be preserved."),
            new Button("Replace with visual condition").onClick(() => {
              row.conditions.set([{ field: "", check: "not-empty", value: "" }]);
              row.custom.set(false);
              persist();
            }),
          ]),
        new Box()
          .flexCol()
          .gap(4)
          .bindVisible(computed(() => !row.custom.get()))
          .children([
            new Select([
              { value: "all", label: "All conditions are true" },
              { value: "any", label: "Any condition is true" },
            ])
              .value(row.join)
              .ariaLabel("Rule condition matching")
              .w(220)
              .onChange((value) => {
                row.join = value as "all" | "any";
                persist();
              }),
            each(row.conditions, (condition) => conditionRow(row, condition))
              .flexCol()
              .gap(4),
            new Button("Add condition").onClick(() => {
              row.conditions.set([
                ...row.conditions.get(),
                { field: "", check: "not-empty", value: "" },
              ]);
              persist();
            }),
          ]),
      ])
      .bindInert(locked);
  function persist(): void {
    if (locked.get()) return;
    const fieldText = fields
      .get()
      .map(
        (f) =>
          `${f.name.trim()} as ${f.type.trim()}${f.hasDefault ? ` = ${f.defaultValue.trim()}` : ""}`,
      )
      .join("\n");
    const parsedFields = parseFields(fieldText);
    if (typeof parsedFields === "string") {
      problem.set(parsedFields);
      return;
    }
    const types = new Map(parsedFields.map((field) => [field.name, field.type]));
    for (const rule of rules.get()) {
      if (rule.custom.get()) continue;
      if (!rule.conditions.get().length) {
        problem.set("A rule needs at least one condition.");
        return;
      }
      for (const condition of rule.conditions.get()) {
        if (!types.has(condition.field.trim())) {
          problem.set(
            `Choose a field for each condition (${condition.field || "empty"} is not a field).`,
          );
          return;
        }
        if (
          ["empty", "not-empty", "contains"].includes(condition.check) &&
          types.get(condition.field) !== "String"
        ) {
          problem.set(`${condition.field}: this check needs a String field.`);
          return;
        }
        if (
          ["equals", "not-equals", "contains"].includes(condition.check) &&
          !condition.value.trim()
        ) {
          problem.set(`${condition.field}: enter the value to check.`);
          return;
        }
      }
    }
    const ruleText = rules
      .get()
      .map(
        (r) =>
          `${r.custom.get() ? r.when : formatRecordCondition({ join: r.join, conditions: r.conditions.get() }, types)} => ${r.message.trim()}`,
      )
      .join("\n");
    const parsedRules = parseRules(ruleText);
    if (typeof parsedRules === "string") {
      problem.set(parsedRules);
      return;
    }
    project.setRecordSpec(id, parsedFields, parsedRules);
    problem.set("");
  }
  const addField = () => {
    const row: FieldRow = {
      id: nextRowId(),
      name: "",
      type: "String",
      defaultValue: "",
      hasDefault: false,
    };
    fields.set([...fields.get(), row]);
    selectedField.set(row.id);
    problem.set("Enter a field name to save the new field.");
  };
  const removeField = () => {
    const selected = selectedField.get();
    const remaining = fields.get().filter((row) => row.id !== selected);
    fieldCells.delete(selected ?? "");
    fields.set(remaining);
    selectedField.set(remaining[0]?.id ?? null);
    persist();
  };
  const addRule = () => {
    const row: RuleRow = {
      id: nextRowId(),
      when: "",
      message: "",
      custom: signal(false),
      join: "all",
      conditions: signal([{ field: "", check: "not-empty", value: "" }]),
    };
    rules.set([...rules.get(), row]);
    selectedRule.set(row.id);
    problem.set("Complete the rule to save it.");
  };
  const removeRule = () => {
    const selected = selectedRule.get();
    const remaining = rules.get().filter((row) => row.id !== selected);
    ruleCells.delete(selected ?? "");
    rules.set(remaining);
    selectedRule.set(remaining[0]?.id ?? null);
    persist();
  };
  const tool = (label: string, icon: string, run: () => void) =>
    new Button().look("tool").icon(icon).tooltip(label).ariaLabel(label).onClick(run);
  const fieldsToolbar = new Toolbar()
    .flexNone()
    .ariaLabel("Record Fields")
    .children([
      tool("Add Field", "plus", addField).bindEnabled(computed(() => !locked.get())),
      tool("Remove Field", "trash", removeField).bindEnabled(
        computed(() => !locked.get() && selectedField.get() !== null),
      ),
    ]);
  const rulesToolbar = new Toolbar()
    .flexNone()
    .ariaLabel("Record Validation Rules")
    .children([
      tool("Add Rule", "plus", addRule).bindEnabled(computed(() => !locked.get())),
      tool("Remove Rule", "trash", removeRule).bindEnabled(
        computed(() => !locked.get() && selectedRule.get() !== null),
      ),
    ]);
  const fieldsPane = new Box().flexCol().grow().minH(0).children([fieldsToolbar, fieldsTable]);
  const rulesPane = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .children([
      rulesToolbar,
      rulesTable,
      each(rules, ruleDetails).flexCol().grow().minH(0).scrollY().p(8).gap(4),
    ]);
  const section = signal<"fields" | "rules">("fields");
  const tabs = new TabbedPane<"fields" | "rules">(
    [
      { value: "fields", label: "Fields" },
      { value: "rules", label: "Validation" },
    ],
    { variant: "connected-bottom" },
  )
    .bindValue(section)
    .onChange((value) => {
      section.set(value);
    })
    .pane("fields", fieldsPane)
    .pane("rules", rulesPane);
  tabs.grow().minH(0);
  tabs.panes.grow().minH(0);
  tabs.append(tabs.strip);
  return new Box()
    .flexCol()
    .grow()
    .minH(0)
    .children([
      new Text("")
        .bindText(problem)
        .bindVisible(computed(() => problem.get() !== ""))
        .foreground(dangerColor()),
      tabs,
    ]);
}
