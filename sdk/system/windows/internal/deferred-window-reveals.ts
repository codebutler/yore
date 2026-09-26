export interface PendingWindowReveal {
  readonly reveal: { reveal(sheet: boolean): boolean };
  readonly sheet: boolean;
  readonly onRevealed?: () => void;
}

/**
 * Consume the reveals present when the drain starts.
 *
 * Reveal callbacks may replace their own entry or another entry. Identity
 * checks leave those replacements for the next drain instead of deleting or
 * invoking them as part of the current batch.
 */
export function drainPendingWindowReveals<Key>(
  pendingByWindow: Map<Key, PendingWindowReveal>,
): void {
  const batch = [...pendingByWindow];
  const failures: unknown[] = [];

  for (const [key, pending] of batch) {
    if (pendingByWindow.get(key) !== pending) continue;
    pendingByWindow.delete(key);

    try {
      if (pending.reveal.reveal(pending.sheet)) pending.onRevealed?.();
    } catch (failure) {
      failures.push(failure);
    }
  }

  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) {
    throw new AggregateError(failures, "Deferred Window reveal failed");
  }
}
