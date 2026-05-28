// Shared mutable cell that connects defineApp's setup() to the
// useKeyHandler hook. defineApp assigns `current = win` immediately
// before invoking the component, and useKeyHandler reads it during the
// (synchronous) component body call. defineApp resets it to null on
// the way out so stray invocations can't bind to the wrong window.

export const activeWin = { current: /** @type {HTMLElement|null} */ (null) };
