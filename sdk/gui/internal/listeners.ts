// listeners.ts — removable event subscriptions for the toolkit.
//
// A widget's `onX(handler)` methods are fluent: they return the widget, so
// they cannot also return a way to unsubscribe. Every place a handler is
// kept — the kernel's event lists, a widget's own `Listeners`, a single-
// handler `HandlerSlot` — reports how to take it back through `subscribed`,
// and a caller that needs that (a framework binding that swaps handlers, a
// view that outlives a subscription) wraps the `onX` call:
//
//   const sub = captureSubscriptions(() => button.onClick(handler));
//   …
//   sub.dispose(); // the handler is gone; a press target it made is undone
//
// Capture is synchronous and nests: an inner capture's subscriptions are its
// own, and also the outer one's, so a widget whose `onX` forwards to a part's
// `onX` is covered by the part's own registration.

/** Takes one subscription back. */
type Remove = () => void;

const stack: Remove[][] = [];

/**
 * Reports a subscription just made, so a running `captureSubscriptions` can
 * take it back. A no-op when nothing is capturing.
 */
export function subscribed(remove: Remove): void {
  for (const list of stack) list.push(remove);
}

/**
 * Runs `fn` with no capture listening: the widget's own wiring an `onX`
 * does on the way (a lazy relay installed on first use, rows rebuilt with
 * their own handlers, the new handler called at once) is the widget's, not
 * the caller's, and a capture's dispose must not take it.
 */
export function uncaptured<T>(fn: () => T): T {
  const saved = stack.splice(0);
  try {
    return fn();
  } finally {
    stack.push(...saved);
  }
}

/** The subscriptions one `captureSubscriptions` call made. */
export interface CapturedSubscriptions {
  /** How many subscriptions were made (0 means the call subscribed nothing removable). */
  readonly count: number;
  /** Removes every one of them, newest first. Further calls do nothing. */
  dispose(): void;
}

/** Runs `register` and returns the subscriptions it made, ready to remove. */
export function captureSubscriptions(register: () => void): CapturedSubscriptions {
  const list: Remove[] = [];
  stack.push(list);
  try {
    register();
  } finally {
    stack.splice(stack.lastIndexOf(list), 1);
  }
  let disposed = false;
  return {
    count: list.length,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (let index = list.length - 1; index >= 0; index--) list[index]?.();
    },
  };
}

/**
 * A widget's list of handlers for one event: added by its `onX`, called in
 * the order they were added. A handler added twice is called twice and
 * removed one registration at a time. Like an array iterated in place, a
 * handler added while the list is being called is called in that same round;
 * unlike one, a handler removed meanwhile does not make the round skip the
 * next (removal replaces the array instead of splicing it).
 */
export class Listeners<F extends (...args: never[]) => unknown> {
  #items: F[] = [];

  /** Adds a handler (and reports it to a running capture). */
  add(handler: F): void {
    this.#items.push(handler);
    subscribed(() => {
      this.remove(handler);
    });
  }

  /** Removes one registration of `handler`; false when it is not there. */
  remove(handler: F): boolean {
    const index = this.#items.lastIndexOf(handler);
    if (index < 0) return false;
    this.#items = this.#items.filter((_, at) => at !== index);
    return true;
  }

  /** Removes every handler. */
  clear(): void {
    this.#items = [];
  }

  /** How many handlers are registered. */
  get size(): number {
    return this.#items.length;
  }

  /** The handlers, in order, for one round of calls (see the class). */
  values(): readonly F[] {
    return this.#items;
  }

  /** The handlers now, as a copy: a round that must not hear a handler
   *  added while it runs. */
  snapshot(): F[] {
    return this.#items.slice();
  }

  /** Calls every handler with the same arguments, in order. */
  emit(...args: Parameters<F>): void {
    for (const handler of this.#items) handler(...args);
  }
}

/**
 * A widget's single handler for an event whose `onX` replaces the previous
 * one (a row filler, a pick handler). Removing a captured registration puts
 * back the handler it replaced, if it is still the current one.
 */
export class HandlerSlot<F extends (...args: never[]) => unknown> {
  #current: F | null = null;

  /** Sets the handler (and reports it to a running capture). */
  set(handler: F | null): void {
    const previous = this.#current;
    this.#current = handler;
    subscribed(() => {
      if (this.#current === handler) this.#current = previous;
    });
  }

  /** The handler now, or null. */
  get(): F | null {
    return this.#current;
  }
}
