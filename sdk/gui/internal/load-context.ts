// Which form's Load the code running now belongs to: set while a Form calls a
// Load handler (its synchronous part), and by the Wren bindings around a host
// call made while a block that runs as that Load (an awaited run) is on the
// VM's stack — a block nested in its parked call included, since the VM has
// one stack and waiting there would wait for the Load block under it. A
// Form's load()/show() called from inside its own Load answer at once; any
// other caller waits for the load. JavaScript has no async context, so a
// TypeScript Load handler that calls its form's show() AFTER its own first
// await is not inside it any more and waits, which would wait for itself:
// call it before awaiting, or not from the Load at all.

let current: object | null = null;

/** Run `fn` as code inside `owner`'s Load (null: outside any). */
export function withLoadContext<T>(owner: object | null, fn: () => T): T {
  const was = current;
  current = owner;
  try {
    return fn();
  } finally {
    current = was;
  }
}

/** The form whose Load the code running now belongs to, or null. */
export function currentLoad(): object | null {
  return current;
}
