// xterm.js — the dev-harness VT renderer for the Terminal app (§6 of
// docs/terminal.md). The GhosttyTerminal interface is the xterm.js API subset
// (write / onData / onResize / open), and coder/ghostty-web is itself
// xterm.js-API-compatible — so this is the stand-in until the Ghostty WASM
// artifact lands, with no throwaway renderer code. Bundled (no CDN). MIT.
export { Terminal } from "@xterm/xterm";
export { FitAddon } from "@xterm/addon-fit";
