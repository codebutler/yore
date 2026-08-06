export const manifest = {
  label: "WebView",
  kind: "app",
  // HIDDEN FOR NOW: category "service" routes to /System/Apps, and the Start
  // menu only enumerates /Apps — so this stays browsable in Filer (and
  // launchable by id) without advertising itself while the engine disc is
  // unpublished and launching would only show an install error. Flip this back
  // to "internet" once the gecko disc is live.
  category: "service",
  icon: "px-frame", // launcher glyph (Surf owns px-globe; keep distinct)
  description: "Render HTML with the Gecko engine, compiled to WebAssembly.",
  keywords: ["gecko", "firefox", "engine", "render", "html", "webview", "wasm"],
  module: () => import("./index.ts"),

  // The engine (gecko.wasm + the gecko.js bundle) is far too large to ship in
  // the base load, so it installs on demand as a disc package — see
  // .claude/rules/disc-packages.md. NOTE: the catalog row does not exist yet
  // (js/packages/registry.ts); it lands with the first published build, since
  // the entry needs the real bytes/sha256 of that artifact. Until then the
  // window reports "engine not installed" instead of booting.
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
