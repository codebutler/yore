/** One retirement receipt, shared by every caller, including reentrant stops.
 * All owned cleanup runs; a single failure keeps its original identity. */
export function shareRetirement(
  steps: readonly (() => void | Promise<void>)[],
): () => Promise<void> {
  return textRetirement(steps, "Text sharing retirement failed");
}

/** Shared cleanup discipline for Text's application and sharing owners. */
export function textRetirement(
  steps: readonly (() => void | Promise<void>)[],
  message = "Text retirement failed",
): () => Promise<void> {
  let receipt: Promise<void> | null = null;
  return () =>
    (receipt ??= Promise.resolve().then(async () => {
      const errors: unknown[] = [];
      for (const step of steps) {
        try {
          await step();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, message);
    }));
}
