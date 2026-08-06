export const manifest = {
  label: "WebView",
  kind: "app",
  category: "internet",
  icon: "px-frame", // launcher glyph (Surf owns px-globe; keep distinct)
  description: "Render HTML with the Gecko engine, compiled to WebAssembly.",
  keywords: ["gecko", "firefox", "engine", "render", "html", "webview", "wasm"],
  module: () => import("./index.ts"),

  // The engine (gecko.wasm + the gecko.js bundle) is far too large to ship in
  // the base load, so it installs on demand as a disc package — see
  // .claude/rules/disc-packages.md. It's a CHANNEL package: rebuilding and
  // republishing the engine is pure R2 writes, with no change here.
  packages: ["gecko"],

  // Scriptable surface — see docs/cross-app-scripting.md §7. Both verbs act on
  // the frontmost WebView window.
  verbs: {
    loadHtml: {
      description: "Render an HTML string in the frontmost window.",
      args: { html: { type: "string" } },
    },
    open: {
      description: "Navigate the frontmost window to a URL.",
      args: { url: { type: "string" } },
    },
  },
};
