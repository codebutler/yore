/** Completion routing for synchronous action entry points. Scope is per
 * command and restored in finally, including nested/reentrant activations. */
export interface ActionCompletionOwner {
  own(completion: Promise<void>): void;
}
const owners = new WeakMap<object, ActionCompletionOwner>();
export function commandCompletionOwner(command: object): ActionCompletionOwner | undefined {
  return owners.get(command);
}
export function withCommandCompletionOwner(
  command: object,
  owner: ActionCompletionOwner,
  run: () => boolean,
): boolean {
  const previous = owners.get(command);
  owners.set(command, owner);
  try {
    return run();
  } finally {
    if (previous) owners.set(command, previous);
    else owners.delete(command);
  }
}

// Host loggers can have an opaque completion. Adopt it and contain secondary
// diagnostic failures so reporting cannot create another unhandled rejection.
// Only this operation is used; do not require a browser/Node Console type.
declare const console: {
  error(...args: unknown[]): unknown;
};
const observed = new WeakSet<Promise<unknown>>();
export function observeActionFailure(completion: Promise<unknown>, label: string): void {
  if (observed.has(completion)) return;
  observed.add(completion);
  void completion.then(
    () => {
      observed.delete(completion);
    },
    async (error: unknown) => {
      try {
        await Promise.resolve(console.error(label, error));
      } catch {
        // No lifetime owner exists here; diagnostics are best-effort, not another action.
      } finally {
        observed.delete(completion);
      }
    },
  );
}

/** One promise remains the exact original. Multiple admitted operations drain
 * together, retaining every failure if more than one operation failed. */
export function actionCompletion(pending: ReadonlySet<Promise<void>>): Promise<void> | undefined {
  if (pending.size === 0) return undefined;
  if (pending.size === 1) return pending.values().next().value;
  return Promise.allSettled(pending).then((results) => {
    const failures: unknown[] = [];
    for (const result of results) if (result.status === "rejected") failures.push(result.reason);
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Action completion failed");
  });
}
