// js/apps/terminal/renderer-ghostty.ts — thin DOM-free re-export.
// ghostty-web is a vendored, third-party DOM surface, so per the epic's
// import-gate rule (#627 Phase 3 §5 — "vendored DOM libs may only be
// imported from sdk/platform/vendors/**") the real wrapper (element
// construction, WASM init, mouse/keyboard DOM wiring) now lives at
// sdk/platform/vendors/ghostty-terminal.ts. This file exists so
// terminal-window.ts's dynamic `import("./renderer-ghostty.ts")` (the
// lazy-load-on-first-Ghostty-tab seam) keeps working unchanged.
//
// DOM-FREE (checked with the no-DOM lib by tsconfig.nodom.json): a re-export
// names no DOM type, so it compiles clean under the gate exactly like any
// other DOM-free app file.

export { createGhosttyRenderer } from "../../../sdk/platform/vendors/ghostty-terminal.ts";
