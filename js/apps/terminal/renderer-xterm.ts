// js/apps/terminal/renderer-xterm.ts — thin DOM-free re-export. xterm.js is a
// vendored, third-party DOM surface, so per the epic's import-gate rule
// (#627 Phase 3 §5 — "vendored DOM libs may only be imported from
// sdk/platform/vendors/**") the real wrapper (element construction, CSS
// adoption, mouse/keyboard DOM wiring) now lives at
// sdk/platform/vendors/xterm-terminal.ts. This file exists so
// terminal-window.ts's import path is unchanged and stable.
//
// DOM-FREE (checked with the no-DOM lib by tsconfig.nodom.json): a re-export
// names no DOM type, so it compiles clean under the gate exactly like any
// other DOM-free app file.

export { createXtermRenderer } from "../../../sdk/platform/vendors/xterm-terminal.ts";
