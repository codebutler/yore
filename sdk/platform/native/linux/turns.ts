// Questions for a password come one at a time, whoever asks: two dialogs
// would not say which password is whose.

/** Waits its turn; what it gives ends the turn. */
export type Turns = () => Promise<() => void>;

export function createTurns(): Turns {
  let last: Promise<void> = Promise.resolve();
  return async () => {
    const before = last;
    const mine = Promise.withResolvers<void>();
    last = mine.promise;
    await before;
    return mine.resolve;
  };
}
