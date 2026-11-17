/** Values supported by the same-function agent-browser evaluation protocol.
 * Object properties whose value is undefined are omitted by JSON.stringify. */
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue | undefined };

/** JSON.stringify replaces non-finite numbers and absent array slots with null.
 * These unions describe the decoded wire value, not the original JS identity. */
export type SerializedJson<Value> = Value extends number
  ? number | null
  : Value extends readonly (infer Element)[]
    ? readonly SerializedJson<Element | null>[]
    : Value extends object
      ? { [Key in keyof Value]: SerializedJson<Value[Key]> }
      : Value;

function validateJson(value: unknown, ancestors = new Set<object>()): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (typeof value !== "object") throw new Error("Evaluation payload must contain JSON values");
  if (ancestors.has(value)) throw new Error("Evaluation payload contains a cycle");
  if (
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) !== Object.prototype &&
    Object.getPrototypeOf(value) !== null
  )
    throw new Error("Evaluation payload must contain plain JSON objects");
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const elements: readonly unknown[] = value;
      for (const element of elements) validateJson(element, ancestors);
    } else {
      for (const key of Object.keys(value)) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !("value" in descriptor))
          throw new Error("Evaluation payload cannot contain accessors");
        const property: unknown = descriptor.value;
        if (property !== undefined) validateJson(property, ancestors);
      }
    }
  } finally {
    ancestors.delete(value);
  }
}

function parseEvaluation(raw: string): JsonValue | undefined {
  const envelope: unknown = JSON.parse(raw);
  if (
    typeof envelope !== "object" ||
    envelope === null ||
    !("success" in envelope) ||
    typeof envelope.success !== "boolean"
  )
    throw new Error("agent-browser response must include a boolean success field");
  if (!envelope.success) {
    if (!("error" in envelope) || typeof envelope.error !== "string")
      throw new Error("agent-browser failure must include a string error field");
    throw new Error(envelope.error);
  }
  if (!("data" in envelope) || typeof envelope.data !== "object" || envelope.data === null)
    throw new Error("agent-browser evaluation must include an object data field");
  if (!("result" in envelope.data) || envelope.data.result === undefined) return undefined;
  const payload: unknown = envelope.data.result;
  validateJson(payload);
  // This assertion describes JSON's parsed tree, after validating every leaf.
  return payload as JsonValue;
}

/** Prototype only: callers must audit their serialization contract before migrating.
 * `invoke` runs the existing agent-browser transport and returns its JSON envelope. */
export function createJsonEvaluator(invoke: (args: readonly string[]) => string) {
  function evaluate<Args extends JsonValue[], Result extends JsonValue | undefined>(
    fn: (...args: Args) => Result | Promise<Result>,
    ...args: Args
  ): SerializedJson<Result> | undefined;
  function evaluate<Args extends JsonValue[], Fn extends (...args: Args) => unknown>(
    fn: Fn & (Awaited<ReturnType<Fn>> extends ReturnType<() => void> ? unknown : never),
    ...args: Args
  ): undefined;
  function evaluate(fn: { toString(): string }, ...args: JsonValue[]): JsonValue | undefined {
    validateJson(args);
    const expression = `(${fn.toString()})(...${JSON.stringify(args)})`;
    const payload = parseEvaluation(invoke(["eval", expression]));
    // The overloads describe the trusted remote protocol executing this exact
    // serialized function; no caller can request an unrelated result type.
    // Missing data.result remains undefined, including void evaluations.
    return payload;
  }
  return evaluate;
}
