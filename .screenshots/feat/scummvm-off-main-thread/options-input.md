# Input forwarded into the worker → Global Options dialog

**Shows:** A real mouse click on the launcher canvas opened ScummVM's Global Options dialog (Graphics/Keymaps/Audio/… tabs). DOM events don't fire in a worker, so the host (engine.js) forwards pointer events as messages and the worker injects them into SDL via synthetic Events. Cursor is at the click point.
**Area:** js/apps/scummvm/engine.js (input forwarding) + scummvm-worker.js (injection)
**Used in:** PR (off-thread ScummVM, #280)
**Captured:** 2026-06-25

![ScummVM Global Options dialog opened by a forwarded click](./options-input.png)
