// Bounded undo stack. Games call commit(snapshot) after each move; undo()
// returns the previous snapshot or null. Snapshots are opaque to history
// — the game decides what to capture (typically structuredClone of its
// piles/state).

export function makeHistory(limit = 200) {
  const stack: unknown[] = [];
  return {
    commit(snapshot: unknown) {
      stack.push(snapshot);
      if (stack.length > limit) stack.shift();
    },
    undo() {
      return stack.length ? stack.pop() : null;
    },
    canUndo() {
      return stack.length > 0;
    },
    clear() {
      stack.length = 0;
    },
    size() {
      return stack.length;
    },
  };
}
