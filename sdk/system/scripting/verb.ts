// Typed scripting verb record (`docs/app-isolation.md` §4).
//
// Keeps `input` and `output` as first-class schemas (Zod schemas at call sites,
// structurally typed here so this module pulls in no runtime dependency) while
// inferring `run`'s parameter and return types from them so the implementation
// cannot drift from its declared ABI.

/** A structural schema accepted by `verb()` (satisfied by Zod schemas). */
export interface VerbSchema<T = unknown> {
  safeParse(
    value: unknown,
  ):
    | { readonly success: true; readonly data: T }
    | { readonly success: false; readonly error: unknown };
}

/** The parsed TypeScript value type of a `VerbSchema`. */
export type InferVerbSchema<S> = S extends VerbSchema<infer T> ? T : never;

/** A single scripting verb's runtime and type contract: input schema,
 *  output schema, and handler. The dispatcher validates inputs against
 *  `input` (throwing `BAD_ARGS`), invokes `run`, and validates the result
 *  against `output` (throwing `BAD_RESULT`) before serializing across the
 *  inter-app boundary. */
export interface VerbDefinition<
  I extends VerbSchema = VerbSchema,
  O extends VerbSchema = VerbSchema,
> {
  readonly input: I;
  readonly output: O;
  /** `caller` is the name of the program that calls, when it is known. */
  readonly run: (
    args: InferVerbSchema<I>,
    caller?: string,
  ) => InferVerbSchema<O> | Promise<InferVerbSchema<O>>;
}

/** Declare a typed, schema-validated scripting verb (`docs/app-isolation.md` §4). */
export function verb<I extends VerbSchema, O extends VerbSchema>(
  input: I,
  output: O,
  run: VerbDefinition<I, O>["run"],
): VerbDefinition<I, O> {
  return { input, output, run };
}
