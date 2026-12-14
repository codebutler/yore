// Which windows' Loads the code running now is inside: a Window adds itself
// while it calls a Load handler (its synchronous part), and the Wren
// bindings add, around a host call, the window of EVERY block on the VM's
// stack that runs as a Load (an awaited run) — not only the innermost.
// The VM has one stack: a block below the top cannot move until the top
// returns, so waiting there for any Load under it would wait for itself
// (two windows whose Loads show each other; a timer in one Load that shows a
// window whose Load shows the first). A Window's load()/show() called from
// inside one of its own Loads answer at once; any other caller waits for
// the load. JavaScript has no async context, so a TypeScript Load handler
// that calls its window's show() AFTER its own first await is not inside it
// any more and waits, which would wait for itself: call it before
// awaiting, or not from the Load at all.

const NONE: ReadonlySet<object> = new Set();
let current: ReadonlySet<object> = NONE;

/** Run `fn` inside the Loads of `owners` as well as the ones it is
 *  already inside (restored afterwards). */
export function withLoadContext<T>(owners: Iterable<object>, fn: () => T): T {
  const was = current;
  const next = new Set(was);
  for (const owner of owners) next.add(owner);
  current = next.size === was.size ? was : next;
  try {
    return fn();
  } finally {
    current = was;
  }
}

/** Whether the code running now is inside `owner`'s Load. */
export function inLoad(owner: object): boolean {
  return current.has(owner);
}

/** Every form whose Load the code running now is inside (a snapshot). */
export function currentLoads(): ReadonlySet<object> {
  return current;
}
