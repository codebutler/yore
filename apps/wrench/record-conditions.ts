// The visual editor's small, round-trippable vocabulary for Record rules.
// Rules outside this vocabulary remain intact as custom rules.
export type RecordCheck = "not-empty" | "empty" | "contains" | "equals" | "not-equals";
export interface RecordCondition {
  field: string;
  check: RecordCheck;
  value: string;
  trim?: boolean;
}
export interface RecordConditionGroup {
  join: "all" | "any";
  conditions: RecordCondition[];
}

function literal(text: string): string | null {
  if (/^"(?:[^"\\]|\\.)*"$/.test(text)) {
    try {
      return JSON.parse(text) as string;
    } catch {
      return null;
    }
  }
  return /^(?:true|false|-?\d+(?:\.\d+)?)$/.test(text) ? text : null;
}

function parseOne(text: string): RecordCondition | null {
  const m = /^([a-z][A-Za-z0-9_]*)\.value(\.trim\(\))?\s*(==|!=)\s*(.+)$/.exec(text);
  if (m) {
    const value = literal(m[4]!.trim());
    if (value === null) return null;
    if (value === "" && m[3] === "!=")
      return { field: m[1]!, check: "not-empty", value: "", trim: !!m[2] };
    if (value === "" && m[3] === "==")
      return { field: m[1]!, check: "empty", value: "", trim: !!m[2] };
    if (m[2]) return null;
    return { field: m[1]!, check: m[3] === "==" ? "equals" : "not-equals", value };
  }
  const contains = /^([a-z][A-Za-z0-9_]*)\.value\.contains\(("(?:[^"\\]|\\.)*")\)$/.exec(text);
  if (contains) {
    const value = literal(contains[2]!);
    return value === null ? null : { field: contains[1]!, check: "contains", value };
  }
  return null;
}

export function parseRecordCondition(when: string): RecordConditionGroup | null {
  const pieces = when.split(/\s+(\|\||&&)\s+/);
  const join = pieces[1] === "&&" ? "all" : "any";
  if (pieces.length > 3 && pieces.some((part, index) => index % 2 === 1 && part !== pieces[1]))
    return null;
  const conditions = pieces
    .filter((_, index) => index % 2 === 0)
    .map((part) => parseOne(part.trim()));
  return conditions.every((condition): condition is RecordCondition => condition !== null)
    ? { join, conditions }
    : null;
}

export function formatRecordCondition(
  group: RecordConditionGroup,
  fieldTypes: ReadonlyMap<string, string>,
): string {
  return group.conditions
    .map((condition) => {
      const field = `${condition.field}.value`;
      if (condition.check === "not-empty")
        return `${field}${condition.trim === false ? "" : ".trim()"} != ""`;
      if (condition.check === "empty")
        return `${field}${condition.trim === false ? "" : ".trim()"} == ""`;
      const value =
        fieldTypes.get(condition.field) === "String" || condition.check === "contains"
          ? JSON.stringify(condition.value)
          : condition.value;
      if (condition.check === "contains") return `${field}.contains(${value})`;
      return `${field} ${condition.check === "equals" ? "==" : "!="} ${value}`;
    })
    .join(group.join === "all" ? " && " : " || ");
}
