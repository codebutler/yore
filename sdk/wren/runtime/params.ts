// Typed parameters (G3): what a made app's verbs take and answer, what its
// events carry, and what a UserControl's events carry (F15.3). Pure; the
// text form is Project Properties' `text: string, n: int`.

/** The value types a verb's arguments, answer and an event's payload use
 *  (the scripting dictionary's words). A `mailKind` is a String naming a
 *  letter's kind (the card its recipient's Mail draws with another app's
 *  renderer): as a verb argument, the desktop takes it only from a caller
 *  whose app declares that kind (scripting/internal/verb-kinds.ts), so a
 *  program cannot have the app send another app's kind on its own trust. */
export const PARAM_TYPES = [
  "string",
  "int",
  "num",
  "bool",
  "list",
  "record",
  "any",
  "mailKind",
] as const;
export type ParamType = (typeof PARAM_TYPES)[number];

/** One named value a verb takes or an event carries. */
export interface AppParam {
  readonly name: string;
  readonly type: ParamType;
  readonly optional?: boolean;
}

const PARAM_NAME_RE = /^[a-z][A-Za-z0-9_]*$/;

/** Parameters as Project Properties shows them: `text: string, n: int`. */
export function formatParams(params: readonly AppParam[]): string {
  return params.map((p) => `${p.name}${p.optional ? "?" : ""}: ${p.type}`).join(", ");
}

/** Parameters as typed (`text: string, n: int`; a bare name is `any`), or
 *  why they cannot be read. */
export function parseParams(text: string): AppParam[] | string {
  const out: AppParam[] = [];
  for (const part of text
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)) {
    const parts = part.split(":").map((p) => p.trim());
    const rawName = parts.at(0) ?? "",
      type = parts.at(1) ?? "any",
      extra = parts.at(2);
    const optional = rawName.endsWith("?");
    const name = optional ? rawName.slice(0, -1) : rawName;
    if (extra !== undefined || !PARAM_NAME_RE.test(name))
      return `"${part}" is not name: type (a lowercase name, then one of ${PARAM_TYPES.join(", ")}).`;
    if (!(PARAM_TYPES as readonly string[]).includes(type))
      return `"${type}" is not a type: use ${PARAM_TYPES.join(", ")}.`;
    if (out.some((p) => p.name === name)) return `"${name}" is named twice.`;
    out.push({ name, type: type as ParamType, ...(optional ? { optional: true } : {}) });
  }
  return out;
}
