// Shared cell connecting defineApp's setup() to useKeyHandler.
// (Mirror of pc-ui-dom/active-win.js — kept per-backend so each backend
// is a self-contained drop-in.)

export const activeWin = { current: /** @type {HTMLElement|null} */ (null) };
